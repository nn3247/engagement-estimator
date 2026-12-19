"""Equivalence and behavior tests for ``inference_system.backend.app.preprocessor``."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
PREPROCESS_DIR = REPO_ROOT / "preprocess"

os.environ.setdefault("MPLCONFIGDIR", "/tmp/matplotlib-cache")
for _p in (str(PREPROCESS_DIR), str(REPO_ROOT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from inference_system.backend.app.preprocessor import (  # noqa: E402
    VISUAL_6_COLS,
    VISUAL_STATS_16D_NAMES,
    PreprocessConfig,
    RealtimePreprocessor,
)
from calibration.lm_calibration import calibrate_landmarks  # noqa: E402
from cleaning.lm_cleaner import clean_landmark_outliers  # noqa: E402
from collect.data_processor import extract_calibration_data, flatten_frame  # noqa: E402
from config_loader import load_config  # noqa: E402
from detrending.detrend import detrend_landmark_dataframe  # noqa: E402
from features.lm.lm_extractor import extract_lm_features_dataframe  # noqa: E402
from filtering.lowpass_filter import apply_lowpass_to_dataframe  # noqa: E402
from learning.features.explicit_stats import compute_explicit_statistics  # noqa: E402
from learning.features.hrv_features import compute_causal_hrv_features  # noqa: E402
from pipeline.pipeline import DataPipeline  # noqa: E402
from pipeline.rgb_pipeline import RGBPipeline  # noqa: E402
from resampling.lm_resampler import resample_lm_dataframe  # noqa: E402


def _make_base_mean_landmarks() -> dict:
    """Create a realistic resting MediaPipe landmark subset for calibration."""
    # Coordinates roughly in pixel/mm-like scale used by FeatureCalculator (r_eye=11.7).
    ear = {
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
    }
    head_pose = {
        "lm[4]": {"x": 30.0, "y": 46.0, "z": 32.0},
        "lm[10]": {"x": 30.0, "y": 30.0, "z": 30.0},
    }
    gaze = {
        "lm[473]": {"x": 40.0, "y": 40.0, "z": 30.0},
        "lm[468]": {"x": 20.0, "y": 40.0, "z": 30.0},
    }
    return {"ear": ear, "headPose": head_pose, "gaze": gaze}


def _clone_dict(d: dict) -> dict:
    return {
        k: ({sk: dict(sv) if isinstance(sv, dict) else sv for sk, sv in v.items()} if isinstance(v, dict) else v)
        for k, v in d.items()
    }


def _generate_synthetic_frames(
    duration_sec: float = 60.0,
    fps: float = 25.0,
    hr_hz: float = 1.2,
    drop_indices: tuple[int, ...] = (120, 450, 980),
) -> tuple[list[dict], dict]:
    """Generate a realistic synthetic 25fps WebSocket frame stream and calibration."""
    mean_lm = _make_base_mean_landmarks()
    n_frames = int(round(duration_sec * fps)) + 1
    times = np.arange(n_frames, dtype=np.float64) / fps
    drop_set = set(drop_indices)
    frames: list[dict] = []

    base_epoch = 1_700_000_000_000.0
    for idx, t in enumerate(times):
        epoch_ms = base_epoch + t * 1000.0
        perf_ms = 1000.0 + t * 1000.0

        if idx in drop_set:
            frames.append(
                {
                    "time": float(t),
                    "clientEpochMs": float(epoch_ms),
                    "clientPerfMs": float(perf_ms),
                    "label": 0,
                    "landmarks": None,
                    "rppg": None,
                    "landmarkCentroid": None,
                }
            )
            continue

        # Slow head motion + blink-like eyelid modulation + subtle gaze shift.
        blink_pulse = np.exp(-((t % 4.0) - 2.0) ** 2 / (2 * 0.08 ** 2))
        eyelid_close = 0.65 * blink_pulse
        head_dx = 0.8 * np.sin(2.0 * np.pi * 0.15 * t)
        head_dy = 0.5 * np.cos(2.0 * np.pi * 0.10 * t)
        gaze_dx = 0.6 * np.sin(2.0 * np.pi * 0.25 * t)
        gaze_dy = 0.3 * np.sin(2.0 * np.pi * 0.18 * t)

        lm = _clone_dict(mean_lm)
        for upper in ("lm[384]", "lm[385]", "lm[386]", "lm[157]", "lm[158]", "lm[159]"):
            lm["ear"][upper]["y"] += eyelid_close
        for lower in ("lm[373]", "lm[374]", "lm[380]", "lm[144]", "lm[145]", "lm[153]"):
            lm["ear"][lower]["y"] -= eyelid_close

        lm["headPose"]["lm[4]"]["x"] += head_dx
        lm["headPose"]["lm[4]"]["y"] += head_dy
        lm["headPose"]["lm[10]"]["x"] += 0.4 * head_dx
        lm["gaze"]["lm[473]"]["x"] += gaze_dx
        lm["gaze"]["lm[473]"]["y"] += gaze_dy

        # Clean ~72 BPM PPG signal (strongest in green, POS-compatible).
        phase = 2.0 * np.pi * hr_hz * t + 0.05 * np.sin(2.0 * np.pi * 0.08 * t)
        pulse = np.sin(phase) + 0.25 * np.sin(2.0 * phase + 0.4)
        rppg = {
            "bothCheeks": {
                "r": float(165.0 + 0.4 * pulse),
                "g": float(125.0 + 1.8 * pulse),
                "b": float(105.0 + 0.7 * pulse),
            },
            "leftCheek": {
                "r": float(164.0 + 0.35 * pulse),
                "g": float(124.0 + 1.5 * pulse),
                "b": float(104.0 + 0.6 * pulse),
            },
            "rightCheek": {
                "r": float(166.0 + 0.35 * pulse),
                "g": float(126.0 + 1.4 * pulse),
                "b": float(106.0 + 0.6 * pulse),
            },
        }

        frames.append(
            {
                "time": float(t),
                "clientEpochMs": float(epoch_ms),
                "clientPerfMs": float(perf_ms),
                "label": 0,
                "landmarks": lm,
                "rppg": rppg,
                "landmarkCentroid": {"x": 30.0, "y": 40.0, "z": 30.0},
            }
        )

    return frames, mean_lm


def test_equivalence_with_batch_pipeline(tmp_path: Path) -> None:
    """Verify exact numerical match against ``preprocess/`` and ``learning/features/``."""
    frames, mean_lm = _generate_synthetic_frames(duration_sec=60.0, fps=25.0)

    # ── 1. Run Real-Time In-Memory Preprocessor ──────────────────────────────
    preprocessor = RealtimePreprocessor(PreprocessConfig())
    rt_res = preprocessor.process_frames(
        frames=frames,
        mean_landmarks=mean_lm,
        return_debug_df=True,
    )

    assert rt_res.ready_visual is True
    assert rt_res.ready_vital_hrv is True
    assert rt_res.warning_code is None
    assert rt_res.visual_window is not None
    assert rt_res.visual_window.shape == (1, 750, 6)
    assert rt_res.visual_stats_16d is not None
    assert rt_res.visual_stats_16d.shape == (16,)
    assert np.isfinite(rt_res.bpm)
    assert 50.0 <= rt_res.bpm <= 100.0
    assert np.isfinite(rt_res.bpm_base_mean)
    assert np.isfinite(rt_res.hrv_mean_pp)
    assert np.isfinite(rt_res.hrv_sdnn)
    assert np.isfinite(rt_res.hrv_rmssd)

    # ── 2. Run Legacy Batch Pipeline on Identical Inputs ─────────────────────
    cfg = load_config()
    raw_rows = [flatten_frame(f) for f in frames]
    df_raw = pd.DataFrame(raw_rows)
    df_raw["username"] = "synth_user"

    base_cols = [
        c
        for c in ("time", "clientEpochMs", "clientPerfMs", "label", "username")
        if c in df_raw.columns
    ]
    lm_cols = [
        c
        for c in df_raw.columns
        if (c.startswith("lm_") or c.startswith("centroid_")) and c not in base_cols
    ]
    rgb_cols = [
        c for c in df_raw.columns if c.startswith("rppg_") and c not in base_cols
    ]
    df_lm = df_raw[base_cols + lm_cols].copy()
    df_rgb = df_raw[base_cols + rgb_cols].copy()

    calib_row = extract_calibration_data(
        {"calibration": {"meanLandmarks": mean_lm}},
        "synth_user",
    )
    assert calib_row is not None
    master_df = pd.DataFrame([calib_row]).set_index("username")

    rgb_pipe = RGBPipeline(cfg=cfg)
    data_pipe = DataPipeline(cfg=cfg)

    # Execute LandmarkPipeline Steps 3..8 batch helpers sequentially on CSV/DataFrame.
    df_lm_clean = clean_landmark_outliers(df_lm)
    df_lm_resamp = resample_lm_dataframe(df_lm_clean, target_fps=50.0)
    df_lm_filt = apply_lowpass_to_dataframe(df_lm_resamp, fs=50.0, default_cutoff=3.0)
    df_lm_detrend = detrend_landmark_dataframe(df_lm_filt, fs=50.0)
    df_lm_feat = extract_lm_features_dataframe(df_lm_detrend)
    df_lm_calib = calibrate_landmarks(df_lm_feat, master_df.loc["synth_user"], cfg)

    df_rgb_hr = rgb_pipe.process_dataframe(df_rgb=df_rgb, df_lm_clean=df_lm_clean)
    df_batch = data_pipe.merge_dataframes(df_lm_calib, df_rgb_hr)

    # Verify full 50Hz merged series parity across visual & vital columns.
    assert rt_res.debug_df is not None
    assert len(rt_res.debug_df) == len(df_batch)
    for col in list(VISUAL_6_COLS) + ["bpm", "bpm_diff", "bpm_base_10s", "bvp_selected"]:
        np.testing.assert_allclose(
            rt_res.debug_df[col].to_numpy(dtype=np.float64),
            df_batch[col].to_numpy(dtype=np.float64),
            rtol=1e-6,
            atol=1e-6,
            equal_nan=True,
            err_msg=f"Mismatch in continuous column '{col}'",
        )

    # Verify tail 15s (750-step) visual tensor parity.
    sub_batch = df_batch.iloc[-750:]
    batch_win = (
        pd.DataFrame(sub_batch[list(VISUAL_6_COLS)].to_numpy(dtype=np.float64))
        .interpolate(method="linear")
        .bfill()
        .ffill()
        .fillna(0.0)
        .to_numpy(dtype=np.float32)[np.newaxis, :, :]
    )
    np.testing.assert_allclose(rt_res.visual_window, batch_win, rtol=1e-6, atol=1e-6)

    # Verify 16d explicit visual statistics + bpm_base_mean parity against explicit_stats.py.
    batch_bpm_base_mean = float(np.nanmean(sub_batch["bpm_base_10s"]))
    meta_tail = pd.DataFrame(
        [
            {
                "username": "synth_user",
                "start_time": float(sub_batch["time"].iloc[0]),
                "end_time": float(sub_batch["time"].iloc[-1]),
                "bpm_base_10s": batch_bpm_base_mean,
            }
        ]
    )
    stats_mat, stat_names = compute_explicit_statistics(
        X=batch_win,
        meta_df=meta_tail,
        feature_cols=list(VISUAL_6_COLS),
        mode="standard_20d",
        baseline_mode="raw",
    )
    name_to_col = {name: i for i, name in enumerate(stat_names)}
    expected_16d = np.array(
        [stats_mat[0, name_to_col[n]] for n in VISUAL_STATS_16D_NAMES],
        dtype=np.float32,
    )
    np.testing.assert_allclose(
        rt_res.visual_stats_16d, expected_16d, rtol=1e-5, atol=1e-5
    )
    assert rt_res.bpm_base_mean == pytest.approx(batch_bpm_base_mean, rel=1e-6, abs=1e-6)

    # Verify 45s causal HRV 3 metrics against learning/features/hrv_features.py.
    df_batch.to_csv(tmp_path / "synth_user.csv", index=False)
    hrv_mat, hrv_names = compute_causal_hrv_features(
        meta_df=meta_tail,
        preprocess_features_dir=tmp_path,
        window_sec=45.0,
        fs=50.0,
        min_peaks=10,
    )
    hrv_idx = {n: i for i, n in enumerate(hrv_names)}
    assert rt_res.hrv_mean_pp == pytest.approx(
        float(hrv_mat[0, hrv_idx["hrv_mean_pp"]]), rel=1e-5, abs=1e-5
    )
    assert rt_res.hrv_sdnn == pytest.approx(
        float(hrv_mat[0, hrv_idx["hrv_sdnn"]]), rel=1e-5, abs=1e-5
    )
    assert rt_res.hrv_rmssd == pytest.approx(
        float(hrv_mat[0, hrv_idx["hrv_rmssd"]]), rel=1e-5, abs=1e-5
    )


def test_progressive_warmup_stages() -> None:
    """Verify <15s unready, 15..45s visual_only, and >=45s full_fusion readiness."""
    frames, mean_lm = _generate_synthetic_frames(duration_sec=50.0, fps=25.0, drop_indices=())
    preprocessor = RealtimePreprocessor(PreprocessConfig())

    # 1. < 15s (10s)
    res_10s = preprocessor.process_frames(frames[:251], mean_landmarks=mean_lm)
    assert res_10s.ready_visual is False
    assert res_10s.ready_vital_hrv is False
    assert res_10s.visual_window is None
    assert res_10s.warning_code is None

    # 2. 15s .. 45s (25s -> visual_only)
    res_25s = preprocessor.process_frames(frames[:626], mean_landmarks=mean_lm)
    assert res_25s.ready_visual is True
    assert res_25s.ready_vital_hrv is False
    assert res_25s.visual_window is not None
    assert res_25s.visual_window.shape == (1, 750, 6)
    assert res_25s.visual_stats_16d is not None
    assert np.isnan(res_25s.hrv_mean_pp)
    assert np.isnan(res_25s.hrv_sdnn)
    assert np.isnan(res_25s.hrv_rmssd)

    # 3. >= 45s (50s -> full_fusion)
    res_50s = preprocessor.process_frames(frames, mean_landmarks=mean_lm)
    assert res_50s.ready_visual is True
    assert res_50s.ready_vital_hrv is True
    assert np.isfinite(res_50s.hrv_mean_pp)
    assert np.isfinite(res_50s.hrv_sdnn)
    assert np.isfinite(res_50s.hrv_rmssd)


def test_pause_resume_active_timeline_equivalence() -> None:
    """Verify paused gap exclusion reconstructs the continuous active timeline identically."""
    frames, mean_lm = _generate_synthetic_frames(duration_sec=50.0, fps=25.0, drop_indices=())
    preprocessor = RealtimePreprocessor(PreprocessConfig())
    baseline = preprocessor.process_frames(frames, mean_landmarks=mean_lm)

    pause_start = 20.0
    pause_duration = 120.0
    resume_end = pause_start + pause_duration

    paused_stream: list[dict] = []
    for f in frames:
        fc = _clone_dict(f)
        if fc["time"] < pause_start:
            paused_stream.append(fc)
        else:
            fc["time"] = float(fc["time"] + pause_duration)
            fc["clientEpochMs"] = float(fc["clientEpochMs"] + pause_duration * 1000.0)
            fc["clientPerfMs"] = float(fc["clientPerfMs"] + pause_duration * 1000.0)
            paused_stream.append(fc)

    # Insert null-detection frames during pause interval to confirm they get stripped cleanly.
    pause_dummy = {
        "time": pause_start + 10.0,
        "clientEpochMs": float(frames[0]["clientEpochMs"] + (pause_start + 10.0) * 1000.0),
        "clientPerfMs": float(frames[0]["clientPerfMs"] + (pause_start + 10.0) * 1000.0),
        "landmarks": None,
        "rppg": None,
    }
    insert_at = next(i for i, f in enumerate(paused_stream) if f["time"] >= resume_end)
    paused_stream = paused_stream[:insert_at] + [pause_dummy] + paused_stream[insert_at:]

    resumed = preprocessor.process_frames(
        paused_stream,
        mean_landmarks=mean_lm,
        pause_intervals=[(pause_start, resume_end)],
    )

    assert resumed.ready_visual is True
    assert resumed.ready_vital_hrv is True
    assert resumed.warning_code is None
    assert resumed.active_duration_sec == pytest.approx(baseline.active_duration_sec, abs=1e-6)
    np.testing.assert_allclose(resumed.visual_window, baseline.visual_window, rtol=1e-6, atol=1e-6)
    np.testing.assert_allclose(resumed.visual_stats_16d, baseline.visual_stats_16d, rtol=1e-5, atol=1e-5)
    assert resumed.bpm_base_mean == pytest.approx(baseline.bpm_base_mean, rel=1e-6, abs=1e-6)
    assert resumed.hrv_rmssd == pytest.approx(baseline.hrv_rmssd, rel=1e-5, abs=1e-5)


def test_low_face_detection_rate_warning() -> None:
    """Verify HIGH missingness triggers LOW_FACE_DETECTION_RATE and suppresses inference."""
    n_frames = 501  # 20s @ 25fps
    drop_indices = tuple(range(50, 180))  # 130 / 501 ~= 26% dropped (> 10% limit)
    frames, mean_lm = _generate_synthetic_frames(
        duration_sec=20.0, fps=25.0, drop_indices=drop_indices
    )
    assert len(frames) == n_frames

    preprocessor = RealtimePreprocessor(PreprocessConfig())
    res = preprocessor.process_frames(frames, mean_landmarks=mean_lm)

    assert res.ready_visual is False
    assert res.warning_code == "LOW_FACE_DETECTION_RATE"
    assert res.visual_window is None


def test_snake_case_websocket_schema_compatibility() -> None:
    """Verify snake_case keys specified in ``requirement.md`` produce identical output."""
    frames, mean_lm = _generate_synthetic_frames(duration_sec=20.0, fps=25.0, drop_indices=(100,))
    snake_frames = []
    for f in frames:
        landmarks = f.get("landmarks")
        snake_lm = None
        if isinstance(landmarks, dict):
            snake_lm = {
                "ear": landmarks["ear"],
                "head_pose": landmarks["headPose"],
                "gaze": landmarks["gaze"],
            }
        snake_frames.append(
            {
                "client_epoch_ms": f["clientEpochMs"],
                "client_perf_ms": f["clientPerfMs"],
                "landmarks": snake_lm,
                "rppg": f["rppg"],
                "landmark_centroid": f["landmarkCentroid"],
            }
        )

    snake_mean_lm = {
        "ear": mean_lm["ear"],
        "head_pose": mean_lm["headPose"],
        "gaze": mean_lm["gaze"],
    }

    preprocessor = RealtimePreprocessor(PreprocessConfig())
    res_camel = preprocessor.process_frames(frames, mean_landmarks=mean_lm)
    res_snake = preprocessor.process_frames(snake_frames, mean_landmarks=snake_mean_lm)

    assert res_camel.ready_visual is True
    assert res_snake.ready_visual is True
    np.testing.assert_allclose(res_snake.visual_window, res_camel.visual_window, rtol=1e-6, atol=1e-6)
    np.testing.assert_allclose(res_snake.visual_stats_16d, res_camel.visual_stats_16d, rtol=1e-6, atol=1e-6)
    assert res_snake.bpm_base_mean == pytest.approx(res_camel.bpm_base_mean, rel=1e-6, abs=1e-6)


def test_large_time_gap_in_tail_slice_does_not_crash_pchip() -> None:
    """Verify >22s gap leaving only 1 frame in the tail slice skips safely without Pchip ValueError."""
    frames, mean_lm = _generate_synthetic_frames(duration_sec=10.0, fps=25.0, drop_indices=())
    # Append a single isolated frame 30s later so active_duration (~40s) > 22s,
    # while the tail 22s slice contains only 1 timestamp.
    last = _clone_dict(frames[-1])
    last["time"] = float(last["time"] + 30.0)
    last["clientEpochMs"] = float(last["clientEpochMs"] + 30_000.0)
    last["clientPerfMs"] = float(last["clientPerfMs"] + 30_000.0)
    frames.append(last)

    preprocessor = RealtimePreprocessor(PreprocessConfig())
    res = preprocessor.process_frames(frames, mean_landmarks=mean_lm)
    assert res.ready_visual is False
    assert res.warning_code == "LOW_FACE_DETECTION_RATE"


def test_resamplers_handle_single_element_safely() -> None:
    """Verify lm/rgb resamplers return empty DataFrame instead of raising ValueError on <2 timestamps."""
    from resampling.rgb_resampler import resample_rgb_dataframe

    df_one = pd.DataFrame([{"time": 10.0, "lm_4_x": 0.5, "rppg_bothCheeks_g": 120.0}])
    assert resample_lm_dataframe(df_one, target_fps=50.0).empty
    assert resample_rgb_dataframe(df_one, target_fps=50.0).empty

    df_dup = pd.DataFrame(
        [
            {"time": 10.0, "lm_4_x": 0.5, "rppg_bothCheeks_g": 120.0},
            {"time": 10.0, "lm_4_x": 0.6, "rppg_bothCheeks_g": 121.0},
        ]
    )
    assert resample_lm_dataframe(df_dup, target_fps=50.0).empty
    assert resample_rgb_dataframe(df_dup, target_fps=50.0).empty


def test_production_fast_path_matches_debug_path_and_guards_centroid_only() -> None:
    """Verify M-4 production path (return_debug_df=False) matches debug path, and M-8 centroid-only guard."""
    frames, mean_lm = _generate_synthetic_frames(duration_sec=50.0, fps=25.0)
    preprocessor = RealtimePreprocessor(PreprocessConfig())
    res_prod = preprocessor.process_frames(
        frames=frames, mean_landmarks=mean_lm, return_debug_df=False
    )
    res_debug = preprocessor.process_frames(
        frames=frames, mean_landmarks=mean_lm, return_debug_df=True
    )
    assert res_prod.ready_visual is True
    assert res_prod.ready_vital_hrv is True
    assert res_prod.visual_window is not None and res_debug.visual_window is not None
    np.testing.assert_allclose(
        res_prod.visual_window, res_debug.visual_window, rtol=1e-4, atol=1e-4
    )
    assert res_prod.visual_stats_16d is not None and res_debug.visual_stats_16d is not None
    np.testing.assert_allclose(
        res_prod.visual_stats_16d, res_debug.visual_stats_16d, rtol=1e-4, atol=1e-4
    )

    # M-8: Frames containing only landmark_centroid (no lm_* keys) must return warning, not KeyError
    centroid_only = [
        {
            "time": i * 0.04,
            "clientEpochMs": 1_732_600_000_000.0 + i * 40.0,
            "landmarkCentroid": {"x": 30.0, "y": 40.0, "z": 30.0},
            "landmarks": None,
            "rppg": None,
        }
        for i in range(400)
    ]
    res_centroid = preprocessor.process_frames(centroid_only, mean_landmarks=mean_lm)
    assert res_centroid.ready_visual is False
    assert res_centroid.warning_code == "LOW_FACE_DETECTION_RATE"
