"""Per-connection session management, ring buffer, pause/resume, and missing-face EMA reset."""

from __future__ import annotations

import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Mapping, Optional, Sequence

import numpy as np

from inference_system.backend.app.predictor import (
    ModelBundle,
    PredictionOutput,
    SessionPredictor,
)
from inference_system.backend.app.preprocessor import (
    PreprocessConfig,
    PreprocessResult,
    RealtimePreprocessor,
    VISUAL_6_COLS,
    build_active_timeline,
    compute_calibration_baseline,
)
from inference_system.backend.app.schemas import (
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
    ema_alpha: float = 0.5
    threshold: float = 0.5175
    face_missing_reset_sec: float = 5.0
    pause_timeout_sec: float = 300.0
    min_std_guard: float = 1e-6
    max_nan_ratio: float = 0.1


def _resolve_bpm_outputs(
    raw_bpm: float, snr_db: float
) -> tuple[Optional[float], Optional[float]]:
    """Return ``(display_bpm, unmasked_raw_bpm)`` guarding display values on low SNR or out-of-range BPM."""
    unmasked = round(float(raw_bpm), 3) if np.isfinite(raw_bpm) else None
    valid_snr = np.isfinite(snr_db) and float(snr_db) >= 0.0
    if unmasked is not None and valid_snr and 45.0 <= unmasked <= 150.0:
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

        # Ring buffer state
        self.frames: list[dict[str, Any]] = []
        self._t0_perf_ms: Optional[float] = None
        self._t0_epoch_ms: Optional[float] = None
        self._first_stream_time_sec: Optional[float] = None
        self._last_frame_stream_sec: Optional[float] = None
        self._epoch_offset_sec: Optional[float] = None  # stream_sec - epoch_ms / 1000

        # Pause / resume timeline tracking (preserved across pause/resume)
        self.is_paused: bool = False
        self.paused_at_wall: Optional[float] = None
        self.paused_at_stream_sec: Optional[float] = None
        self.total_paused_ms: float = 0.0
        self.pause_intervals: list[tuple[float, float]] = []

        # Face-missing EMA reset tracking (only advances while camera is ON / unpaused)
        self.face_missing_since_sec: Optional[float] = None
        self._ema_reset_in_current_gap: bool = False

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

    def pause(self, timestamp_ms: Optional[float] = None) -> StatusMessage:
        """Pause inference while preserving ring buffer, Welford statistics, and EMA state."""
        if not self.is_paused:
            self.is_paused = True
            self.paused_at_wall = self.clock()
            self.paused_at_stream_sec = self._resolve_control_stream_sec(timestamp_ms)
            # Explicit pause does not advance camera-ON face-missing streak.
            self.face_missing_since_sec = None
            self._ema_reset_in_current_gap = False
        return StatusMessage(status="paused", total_paused_ms=self.total_paused_ms)

    def resume(self, timestamp_ms: Optional[float] = None) -> StatusMessage:
        """Resume inference from pause, recording excluded interval without resetting state."""
        if self.is_paused:
            resume_stream_sec = self._resolve_control_stream_sec(timestamp_ms)
            pause_start = (
                self.paused_at_stream_sec
                if self.paused_at_stream_sec is not None
                else resume_stream_sec
            )
            if resume_stream_sec > pause_start:
                self.pause_intervals.append((pause_start, resume_stream_sec))
                self.total_paused_ms += (resume_stream_sec - pause_start) * 1000.0
            self.is_paused = False
            self.paused_at_wall = None
            self.paused_at_stream_sec = None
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
            if f.get("landmarks") is not None:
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
                    self.predictor.reset_ema()
                    self._ema_reset_in_current_gap = True

    def _trim_ring_buffer(self) -> None:
        """Retain up to ``buffer_max_sec`` of active timeline frames cleanly."""
        if len(self.frames) < 2:
            return

        raw_times = np.array([float(f["time"]) for f in self.frames], dtype=np.float64)
        keep_mask, active_times = build_active_timeline(raw_times, self.pause_intervals)
        if len(active_times) < 2:
            return

        active_span = float(active_times[-1] - active_times[0])
        if active_span <= self.config.buffer_max_sec:
            return

        cutoff_active = float(active_times[-1] - self.config.buffer_max_sec)
        first_keep_active_idx = int(np.searchsorted(active_times, cutoff_active, side="left"))
        kept_raw_indices = np.flatnonzero(keep_mask)
        if first_keep_active_idx >= len(kept_raw_indices):
            return

        cutoff_raw_time = float(raw_times[kept_raw_indices[first_keep_active_idx]])
        self.frames = [f for f in self.frames if float(f["time"]) >= cutoff_raw_time]
        # Prune pause intervals that ended completely before the retained buffer window.
        self.pause_intervals = [
            (s, e) for (s, e) in self.pause_intervals if e > cutoff_raw_time
        ]

    def add_frames(self, incoming: Sequence[FramePayload | Mapping[str, Any]]) -> float:
        """Append incoming micro-batch frames, sort ascending, update streaks, and trim buffer.

        Returns the current active elapsed session duration in seconds.
        """
        if self.is_paused:
            return self.latest_active_elapsed_sec

        added_dicts: list[dict[str, Any]] = []
        for item in incoming:
            raw_dict = (
                item.model_dump(by_alias=False)
                if isinstance(item, FramePayload)
                else dict(item)
            )
            t_sec = self._resolve_stream_time_sec(raw_dict)
            raw_dict["time"] = t_sec
            added_dicts.append(raw_dict)

        if not added_dicts:
            return self.latest_active_elapsed_sec

        added_dicts.sort(key=lambda f: float(f["time"]))
        self._last_frame_stream_sec = float(added_dicts[-1]["time"])
        self._update_face_missing_streak(added_dicts)

        self.frames.extend(added_dicts)
        self.frames.sort(key=lambda f: float(f["time"]))

        # Deduplicate exact identical timestamps, preferring the latest arrival.
        deduped: list[dict[str, Any]] = []
        for f in self.frames:
            if deduped and abs(float(f["time"]) - float(deduped[-1]["time"])) <= 1e-9:
                deduped[-1] = f
            else:
                deduped.append(f)
        self.frames = deduped

        self._trim_ring_buffer()

        if self.frames:
            raw_times = np.array([float(f["time"]) for f in self.frames], dtype=np.float64)
            _, active_times = build_active_timeline(raw_times, self.pause_intervals)
            if len(active_times) > 1:
                self.latest_active_elapsed_sec = float(active_times[-1] - active_times[0])
            elif self._first_stream_time_sec is not None:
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

    def step(
        self,
    ) -> WarmupMessage | WarningMessage | PredictionMessage | ErrorMessage:
        """Run preprocessing + ONNX/model inference on current ring buffer synchronously.

        Designed to be invoked inside ``asyncio.to_thread`` from the WebSocket loop.
        """
        t_start = time.perf_counter()
        cum_active_sec = self._current_cumulative_active_sec()
        self.last_infer_active_sec = cum_active_sec

        pre: PreprocessResult = self.preprocessor.process_frames(
            frames=self.frames,
            mean_landmarks=self.mean_landmarks,
            calib_dict=self.calib_dict if self.calib_dict else None,
            pause_intervals=self.pause_intervals,
        )

        if pre.warning_code == "LOW_FACE_DETECTION_RATE":
            return WarningMessage(
                code="LOW_FACE_DETECTION_RATE",
                message="直近ウィンドウ内の顔検出率が低下しています",
            )

        if not pre.ready_visual:
            return WarmupMessage(
                elapsed_sec=round(float(pre.active_duration_sec), 3),
                required_sec=self.config.window_sec,
            )

        pred: PredictionOutput = self.predictor.predict(pre)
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
