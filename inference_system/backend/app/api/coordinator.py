"""Thin session coordinator mediating ``inference/`` and ``decision/`` with exception isolation.

Responsibilities:
- Owns per-connection session lifecycle and Decision Maker tracking state
  (prediction DTO history, evaluation/suggestion timestamps, refresh recovery tracking).
- Executes CPU-bound preprocessing/inference via ``asyncio.to_thread`` guarded by a
  per-session ``asyncio.Lock`` (preventing concurrent mutation without multiprocessing).
- Assembles immutable ``SessionContext`` DTOs for the stateless ``DecisionMaker``.
- Isolates all ``DecisionMaker`` calls in ``try/except`` boundaries so failures never
  interrupt real-time inference or WebSocket communication.
"""

from __future__ import annotations

import asyncio
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field
import logging
import time
from typing import Any, Mapping, Optional, Sequence

from inference_system.backend.app.api.schemas import (
    DecisionMakerDiagnostics,
    ErrorMessage,
    FramePayload,
    PredictionMessage,
    PredictionResult,
    RecoveryObservation,
    RefreshSuggestionMessage,
    SessionContext,
    SessionSummaryMessage,
    SessionSummaryStats,
    StatusMessage,
    WarmupMessage,
    WarningMessage,
    prediction_message_to_result,
)
from inference_system.backend.app.decision.decision_maker import (
    DEFAULT_SUMMARY_MESSAGES,
    DecisionMaker,
)
from inference_system.backend.app.inference.preprocessor import run_preprocess_worker
from inference_system.backend.app.inference.session import InferenceSession

logger = logging.getLogger(__name__)


@dataclass
class _ActiveRecoveryTracker:
    """Mutable coordinator-side tracker collecting post-break scores over 60s."""

    pre_break_avg: float
    resumed_at_active_sec: float
    window_sec: float
    post_scores: list[float] = field(default_factory=list)

    def to_observation(self) -> RecoveryObservation:
        if not self.post_scores:
            return RecoveryObservation(
                pre_break_avg=self.pre_break_avg,
                post_break_avg=0.0,
                post_sample_count=0,
            )
        return RecoveryObservation(
            pre_break_avg=self.pre_break_avg,
            post_break_avg=sum(self.post_scores) / len(self.post_scores),
            post_sample_count=len(self.post_scores),
        )


class SessionCoordinator:
    """Per-connection mediator between API routes, InferenceSession, and DecisionMaker."""

    def __init__(
        self,
        session: InferenceSession,
        decision_maker: Optional[DecisionMaker] = None,
    ) -> None:
        self.session = session
        self.decision_maker = decision_maker or DecisionMaker()
        self._inference_lock = asyncio.Lock()

        # Decision Maker context state (kept outside stateless DecisionMaker)
        self._predictions: list[PredictionResult] = []
        self._last_eval_active_sec: Optional[float] = None
        self._last_suggestion_active_sec: Optional[float] = None
        self._pending_refresh_suggestion: bool = False
        self._pending_refresh_suggested_at_sec: Optional[float] = None
        self._in_refresh_break: bool = False
        self._current_break_pre_avg: Optional[float] = None
        self._refresh_count: int = 0
        self._active_recovery: Optional[_ActiveRecoveryTracker] = None
        self._completed_recoveries: list[RecoveryObservation] = []

    @property
    def session_id(self) -> str:
        return self.session.session_id

    @property
    def uid(self) -> str:
        return self.session.uid

    @property
    def is_paused(self) -> bool:
        return self.session.is_paused

    @property
    def is_finished(self) -> bool:
        return self.session.is_finished

    @property
    def lifecycle_epoch(self) -> int:
        return self.session.lifecycle_epoch

    @property
    def total_paused_ms(self) -> float:
        return self.session.total_paused_ms

    @property
    def is_inference_busy(self) -> bool:
        return self._inference_lock.locked()

    def set_calibration(self, mean_landmarks: Mapping[str, Any]) -> dict[str, float]:
        return self.session.set_calibration(mean_landmarks)

    def add_frames(self, frames: Sequence[FramePayload | Mapping[str, Any]]) -> float:
        return self.session.add_frames(frames)

    def should_run_inference(self) -> bool:
        return (
            not self.session.is_finished
            and self.session.should_run_inference()
            and not self._inference_lock.locked()
        )

    def snapshot_for_step(self) -> dict[str, Any]:
        return self.session.snapshot_for_step()

    def is_pause_timed_out(self) -> bool:
        return self.session.is_pause_timed_out()

    def pause(
        self,
        timestamp_ms: Optional[float] = None,
        reason: Optional[str] = None,
    ) -> StatusMessage:
        was_paused = self.session.is_paused
        status_msg = self.session.pause(timestamp_ms=timestamp_ms)
        if not was_paused:
            latest_t = self._predictions[-1].time if self._predictions else 0.0
            pending_fresh = (
                self._pending_refresh_suggestion
                and (
                    self._pending_refresh_suggested_at_sec is None
                    or (latest_t - self._pending_refresh_suggested_at_sec) <= 60.0
                )
            )
            is_refresh_break = (
                reason == "refresh_break"
                or (reason is None and pending_fresh)
            )
            if is_refresh_break:
                # Close out any prior recovery tracker before starting a new break
                self._finalize_active_recovery()
                self._in_refresh_break = True
                self._pending_refresh_suggestion = False
                self._pending_refresh_suggested_at_sec = None
                self._current_break_pre_avg = self._compute_recent_avg_score(
                    window_sec=self.decision_maker.config.recovery_window_sec
                )
            elif reason == "manual" or not pending_fresh:
                # Clear stale or explicitly rejected refresh suggestion on manual pause
                self._pending_refresh_suggestion = False
                self._pending_refresh_suggested_at_sec = None
        return status_msg

    def resume(self, timestamp_ms: Optional[float] = None) -> StatusMessage:
        was_paused = self.session.is_paused
        status_msg = self.session.resume(timestamp_ms=timestamp_ms)
        if was_paused and self._in_refresh_break:
            self._in_refresh_break = False
            self._refresh_count += 1
            pre_avg = (
                self._current_break_pre_avg
                if self._current_break_pre_avg is not None
                else 0.0
            )
            self._current_break_pre_avg = None
            resumed_active_sec = (
                self._predictions[-1].time if self._predictions else 0.0
            )
            self._active_recovery = _ActiveRecoveryTracker(
                pre_break_avg=pre_avg,
                resumed_at_active_sec=resumed_active_sec,
                window_sec=self.decision_maker.config.recovery_window_sec,
            )
        return status_msg

    def _compute_recent_avg_score(self, window_sec: float) -> float:
        if not self._predictions:
            return 0.0
        latest_t = self._predictions[-1].time
        cutoff = latest_t - window_sec
        recent = [
            p.concentration_score for p in self._predictions if p.time >= cutoff - 1e-6
        ]
        if not recent:
            return self._predictions[-1].concentration_score
        return sum(recent) / len(recent)

    def _finalize_active_recovery(self) -> None:
        if self._active_recovery is not None:
            obs = self._active_recovery.to_observation()
            if obs.post_sample_count > 0:
                self._completed_recoveries.append(obs)
            self._active_recovery = None

    def _record_prediction(self, pred: PredictionResult) -> None:
        self._predictions.append(pred)
        if self._active_recovery is not None:
            elapsed_since_resume = (
                pred.time - self._active_recovery.resumed_at_active_sec
            )
            if elapsed_since_resume <= self._active_recovery.window_sec + 1e-6:
                self._active_recovery.post_scores.append(pred.concentration_score)
            else:
                self._finalize_active_recovery()

    def _build_recent_window(self, latest_time: float) -> tuple[PredictionResult, ...]:
        interval = self.decision_maker.config.eval_interval_sec
        cutoff = latest_time - interval
        return tuple(p for p in self._predictions if p.time > cutoff - 1e-6)

    def _collect_recovery_observations(self) -> tuple[RecoveryObservation, ...]:
        observations = list(self._completed_recoveries)
        if self._active_recovery is not None:
            obs = self._active_recovery.to_observation()
            if obs.post_sample_count > 0:
                observations.append(obs)
        return tuple(observations)

    def _evaluate_refresh_isolated(
        self, latest_pred: PredictionResult
    ) -> Optional[RefreshSuggestionMessage]:
        """Run stateless DecisionMaker refresh check inside an exception boundary."""
        try:
            cfg = self.decision_maker.config
            active_sec = latest_pred.time
            if active_sec < cfg.warmup_grace_sec - 1e-9:
                return None

            sec_since_eval = (
                None
                if self._last_eval_active_sec is None
                else max(0.0, active_sec - self._last_eval_active_sec)
            )
            if sec_since_eval is not None and sec_since_eval < cfg.eval_interval_sec - 1e-9:
                return None

            sec_since_suggestion = (
                None
                if self._last_suggestion_active_sec is None
                else max(0.0, active_sec - self._last_suggestion_active_sec)
            )
            recent_window = self._build_recent_window(active_sec)
            if len(recent_window) < cfg.min_window_samples:
                # M-3: Do not advance _last_eval_active_sec when sample count is insufficient
                return None

            context = SessionContext(
                active_elapsed_sec=active_sec,
                is_paused=self.session.is_paused,
                recent_window=recent_window,
                seconds_since_last_eval=sec_since_eval,
                seconds_since_last_suggestion=sec_since_suggestion,
                refresh_count=self._refresh_count,
                recovery_observations=self._collect_recovery_observations(),
            )
            self._last_eval_active_sec = active_sec
            decision = self.decision_maker.evaluate_refresh(context)
            if decision.should_suggest_refresh and decision.refresh_suggestion is not None:
                self._last_suggestion_active_sec = active_sec
                self._pending_refresh_suggestion = True
                self._pending_refresh_suggested_at_sec = active_sec
                return decision.refresh_suggestion
            return None
        except Exception as exc:
            logger.exception("Decision Maker refresh evaluation failed (isolated): %s", exc)
            return None

    def _inspect_diagnostics_isolated(
        self, latest_pred: PredictionResult
    ) -> Optional[DecisionMakerDiagnostics]:
        """Compute stateless DecisionMaker diagnostics inside an exception boundary."""
        try:
            active_sec = latest_pred.time
            sec_since_eval = (
                None
                if self._last_eval_active_sec is None
                else max(0.0, active_sec - self._last_eval_active_sec)
            )
            sec_since_suggestion = (
                None
                if self._last_suggestion_active_sec is None
                else max(0.0, active_sec - self._last_suggestion_active_sec)
            )
            context = SessionContext(
                active_elapsed_sec=active_sec,
                is_paused=self.session.is_paused,
                recent_window=self._build_recent_window(active_sec),
                all_predictions=tuple(self._predictions),
                seconds_since_last_eval=sec_since_eval,
                seconds_since_last_suggestion=sec_since_suggestion,
                refresh_count=self._refresh_count,
                recovery_observations=self._collect_recovery_observations(),
            )
            return self.decision_maker.inspect_diagnostics(context)
        except Exception as exc:
            logger.exception(
                "Decision Maker diagnostics evaluation failed (isolated): %s", exc
            )
            return None

    async def run_inference_step(
        self,
        snapshot: dict[str, Any],
        pool: Optional[ProcessPoolExecutor] = None,
    ) -> list[
        WarmupMessage
        | WarningMessage
        | PredictionMessage
        | ErrorMessage
        | RefreshSuggestionMessage
    ]:
        """Run preprocessing + inference in worker thread under per-session lock, then evaluate DM."""
        step_epoch = snapshot.get("lifecycle_epoch")
        async with self._inference_lock:
            if (
                self.session.is_paused
                or self.session.is_finished
                or (
                    step_epoch is not None
                    and self.session.lifecycle_epoch != step_epoch
                )
            ):
                return []
            t_start = time.perf_counter()
            if pool is not None:
                loop = asyncio.get_running_loop()
                pre = await loop.run_in_executor(
                    pool,
                    run_preprocess_worker,
                    self.session.preprocessor.config,
                    snapshot.get("flat_rows", ()),
                    snapshot["mean_landmarks"],
                    snapshot["calib_dict"],
                    snapshot["pause_intervals"],
                    snapshot.get("columnar_data"),
                )
                out_msg = await asyncio.to_thread(
                    self.session.finish_step_from_preprocess,
                    pre,
                    float(snapshot["cum_active_sec"]),
                    t_start,
                    snapshot.get("ema_reset_epoch"),
                    step_epoch,
                )
            else:
                out_msg = await asyncio.to_thread(
                    self.session.step_from_snapshot, snapshot
                )

        if (
            out_msg is None
            or self.session.is_paused
            or self.session.is_finished
            or (
                step_epoch is not None
                and self.session.lifecycle_epoch != step_epoch
            )
        ):
            return []

        if isinstance(out_msg, PredictionMessage):
            pred_dto = prediction_message_to_result(out_msg)
            self._record_prediction(pred_dto)
            suggestion = self._evaluate_refresh_isolated(pred_dto)
            diagnostics = self._inspect_diagnostics_isolated(pred_dto)
            enriched_msg = (
                out_msg.model_copy(update={"decision_diagnostics": diagnostics})
                if diagnostics is not None
                else out_msg
            )
            outbound: list[
                WarmupMessage
                | WarningMessage
                | PredictionMessage
                | ErrorMessage
                | RefreshSuggestionMessage
            ] = [enriched_msg]
            if suggestion is not None:
                outbound.append(suggestion)
            return outbound

        return [out_msg]

    def finish_session(
        self, active_duration_sec: Optional[float] = None
    ) -> SessionSummaryMessage:
        """Compute closing session summary via stateless DecisionMaker with exception isolation."""
        mark_finished = getattr(self.session, "mark_finished", None)
        if callable(mark_finished):
            mark_finished()
        self._finalize_active_recovery()
        resolved_elapsed = (
            float(active_duration_sec)
            if active_duration_sec is not None
            else (self._predictions[-1].time if self._predictions else 0.0)
        )
        context = SessionContext(
            active_elapsed_sec=resolved_elapsed,
            is_paused=self.session.is_paused,
            recent_window=(),
            all_predictions=tuple(self._predictions),
            refresh_count=self._refresh_count,
            recovery_observations=self._collect_recovery_observations(),
        )
        try:
            decision = self.decision_maker.evaluate_session_summary(context)
            if decision.session_summary is not None:
                return decision.session_summary
        except Exception as exc:
            logger.exception("Decision Maker summary evaluation failed (isolated): %s", exc)

        return SessionSummaryMessage(
            message_id="paced_or_distracted",
            message=DEFAULT_SUMMARY_MESSAGES["paced_or_distracted"],
            summary_stats=SessionSummaryStats(
                mean_concentration_pct=0.0,
                concentrated_ratio_pct=0.0,
                second_half_delta=0.0,
                refresh_count=self._refresh_count,
            ),
        )

    def close(self) -> None:
        """Release ring buffer and session history immediately on disconnect."""
        self.session.frames.clear()
        self._predictions.clear()
        self._completed_recoveries.clear()
        self._active_recovery = None
