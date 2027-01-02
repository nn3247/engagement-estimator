"""Unit and integration tests for ``predictor.py``, ``session.py``, and ``schemas.py``."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import pytest

from inference_system.backend.app.predictor import (
    CausalEMA,
    ModelBundle,
    OnlineWelfordStandardizer,
    load_production_models,
)
from inference_system.backend.app.schemas import (
    CalibrationMessage,
    FramesMessage,
    PredictionMessage,
    WarmupMessage,
)
from inference_system.backend.app.session import InferenceSession, SessionConfig
from inference_system.backend.tests.conftest import MODEL_DIR, has_production_models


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


def _make_frame(t: float, missing: bool = False) -> dict[str, Any]:
    epoch_ms = 1_732_600_000_000.0 + t * 1000.0
    perf_ms = 1000.0 + t * 1000.0
    if missing:
        return {
            "time": float(t),
            "client_epoch_ms": float(epoch_ms),
            "client_perf_ms": float(perf_ms),
            "landmarks": None,
            "rppg": None,
            "landmark_centroid": None,
        }

    lm = _mean_landmarks()
    blink = 0.65 * np.exp(-((t % 4.0) - 2.0) ** 2 / (2 * 0.08 ** 2))
    for k in ("lm[384]", "lm[385]", "lm[386]", "lm[157]", "lm[158]", "lm[159]"):
        lm["ear"][k]["y"] += float(blink)
    for k in ("lm[373]", "lm[374]", "lm[380]", "lm[144]", "lm[145]", "lm[153]"):
        lm["ear"][k]["y"] -= float(blink)
    lm["headPose"]["lm[4]"]["x"] += float(0.8 * np.sin(2.0 * np.pi * 0.15 * t))
    lm["gaze"]["lm[473]"]["x"] += float(0.5 * np.sin(2.0 * np.pi * 0.25 * t))

    pulse = float(np.sin(2.0 * np.pi * 1.2 * t))
    rppg = {
        "bothCheeks": {"r": 165.0 + 0.4 * pulse, "g": 125.0 + 1.8 * pulse, "b": 105.0 + 0.7 * pulse},
        "leftCheek": {"r": 164.0 + 0.35 * pulse, "g": 124.0 + 1.5 * pulse, "b": 104.0 + 0.6 * pulse},
        "rightCheek": {"r": 166.0 + 0.35 * pulse, "g": 126.0 + 1.4 * pulse, "b": 106.0 + 0.6 * pulse},
    }
    return {
        "time": float(t),
        "client_epoch_ms": float(epoch_ms),
        "client_perf_ms": float(perf_ms),
        "landmarks": lm,
        "rppg": rppg,
        "landmark_centroid": {"x": 30.0, "y": 40.0, "z": 30.0},
    }


def test_welford_and_causal_ema_math() -> None:
    """Verify Welford matches population stats and CausalEMA matches pandas ewm."""
    rng = np.random.default_rng(42)
    X = rng.normal(loc=[5.0, -2.0, 10.0], scale=[2.0, 0.5, 1e-9], size=(20, 3))
    welford = OnlineWelfordStandardizer(dim=3, min_std=1e-6)

    last_z = None
    for row in X:
        last_z = welford.update_and_transform(row)

    assert last_z is not None
    expected_mean = X.mean(axis=0)
    expected_std = np.maximum(X.std(axis=0, ddof=0), 1e-6)
    expected_last_z = (X[-1] - expected_mean) / expected_std
    np.testing.assert_allclose(welford.mean, expected_mean, rtol=1e-6, atol=1e-6)
    np.testing.assert_allclose(last_z, expected_last_z, rtol=1e-4, atol=1e-4)

    # CausalEMA exact match with pandas.Series.ewm(alpha=0.5, adjust=False)
    seq = [0.2, 0.8, 0.4, 0.9, 0.1]
    ema = CausalEMA(alpha=0.5)
    got = [ema.update(v) for v in seq]
    expected = pd.Series(seq).ewm(alpha=0.5, adjust=False).mean().to_numpy()
    np.testing.assert_allclose(got, expected, rtol=1e-6, atol=1e-6)


def test_progressive_session_inference_visual_only_to_full_fusion(
    dummy_bundle: ModelBundle,
) -> None:
    """Stream 25fps micro-batches across 0..52s and verify warmup -> visual_only -> full_fusion."""
    session = InferenceSession(uid="uid_test", bundle=dummy_bundle)
    session.set_calibration(_mean_landmarks())

    frames = [_make_frame(i * 0.04) for i in range(int(52.0 * 25) + 1)]
    modes_seen: list[str] = []
    warmup_seen = False

    # Send in 5-frame micro-batches (shuffled within batch to verify sorting too).
    for start in range(0, len(frames), 5):
        batch = list(reversed(frames[start : start + 5]))
        session.add_frames(batch)
        if session.should_run_inference():
            msg = session.step()
            if isinstance(msg, WarmupMessage):
                warmup_seen = True
                assert msg.elapsed_sec < 15.0
            elif isinstance(msg, PredictionMessage):
                modes_seen.append(msg.inference_mode)
                assert 0.0 <= msg.concentration_score <= 1.0
                assert msg.threshold == pytest.approx(0.5175)
                assert msg.bpm is not None and 50.0 <= msg.bpm <= 100.0
                if msg.inference_mode == "visual_only":
                    assert msg.details.vital_score is None
                else:
                    assert msg.details.vital_score is not None
                    assert 0.0 <= msg.details.vital_score <= 1.0

    assert warmup_seen is True
    assert "visual_only" in modes_seen
    assert "full_fusion" in modes_seen
    assert modes_seen.index("visual_only") < modes_seen.index("full_fusion")


def test_face_missing_gt_5s_resets_ema_preserving_welford(
    dummy_bundle: ModelBundle,
) -> None:
    """Continuous >5s undetected face while camera ON resets EMA but preserves Welford."""
    session = InferenceSession(uid="uid_face_loss", bundle=dummy_bundle)
    session.set_calibration(_mean_landmarks())

    # Warm up through 18s to populate Welford & Visual EMA.
    frames_18s = [_make_frame(i * 0.04) for i in range(int(18.0 * 25) + 1)]
    session.add_frames(frames_18s)
    msg = session.step()
    assert isinstance(msg, PredictionMessage)
    assert session.predictor.vis_ema.value is not None
    welford_count_before = int(session.predictor.emb_vis_welford.count[0])
    assert welford_count_before > 0

    # Feed 6 seconds (18.04 .. 24.00s) with landmarks=None while NOT paused.
    missing_6s = [_make_frame(18.0 + i * 0.04, missing=True) for i in range(1, 151)]
    session.add_frames(missing_6s)

    assert session.predictor.vis_ema.value is None
    assert session.predictor.vit_ema.value is None
    assert session.predictor.meta_ema.value is None
    assert int(session.predictor.emb_vis_welford.count[0]) == welford_count_before


def test_pause_resume_preserves_state_and_enforces_300s_timeout(
    dummy_bundle: ModelBundle,
) -> None:
    """Pause/resume preserves ring buffer, Welford, and EMA; 300s idle triggers timeout."""
    now_wall = 100.0
    session = InferenceSession(
        uid="uid_pause",
        bundle=dummy_bundle,
        clock=lambda: now_wall,
    )
    session.set_calibration(_mean_landmarks())

    # Accumulate 48s active data and run full_fusion step.
    frames_48s = [_make_frame(i * 0.04) for i in range(int(48.0 * 25) + 1)]
    session.add_frames(frames_48s)
    pred1 = session.step()
    assert isinstance(pred1, PredictionMessage)
    assert pred1.inference_mode == "full_fusion"

    vis_ema_saved = session.predictor.vis_ema.value
    vit_ema_saved = session.predictor.vit_ema.value
    meta_ema_saved = session.predictor.meta_ema.value
    welford_cnt_saved = session.predictor.emb_vis_welford.count.copy()
    buf_len_saved = len(session.frames)

    # Pause at stream t=48s, wait 120s (<300s), verify everything stayed intact.
    pause_epoch_ms = frames_48s[-1]["client_epoch_ms"]
    session.pause(timestamp_ms=pause_epoch_ms)
    now_wall += 120.0
    assert session.is_pause_timed_out() is False
    assert session.predictor.vis_ema.value == vis_ema_saved
    assert session.predictor.vit_ema.value == vit_ema_saved
    assert session.predictor.meta_ema.value == meta_ema_saved
    np.testing.assert_array_equal(session.predictor.emb_vis_welford.count, welford_cnt_saved)
    assert len(session.frames) == buf_len_saved

    # Resume after 120s and feed 3s more active frames shifted by +120s.
    resume_epoch_ms = pause_epoch_ms + 120_000.0
    status = session.resume(timestamp_ms=resume_epoch_ms)
    assert status.status == "resumed"
    assert status.total_paused_ms == pytest.approx(120_000.0)

    post_frames = [_make_frame(48.0 + 120.0 + i * 0.04) for i in range(1, 76)]
    session.add_frames(post_frames)
    pred2 = session.step()
    assert isinstance(pred2, PredictionMessage)
    assert pred2.inference_mode == "full_fusion"
    assert pred2.time == pytest.approx(51.0, abs=0.1)

    # Verify 300s pause timeout detection.
    session.pause(timestamp_ms=post_frames[-1]["client_epoch_ms"])
    now_wall += 299.0
    assert session.is_pause_timed_out() is False
    now_wall += 1.0
    assert session.is_pause_timed_out() is True


def test_schema_aliases_accepted() -> None:
    """Verify both snake_case and camelCase payloads validate via Pydantic schemas."""
    cal = CalibrationMessage.model_validate(
        {"type": "calibration", "meanLandmarks": _mean_landmarks()}
    )
    assert "ear" in cal.mean_landmarks

    fmsg = FramesMessage.model_validate(
        {
            "type": "frames",
            "frames": [
                {
                    "clientEpochMs": 1732600000000.0,
                    "clientPerfMs": 1234.5,
                    "landmarkCentroid": {"x": 0.5, "y": 0.5, "z": 0.0},
                }
            ],
        }
    )
    assert fmsg.frames[0].client_epoch_ms == 1732600000000.0


def test_resolve_bpm_outputs_masks_display_only() -> None:
    """Display BPM must be None outside [45, 150] BPM even if SNR is high, while normal 45-150 BPM shows regardless of SNR and raw_bpm always preserves exact values."""
    from inference_system.backend.app.session import _resolve_bpm_outputs

    assert _resolve_bpm_outputs(72.4, 5.2) == (72.4, 72.4)
    assert _resolve_bpm_outputs(72.4, -1.5) == (72.4, 72.4)
    assert _resolve_bpm_outputs(25.8, 5.2) == (None, 25.8)
    assert _resolve_bpm_outputs(165.0, 5.2) == (None, 165.0)
    assert _resolve_bpm_outputs(28.3, -99.0) == (None, 28.3)
    assert _resolve_bpm_outputs(float("nan"), 5.0) == (None, None)


def test_inference_only_unpickler_redirects_dual_stream_pls_without_training_deps(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify _load_pls_joblib redirects training DualStreamPLS to DualStreamPLSAdapter in CI."""
    import sys
    import types

    import joblib
    from sklearn.cross_decomposition import PLSRegression

    from inference_system.backend.app.inference.predictor import (
        DualStreamPLSAdapter,
        _load_pls_joblib,
    )

    # Create a temporary fake training module class to serialize with the exact pickled path.
    fake_pkg = types.ModuleType("downstream_task")
    fake_pls_mod = types.ModuleType("downstream_task.pls")

    class DualStreamPLS:
        def __init__(self) -> None:
            self.n_vis = 3
            self.n_bio = 3
            self.scale = True
            self.pls_vis = PLSRegression(n_components=3)
            self.pls_bio = PLSRegression(n_components=3)
            self.vis_signs_ = np.ones(3, dtype=np.float32)
            self.bio_signs_ = np.ones(3, dtype=np.float32)

    DualStreamPLS.__module__ = "downstream_task.pls"
    DualStreamPLS.__qualname__ = "DualStreamPLS"
    rng = np.random.default_rng(0)
    obj = DualStreamPLS()
    obj.pls_vis.fit(rng.normal(size=(20, 32)), rng.normal(size=(20, 1)))
    obj.pls_bio.fit(rng.normal(size=(20, 7)), rng.normal(size=(20, 1)))

    setattr(fake_pls_mod, "DualStreamPLS", DualStreamPLS)
    monkeypatch.setitem(sys.modules, "downstream_task", fake_pkg)
    monkeypatch.setitem(sys.modules, "downstream_task.pls", fake_pls_mod)

    artifact_path = tmp_path / "pls_model.joblib"
    joblib.dump({"pls_model": obj}, artifact_path)

    blocked = ("lightgbm", "catboost", "downstream_task", "learning")

    class _BlockTrainingDeps:
        def find_spec(self, name: str, path: object, target: object = None) -> None:
            if any(name == b or name.startswith(b + ".") for b in blocked):
                raise ModuleNotFoundError(f"Blocked training dependency: {name}")
            return None

    for mod_name in list(sys.modules.keys()):
        if any(mod_name == b or mod_name.startswith(b + ".") for b in blocked):
            monkeypatch.delitem(sys.modules, mod_name, raising=False)

    monkeypatch.setattr(sys, "meta_path", [_BlockTrainingDeps(), *sys.meta_path])

    loaded = _load_pls_joblib(artifact_path)
    adapter = loaded["pls_model"]
    assert isinstance(adapter, DualStreamPLSAdapter)
    z_v, _ = adapter.pls_vis.transform(
        np.zeros((1, 32), dtype=np.float64), np.zeros((1, 1), dtype=np.float64)
    )
    assert z_v.shape == (1, 3)
    assert np.all(np.isfinite(z_v))


@pytest.mark.requires_model
def test_load_production_models_without_training_dependencies(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify real pls_model.joblib loads without importing learning/, lightgbm, or catboost (C-4)."""
    if not has_production_models():
        pytest.skip(f"Production model artifacts not found under {MODEL_DIR}")
    import sys
    from inference_system.backend.app.inference.predictor import (
        DualStreamPLSAdapter,
    )

    blocked = ("lightgbm", "catboost", "downstream_task", "learning")

    class _BlockTrainingDeps:
        def find_spec(self, name: str, path: object, target: object = None) -> None:
            if any(name == b or name.startswith(b + ".") for b in blocked):
                raise ModuleNotFoundError(f"Blocked training dependency: {name}")
            return None

    # Evict any cached training modules for this test scope
    for mod_name in list(sys.modules.keys()):
        if any(mod_name == b or mod_name.startswith(b + ".") for b in blocked):
            monkeypatch.delitem(sys.modules, mod_name, raising=False)

    blocker = _BlockTrainingDeps()
    monkeypatch.setattr(sys, "meta_path", [blocker, *sys.meta_path])

    bundle = load_production_models(MODEL_DIR)
    assert isinstance(bundle.pls_model, DualStreamPLSAdapter)
    z_v, _ = bundle.pls_model.pls_vis.transform(
        np.zeros((1, 32), dtype=np.float64), np.zeros((1, 1), dtype=np.float64)
    )
    assert z_v.shape == (1, 3)
    assert np.all(np.isfinite(z_v))


@pytest.mark.requires_model
def test_production_bundle_smoke_inference(production_bundle: ModelBundle) -> None:
    """Smoke-test real production_p7a ONNX + joblib bundle end-to-end when models are present."""
    session = InferenceSession(uid="uid_prod_smoke", bundle=production_bundle)
    session.set_calibration(_mean_landmarks())
    frames = [_make_frame(i * 0.04) for i in range(int(48.0 * 25) + 1)]
    session.add_frames(frames)
    pred = session.step()
    assert isinstance(pred, PredictionMessage)
    assert pred.inference_mode == "full_fusion"
    assert 0.0 <= pred.concentration_score <= 1.0


def test_causal_ema_ignores_nan_and_inf_without_poisoning() -> None:
    """Verify H-8: CausalEMA never becomes poisoned by NaN or +/-inf inputs."""
    ema = CausalEMA(alpha=0.5)
    assert ema.update(float("nan")) == pytest.approx(0.5)
    assert ema.value is None
    assert ema.update(0.8) == pytest.approx(0.8)
    assert ema.update(float("nan")) == pytest.approx(0.8)
    assert ema.update(float("inf")) == pytest.approx(0.8)
    assert ema.update(float("-inf")) == pytest.approx(0.8)
    assert ema.update(0.4) == pytest.approx(0.6)


def test_pause_resume_before_first_frame_does_not_drop_frames_or_double_subtract(
    dummy_bundle: ModelBundle,
) -> None:
    """Verify H-5: Pausing during calibration (before any frame arrives) does not discard subsequent frames."""
    now_wall = 1000.0
    session = InferenceSession(
        uid="test_pre_frame_pause",
        bundle=dummy_bundle,
        config=SessionConfig(),
        clock=lambda: now_wall,
    )
    session.set_calibration(_mean_landmarks())
    session.pause(timestamp_ms=1_732_600_000_000.0)
    now_wall += 45.0
    res = session.resume(timestamp_ms=1_732_600_045_000.0)
    assert res.total_paused_ms == 0.0
    assert session.pause_intervals == []

    # Send 17s of frames starting at t=0.0 -> should reach visual_only immediately without 45s drop
    frames = [_make_frame(i * 0.04) for i in range(int(17.0 * 25) + 1)]
    session.add_frames(frames)
    pred = session.step()
    assert isinstance(pred, PredictionMessage)
    assert pred.inference_mode == "visual_only"
    assert pred.time == pytest.approx(17.0, abs=0.1)


def test_pause_during_in_flight_step_skips_predictor_mutation(
    dummy_bundle: ModelBundle,
) -> None:
    """Verify H-6: If pause() occurs after snapshot_for_step(), step_from_snapshot() leaves Welford/EMA untouched."""
    session = InferenceSession(
        uid="test_inflight_pause",
        bundle=dummy_bundle,
        config=SessionConfig(),
    )
    session.set_calibration(_mean_landmarks())
    frames = [_make_frame(i * 0.04) for i in range(int(17.0 * 25) + 1)]
    session.add_frames(frames)
    snapshot = session.snapshot_for_step()

    count_before = session.predictor.emb_vis_welford.count.copy()
    ema_before = session.predictor.vis_ema.value

    session.pause(timestamp_ms=frames[-1]["client_epoch_ms"])
    result = session.step_from_snapshot(snapshot)
    assert result is None
    np.testing.assert_array_equal(session.predictor.emb_vis_welford.count, count_before)
    assert session.predictor.vis_ema.value == ema_before


def test_ring_buffer_respects_max_buffer_frames_cap(
    dummy_bundle: ModelBundle,
) -> None:
    """Verify H-9: Dense micro-timestamps inside 65s window are bounded by max_buffer_frames."""
    session = InferenceSession(
        uid="test_dense_cap",
        bundle=dummy_bundle,
        config=SessionConfig(max_buffer_frames=200),
    )
    dense_frames = [_make_frame(i * 0.0001) for i in range(500)]
    session.add_frames(dense_frames)
    assert len(session.frames) <= 200


def test_seven_second_face_gap_recovers_within_visual_window(
    dummy_bundle: ModelBundle,
) -> None:
    """Verify H-7: 7s face loss recovers as soon as trailing 15s window has >=90% valid frames (not 65s)."""
    session = InferenceSession(
        uid="test_gap_recovery",
        bundle=dummy_bundle,
        config=SessionConfig(),
    )
    session.set_calibration(_mean_landmarks())
    # 0..20s valid, 20..27s missing (7s), 27..43s valid (16s clean trailing window)
    frames = []
    for i in range(int(43.0 * 25) + 1):
        t = i * 0.04
        frames.append(_make_frame(t, missing=(20.0 <= t < 27.0)))
    session.add_frames(frames)
    pred = session.step()
    assert isinstance(pred, PredictionMessage)
    assert pred.details.valid_frame_ratio >= 0.99
