"""Stateless two-stage rule-based Decision Maker for Assist mode.

Strictly isolated from ``inference/``: operates solely on immutable DTOs
(``PredictionResult`` / ``SessionContext``) and returns pure ``DecisionResult``
values without mutating any internal or external state.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping, Optional

from inference_system.backend.app.api.schemas import (
    DecisionMakerDiagnostics,
    DecisionResult,
    PredictionResult,
    RefreshSuggestionMessage,
    SessionContext,
    SessionSummaryMessage,
    SessionSummaryMessageId,
    SessionSummaryStats,
)


DEFAULT_SUMMARY_MESSAGES: dict[SessionSummaryMessageId, str] = {
    "refresh_recovery": (
        "途中でしっかりリフレッシュを入れて持ち直せましたね！"
        "無理せず切り替えられたのはナイス判断です！"
    ),
    "high_focus_sustained": (
        "最後までバッチリ集中できていましたね！"
        "この調子なら内容もしっかり身についているはずです。お疲れさまでした！"
    ),
    "second_half_rally": (
        "後半にかけてグッと集中力が上がっていましたね！"
        "尻上がりにペースを掴めていて素晴らしいです！"
    ),
    "second_half_fatigue": (
        "前半はとても集中できていましたが、後半は少し疲れが出てきたみたいです。"
        "復習タイムスタンプから後半のポイントだけ軽く見直してみましょう！"
    ),
    "paced_or_distracted": (
        "長時間の視聴お疲れさまでした！"
        "少し気が散りやすいタイミングがあったみたいなので、"
        "記録された復習ポイントから気になる箇所だけチェックしてみてくださいね。"
    ),
}

DEFAULT_REFRESH_PROMPT = "集中度が少し低下しています。3分間リフレッシュしませんか？"


@dataclass(frozen=True)
class DecisionMakerConfig:
    """Immutable configuration for Decision Maker rules and thresholds."""

    eval_interval_sec: float = 30.0
    warmup_grace_sec: float = 90.0
    focus_threshold: float = 0.5175
    low_focus_ratio_threshold: float = 0.50
    ear_low_threshold: float = 0.85
    gaze_h_deg_threshold: float = 15.0
    gaze_v_deg_threshold: float = 10.0
    head_yaw_deg_threshold: float = 15.0
    aux_ratio_threshold: float = 0.50
    dm_score_threshold: float = 0.50
    cooldown_sec: float = 300.0
    recommended_break_sec: int = 180
    min_window_samples: int = 10
    recovery_window_sec: float = 60.0
    recovery_delta_threshold: float = 0.05
    refresh_prompt_message: str = DEFAULT_REFRESH_PROMPT
    summary_messages: Mapping[str, str] = field(
        default_factory=lambda: dict(DEFAULT_SUMMARY_MESSAGES)
    )

    @classmethod
    def from_backend_config(cls, cfg: Mapping[str, Any]) -> "DecisionMakerConfig":
        """Build immutable config from ``config.yaml`` dict."""
        dm = cfg.get("decision_maker", {}) or {}
        inf = cfg.get("inference", {}) or {}
        raw_msgs = dm.get("summary_messages") or {}
        merged_msgs = dict(DEFAULT_SUMMARY_MESSAGES)
        for k, v in raw_msgs.items():
            if k in merged_msgs and isinstance(v, str) and v.strip():
                merged_msgs[k] = v.strip()

        return cls(
            eval_interval_sec=float(dm.get("eval_interval_sec", 30.0)),
            warmup_grace_sec=float(dm.get("warmup_grace_sec", 90.0)),
            focus_threshold=float(inf.get("threshold", 0.5175)),
            low_focus_ratio_threshold=float(dm.get("low_focus_ratio_threshold", 0.50)),
            ear_low_threshold=float(dm.get("ear_low_threshold", 0.85)),
            gaze_h_deg_threshold=float(dm.get("gaze_h_deg_threshold", 15.0)),
            gaze_v_deg_threshold=float(dm.get("gaze_v_deg_threshold", 10.0)),
            head_yaw_deg_threshold=float(dm.get("head_yaw_deg_threshold", 15.0)),
            aux_ratio_threshold=float(dm.get("aux_ratio_threshold", 0.50)),
            dm_score_threshold=float(dm.get("dm_score_threshold", 0.50)),
            cooldown_sec=float(dm.get("cooldown_sec", 300.0)),
            recommended_break_sec=int(dm.get("recommended_break_sec", 180)),
            min_window_samples=int(dm.get("min_window_samples", 10)),
            recovery_window_sec=float(dm.get("recovery_window_sec", 60.0)),
            recovery_delta_threshold=float(dm.get("recovery_delta_threshold", 0.05)),
            refresh_prompt_message=str(
                dm.get("refresh_prompt_message", DEFAULT_REFRESH_PROMPT)
            ),
            summary_messages=merged_msgs,
        )


def _is_gaze_or_head_distracted(
    pred: PredictionResult, cfg: DecisionMakerConfig
) -> Optional[bool]:
    """Return True if gaze/head exceeds distraction bounds, None if all features missing."""
    has_any = False
    if pred.gaze_h_deg_diff is not None:
        has_any = True
        if abs(pred.gaze_h_deg_diff) > cfg.gaze_h_deg_threshold:
            return True
    if pred.gaze_v_deg_diff is not None:
        has_any = True
        if abs(pred.gaze_v_deg_diff) > cfg.gaze_v_deg_threshold:
            return True
    if pred.head_yaw_diff is not None:
        has_any = True
        if abs(pred.head_yaw_diff) > cfg.head_yaw_deg_threshold:
            return True
    return False if has_any else None


class DecisionMaker:
    """Stateless two-stage rule-based evaluator for Assist interventions and summaries."""

    def __init__(self, config: Optional[DecisionMakerConfig] = None) -> None:
        self._config = config or DecisionMakerConfig()

    @property
    def config(self) -> DecisionMakerConfig:
        return self._config

    def evaluate_refresh(self, context: SessionContext) -> DecisionResult:
        """Evaluate whether to propose a refresh break from a read-only ``SessionContext``."""
        cfg = self._config

        # 1. Lifecycle & timing guards
        if context.is_paused:
            return DecisionResult(should_suggest_refresh=False)

        if context.active_elapsed_sec < cfg.warmup_grace_sec - 1e-9:
            return DecisionResult(should_suggest_refresh=False)

        if (
            context.seconds_since_last_eval is not None
            and context.seconds_since_last_eval < cfg.eval_interval_sec - 1e-9
        ):
            return DecisionResult(should_suggest_refresh=False)

        if (
            context.seconds_since_last_suggestion is not None
            and context.seconds_since_last_suggestion < cfg.cooldown_sec - 1e-9
        ):
            return DecisionResult(should_suggest_refresh=False)

        window = context.recent_window
        n = len(window)
        if n < cfg.min_window_samples:
            return DecisionResult(should_suggest_refresh=False)

        # 2. Aggregate evidence over the recent evaluation window using the exact
        # same refresh score calculation exposed in inspect_diagnostics()
        low_focus_ratio, low_ear_ratio, distracted_ratio, dm_score = (
            self._compute_refresh_metrics(window)
        )
        has_eye_fatigue = low_ear_ratio >= cfg.aux_ratio_threshold - 1e-9
        has_distraction = distracted_ratio >= cfg.aux_ratio_threshold - 1e-9

        if dm_score < cfg.dm_score_threshold - 1e-9:
            return DecisionResult(should_suggest_refresh=False)

        low_sec = int(round(low_focus_ratio * cfg.eval_interval_sec))
        if has_eye_fatigue and has_distraction:
            reason_summary = (
                f"Concentration dropped for {low_sec}s with low EAR indicating eye fatigue "
                f"and frequent gaze or head distraction."
            )
        elif has_eye_fatigue:
            reason_summary = (
                f"Concentration dropped for {low_sec}s with low EAR indicating eye fatigue."
            )
        elif has_distraction:
            reason_summary = (
                f"Concentration dropped for {low_sec}s with frequent gaze or head posture distraction."
            )
        else:
            reason_summary = (
                f"Concentration dropped for {low_sec}s continuously below focus threshold."
            )

        suggestion = RefreshSuggestionMessage(
            reason_code="LOW_CONCENTRATION_SUSTAINED",
            reason_summary=reason_summary,
            dm_score=dm_score,
            message=cfg.refresh_prompt_message,
            recommended_break_sec=cfg.recommended_break_sec,
            cooldown_sec=int(round(cfg.cooldown_sec)),
        )
        return DecisionResult(
            should_suggest_refresh=True,
            refresh_suggestion=suggestion,
        )

    def evaluate_session_summary(self, context: SessionContext) -> DecisionResult:
        """Select one of the 5 closing summary categories in strict priority order."""
        cfg = self._config
        preds = context.all_predictions

        if not preds:
            stats = SessionSummaryStats(
                mean_concentration_pct=0.0,
                concentrated_ratio_pct=0.0,
                second_half_delta=0.0,
                refresh_count=context.refresh_count,
            )
            msg_id: SessionSummaryMessageId = "paced_or_distracted"
            summary = SessionSummaryMessage(
                message_id=msg_id,
                message=cfg.summary_messages.get(
                    msg_id, DEFAULT_SUMMARY_MESSAGES[msg_id]
                ),
                summary_stats=stats,
            )
            return DecisionResult(session_summary=summary)

        scores = [p.concentration_score for p in preds]
        avg_score = sum(scores) / len(scores)
        focus_ratio = (
            sum(1 for p in preds if p.concentration_score >= cfg.focus_threshold)
            / len(preds)
        )

        if len(scores) >= 2:
            mid = len(scores) // 2
            first_half_avg = sum(scores[:mid]) / mid
            second_half_avg = sum(scores[mid:]) / (len(scores) - mid)
            second_half_delta = second_half_avg - first_half_avg
        else:
            second_half_delta = 0.0

        # Priority 1 (Cat 4): Refresh recovery
        has_refresh_recovery = False
        if context.refresh_count >= 1 and context.recovery_observations:
            for obs in context.recovery_observations:
                if obs.post_sample_count <= 0:
                    continue
                improved = (
                    obs.post_break_avg - obs.pre_break_avg
                    >= cfg.recovery_delta_threshold - 1e-9
                )
                recovered_above_threshold = (
                    obs.post_break_avg >= cfg.focus_threshold - 1e-9
                )
                if improved or recovered_above_threshold:
                    has_refresh_recovery = True
                    break

        if has_refresh_recovery:
            selected_id: SessionSummaryMessageId = "refresh_recovery"
        # Priority 2 (Cat 1): High focus sustained
        elif avg_score >= 0.65 - 1e-9 and second_half_delta >= -0.05 - 1e-9:
            selected_id = "high_focus_sustained"
        # Priority 3 (Cat 2): Second-half rally
        elif second_half_delta >= 0.05 - 1e-9:
            selected_id = "second_half_rally"
        # Priority 4 (Cat 3): Second-half fatigue
        elif avg_score >= 0.52 - 1e-9 and second_half_delta <= -0.08 + 1e-9:
            selected_id = "second_half_fatigue"
        # Priority 5 (Cat 5): Paced or distracted (fallback including middle band)
        else:
            selected_id = "paced_or_distracted"

        stats = SessionSummaryStats(
            mean_concentration_pct=round(avg_score * 100.0, 1),
            concentrated_ratio_pct=round(focus_ratio * 100.0, 1),
            second_half_delta=round(second_half_delta, 4),
            refresh_count=context.refresh_count,
        )
        summary = SessionSummaryMessage(
            message_id=selected_id,
            message=cfg.summary_messages.get(
                selected_id, DEFAULT_SUMMARY_MESSAGES[selected_id]
            ),
            summary_stats=stats,
        )
        return DecisionResult(session_summary=summary)

    def _compute_refresh_metrics(
        self, window: tuple[PredictionResult, ...]
    ) -> tuple[float, float, float, float]:
        """Compute (low_focus_ratio, low_ear_ratio, distracted_ratio, dm_score) identically for eval & diagnostics."""
        cfg = self._config
        n = len(window)
        if n == 0:
            return 0.0, 0.0, 0.0, 0.0

        low_focus_ratio = (
            sum(1 for p in window if p.concentration_score < cfg.focus_threshold) / n
        )
        ear_samples = [p.ear_ratio for p in window if p.ear_ratio is not None]
        low_ear_ratio = (
            sum(1 for v in ear_samples if v < cfg.ear_low_threshold) / len(ear_samples)
            if ear_samples
            else 0.0
        )
        gaze_flags = [
            flag
            for p in window
            if (flag := _is_gaze_or_head_distracted(p, cfg)) is not None
        ]
        distracted_ratio = (
            sum(1 for f in gaze_flags if f) / len(gaze_flags) if gaze_flags else 0.0
        )

        ear_contrib = (
            0.16
            if low_ear_ratio >= cfg.aux_ratio_threshold - 1e-9
            else 0.16 * (low_ear_ratio / max(cfg.aux_ratio_threshold, 1e-6))
        )
        distract_contrib = (
            0.14
            if distracted_ratio >= cfg.aux_ratio_threshold - 1e-9
            else 0.14 * (distracted_ratio / max(cfg.aux_ratio_threshold, 1e-6))
        )
        # M-3: Wire low_focus_ratio_threshold smoothly so auxiliary cues alone cannot
        # push a predominantly focused user past dm_score_threshold (0.50).
        aux_scale = (
            1.0
            if low_focus_ratio >= cfg.low_focus_ratio_threshold - 1e-9
            else max(0.0, low_focus_ratio / max(cfg.low_focus_ratio_threshold, 1e-6))
        )
        raw_score = 0.70 * low_focus_ratio + (ear_contrib + distract_contrib) * aux_scale
        if low_focus_ratio < cfg.low_focus_ratio_threshold - 1e-9:
            raw_score = min(raw_score, max(0.0, cfg.dm_score_threshold - 0.01))
        dm_score = round(min(1.0, max(0.0, raw_score)), 4)
        return low_focus_ratio, low_ear_ratio, distracted_ratio, dm_score

    def inspect_diagnostics(
        self, context: SessionContext
    ) -> DecisionMakerDiagnostics:
        """Compute stateless per-option percentages for developer-mode telemetry."""
        cfg = self._config
        window = context.recent_window
        low_focus_ratio, low_ear_ratio, distracted_ratio, raw_refresh_score = (
            self._compute_refresh_metrics(window)
        )
        refresh_pct = round(raw_refresh_score * 100.0, 1)
        continue_pct = round(max(0.0, 100.0 - refresh_pct), 1)

        warmup_rem = max(0.0, cfg.warmup_grace_sec - context.active_elapsed_sec)
        cooldown_rem = (
            max(0.0, cfg.cooldown_sec - context.seconds_since_last_suggestion)
            if context.seconds_since_last_suggestion is not None
            else 0.0
        )

        # Evaluate current leading summary category + normalized percentage per option
        summary_res = self.evaluate_session_summary(context)
        selected_id: SessionSummaryMessageId = (
            summary_res.session_summary.message_id
            if summary_res.session_summary is not None
            else "paced_or_distracted"
        )
        preds = context.all_predictions
        if preds:
            scores = [p.concentration_score for p in preds]
            avg_score = sum(scores) / len(scores)
            if len(scores) >= 2:
                mid = len(scores) // 2
                delta = (sum(scores[mid:]) / (len(scores) - mid)) - (
                    sum(scores[:mid]) / mid
                )
            else:
                delta = 0.0
        else:
            avg_score = 0.5
            delta = 0.0

        # Smooth non-negative affinities for each of the 5 closing categories
        recovery_affinity = 0.05
        if context.refresh_count >= 1 and context.recovery_observations:
            best_gain = max(
                obs.post_break_avg - obs.pre_break_avg
                for obs in context.recovery_observations
                if obs.post_sample_count > 0
            ) if any(o.post_sample_count > 0 for o in context.recovery_observations) else -1.0
            recovery_affinity = (
                1.0
                if selected_id == "refresh_recovery"
                else max(0.15, min(0.85, 0.4 + best_gain * 3.0))
            )

        high_affinity = max(
            0.05,
            min(1.0, (avg_score - 0.35) / 0.40) * (1.0 if delta >= -0.05 else 0.5),
        )
        rally_affinity = max(0.05, min(1.0, 0.25 + max(0.0, delta) * 6.0))
        fatigue_affinity = max(
            0.05,
            min(1.0, (0.20 + max(0.0, -delta) * 5.0) * (1.0 if avg_score >= 0.45 else 0.6)),
        )
        distracted_affinity = max(
            0.05, min(1.0, (0.70 - avg_score) / 0.35 + (0.25 if abs(delta) < 0.05 else 0.0))
        )

        raw_weights: dict[SessionSummaryMessageId, float] = {
            "refresh_recovery": recovery_affinity,
            "high_focus_sustained": high_affinity,
            "second_half_rally": rally_affinity,
            "second_half_fatigue": fatigue_affinity,
            "paced_or_distracted": distracted_affinity,
        }
        # Ensure the priority-selected category reflects the highest share cleanly
        max_other = max(v for k, v in raw_weights.items() if k != selected_id)
        if raw_weights[selected_id] <= max_other:
            raw_weights[selected_id] = max_other + 0.15

        total_w = sum(raw_weights.values()) or 1.0
        pct_map: dict[SessionSummaryMessageId, float] = {
            k: round((v / total_w) * 100.0, 1) for k, v in raw_weights.items()
        }

        return DecisionMakerDiagnostics(
            refresh_score_pct=refresh_pct,
            continue_score_pct=continue_pct,
            low_focus_ratio_pct=round(low_focus_ratio * 100.0, 1),
            low_ear_ratio_pct=round(low_ear_ratio * 100.0, 1),
            distracted_ratio_pct=round(distracted_ratio * 100.0, 1),
            warmup_grace_remaining_sec=round(warmup_rem, 1),
            cooldown_remaining_sec=round(cooldown_rem, 1),
            selected_summary_category=selected_id,
            summary_category_scores_pct=pct_map,
        )
