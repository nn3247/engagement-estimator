"""Per-connection session management, ring buffer, pause/resume, and missing-face EMA reset."""

from __future__ import annotations

from collections import deque
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Deque, Mapping, Optional, Sequence

import numpy as np

from inference_system.backend.app.inference.predictor import (
    ModelBundle,
    PredictionOutput,
    SessionPredictor,
)
from inference_system.backend.app.inference.preprocessor import (
    PreprocessConfig,
    PreprocessResult,
    RealtimePreprocessor,
    VISUAL_6_COLS,
    build_active_timeline,
    compute_calibration_baseline,
    flatten_ws_frame,
)
from inference_system.backend.app.api.schemas import (
    ErrorMessage,
    FramePayload,
    PredictionDetails,
    PredictionMessage,
    StatusMessage,
    VisualFeaturesSnapshot,
    WarmupMessage,
    WarningMessage,
)


@dataclass(frozen=True)
class SessionConfig:
    """Lifecycle and timing parameters for a single WebSocket inference session."""

    window_sec: float = 15.0
    hrv_window_sec: float = 45.0
    stride_sec: float = 1.0
    target_fs: float = 50.0
    buffer_max_sec: float = 65.0
    max_buffer_frames: int = 4000
    ema_alpha: float = 0.5
    threshold: float = 0.5175
    face_missing_reset_sec: float = 5.0
    pause_timeout_sec: float = 300.0
    min_std_guard: float = 1e-6
    max_nan_ratio: float = 0.1


def _resolve_bpm_outputs(
    raw_bpm: float, snr_db: float
) -> tuple[Optional[float], Optional[float]]:
    """Return ``(display_bpm, unmasked_raw_bpm)`` guarding display values outside physiological [45, 150] BPM."""
    _ = snr_db  # SNR quality is shown separately in HeaderBar without hiding normal 45-150 BPM readings.
    unmasked = round(float(raw_bpm), 3) if np.isfinite(raw_bpm) else None
    if unmasked is not None and 45.0 <= unmasked <= 150.0:
        return unmasked, unmasked
    return None, unmasked


class InferenceSession:
    """Isolated per-connection state for ring buffering, preprocessing, and inference."""

    def __init__(
        self,
        uid: str,
        bundle: ModelBundle,
        config: Optional[SessionConfig] = None,
        preprocessor: Optional[RealtimePreprocessor] = None,
        clock: Callable[[], float] = time.monotonic,
        session_id: Optional[str] = None,
    ) -> None:
        self.uid = uid
        self.session_id = session_id or f"sess_{uuid.uuid4().hex[:12]}"
        self.config = config or SessionConfig()
        self.clock = clock

        pre_cfg = PreprocessConfig(
            target_fs=self.config.target_fs,
            visual_window_sec=self.config.window_sec,
            hrv_window_sec=self.config.hrv_window_sec,
            max_nan_ratio=self.config.max_nan_ratio,
        )
        self.preprocessor = preprocessor or RealtimePreprocessor(pre_cfg)
        self.predictor = SessionPredictor(
            bundle=bundle,
            ema_alpha=self.config.ema_alpha,
            threshold=self.config.threshold,
            min_std_guard=self.config.min_std_guard,
        )

        # Calibration state
        self.mean_landmarks: Optional[dict[str, Any]] = None
        self.calib_dict: dict[str, float] = {}

        # Ring buffer state (M-4: compact deque + columnar deques for O(1) DataFrame creation)
        self.frames: Deque[dict[str, Any]] = deque()
        self._columns: dict[str, Deque[Any]] = {}
        self._t0_perf_ms: Optional[float] = None
        self._t0_epoch_ms: Optional[float] = None
        self._first_stream_time_sec: Optional[float] = None
        self._last_frame_stream_sec: Optional[float] = None
        self._epoch_offset_sec: Optional[float] = None  # stream_sec - epoch_ms / 1000

        # Pause / resume timeline tracking (preserved across pause/resume)
        self.is_paused: bool = False
        self.paused_at_wall: Optional[float] = None
        self.paused_at_stream_sec: Optional[float] = None
        self._paused_before_first_frame: bool = False
        self.total_paused_ms: float = 0.0
        self.pause_intervals: list[tuple[float, float]] = []

        # Face-missing EMA reset tracking (only advances while camera is ON / unpaused)
        self.face_missing_since_sec: Optional[float] = None
        self._ema_reset_in_current_gap: bool = False
        # M-1 / H-6: Thread-safe lock + reset/lifecycle epochs guarding predictor across event loop & worker thread
        self._predictor_lock = threading.Lock()
        self._ema_reset_epoch: int = 0
        self._lifecycle_epoch: int = 0
        self._is_finished: bool = False

        # Cadence control
        self.last_infer_active_sec: Optional[float] = None
        self.latest_active_elapsed_sec: float = 0.0

    def set_calibration(self, mean_landmarks: Mapping[str, Any]) -> dict[str, float]:
        """Compute and cache personal calibration constants from resting mean_landmarks."""
        self.mean_landmarks = dict(mean_landmarks)
        self.calib_dict = compute_calibration_baseline(
            self.mean_landmarks,
            r_eye=self.preprocessor.config.calib_r_eye,
        )
        return self.calib_dict

    def _resolve_stream_time_sec(self, frame: Mapping[str, Any]) -> float:
        """Map incoming frame timestamps onto a consistent seconds timeline."""
        raw_time = frame.get("time")
        perf_ms = frame.get("clientPerfMs", frame.get("client_perf_ms"))
        epoch_ms = frame.get("clientEpochMs", frame.get("client_epoch_ms"))

        if raw_time is not None and np.isfinite(float(raw_time)):
            t_sec = float(raw_time)
        elif perf_ms is not None and np.isfinite(float(perf_ms)):
            if self._t0_perf_ms is None:
                self._t0_perf_ms = float(perf_ms)
            t_sec = (float(perf_ms) - self._t0_perf_ms) / 1000.0
        elif epoch_ms is not None and np.isfinite(float(epoch_ms)):
            if self._t0_epoch_ms is None:
                self._t0_epoch_ms = float(epoch_ms)
            t_sec = (float(epoch_ms) - self._t0_epoch_ms) / 1000.0
        else:
            raise ValueError("Frame contains no valid numeric timestamp.")

        if self._first_stream_time_sec is None or t_sec < self._first_stream_time_sec:
            self._first_stream_time_sec = t_sec

        if epoch_ms is not None and np.isfinite(float(epoch_ms)):
            self._epoch_offset_sec = t_sec - (float(epoch_ms) / 1000.0)

        return t_sec

    def _resolve_control_stream_sec(self, timestamp_ms: Optional[float]) -> float:
        """Convert pause/resume message timestamp_ms onto the active stream timeline."""
        if (
            timestamp_ms is not None
            and np.isfinite(float(timestamp_ms))
            and self._epoch_offset_sec is not None
        ):
            return float(timestamp_ms) / 1000.0 + self._epoch_offset_sec

        if self.paused_at_stream_sec is not None and self.paused_at_wall is not None:
            return self.paused_at_stream_sec + max(
                0.0, self.clock() - self.paused_at_wall
            )

        return self._last_frame_stream_sec if self._last_frame_stream_sec is not None else 0.0

    @property
    def lifecycle_epoch(self) -> int:
        with self._predictor_lock:
            return self._lifecycle_epoch

    @property
    def is_finished(self) -> bool:
        with self._predictor_lock:
            return self._is_finished

    def mark_finished(self) -> int:
        """Mark session finished and bump lifecycle epoch to discard in-flight steps."""
        with self._predictor_lock:
            self._is_finished = True
            self._lifecycle_epoch += 1
            return self._lifecycle_epoch

    def pause(self, timestamp_ms: Optional[float] = None) -> StatusMessage:
        """Pause inference while preserving ring buffer, Welford statistics, and EMA state."""
        if not self.is_paused:
            with self._predictor_lock:
                self.is_paused = True
                self._lifecycle_epoch += 1
            self.paused_at_wall = self.clock()
            # H-5: Do not record pause_intervals/total_paused_ms before any frame has arrived
            self._paused_before_first_frame = self._first_stream_time_sec is None
            self.paused_at_stream_sec = (
                None
                if self._paused_before_first_frame
                else self._resolve_control_stream_sec(timestamp_ms)
            )
            # Explicit pause does not advance camera-ON face-missing streak.
            self.face_missing_since_sec = None
            self._ema_reset_in_current_gap = False
        return StatusMessage(status="paused", total_paused_ms=self.total_paused_ms)

    def resume(self, timestamp_ms: Optional[float] = None) -> StatusMessage:
        """Resume inference from pause, recording excluded interval without resetting state."""
        if self.is_paused:
            if not self._paused_before_first_frame:
                resume_stream_sec = self._resolve_control_stream_sec(timestamp_ms)
                pause_start = (
                    self.paused_at_stream_sec
                    if self.paused_at_stream_sec is not None
                    else resume_stream_sec
                )
                if resume_stream_sec > pause_start:
                    self.pause_intervals.append((pause_start, resume_stream_sec))
                    self.total_paused_ms += (resume_stream_sec - pause_start) * 1000.0
            with self._predictor_lock:
                self.is_paused = False
                self._lifecycle_epoch += 1
            self.paused_at_wall = None
            self.paused_at_stream_sec = None
            self._paused_before_first_frame = False
            self.face_missing_since_sec = None
            self._ema_reset_in_current_gap = False
        return StatusMessage(status="resumed", total_paused_ms=self.total_paused_ms)

    def is_pause_timed_out(self) -> bool:
        """Return True when camera has remained paused for >= ``pause_timeout_sec`` (300s)."""
        if not self.is_paused or self.paused_at_wall is None:
            return False
        return (self.clock() - self.paused_at_wall) >= self.config.pause_timeout_sec

    def _update_face_missing_streak(self, sorted_frames: Sequence[dict[str, Any]]) -> None:
        """Reset predictor EMA if camera is ON and face stays undetected > 5 seconds."""
        for f in sorted_frames:
            t_sec = float(f["time"])
            has_face = f.get("has_face")
            if has_face is None:
                has_face = f.get("landmarks") is not None
            if has_face:
                self.face_missing_since_sec = None
                self._ema_reset_in_current_gap = False
            else:
                if self.face_missing_since_sec is None:
                    self.face_missing_since_sec = t_sec
                elif (
                    not self._ema_reset_in_current_gap
                    and (t_sec - self.face_missing_since_sec)
                    > self.config.face_missing_reset_sec
                ):
                    with self._predictor_lock:
                        self.predictor.reset_ema()
                        self._ema_reset_epoch += 1
                    self._ema_reset_in_current_gap = True

    def _append_columnar_row(self, flat_row: Mapping[str, Any]) -> None:
        """Append one flattened frame dict into the columnar deque store."""
        prev_len = len(self.frames) - 1
        for key in flat_row:
            if key not in self._columns:
                self._columns[key] = deque([None] * prev_len)
        for key, col_deq in self._columns.items():
            col_deq.append(flat_row.get(key))

    def _popleft_buffer(self) -> None:
        """Pop the oldest frame from both ``self.frames`` and ``self._columns``."""
        self.frames.popleft()
        for col_deq in self._columns.values():
            col_deq.popleft()

    def _rebuild_columns_from_frames(self) -> None:
        """Rebuild columnar deques after an out-of-order merge/dedup."""
        all_keys: list[str] = []
        seen: set[str] = set()
        for f in self.frames:
            flat = f.get("_flat")
            if isinstance(flat, Mapping):
                for k in flat:
                    if k not in seen:
                        seen.add(k)
                        all_keys.append(k)
        rebuilt: dict[str, Deque[Any]] = {k: deque() for k in all_keys}
        for f in self.frames:
            flat = f.get("_flat")
            if isinstance(flat, Mapping):
                for k in all_keys:
                    rebuilt[k].append(flat.get(k))
            else:
                for k in all_keys:
                    rebuilt[k].append(None)
        self._columns = rebuilt

    def _trim_ring_buffer(self) -> float:
        """Retain up to ``buffer_max_sec`` and ``max_buffer_frames`` of active timeline frames.

        Returns the current active elapsed span across the retained ring buffer.
        """
        max_frames = max(100, int(self.config.max_buffer_frames))

        if len(self.frames) < 2:
            return 0.0

        # Fast-path O(removed) popleft when there are no active pause intervals inside the buffer.
        if not self.pause_intervals:
            newest_t = float(self.frames[-1]["time"])
            cutoff_t = newest_t - self.config.buffer_max_sec
            while len(self.frames) > 2 and float(self.frames[0]["time"]) < cutoff_t:
                self._popleft_buffer()
            while len(self.frames) > max_frames:
                self._popleft_buffer()
            return max(0.0, newest_t - float(self.frames[0]["time"]))

        raw_times = np.fromiter(
            (float(f["time"]) for f in self.frames),
            dtype=np.float64,
            count=len(self.frames),
        )
        keep_mask, active_times = build_active_timeline(raw_times, self.pause_intervals)
        if len(active_times) < 2:
            while len(self.frames) > max_frames:
                self._popleft_buffer()
            return 0.0

        active_span = float(active_times[-1] - active_times[0])
        if active_span <= self.config.buffer_max_sec:
            while len(self.frames) > max_frames:
                self._popleft_buffer()
            return active_span

        cutoff_active = float(active_times[-1] - self.config.buffer_max_sec)
        first_keep_active_idx = int(np.searchsorted(active_times, cutoff_active, side="left"))
        kept_raw_indices = np.flatnonzero(keep_mask)
        if first_keep_active_idx >= len(kept_raw_indices):
            while len(self.frames) > max_frames:
                self._popleft_buffer()
            return active_span

        cutoff_raw_time = float(raw_times[kept_raw_indices[first_keep_active_idx]])
        while self.frames and float(self.frames[0]["time"]) < cutoff_raw_time:
            self._popleft_buffer()
        while len(self.frames) > max_frames:
            self._popleft_buffer()
        # Prune pause intervals that ended completely before the retained buffer window.
        earliest_raw = float(self.frames[0]["time"]) if self.frames else cutoff_raw_time
        self.pause_intervals = [
            (s, e) for (s, e) in self.pause_intervals if e > earliest_raw
        ]
        return float(active_times[-1] - active_times[first_keep_active_idx])

    def add_frames(self, incoming: Sequence[FramePayload | Mapping[str, Any]]) -> float:
        """Append incoming micro-batch frames, keep ascending order, update streaks, and trim buffer.

        Uses an O(k) monotonic fast-path (M-4) and stores only compact pre-flattened rows
        to halve per-session memory footprint and minimize asyncio event-loop work.
        """
        if self.is_paused:
            return self.latest_active_elapsed_sec

        added_compact: list[dict[str, Any]] = []
        for item in incoming:
            raw_dict = (
                item.model_dump(by_alias=False)
                if isinstance(item, FramePayload)
                else dict(item)
            )
            t_sec = self._resolve_stream_time_sec(raw_dict)
            raw_dict["time"] = t_sec
            has_face = raw_dict.get("landmarks") is not None
            flat_row = raw_dict["_flat"] if "_flat" in raw_dict else flatten_ws_frame(raw_dict)
            added_compact.append(
                {
                    "time": t_sec,
                    "has_face": has_face,
                    "_flat": flat_row,
                }
            )

        if not added_compact:
            return self.latest_active_elapsed_sec

        # Sort only the tiny incoming batch (typically 5 frames) and deduplicate within it.
        if len(added_compact) > 1:
            added_compact.sort(key=lambda f: float(f["time"]))
            batch_deduped: list[dict[str, Any]] = []
            for f in added_compact:
                if batch_deduped and abs(float(f["time"]) - float(batch_deduped[-1]["time"])) <= 1e-9:
                    batch_deduped[-1] = f
                else:
                    batch_deduped.append(f)
            added_compact = batch_deduped

        self._last_frame_stream_sec = float(added_compact[-1]["time"])
        self._update_face_missing_streak(added_compact)

        # Monotonic O(k) fast-path: common case where incoming batch arrives strictly after tail.
        if not self.frames or float(added_compact[0]["time"]) > float(self.frames[-1]["time"]) + 1e-9:
            for item_compact in added_compact:
                self.frames.append(item_compact)
                self._append_columnar_row(item_compact["_flat"])
        else:
            # Out-of-order / duplicate timestamp fallback: merge, sort, and deduplicate.
            merged = list(self.frames)
            merged.extend(added_compact)
            merged.sort(key=lambda f: float(f["time"]))
            deduped: list[dict[str, Any]] = []
            for f in merged:
                if deduped and abs(float(f["time"]) - float(deduped[-1]["time"])) <= 1e-9:
                    deduped[-1] = f
                else:
                    deduped.append(f)
            self.frames = deque(deduped)
            self._rebuild_columns_from_frames()

        active_span = self._trim_ring_buffer()

        if len(self.frames) > 1:
            self.latest_active_elapsed_sec = active_span
        elif self.frames and self._first_stream_time_sec is not None:
            self.latest_active_elapsed_sec = max(
                0.0,
                float(self.frames[-1]["time"])
                - self._first_stream_time_sec
                - self.total_paused_ms / 1000.0,
            )

        return self.latest_active_elapsed_sec

    def should_run_inference(self) -> bool:
        """Return True when at least ``stride_sec`` has elapsed on the active timeline."""
        if self.is_paused or not self.frames:
            return False
        if self.last_infer_active_sec is None:
            return True
        if self._first_stream_time_sec is None:
            return False

        # Track monotonic cumulative active time across buffer trims.
        cum_active = max(
            0.0,
            float(self.frames[-1]["time"])
            - self._first_stream_time_sec
            - (self.total_paused_ms / 1000.0),
        )
        return (cum_active - self.last_infer_active_sec) >= (self.config.stride_sec - 1e-6)

    def _current_cumulative_active_sec(self) -> float:
        if not self.frames or self._first_stream_time_sec is None:
            return 0.0
        return max(
            0.0,
            float(self.frames[-1]["time"])
            - self._first_stream_time_sec
            - (self.total_paused_ms / 1000.0),
        )

    def snapshot_for_step(self) -> dict[str, Any]:
        """Capture an immutable snapshot on the event loop for thread/process-safe inference."""
        cum_active_sec = self._current_cumulative_active_sec()
        self.last_infer_active_sec = cum_active_sec
        columnar_data = {col: list(col_deq) for col, col_deq in self._columns.items()}
        with self._predictor_lock:
            ema_reset_epoch = self._ema_reset_epoch
            lifecycle_epoch = self._lifecycle_epoch
        return {
            "columnar_data": columnar_data,
            "mean_landmarks": dict(self.mean_landmarks) if self.mean_landmarks is not None else None,
            "calib_dict": dict(self.calib_dict) if self.calib_dict else None,
            "pause_intervals": list(self.pause_intervals),
            "cum_active_sec": cum_active_sec,
            "ema_reset_epoch": ema_reset_epoch,
            "lifecycle_epoch": lifecycle_epoch,
        }

    def finish_step_from_preprocess(
        self,
        pre: PreprocessResult,
        cum_active_sec: float,
        t_start: float,
        snapshot_ema_reset_epoch: Optional[int] = None,
        snapshot_lifecycle_epoch: Optional[int] = None,
    ) -> Optional[WarmupMessage | WarningMessage | PredictionMessage | ErrorMessage]:
        """Complete stateful ONNX/RF/XGB/Meta inference from a PreprocessResult."""
        with self._predictor_lock:
            if (
                self._is_finished
                or self.is_paused
                or (
                    snapshot_lifecycle_epoch is not None
                    and self._lifecycle_epoch != snapshot_lifecycle_epoch
                )
            ):
                return None

        if pre.warning_code == "LOW_FACE_DETECTION_RATE":
            return WarningMessage(
                code="LOW_FACE_DETECTION_RATE",
                message="顔検出率が低下しています",
            )

        if not pre.ready_visual:
            return WarmupMessage(
                elapsed_sec=round(float(pre.active_duration_sec), 3),
                required_sec=self.config.window_sec,
            )

        # M-1 / H-6: Guard stateful Welford/EMA prediction against pause/resume/finish and reset_ema().
        with self._predictor_lock:
            if (
                self._is_finished
                or self.is_paused
                or (
                    snapshot_lifecycle_epoch is not None
                    and self._lifecycle_epoch != snapshot_lifecycle_epoch
                )
            ):
                return None
            pred: PredictionOutput = self.predictor.predict(pre)
            if (
                snapshot_ema_reset_epoch is not None
                and self._ema_reset_epoch != snapshot_ema_reset_epoch
            ):
                # A >5s face-missing EMA reset occurred while preprocessing was in flight;
                # keep EMA reset so stale pre-gap scores do not re-seed it.
                self.predictor.reset_ema()
        inference_ms = (time.perf_counter() - t_start) * 1000.0

        features_dict = {
            col: (
                round(float(val), 6)
                if (val is not None and np.isfinite(val))
                else None
            )
            for col in VISUAL_6_COLS
            for val in [pre.latest_visual_features.get(col)]
        }

        display_bpm, unmasked_bpm = _resolve_bpm_outputs(pre.bpm, pre.snr_db)

        return PredictionMessage(
            time=round(float(cum_active_sec), 3),
            inference_mode=pred.inference_mode,  # type: ignore[arg-type]
            concentration_score=round(float(pred.concentration_score), 6),
            is_concentrated=pred.is_concentrated,
            threshold=float(pred.threshold),
            bpm=display_bpm,
            details=PredictionDetails(
                visual_score=round(float(pred.visual_score), 6),
                vital_score=(
                    round(float(pred.vital_score), 6)
                    if pred.vital_score is not None
                    else None
                ),
                valid_frame_ratio=round(float(pre.valid_frame_ratio), 4),
                snr_db=(
                    round(float(pre.snr_db), 3)
                    if (np.isfinite(pre.snr_db) and pre.snr_db > -90.0)
                    else None
                ),
                raw_bpm=unmasked_bpm,
                features=VisualFeaturesSnapshot(**features_dict),
            ),
            inference_ms=round(float(inference_ms), 3),
        )

    def step_from_snapshot(
        self,
        snapshot: Mapping[str, Any],
    ) -> Optional[WarmupMessage | WarningMessage | PredictionMessage | ErrorMessage]:
        """Run preprocessing + ONNX/model inference on a previously captured snapshot."""
        t_start = time.perf_counter()
        cum_active_sec = float(snapshot["cum_active_sec"])

        if "columnar_data" in snapshot:
            pre: PreprocessResult = self.preprocessor.process_frames(
                frames=(),
                mean_landmarks=snapshot["mean_landmarks"],
                calib_dict=snapshot["calib_dict"],
                pause_intervals=snapshot["pause_intervals"],
                columnar_data=snapshot["columnar_data"],
            )
        elif "flat_rows" in snapshot:
            pre = self.preprocessor.process_frames(
                frames=snapshot["flat_rows"],
                mean_landmarks=snapshot["mean_landmarks"],
                calib_dict=snapshot["calib_dict"],
                pause_intervals=snapshot["pause_intervals"],
                pre_flattened=True,
            )
        else:
            pre = self.preprocessor.process_frames(
                frames=snapshot["frames"],
                mean_landmarks=snapshot["mean_landmarks"],
                calib_dict=snapshot["calib_dict"],
                pause_intervals=snapshot["pause_intervals"],
            )

        return self.finish_step_from_preprocess(
            pre,
            cum_active_sec,
            t_start,
            snapshot_ema_reset_epoch=snapshot.get("ema_reset_epoch"),
            snapshot_lifecycle_epoch=snapshot.get("lifecycle_epoch"),
        )

    def step(
        self,
    ) -> Optional[WarmupMessage | WarningMessage | PredictionMessage | ErrorMessage]:
        """Run preprocessing + ONNX/model inference on current ring buffer synchronously.

        Designed to be invoked inside ``asyncio.to_thread`` from the WebSocket loop.
        """
        snapshot = self.snapshot_for_step()
        return self.step_from_snapshot(snapshot)
