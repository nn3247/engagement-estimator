"""FastAPI + WebSocket entrypoint for real-time concentration inference."""

from __future__ import annotations

import asyncio
import json
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Callable, Optional

import yaml
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError

from inference_system.backend.app.predictor import ModelBundle, load_production_models
from inference_system.backend.app.schemas import (
    AuthMessage,
    CalibrationMessage,
    ErrorMessage,
    FramesMessage,
    HealthResponse,
    PauseMessage,
    PingMessage,
    PongMessage,
    ReadyMessage,
    ResumeMessage,
    StatusMessage,
)
from inference_system.backend.app.session import InferenceSession, SessionConfig


BACKEND_DIR = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG_PATH = BACKEND_DIR / "config.yaml"


def load_backend_config(config_path: Optional[Path] = None) -> dict[str, Any]:
    """Load YAML inference config and apply environment variable overrides."""
    path = config_path or Path(
        os.environ.get("INFERENCE_CONFIG_PATH", str(DEFAULT_CONFIG_PATH))
    )
    with open(path, "r", encoding="utf-8") as f:
        cfg = yaml.safe_load(f) or {}

    if "INFERENCE_MODEL_DIR" in os.environ:
        cfg["model_dir"] = os.environ["INFERENCE_MODEL_DIR"]

    if "INFERENCE_REQUIRE_AUTH" in os.environ:
        val = os.environ["INFERENCE_REQUIRE_AUTH"].strip().lower()
        cfg.setdefault("auth", {})["require_firebase_auth"] = val in (
            "1",
            "true",
            "yes",
        )

    if "ALLOWED_ORIGINS" in os.environ:
        origins = [
            o.strip()
            for o in os.environ["ALLOWED_ORIGINS"].split(",")
            if o.strip()
        ]
        cfg.setdefault("auth", {})["allowed_origins"] = origins

    return cfg


def _resolve_model_dir(cfg: dict[str, Any], base_dir: Path = BACKEND_DIR) -> Path:
    raw = Path(cfg.get("model_dir", "../../learning/models/15s/production_p7a"))
    return raw if raw.is_absolute() else (base_dir / raw).resolve()


def _init_firebase_if_needed(cfg: dict[str, Any]) -> None:
    """Initialize firebase_admin app once when authentication is required."""
    if not cfg.get("auth", {}).get("require_firebase_auth", True):
        return

    import firebase_admin
    from firebase_admin import credentials

    if firebase_admin._apps:
        return

    cred_path = os.environ.get("FIREBASE_CREDENTIALS_PATH")
    if cred_path and Path(cred_path).exists():
        firebase_admin.initialize_app(credentials.Certificate(cred_path))
    else:
        firebase_admin.initialize_app()


def default_firebase_token_verifier(token: str) -> dict[str, Any]:
    """Verify a Firebase ID token via firebase_admin SDK."""
    from firebase_admin import auth as fb_auth

    return fb_auth.verify_id_token(token)


def _build_session_config(cfg: dict[str, Any]) -> SessionConfig:
    inf = cfg.get("inference", {})
    return SessionConfig(
        window_sec=float(inf.get("window_sec", 15.0)),
        hrv_window_sec=float(inf.get("hrv_window_sec", 45.0)),
        stride_sec=float(inf.get("stride_sec", 1.0)),
        target_fs=float(inf.get("target_fs", 50.0)),
        buffer_max_sec=float(inf.get("buffer_max_sec", 65.0)),
        ema_alpha=float(inf.get("ema_alpha", 0.5)),
        threshold=float(inf.get("threshold", 0.5175)),
        face_missing_reset_sec=float(inf.get("face_missing_reset_sec", 5.0)),
        pause_timeout_sec=float(inf.get("pause_timeout_sec", 300.0)),
        min_std_guard=float(inf.get("min_std_guard", 1e-6)),
        max_nan_ratio=float(inf.get("max_nan_ratio", 0.1)),
    )


def create_app(
    config_path: Optional[Path] = None,
    token_verifier: Optional[Callable[[str], dict[str, Any]]] = None,
    bundle_override: Optional[ModelBundle] = None,
) -> FastAPI:
    """Construct the FastAPI application cleanly with injectable test dependencies."""
    cfg = load_backend_config(config_path)

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        if bundle_override is not None:
            application.state.bundle = bundle_override
        else:
            model_dir = _resolve_model_dir(cfg)
            application.state.bundle = load_production_models(
                model_dir=model_dir,
                model_files=cfg.get("model_files"),
            )
        application.state.config = cfg
        application.state.session_config = _build_session_config(cfg)
        if token_verifier is not None:
            application.state.token_verifier = token_verifier
        else:
            _init_firebase_if_needed(cfg)
            application.state.token_verifier = default_firebase_token_verifier
        yield
        application.state.bundle = None

    application = FastAPI(
        title="Concentration Estimation Inference API",
        version="0.1.0",
        lifespan=lifespan,
    )

    allowed_origins = cfg.get("auth", {}).get("allowed_origins", ["*"])
    application.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins or ["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.get("/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        bundle: Optional[ModelBundle] = getattr(application.state, "bundle", None)
        scfg: SessionConfig = getattr(
            application.state, "session_config", _build_session_config(cfg)
        )
        return HealthResponse(
            status="ok" if bundle is not None else "initializing",
            model_loaded=bundle is not None,
            window_sec=scfg.window_sec,
            threshold=scfg.threshold,
        )

    @application.websocket("/ws/infer")
    async def ws_infer(websocket: WebSocket) -> None:
        app_cfg: dict[str, Any] = getattr(application.state, "config", cfg)
        auth_cfg = app_cfg.get("auth", {})
        allowed = auth_cfg.get("allowed_origins", [])
        origin = websocket.headers.get("origin")
        if origin and allowed and "*" not in allowed and origin not in allowed:
            await websocket.close(code=4003, reason="Origin not allowed")
            return

        await websocket.accept()

        require_auth = bool(auth_cfg.get("require_firebase_auth", True))
        verifier: Callable[[str], dict[str, Any]] = getattr(
            application.state, "token_verifier", default_firebase_token_verifier
        )
        uid = "anonymous"

        token = websocket.query_params.get("token")
        if require_auth and not token:
            # Allow a first-frame {"type": "auth", "token": "..."} fallback.
            try:
                raw_auth = await asyncio.wait_for(websocket.receive_text(), timeout=5.0)
                auth_msg = AuthMessage.model_validate(json.loads(raw_auth))
                token = auth_msg.token
            except (asyncio.TimeoutError, ValidationError, ValueError, Exception):
                await websocket.send_json(
                    ErrorMessage(
                        code="UNAUTHORIZED",
                        message="Missing authentication token.",
                    ).model_dump()
                )
                await websocket.close(code=4001, reason="Unauthorized")
                return

        if require_auth:
            try:
                decoded = await asyncio.to_thread(verifier, token or "")
                uid = str(decoded.get("uid") or decoded.get("sub") or "").strip()
                if not uid:
                    raise ValueError("Token payload missing uid")
            except Exception:
                await websocket.send_json(
                    ErrorMessage(
                        code="UNAUTHORIZED",
                        message="Invalid or expired Firebase ID token.",
                    ).model_dump()
                )
                await websocket.close(code=4001, reason="Unauthorized")
                return

        bundle: Optional[ModelBundle] = getattr(application.state, "bundle", None)
        if bundle is None:
            await websocket.send_json(
                ErrorMessage(
                    code="MODEL_NOT_LOADED",
                    message="Inference models are not initialized.",
                ).model_dump()
            )
            await websocket.close(code=1013, reason="Service unavailable")
            return

        scfg: SessionConfig = getattr(
            application.state, "session_config", _build_session_config(app_cfg)
        )
        pause_poll_sec = float(
            app_cfg.get("inference", {}).get("pause_check_interval_sec", 5.0)
        )
        session: Optional[InferenceSession] = InferenceSession(
            uid=uid,
            bundle=bundle,
            config=scfg,
        )

        try:
            await websocket.send_json(
                ReadyMessage(
                    session_id=session.session_id,
                    uid=session.uid,
                    window_sec=scfg.window_sec,
                    warmup_sec=scfg.window_sec,
                    full_fusion_sec=scfg.hrv_window_sec,
                    stride_sec=scfg.stride_sec,
                ).model_dump()
            )

            while True:
                try:
                    raw_text = await asyncio.wait_for(
                        websocket.receive_text(),
                        timeout=min(pause_poll_sec, scfg.pause_timeout_sec),
                    )
                except asyncio.TimeoutError:
                    if session.is_pause_timed_out():
                        await websocket.send_json(
                            ErrorMessage(
                                code="PAUSE_TIMEOUT",
                                message="Paused session exceeded maximum timeout (300s).",
                            ).model_dump()
                        )
                        await websocket.close(code=4008, reason="Pause timeout")
                        break
                    continue

                try:
                    payload = json.loads(raw_text)
                except json.JSONDecodeError as exc:
                    await websocket.send_json(
                        ErrorMessage(
                            code="INVALID_JSON",
                            message=f"Malformed JSON payload: {exc}",
                        ).model_dump()
                    )
                    continue

                msg_type = payload.get("type") if isinstance(payload, dict) else None
                try:
                    if msg_type == "calibration":
                        msg = CalibrationMessage.model_validate(payload)
                        session.set_calibration(msg.mean_landmarks)
                        await websocket.send_json(
                            StatusMessage(
                                status="buffering",
                                total_paused_ms=session.total_paused_ms,
                            ).model_dump()
                        )
                    elif msg_type == "frames":
                        msg = FramesMessage.model_validate(payload)
                        session.add_frames(msg.frames)
                        if session.should_run_inference():
                            out_msg = await asyncio.to_thread(session.step)
                            await websocket.send_json(out_msg.model_dump())
                    elif msg_type == "pause":
                        msg = PauseMessage.model_validate(payload)
                        status_msg = session.pause(timestamp_ms=msg.timestamp_ms)
                        await websocket.send_json(status_msg.model_dump())
                    elif msg_type == "resume":
                        msg = ResumeMessage.model_validate(payload)
                        if session.is_pause_timed_out():
                            await websocket.send_json(
                                ErrorMessage(
                                    code="PAUSE_TIMEOUT",
                                    message="Paused session exceeded maximum timeout (300s).",
                                ).model_dump()
                            )
                            await websocket.close(code=4008, reason="Pause timeout")
                            break
                        status_msg = session.resume(timestamp_ms=msg.timestamp_ms)
                        await websocket.send_json(status_msg.model_dump())
                    elif msg_type == "ping":
                        msg = PingMessage.model_validate(payload)
                        await websocket.send_json(
                            PongMessage(timestamp_ms=msg.timestamp_ms).model_dump()
                        )
                    else:
                        await websocket.send_json(
                            ErrorMessage(
                                code="UNKNOWN_MESSAGE_TYPE",
                                message=f"Unsupported message type: {msg_type}",
                            ).model_dump()
                        )
                except ValidationError as exc:
                    await websocket.send_json(
                        ErrorMessage(
                            code="VALIDATION_ERROR",
                            message=str(exc),
                        ).model_dump()
                    )
        except WebSocketDisconnect:
            pass
        finally:
            # Release ring buffer and session state immediately on disconnect.
            if session is not None:
                session.frames.clear()
                session = None

    return application


app = create_app()
