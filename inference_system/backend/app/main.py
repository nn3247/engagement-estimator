"""FastAPI + WebSocket entrypoint for real-time concentration inference."""

from __future__ import annotations

import asyncio
from concurrent.futures import ProcessPoolExecutor
import json
import logging
import multiprocessing
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Callable, Optional

import yaml
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError

logger = logging.getLogger(__name__)

from inference_system.backend.app.predictor import ModelBundle, load_production_models
from inference_system.backend.app.preprocessor import run_preprocess_worker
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

    if "INFERENCE_PREPROCESS_WORKERS" in os.environ:
        cfg.setdefault("inference", {})["preprocess_workers"] = os.environ[
            "INFERENCE_PREPROCESS_WORKERS"
        ].strip()

    return cfg


def _resolve_preprocess_workers(
    cfg: dict[str, Any], override: Optional[int] = None
) -> int:
    """Resolve ProcessPoolExecutor worker count (0 disables multiprocessing)."""
    if override is not None:
        return max(0, int(override))
    raw = cfg.get("inference", {}).get("preprocess_workers", "auto")
    if isinstance(raw, str):
        val = raw.strip().lower()
        if val in ("auto", ""):
            return min(4, max(1, os.cpu_count() or 2))
        try:
            return max(0, int(val))
        except ValueError:
            return min(4, max(1, os.cpu_count() or 2))
    return max(0, int(raw))


def _create_preprocess_pool(max_workers: int) -> Optional[ProcessPoolExecutor]:
    """Create a forkserver/spawn ProcessPoolExecutor safe alongside ONNX/Firebase threads."""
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
        application.state.preprocess_workers = resolved_workers
        # Lazy-initialized on first inference step so /health cold-start stays instant.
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
        version="0.1.0",
        lifespan=lifespan,
    )

    allowed_origins = cfg.get("auth", {}).get("allowed_origins") or ["*"]
    # L-3: Fetch/CORS 仕様準拠 — ワイルドカード '*' と allow_credentials=True の併用を禁止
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

        async def _run_inference_step(
            target_session: InferenceSession,
            snapshot: dict[str, Any],
        ) -> None:
            try:
                t_start = time.perf_counter()
                pool = await _get_preprocess_pool()
                if pool is not None:
                    loop = asyncio.get_running_loop()
                    pre = await loop.run_in_executor(
                        pool,
                        run_preprocess_worker,
                        target_session.preprocessor.config,
                        snapshot["flat_rows"],
                        snapshot["mean_landmarks"],
                        snapshot["calib_dict"],
                        snapshot["pause_intervals"],
                    )
                    out_msg = await asyncio.to_thread(
                        target_session.finish_step_from_preprocess,
                        pre,
                        float(snapshot["cum_active_sec"]),
                        t_start,
                        snapshot.get("ema_reset_epoch"),
                    )
                else:
                    out_msg = await asyncio.to_thread(
                        target_session.step_from_snapshot, snapshot
                    )
                if not target_session.is_paused:
                    await _send_json_safe(out_msg.model_dump())
            except asyncio.CancelledError:
                raise
            except (WebSocketDisconnect, RuntimeError):
                # Client disconnected while inference was running.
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
                        # 認証済みセッションまたは require_auth=False 環境での初回 auth フレームは無害に受理
                        continue
                    elif msg_type == "calibration":
                        msg = CalibrationMessage.model_validate(payload)
                        session.set_calibration(msg.mean_landmarks)
                        await _send_json_safe(
                            StatusMessage(
                                status="buffering",
                                total_paused_ms=session.total_paused_ms,
                            ).model_dump()
                        )
                    elif msg_type == "frames":
                        msg = FramesMessage.model_validate(payload)
                        session.add_frames(msg.frames)
                        # 受信ループをブロックせず単一の背景タスクで推論を実行する
                        # （実行中は最新フレームをバッファへ蓄積し続け、WS受信キュー詰まり・keepalive切断を防ぐ）
                        if (
                            session.should_run_inference()
                            and (inference_task is None or inference_task.done())
                        ):
                            snapshot = session.snapshot_for_step()
                            inference_task = asyncio.create_task(
                                _run_inference_step(session, snapshot)
                            )
                    elif msg_type == "pause":
                        msg = PauseMessage.model_validate(payload)
                        status_msg = session.pause(timestamp_ms=msg.timestamp_ms)
                        await _send_json_safe(status_msg.model_dump())
                    elif msg_type == "resume":
                        msg = ResumeMessage.model_validate(payload)
                        if session.is_pause_timed_out():
                            await _send_json_safe(
                                ErrorMessage(
                                    code="PAUSE_TIMEOUT",
                                    message="Paused session exceeded maximum timeout (300s).",
                                ).model_dump()
                            )
                            await websocket.close(code=4008, reason="Pause timeout")
                            break
                        status_msg = session.resume(timestamp_ms=msg.timestamp_ms)
                        await _send_json_safe(status_msg.model_dump())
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
            # Release ring buffer and session state immediately on disconnect.
            if session is not None:
                session.frames.clear()
                session = None

    return application


app = create_app()
