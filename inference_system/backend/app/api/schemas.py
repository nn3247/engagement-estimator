"""Pydantic WebSocket/HTTP message schemas and read-only cross-layer DTOs."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal, Optional, Union

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, model_validator


# ── Client -> Server Messages ────────────────────────────────────────────────


class AuthMessage(BaseModel):
    """Fallback authentication message sent immediately after WebSocket connect."""

    type: Literal["auth"]
    token: str = Field(..., min_length=1)


class CalibrationMessage(BaseModel):
    """5-second resting calibration baseline payload."""

    model_config = ConfigDict(populate_by_name=True)

    type: Literal["calibration"]
    timestamp_ms: Optional[float] = None
    duration_sec: Optional[float] = None
    frame_count: Optional[int] = None
    mean_landmarks: dict[str, Any] = Field(
        ...,
        validation_alias=AliasChoices("mean_landmarks", "meanLandmarks"),
    )


class FramePayload(BaseModel):
    """Single 25fps feature frame sent inside a micro-batch."""

    model_config = ConfigDict(extra="allow", populate_by_name=True)

    time: Optional[float] = None
    client_epoch_ms: Optional[float] = Field(
        default=None,
        validation_alias=AliasChoices("client_epoch_ms", "clientEpochMs"),
    )
    client_perf_ms: Optional[float] = Field(
        default=None,
        validation_alias=AliasChoices("client_perf_ms", "clientPerfMs"),
    )
    rppg: Optional[dict[str, Any]] = None
    landmarks: Optional[dict[str, Any]] = None
    landmark_centroid: Optional[dict[str, Any]] = Field(
        default=None,
        validation_alias=AliasChoices("landmark_centroid", "landmarkCentroid"),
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
    timestamp_ms: Optional[float] = None


class ResumeMessage(BaseModel):
    """Resume inference within 5 minutes of pausing."""

    type: Literal["resume"]
    timestamp_ms: Optional[float] = None


class PingMessage(BaseModel):
    """Heartbeat ping from client."""

    type: Literal["ping"]
    timestamp_ms: Optional[float] = None


class FinishSessionMessage(BaseModel):
    """Client notification that lecture playback finished and summary is requested."""

    type: Literal["finish_session"]
    timestamp_ms: Optional[float] = None
    active_duration_sec: Optional[float] = Field(default=None, ge=0.0)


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
