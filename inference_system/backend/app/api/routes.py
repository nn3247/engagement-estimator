"""FastAPI HTTP /health and WebSocket /ws/infer routes, auth, and app factory."""

from __future__ import annotations

import asyncio
from concurrent.futures import ProcessPoolExecutor
from contextlib import asynccontextmanager
import json
import logging
import multiprocessing
import os
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError
import yaml

from inference_system.backend.app.api.coordinator import SessionCoordinator
from inference_system.backend.app.api.schemas import (
    AuthMessage,
    CalibrationMessage,
    ErrorMessage,
    FinishSessionMessage,
    FramesMessage,
    HealthResponse,
    PauseMessage,
    PingMessage,
    PongMessage,
    ReadyMessage,
    ResumeMessage,
    StatusMessage,
)
from inference_system.backend.app.decision.decision_maker import (
    DecisionMaker,
    DecisionMakerConfig,
)
from inference_system.backend.app.inference.predictor import (
    ModelBundle,
    load_production_models,
)
from inference_system.backend.app.inference.session import (
    InferenceSession,
    SessionConfig,
)

logger = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parents[2]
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

    if "INFERENCE_PREPROCESS_WORKERS" in os.environ:
        cfg.setdefault("inference", {})["preprocess_workers"] = os.environ[
            "INFERENCE_PREPROCESS_WORKERS"
        ].strip()

    return cfg


def _resolve_preprocess_workers(
    cfg: dict[str, Any], override: Optional[int] = None
) -> int:
    """Resolve optional ProcessPoolExecutor worker count (default 0 = asyncio.to_thread)."""
    if override is not None:
        return max(0, int(override))
    raw = cfg.get("inference", {}).get("preprocess_workers", 0)
    if isinstance(raw, str):
        val = raw.strip().lower()
        if val in ("", "0", "false", "none"):
            return 0
        if val == "auto":
            return min(4, max(1, os.cpu_count() or 2))
        try:
            return max(0, int(val))
        except ValueError:
            return 0
    return max(0, int(raw))


def _create_preprocess_pool(max_workers: int) -> Optional[ProcessPoolExecutor]:
    """Create a forkserver/spawn ProcessPoolExecutor when explicitly enabled."""
    if max_workers <= 0:
        return None
    methods = multiprocessing.get_all_start_methods()
    start_method = "forkserver" if "forkserver" in methods else "spawn"
    ctx = multiprocessing.get_context(start_method)
    return ProcessPoolExecutor(max_workers=max_workers, mp_context=ctx)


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
    preprocess_workers: Optional[int] = None,
    decision_maker_override: Optional[DecisionMaker] = None,
) -> FastAPI:
    """Construct the FastAPI application cleanly with injectable test dependencies."""
    cfg = load_backend_config(config_path)
    resolved_workers = _resolve_preprocess_workers(cfg, override=preprocess_workers)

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
        application.state.decision_maker = (
            decision_maker_override
            if decision_maker_override is not None
            else DecisionMaker(DecisionMakerConfig.from_backend_config(cfg))
        )
        application.state.preprocess_workers = resolved_workers
        application.state.preprocess_pool = None
        if token_verifier is not None:
            application.state.token_verifier = token_verifier
        else:
            _init_firebase_if_needed(cfg)
            application.state.token_verifier = default_firebase_token_verifier
        yield
        pool: Optional[ProcessPoolExecutor] = getattr(
            application.state, "preprocess_pool", None
        )
        if pool is not None:
            pool.shutdown(wait=False, cancel_futures=True)
            application.state.preprocess_pool = None
        application.state.bundle = None

    application = FastAPI(
        title="Concentration Estimation Inference API",
        version="0.2.0",
        lifespan=lifespan,
    )

    allowed_origins = cfg.get("auth", {}).get("allowed_origins") or ["*"]
    allow_credentials = "*" not in allowed_origins
    if not allow_credentials and cfg.get("auth", {}).get("require_firebase_auth", True):
        logger.warning(
            "CORS allowed_origins contains '*' while Firebase auth is enabled; "
            "set explicit ALLOWED_ORIGINS in production."
        )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=allow_credentials,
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
        dm: DecisionMaker = getattr(
            application.state,
            "decision_maker",
            DecisionMaker(DecisionMakerConfig.from_backend_config(app_cfg)),
        )
        pause_poll_sec = float(
            app_cfg.get("inference", {}).get("pause_check_interval_sec", 5.0)
        )

        inference_session = InferenceSession(uid=uid, bundle=bundle, config=scfg)
        coordinator: Optional[SessionCoordinator] = SessionCoordinator(
            session=inference_session,
            decision_maker=dm,
        )

        send_lock = asyncio.Lock()
        inference_task: Optional[asyncio.Task[None]] = None

        async def _send_json_safe(data: dict[str, Any]) -> None:
            async with send_lock:
                await websocket.send_json(data)

        async def _get_preprocess_pool() -> Optional[ProcessPoolExecutor]:
            n_workers = int(getattr(application.state, "preprocess_workers", 0))
            if n_workers <= 0:
                return None
            pool = getattr(application.state, "preprocess_pool", None)
            if pool is None:
                pool = _create_preprocess_pool(n_workers)
                application.state.preprocess_pool = pool
            return pool

        async def _run_step(
            target_coordinator: SessionCoordinator,
            snapshot: dict[str, Any],
        ) -> None:
            try:
                pool = await _get_preprocess_pool()
                outbound_messages = await target_coordinator.run_inference_step(
                    snapshot=snapshot,
                    pool=pool,
                )
                for msg in outbound_messages:
                    await _send_json_safe(msg.model_dump())
            except asyncio.CancelledError:
                raise
            except (WebSocketDisconnect, RuntimeError):
                return
            except Exception as exc:
                logger.exception("Unhandled error during inference step: %s", exc)
                try:
                    await _send_json_safe(
                        ErrorMessage(
                            code="INFERENCE_ERROR",
                            message=f"Inference step failed: {exc}",
                        ).model_dump()
                    )
                except Exception:
                    pass

        try:
            await _send_json_safe(
                ReadyMessage(
                    session_id=coordinator.session_id,
                    uid=coordinator.uid,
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
                    if coordinator.is_pause_timed_out():
                        await _send_json_safe(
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
                    await _send_json_safe(
                        ErrorMessage(
                            code="INVALID_JSON",
                            message=f"Malformed JSON payload: {exc}",
                        ).model_dump()
                    )
                    continue

                msg_type = payload.get("type") if isinstance(payload, dict) else None
                try:
                    if msg_type == "auth":
                        continue
                    elif msg_type == "calibration":
                        msg = CalibrationMessage.model_validate(payload)
                        coordinator.set_calibration(msg.mean_landmarks)
                        await _send_json_safe(
                            StatusMessage(
                                status="buffering",
                                total_paused_ms=coordinator.total_paused_ms,
                            ).model_dump()
                        )
                    elif msg_type == "frames":
                        msg = FramesMessage.model_validate(payload)
                        coordinator.add_frames(msg.frames)
                        if (
                            coordinator.should_run_inference()
                            and (inference_task is None or inference_task.done())
                        ):
                            snapshot = coordinator.snapshot_for_step()
                            inference_task = asyncio.create_task(
                                _run_step(coordinator, snapshot)
                            )
                    elif msg_type == "pause":
                        msg = PauseMessage.model_validate(payload)
                        status_msg = coordinator.pause(timestamp_ms=msg.timestamp_ms)
                        await _send_json_safe(status_msg.model_dump())
                    elif msg_type == "resume":
                        msg = ResumeMessage.model_validate(payload)
                        if coordinator.is_pause_timed_out():
                            await _send_json_safe(
                                ErrorMessage(
                                    code="PAUSE_TIMEOUT",
                                    message="Paused session exceeded maximum timeout (300s).",
                                ).model_dump()
                            )
                            await websocket.close(code=4008, reason="Pause timeout")
                            break
                        status_msg = coordinator.resume(timestamp_ms=msg.timestamp_ms)
                        await _send_json_safe(status_msg.model_dump())
                    elif msg_type == "finish_session":
                        msg = FinishSessionMessage.model_validate(payload)
                        # Wait briefly for any in-flight inference step to settle
                        # so final prediction is reflected in summary stats.
                        if inference_task is not None and not inference_task.done():
                            try:
                                await asyncio.wait_for(
                                    asyncio.shield(inference_task), timeout=2.0
                                )
                            except Exception:
                                pass
                        summary_msg = coordinator.finish_session(
                            active_duration_sec=msg.active_duration_sec
                        )
                        await _send_json_safe(summary_msg.model_dump())
                    elif msg_type == "ping":
                        msg = PingMessage.model_validate(payload)
                        await _send_json_safe(
                            PongMessage(timestamp_ms=msg.timestamp_ms).model_dump()
                        )
                    else:
                        await _send_json_safe(
                            ErrorMessage(
                                code="UNKNOWN_MESSAGE_TYPE",
                                message=f"Unsupported message type: {msg_type}",
                            ).model_dump()
                        )
                except ValidationError as exc:
                    await _send_json_safe(
                        ErrorMessage(
                            code="VALIDATION_ERROR",
                            message=str(exc),
                        ).model_dump()
                    )
        except WebSocketDisconnect:
            pass
        finally:
            if inference_task is not None and not inference_task.done():
                inference_task.cancel()
                try:
                    await inference_task
                except (asyncio.CancelledError, Exception):
                    pass
            if coordinator is not None:
                coordinator.close()
                coordinator = None

    return application
