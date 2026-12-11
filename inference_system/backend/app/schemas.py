"""Pydantic WebSocket and HTTP message schemas for real-time inference."""

from __future__ import annotations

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
    """Pause inference when the client switches the camera off."""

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


ClientMessage = Union[
    AuthMessage,
    CalibrationMessage,
    FramesMessage,
    PauseMessage,
    ResumeMessage,
    PingMessage,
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


class PredictionDetails(BaseModel):
    """Detailed modality scores, signal quality, and latest visual channels."""

    visual_score: float
    vital_score: Optional[float] = None
    valid_frame_ratio: float
    snr_db: Optional[float] = None
    raw_bpm: Optional[float] = None
    features: VisualFeaturesSnapshot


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


class HealthResponse(BaseModel):
    """HTTP GET /health response payload."""

    status: str
    model_loaded: bool
    window_sec: float
    threshold: float
