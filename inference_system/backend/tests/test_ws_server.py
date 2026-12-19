"""FastAPI HTTP /health and WebSocket /ws/infer endpoint tests."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from inference_system.backend.app.main import create_app
from inference_system.backend.app.predictor import ModelBundle, load_production_models


REPO_ROOT = Path(__file__).resolve().parents[3]
MODEL_DIR = REPO_ROOT / "learning" / "models" / "15s" / "production_p7a"


@pytest.fixture(scope="module")
def bundle() -> ModelBundle:
    return load_production_models(MODEL_DIR)


def _mean_landmarks() -> dict[str, Any]:
    return {
        "ear": {
            "lm[362]": {"x": 36.0, "y": 40.0, "z": 30.0},
            "lm[263]": {"x": 44.0, "y": 40.0, "z": 30.0},
            "lm[384]": {"x": 38.0, "y": 38.8, "z": 30.0},
            "lm[385]": {"x": 40.0, "y": 38.7, "z": 30.0},
            "lm[386]": {"x": 42.0, "y": 38.8, "z": 30.0},
            "lm[373]": {"x": 42.0, "y": 41.2, "z": 30.0},
            "lm[374]": {"x": 40.0, "y": 41.3, "z": 30.0},
            "lm[380]": {"x": 38.0, "y": 41.2, "z": 30.0},
            "lm[133]": {"x": 16.0, "y": 40.0, "z": 30.0},
            "lm[33]": {"x": 24.0, "y": 40.0, "z": 30.0},
            "lm[157]": {"x": 18.0, "y": 38.8, "z": 30.0},
            "lm[158]": {"x": 20.0, "y": 38.7, "z": 30.0},
            "lm[159]": {"x": 22.0, "y": 38.8, "z": 30.0},
            "lm[144]": {"x": 22.0, "y": 41.2, "z": 30.0},
            "lm[145]": {"x": 20.0, "y": 41.3, "z": 30.0},
            "lm[153]": {"x": 18.0, "y": 41.2, "z": 30.0},
        },
        "headPose": {
            "lm[4]": {"x": 30.0, "y": 46.0, "z": 32.0},
            "lm[10]": {"x": 30.0, "y": 30.0, "z": 30.0},
        },
        "gaze": {
            "lm[473]": {"x": 40.0, "y": 40.0, "z": 30.0},
            "lm[468]": {"x": 20.0, "y": 40.0, "z": 30.0},
        },
    }


def _make_frame(t: float) -> dict[str, Any]:
    lm = _mean_landmarks()
    lm["headPose"]["lm[4]"]["x"] += float(0.8 * np.sin(2.0 * np.pi * 0.15 * t))
    pulse = float(np.sin(2.0 * np.pi * 1.2 * t))
    return {
        "time": float(t),
        "client_epoch_ms": float(1_732_600_000_000.0 + t * 1000.0),
        "client_perf_ms": float(1000.0 + t * 1000.0),
        "landmarks": lm,
        "rppg": {
            "bothCheeks": {"r": 165.0 + 0.4 * pulse, "g": 125.0 + 1.8 * pulse, "b": 105.0 + 0.7 * pulse},
            "leftCheek": {"r": 164.0 + 0.35 * pulse, "g": 124.0 + 1.5 * pulse, "b": 104.0 + 0.6 * pulse},
            "rightCheek": {"r": 166.0 + 0.35 * pulse, "g": 126.0 + 1.4 * pulse, "b": 106.0 + 0.6 * pulse},
        },
        "landmark_centroid": {"x": 30.0, "y": 40.0, "z": 30.0},
    }


def _mock_verifier(token: str) -> dict[str, Any]:
    if token == "valid-token":
        return {"uid": "test_user_1"}
    raise ValueError("Invalid token")


def test_health_endpoint(bundle: ModelBundle) -> None:
    app = create_app(token_verifier=_mock_verifier, bundle_override=bundle)
    with TestClient(app) as client:
        resp = client.get("/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert body["model_loaded"] is True
        assert body["window_sec"] == 15.0
        assert body["threshold"] == 0.5175


def test_ws_rejects_invalid_token_4001(bundle: ModelBundle) -> None:
    app = create_app(token_verifier=_mock_verifier, bundle_override=bundle)
    with TestClient(app) as client:
        with client.websocket_connect(
            "/ws/infer",
            headers={"Origin": "http://localhost:3000"},
        ) as ws:
            ws.send_json({"type": "auth", "token": "expired-bad"})
            err = ws.receive_json()
            assert err["type"] == "error"
            assert err["code"] == "UNAUTHORIZED"
            with pytest.raises(WebSocketDisconnect) as exc_info:
                ws.receive_json()
            assert exc_info.value.code == 4001


def test_ws_rejects_missing_origin_and_empty_allowed_origins_4003(
    bundle: ModelBundle, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify H-9 fail-closed Origin policy (missing Origin and empty ALLOWED_ORIGINS)."""
    app = create_app(token_verifier=_mock_verifier, bundle_override=bundle)
    with TestClient(app) as client:
        with pytest.raises(WebSocketDisconnect) as exc_info:
            with client.websocket_connect("/ws/infer"):
                pass
        assert exc_info.value.code == 4003

    monkeypatch.setenv("ALLOWED_ORIGINS", "")
    app_empty = create_app(token_verifier=_mock_verifier, bundle_override=bundle)
    with TestClient(app_empty) as client:
        with pytest.raises(WebSocketDisconnect) as exc_info:
            with client.websocket_connect(
                "/ws/infer", headers={"Origin": "http://localhost:3000"}
            ):
                pass
        assert exc_info.value.code == 4003


def test_ws_rejects_disallowed_origin_4003(bundle: ModelBundle) -> None:
    app = create_app(token_verifier=_mock_verifier, bundle_override=bundle)
    with TestClient(app) as client:
        with pytest.raises(WebSocketDisconnect) as exc_info:
            with client.websocket_connect(
                "/ws/infer",
                headers={"Origin": "https://evil.example"},
            ):
                pass
        assert exc_info.value.code == 4003


def test_ws_full_lifecycle_warmup_pause_resume_and_predictions(
    bundle: ModelBundle,
) -> None:
    app = create_app(token_verifier=_mock_verifier, bundle_override=bundle)
    with TestClient(app) as client:
        with client.websocket_connect(
            "/ws/infer",
            headers={"Origin": "http://localhost:3000"},
        ) as ws:
            ws.send_json({"type": "auth", "token": "valid-token"})
            ready = ws.receive_json()
            assert ready["type"] == "ready"
            assert ready["uid"] == "test_user_1"
            assert ready["warmup_sec"] == 15.0
            assert ready["full_fusion_sec"] == 45.0

            # Heartbeat
            ws.send_json({"type": "ping", "timestamp_ms": 12345})
            pong = ws.receive_json()
            assert pong == {"type": "pong", "timestamp_ms": 12345}

            # Calibration
            ws.send_json(
                {
                    "type": "calibration",
                    "timestamp_ms": 1732600000000,
                    "duration_sec": 5.0,
                    "frame_count": 125,
                    "mean_landmarks": _mean_landmarks(),
                }
            )
            cal_ack = ws.receive_json()
            assert cal_ack["type"] == "status"
            assert cal_ack["status"] == "buffering"

            # Malformed frames validation error should be non-fatal
            ws.send_json({"type": "frames", "frames": []})
            verr = ws.receive_json()
            assert verr["type"] == "error"
            assert verr["code"] == "VALIDATION_ERROR"

            # Stream 0..5s frames -> expect warmup
            early_frames = [_make_frame(i * 0.04) for i in range(125)]
            ws.send_json({"type": "frames", "frames": early_frames})
            wmsg = ws.receive_json()
            assert wmsg["type"] == "warmup"
            assert wmsg["required_sec"] == 15.0

            # Pause & Resume before feeding remaining frames
            pause_ms = early_frames[-1]["client_epoch_ms"]
            ws.send_json({"type": "pause", "timestamp_ms": pause_ms})
            p_ack = ws.receive_json()
            assert p_ack["status"] == "paused"

            ws.send_json({"type": "resume", "timestamp_ms": pause_ms + 30_000.0})
            r_ack = ws.receive_json()
            assert r_ack["status"] == "resumed"
            assert r_ack["total_paused_ms"] == pytest.approx(30_000.0)

            # Stream active 5..18s (shifted by +30s wall clock) -> visual_only prediction
            mid_frames = [
                _make_frame(30.0 + i * 0.04) for i in range(125, int(18.0 * 25) + 1)
            ]
            ws.send_json({"type": "frames", "frames": mid_frames})
            vis_pred = ws.receive_json()
            assert vis_pred["type"] == "prediction"
            assert vis_pred["inference_mode"] == "visual_only"
            assert vis_pred["details"]["vital_score"] is None
            assert 0.0 <= vis_pred["concentration_score"] <= 1.0
            assert "snr_db" in vis_pred["details"]
            assert "raw_bpm" in vis_pred["details"]
            assert "ear_ratio" in vis_pred["details"]["features"]

            # Stream active 18..50s (shifted by +30s) -> full_fusion prediction
            late_frames = [
                _make_frame(30.0 + i * 0.04)
                for i in range(int(18.0 * 25) + 1, int(50.0 * 25) + 1)
            ]
            ws.send_json({"type": "frames", "frames": late_frames})
            full_pred = ws.receive_json()
            assert full_pred["type"] == "prediction"
            assert full_pred["inference_mode"] == "full_fusion"
            assert full_pred["details"]["vital_score"] is not None
            assert isinstance(full_pred["details"]["snr_db"], float)
            assert isinstance(full_pred["details"]["raw_bpm"], float)
            assert 0.0 <= full_pred["concentration_score"] <= 1.0


def test_ws_first_frame_auth_and_batch_size_cap(bundle: ModelBundle) -> None:
    """Verify M-2 first-frame auth (no query JWT) and M-3 max_length frame batch cap."""
    app = create_app(
        token_verifier=_mock_verifier,
        bundle_override=bundle,
        preprocess_workers=0,
    )
    with TestClient(app) as client:
        with client.websocket_connect(
            "/ws/infer",
            headers={"Origin": "http://localhost:3000"},
        ) as ws:
            ws.send_json({"type": "auth", "token": "valid-token"})
            ready = ws.receive_json()
            assert ready["type"] == "ready"
            assert ready["uid"] == "test_user_1"

            # Exceeding MAX_FRAMES_PER_BATCH (1000) must return non-fatal VALIDATION_ERROR.
            oversized = [_make_frame(i * 0.04) for i in range(1001)]
            ws.send_json({"type": "frames", "frames": oversized})
            verr = ws.receive_json()
            assert verr["type"] == "error"
            assert verr["code"] == "VALIDATION_ERROR"


def test_ws_finish_session_returns_session_summary(bundle: ModelBundle) -> None:
    """Verify finish_session C->S message returns Decision Maker session_summary S->C."""
    app = create_app(
        token_verifier=_mock_verifier,
        bundle_override=bundle,
        preprocess_workers=0,
    )
    with TestClient(app) as client:
        with client.websocket_connect(
            "/ws/infer",
            headers={"Origin": "http://localhost:3000"},
        ) as ws:
            ws.send_json({"type": "auth", "token": "valid-token"})
            ready = ws.receive_json()
            assert ready["type"] == "ready"

            ws.send_json(
                {
                    "type": "calibration",
                    "timestamp_ms": 1732600000000,
                    "duration_sec": 5.0,
                    "frame_count": 125,
                    "mean_landmarks": _mean_landmarks(),
                }
            )
            assert ws.receive_json()["status"] == "buffering"

            frames = [_make_frame(i * 0.04) for i in range(int(17.0 * 25) + 1)]
            ws.send_json({"type": "frames", "frames": frames})
            pred = ws.receive_json()
            assert pred["type"] == "prediction"

            ws.send_json(
                {
                    "type": "finish_session",
                    "timestamp_ms": 1732600020000,
                    "active_duration_sec": 17.0,
                }
            )
            summary = ws.receive_json()
            assert summary["type"] == "session_summary"
            assert summary["message_id"] in {
                "refresh_recovery",
                "high_focus_sustained",
                "second_half_rally",
                "second_half_fatigue",
                "paced_or_distracted",
            }
            assert isinstance(summary["message"], str) and len(summary["message"]) > 0
            stats = summary["summary_stats"]
            assert 0.0 <= stats["mean_concentration_pct"] <= 100.0
            assert 0.0 <= stats["concentrated_ratio_pct"] <= 100.0
            assert stats["refresh_count"] == 0


def test_ws_refresh_suggestion_emitted_when_decision_maker_triggers(
    bundle: ModelBundle,
) -> None:
    """Verify refresh_suggestion is pushed after prediction when Decision Maker fires."""
    from inference_system.backend.app.api.schemas import (
        DecisionResult,
        RefreshSuggestionMessage,
        SessionContext,
    )
    from inference_system.backend.app.decision.decision_maker import (
        DecisionMaker,
        DecisionMakerConfig,
    )

    class _AlwaysSuggestDM(DecisionMaker):
        def __init__(self) -> None:
            super().__init__(
                DecisionMakerConfig(
                    warmup_grace_sec=0.0,
                    eval_interval_sec=0.0,
                    min_window_samples=1,
                )
            )

        def evaluate_refresh(self, context: SessionContext) -> DecisionResult:
            return DecisionResult(
                should_suggest_refresh=True,
                refresh_suggestion=RefreshSuggestionMessage(
                    reason_code="LOW_CONCENTRATION_SUSTAINED",
                    reason_summary="Concentration dropped for 24s with low EAR indicating eye fatigue.",
                    dm_score=0.72,
                    message="集中度が少し低下しています。3分間リフレッシュしませんか？",
                    recommended_break_sec=180,
                    cooldown_sec=300,
                ),
            )

    app = create_app(
        token_verifier=_mock_verifier,
        bundle_override=bundle,
        preprocess_workers=0,
        decision_maker_override=_AlwaysSuggestDM(),
    )
    with TestClient(app) as client:
        with client.websocket_connect(
            "/ws/infer",
            headers={"Origin": "http://localhost:3000"},
        ) as ws:
            ws.send_json({"type": "auth", "token": "valid-token"})
            assert ws.receive_json()["type"] == "ready"
            ws.send_json(
                {
                    "type": "calibration",
                    "timestamp_ms": 1732600000000,
                    "duration_sec": 5.0,
                    "frame_count": 125,
                    "mean_landmarks": _mean_landmarks(),
                }
            )
            assert ws.receive_json()["status"] == "buffering"

            frames = [_make_frame(i * 0.04) for i in range(int(17.0 * 25) + 1)]
            ws.send_json({"type": "frames", "frames": frames})
            pred = ws.receive_json()
            assert pred["type"] == "prediction"

            suggestion = ws.receive_json()
            assert suggestion["type"] == "refresh_suggestion"
            assert suggestion["reason_code"] == "LOW_CONCENTRATION_SUSTAINED"
            assert suggestion["dm_score"] == pytest.approx(0.72)
            assert suggestion["recommended_break_sec"] == 180


def test_ws_rejects_oversized_payload_and_huge_nested_dict(
    bundle: ModelBundle,
) -> None:
    """Verify H-9 WS message size cap (1009) and nested dict key/extra-key protections."""
    app = create_app(
        token_verifier=_mock_verifier,
        bundle_override=bundle,
        preprocess_workers=0,
    )
    with TestClient(app) as client:
        with client.websocket_connect(
            "/ws/infer",
            headers={"Origin": "http://localhost:3000"},
        ) as ws:
            ws.send_json({"type": "auth", "token": "valid-token"})
            assert ws.receive_json()["type"] == "ready"

            # Huge nested dict inside landmarks must return VALIDATION_ERROR without crashing
            bad_frame = _make_frame(0.0)
            bad_frame["landmarks"] = {f"g{i}": {"x": 1.0} for i in range(20)}
            ws.send_json({"type": "frames", "frames": [bad_frame]})
            verr = ws.receive_json()
            assert verr["type"] == "error"
            assert verr["code"] == "VALIDATION_ERROR"

            # Message > 2MB must return MESSAGE_TOO_LARGE and close 1009
            ws.send_text("x" * (2 * 1024 * 1024 + 16))
            too_big = ws.receive_json()
            assert too_big["type"] == "error"
            assert too_big["code"] == "MESSAGE_TOO_LARGE"
            with pytest.raises(WebSocketDisconnect) as exc_info:
                ws.receive_json()
            assert exc_info.value.code == 1009

