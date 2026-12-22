"""Pydantic WebSocket/HTTP message schemas and read-only cross-layer DTOs."""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Literal, Optional, Union

from pydantic import (
    AliasChoices,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)


def _validate_bounded_nested_dict(
    value: Optional[dict[str, Any]],
    *,
    field_name: str,
    max_top_keys: int,
    max_total_leaves: int,
    max_depth: int = 3,
) -> Optional[dict[str, Any]]:
    """Reject oversized nested dicts and non-finite numeric leaves to prevent OOM/NaN DoS."""
    if value is None:
        return None
    if len(value) > max_top_keys:
        raise ValueError(
            f"'{field_name}' exceeds maximum top-level key limit ({max_top_keys})."
        )
    leaves = 0

    def _walk(node: Any, depth: int) -> None:
        nonlocal leaves
        if depth > max_depth:
            raise ValueError(
                f"'{field_name}' exceeds maximum nesting depth ({max_depth})."
            )
        if isinstance(node, dict):
            if len(node) > max_total_leaves:
                raise ValueError(
                    f"'{field_name}' exceeds maximum entry count ({max_total_leaves})."
                )
            for v in node.values():
                _walk(v, depth + 1)
        elif isinstance(node, (int, float)) and not isinstance(node, bool):
            if not math.isfinite(float(node)):
                raise ValueError(f"'{field_name}' contains non-finite numeric value.")
            leaves += 1
            if leaves > max_total_leaves:
                raise ValueError(
                    f"'{field_name}' exceeds maximum leaf count ({max_total_leaves})."
                )
        elif node is None:
            leaves += 1
            if leaves > max_total_leaves:
                raise ValueError(
                    f"'{field_name}' exceeds maximum leaf count ({max_total_leaves})."
                )
        else:
            raise ValueError(
                f"'{field_name}' contains unsupported value type: {type(node).__name__}."
            )

    _walk(value, 0)
    return value


# ── Client -> Server Messages ────────────────────────────────────────────────


class AuthMessage(BaseModel):
    """Fallback authentication message sent immediately after WebSocket connect."""

    type: Literal["auth"]
    token: str = Field(..., min_length=1)


class CalibrationMessage(BaseModel):
    """5-second resting calibration baseline payload."""

    model_config = ConfigDict(populate_by_name=True)

    type: Literal["calibration"]
    timestamp_ms: Optional[float] = Field(default=None, allow_inf_nan=False)
    duration_sec: Optional[float] = Field(default=None, allow_inf_nan=False)
    frame_count: Optional[int] = Field(default=None, ge=0, le=100_000)
    mean_landmarks: dict[str, Any] = Field(
        ...,
        validation_alias=AliasChoices("mean_landmarks", "meanLandmarks"),
    )

    @field_validator("mean_landmarks")
    @classmethod
    def _validate_mean_landmarks(cls, v: dict[str, Any]) -> dict[str, Any]:
        checked = _validate_bounded_nested_dict(
            v,
            field_name="mean_landmarks",
            max_top_keys=10,
            max_total_leaves=192,
            max_depth=3,
        )
        assert checked is not None
        return checked


class FramePayload(BaseModel):
    """Single 25fps feature frame sent inside a micro-batch."""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    time: Optional[float] = Field(default=None, allow_inf_nan=False)
    client_epoch_ms: Optional[float] = Field(
        default=None,
        allow_inf_nan=False,
        validation_alias=AliasChoices("client_epoch_ms", "clientEpochMs"),
    )
    client_perf_ms: Optional[float] = Field(
        default=None,
        allow_inf_nan=False,
        validation_alias=AliasChoices("client_perf_ms", "clientPerfMs"),
    )
    rppg: Optional[dict[str, Any]] = None
    landmarks: Optional[dict[str, Any]] = None
    landmark_centroid: Optional[dict[str, Any]] = Field(
        default=None,
        validation_alias=AliasChoices("landmark_centroid", "landmarkCentroid"),
    )

    @field_validator("rppg")
    @classmethod
    def _validate_rppg(cls, v: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
        return _validate_bounded_nested_dict(
            v,
            field_name="rppg",
            max_top_keys=16,
            max_total_leaves=64,
            max_depth=3,
        )

    @field_validator("landmarks")
    @classmethod
    def _validate_landmarks(
        cls, v: Optional[dict[str, Any]]
    ) -> Optional[dict[str, Any]]:
        return _validate_bounded_nested_dict(
            v,
            field_name="landmarks",
            max_top_keys=10,
            max_total_leaves=192,
            max_depth=3,
        )

    @field_validator("landmark_centroid")
    @classmethod
    def _validate_landmark_centroid(
        cls, v: Optional[dict[str, Any]]
    ) -> Optional[dict[str, Any]]:
        return _validate_bounded_nested_dict(
            v,
            field_name="landmark_centroid",
            max_top_keys=8,
            max_total_leaves=16,
            max_depth=2,
        )

    @model_validator(mode="after")
    def _ensure_timestamp_present(self) -> "FramePayload":
        if (
            self.time is None
            and self.client_perf_ms is None
            and self.client_epoch_ms is None
        ):
            raise ValueError(
                "Each frame must include at least one timestamp: "
                "'time', 'client_perf_ms', or 'client_epoch_ms'."
            )
        return self


MAX_FRAMES_PER_BATCH = 1000


class FramesMessage(BaseModel):
    """Micro-batch of frames (typically 5 frames / 0.2s @ 25fps, capped at 1000)."""

    type: Literal["frames"]
    frames: list[FramePayload] = Field(
        ..., min_length=1, max_length=MAX_FRAMES_PER_BATCH
    )


class PauseMessage(BaseModel):
    """Pause inference when the client switches the camera off or takes a break."""

    type: Literal["pause"]
    timestamp_ms: Optional[float] = Field(default=None, allow_inf_nan=False)
    reason: Optional[Literal["manual", "refresh_break"]] = None


class ResumeMessage(BaseModel):
    """Resume inference within 5 minutes of pausing."""

    type: Literal["resume"]
    timestamp_ms: Optional[float] = Field(default=None, allow_inf_nan=False)


class PingMessage(BaseModel):
    """Heartbeat ping from client."""

    type: Literal["ping"]
    timestamp_ms: Optional[float] = Field(default=None, allow_inf_nan=False)


class FinishSessionMessage(BaseModel):
    """Client notification that lecture playback finished and summary is requested."""

    type: Literal["finish_session"]
    timestamp_ms: Optional[float] = Field(default=None, allow_inf_nan=False)
    active_duration_sec: Optional[float] = Field(
        default=None, ge=0.0, allow_inf_nan=False
    )


ClientMessage = Union[
    AuthMessage,
    CalibrationMessage,
    FramesMessage,
    PauseMessage,
    ResumeMessage,
    PingMessage,
    FinishSessionMessage,
]


# ── Server -> Client Messages ────────────────────────────────────────────────


class ReadyMessage(BaseModel):
    """Sent upon WebSocket authentication and session initialization."""

    type: Literal["ready"] = "ready"
    session_id: str
    uid: str
    window_sec: float = 15.0
    warmup_sec: float = 15.0
    full_fusion_sec: float = 45.0
    stride_sec: float = 1.0


class StatusMessage(BaseModel):
    """Lifecycle status acknowledgement (buffering, paused, resumed)."""

    type: Literal["status"] = "status"
    status: str
    total_paused_ms: float = 0.0


class WarmupMessage(BaseModel):
    """Returned while active elapsed duration is below the 15s visual window."""

    type: Literal["warmup"] = "warmup"
    elapsed_sec: float
    required_sec: float = 15.0


class VisualFeaturesSnapshot(BaseModel):
    """Latest pre-processed 6-channel visual features for real-time plotting."""

    ear_ratio: Optional[float] = None
    head_pitch_diff: Optional[float] = None
    head_yaw_diff: Optional[float] = None
    head_roll_diff: Optional[float] = None
    gaze_v_deg_diff: Optional[float] = None
    gaze_h_deg_diff: Optional[float] = None


SessionSummaryMessageId = Literal[
    "refresh_recovery",
    "high_focus_sustained",
    "second_half_rally",
    "second_half_fatigue",
    "paced_or_distracted",
]


class PredictionDetails(BaseModel):
    """Detailed modality scores, signal quality, and latest visual channels."""

    visual_score: float
    vital_score: Optional[float] = None
    valid_frame_ratio: float
    snr_db: Optional[float] = None
    raw_bpm: Optional[float] = None
    features: VisualFeaturesSnapshot


class DecisionMakerDiagnostics(BaseModel):
    """Real-time per-option percentages and evidence ratios for developer mode."""

    refresh_score_pct: float = Field(..., ge=0.0, le=100.0)
    continue_score_pct: float = Field(..., ge=0.0, le=100.0)
    low_focus_ratio_pct: float = Field(..., ge=0.0, le=100.0)
    low_ear_ratio_pct: float = Field(..., ge=0.0, le=100.0)
    distracted_ratio_pct: float = Field(..., ge=0.0, le=100.0)
    warmup_grace_remaining_sec: float = Field(..., ge=0.0)
    cooldown_remaining_sec: float = Field(..., ge=0.0)
    selected_summary_category: SessionSummaryMessageId
    summary_category_scores_pct: dict[SessionSummaryMessageId, float]


class PredictionMessage(BaseModel):
    """Real-time concentration prediction returned every stride (1.0s)."""

    type: Literal["prediction"] = "prediction"
    time: float
    inference_mode: Literal["visual_only", "full_fusion"]
    concentration_score: float
    is_concentrated: bool
    threshold: float
    bpm: Optional[float] = None
    details: PredictionDetails
    inference_ms: float
    decision_diagnostics: Optional[DecisionMakerDiagnostics] = None


class WarningMessage(BaseModel):
    """Non-fatal quality or lifecycle warning."""

    type: Literal["warning"] = "warning"
    code: str
    message: str


class ErrorMessage(BaseModel):
    """Protocol or validation error message."""

    type: Literal["error"] = "error"
    code: str
    message: str


class PongMessage(BaseModel):
    """Heartbeat response."""

    type: Literal["pong"] = "pong"
    timestamp_ms: Optional[float] = None


class RefreshSuggestionMessage(BaseModel):
    """Decision Maker suggestion to take a short refresh break."""

    type: Literal["refresh_suggestion"] = "refresh_suggestion"
    reason_code: str
    reason_summary: str
    dm_score: float = Field(..., ge=0.0, le=1.0)
    message: str
    recommended_break_sec: int = 180
    cooldown_sec: int = 300


class SessionSummaryStats(BaseModel):
    """Aggregated session statistics returned at session completion."""

    mean_concentration_pct: float
    concentrated_ratio_pct: float
    second_half_delta: float
    refresh_count: int = Field(default=0, ge=0)


class SessionSummaryMessage(BaseModel):
    """Decision Maker closing encouragement message and session summary stats."""

    type: Literal["session_summary"] = "session_summary"
    message_id: SessionSummaryMessageId
    message: str
    summary_stats: SessionSummaryStats


class HealthResponse(BaseModel):
    """HTTP GET /health response payload."""

    status: str
    model_loaded: bool
    window_sec: float
    threshold: float


# ── Immutable Cross-Layer DTOs (api <-> inference <-> decision) ──────────────


@dataclass(frozen=True)
class PredictionResult:
    """Read-only prediction DTO passed from api/inference to decision layer."""

    time: float
    inference_mode: Literal["visual_only", "full_fusion"]
    concentration_score: float
    is_concentrated: bool
    threshold: float
    visual_score: float
    vital_score: Optional[float]
    valid_frame_ratio: float
    bpm: Optional[float]
    raw_bpm: Optional[float]
    snr_db: Optional[float]
    ear_ratio: Optional[float]
    head_pitch_diff: Optional[float]
    head_yaw_diff: Optional[float]
    head_roll_diff: Optional[float]
    gaze_v_deg_diff: Optional[float]
    gaze_h_deg_diff: Optional[float]
    inference_ms: float


@dataclass(frozen=True)
class RecoveryObservation:
    """Read-only pre/post break concentration averages for a single refresh event."""

    pre_break_avg: float
    post_break_avg: float
    post_sample_count: int


@dataclass(frozen=True)
class SessionContext:
    """Read-only session state assembled by Coordinator for stateless Decision Maker."""

    active_elapsed_sec: float
    is_paused: bool
    recent_window: tuple[PredictionResult, ...]
    all_predictions: tuple[PredictionResult, ...] = ()
    seconds_since_last_eval: Optional[float] = None
    seconds_since_last_suggestion: Optional[float] = None
    refresh_count: int = 0
    recovery_observations: tuple[RecoveryObservation, ...] = ()


@dataclass(frozen=True)
class DecisionResult:
    """Pure output DTO returned by Decision Maker."""

    should_suggest_refresh: bool = False
    refresh_suggestion: Optional[RefreshSuggestionMessage] = None
    session_summary: Optional[SessionSummaryMessage] = None


def prediction_message_to_result(msg: PredictionMessage) -> PredictionResult:
    """Convert an outbound ``PredictionMessage`` into an immutable ``PredictionResult`` DTO."""
    feats = msg.details.features
    return PredictionResult(
        time=msg.time,
        inference_mode=msg.inference_mode,
        concentration_score=msg.concentration_score,
        is_concentrated=msg.is_concentrated,
        threshold=msg.threshold,
        visual_score=msg.details.visual_score,
        vital_score=msg.details.vital_score,
        valid_frame_ratio=msg.details.valid_frame_ratio,
        bpm=msg.bpm,
        raw_bpm=msg.details.raw_bpm,
        snr_db=msg.details.snr_db,
        ear_ratio=feats.ear_ratio,
        head_pitch_diff=feats.head_pitch_diff,
        head_yaw_diff=feats.head_yaw_diff,
        head_roll_diff=feats.head_roll_diff,
        gaze_v_deg_diff=feats.gaze_v_deg_diff,
        gaze_h_deg_diff=feats.gaze_h_deg_diff,
        inference_ms=msg.inference_ms,
    )
