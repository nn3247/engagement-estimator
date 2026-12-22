"""Real-time in-memory preprocessing for fatigue inference.

Extracts and orchestrates the exact signal processing steps of ``preprocess/`` and
``learning/features/`` without any disk I/O so online inference matches batch
training with zero Training-Serving Skew.
"""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence

import numpy as np
import pandas as pd


def _ensure_preprocess_path() -> None:
    """Ensure workspace root and ``preprocess/`` are importable ahead of ``learning/``."""
    repo_root = Path(__file__).resolve().parents[4]
    preprocess_dir = repo_root / "preprocess"

    # Prevent matplotlib warnings when running in read-only home environments.
    os.environ.setdefault("MPLCONFIGDIR", "/tmp/matplotlib-cache")

    # Ensure preprocess/ precedes learning/ so preprocess/config_loader.py always resolves
    # cleanly in both main and spawned/forkserver worker processes.
    for p in (str(repo_root), str(preprocess_dir)):
        if p in sys.path:
            sys.path.remove(p)
        sys.path.insert(0, p)


_ensure_preprocess_path()

from calibration.feature_calculator import FeatureCalculator  # noqa: E402
from calibration.lm_calibration import calibrate_landmarks  # noqa: E402
from calibration.rppg_calibration import calibrate_rppg_dataframe  # noqa: E402
from cleaning.lm_cleaner import clean_landmark_outliers  # noqa: E402
from cleaning.rgb_cleaner import clean_rppg_outliers  # noqa: E402
from collect.data_processor import flatten_frame  # noqa: E402
from detrending.detrend import detrend_landmark_dataframe  # noqa: E402
from features.lm.lm_extractor import extract_lm_features_dataframe  # noqa: E402
from features.rppg.hr_extraction import process_hr_extraction  # noqa: E402
from features.rppg.hrv_extraction import (  # noqa: E402
    compute_hrv_4metrics,
    correct_ibi_outliers,
    refine_peaks_parabolic,
)
from features.rppg.pos_algorithm import extract_pos_bvp_dataframe  # noqa: E402
from filtering.bandpass_filter import process_filtering_dataframe  # noqa: E402
from filtering.lowpass_filter import apply_lowpass_to_dataframe  # noqa: E402
from resampling.lm_resampler import resample_lm_dataframe  # noqa: E402
from resampling.rgb_resampler import resample_rgb_dataframe  # noqa: E402


VISUAL_6_COLS: tuple[str, ...] = (
    "ear_ratio",
    "head_pitch_diff",
    "head_yaw_diff",
    "head_roll_diff",
    "gaze_v_deg_diff",
    "gaze_h_deg_diff",
)

HEAD_POSE_DIFF_COLS: tuple[str, ...] = (
    "head_pitch_diff",
    "head_yaw_diff",
    "head_roll_diff",
)

GAZE_DIFF_COLS: tuple[str, ...] = (
    "gaze_v_deg_diff",
    "gaze_h_deg_diff",
)

VISUAL_STATS_16D_NAMES: tuple[str, ...] = (
    tuple(f"{col}_mean" for col in VISUAL_6_COLS)
    + tuple(f"{col}_std" for col in VISUAL_6_COLS)
    + (
        "head_movement_var",
        "gaze_movement_var",
        "head_pitch_diff_var",
        "head_yaw_diff_var",
    )
)

HRV_3_NAMES: tuple[str, ...] = (
    "hrv_mean_pp",
    "hrv_sdnn",
    "hrv_rmssd",
)

DEFAULT_ROI_REGIONS: dict[str, str] = {
    "both": "rppg_bothCheeks",
    "left": "rppg_leftCheek",
    "right": "rppg_rightCheek",
}

DEFAULT_ROI_BVP_COLS: dict[str, str] = {
    "both": "bvp_clean_both",
    "left": "bvp_clean_left",
    "right": "bvp_clean_right",
}


def _default_calib_cfg() -> dict[str, Any]:
    """Return in-memory calibration config matching ``preprocess/config.yaml``."""
    return {
        "landmarks": {
            "calibration": {
                "ratio_targets": {"ear_avg": "ear_calib"},
                "diff_targets": {
                    "head_pitch": "head_pitch_calib",
                    "head_yaw": "head_yaw_calib",
                    "head_roll": "head_roll_calib",
                    "gaze_v_deg": "gaze_pitch_calib",
                    "gaze_h_deg": "gaze_yaw_calib",
                },
            }
        }
    }


@dataclass(frozen=True)
class PreprocessConfig:
    """Configuration aligned with ``preprocess/config.yaml`` and ``production_p7a``."""

    target_fs: float = 50.0
    visual_window_sec: float = 15.0
    hrv_window_sec: float = 45.0
    hrv_min_peaks: int = 10
    max_nan_ratio: float = 0.1
    lm_clean_fps: int = 30
    rgb_clean_fps: int = 50
    lowpass_cutoff_hz: float = 3.0
    r_eye: float = 11.7
    calib_r_eye: float = 11.7
    pos_window_sec: float = 1.6
    bvp_lowcut_hz: float = 0.75
    bvp_highcut_hz: float = 2.5
    bvp_filter_order: int = 2
    bpm_ma_window_sec: float = 5.0
    bpm_ma_enabled: bool = True
    bpm_ma_center: bool = False
    rppg_calib_enabled: bool = True
    rppg_calib_window_sec: float = 10.0
    rppg_calib_method: str = "mean"
    rppg_calib_center: bool = False
    rppg_calib_target_cols: tuple[str, ...] = ("bpm", "bvp_selected")
    calib_cfg: dict[str, Any] = field(default_factory=_default_calib_cfg)


@dataclass
class PreprocessResult:
    """Output bundle from one real-time preprocessing invocation."""

    ready_visual: bool
    ready_vital_hrv: bool
    active_duration_sec: float
    valid_frame_ratio: float
    nan_ratio_visual_window: float
    warning_code: Optional[str] = None
    visual_window: Optional[np.ndarray] = None
    visual_stats_16d: Optional[np.ndarray] = None
    bpm: float = float("nan")
    bpm_diff: float = float("nan")
    bpm_base_10s: float = float("nan")
    bpm_base_mean: float = float("nan")
    selected_roi: Optional[str] = None
    snr_db: float = float("nan")
    hrv_mean_pp: float = float("nan")
    hrv_sdnn: float = float("nan")
    hrv_rmssd: float = float("nan")
    latest_visual_features: dict[str, float] = field(default_factory=dict)
    active_end_time_sec: float = float("nan")
    debug_df: Optional[pd.DataFrame] = None


def _normalize_mean_landmarks(mean_landmarks: Mapping[str, Any]) -> dict[str, Any]:
    """Normalize snake_case / camelCase keys inside ``mean_landmarks``."""
    head_pose = mean_landmarks.get("headPose")
    if head_pose is None:
        head_pose = mean_landmarks.get("head_pose", {})
    return {
        "ear": mean_landmarks.get("ear", {}),
        "headPose": head_pose or {},
        "gaze": mean_landmarks.get("gaze", {}),
    }


def _normalize_frame_keys(frame: Mapping[str, Any]) -> dict[str, Any]:
    """Normalize WebSocket frame keys to the camelCase format expected by ``flatten_frame``."""
    normalized: dict[str, Any] = {
        "time": frame.get("time"),
        "clientEpochMs": frame.get("clientEpochMs", frame.get("client_epoch_ms")),
        "clientPerfMs": frame.get("clientPerfMs", frame.get("client_perf_ms")),
        "label": frame.get("label"),
        "rppg": frame.get("rppg"),
        "landmarkCentroid": frame.get(
            "landmarkCentroid", frame.get("landmark_centroid")
        ),
        "blendshapes": frame.get("blendshapes"),
    }

    landmarks = frame.get("landmarks")
    if isinstance(landmarks, Mapping):
        lm_norm = dict(landmarks)
        if "headPose" not in lm_norm and "head_pose" in lm_norm:
            lm_norm["headPose"] = lm_norm.pop("head_pose")
        normalized["landmarks"] = lm_norm
    else:
        normalized["landmarks"] = landmarks
    return normalized


def flatten_ws_frame(frame: Mapping[str, Any]) -> dict[str, Any]:
    """Flatten a single WebSocket JSON frame into ``lm_*`` and ``rppg_*`` columns."""
    return flatten_frame(_normalize_frame_keys(frame))


def compute_calibration_baseline(
    mean_landmarks: Mapping[str, Any],
    r_eye: float = 11.7,
) -> dict[str, float]:
    """Compute personal calibration baseline constants from ``mean_landmarks``.

    Matches ``preprocess/collect/data_processor.py:extract_calibration_data`` using
    ``FeatureCalculator`` completely in memory.
    """
    if not isinstance(mean_landmarks, Mapping):
        return {}

    norm = _normalize_mean_landmarks(mean_landmarks)
    calc = FeatureCalculator(r_eye=r_eye)
    calib_row: dict[str, float] = {}

    ear_dict = norm.get("ear") or {}
    head_dict = norm.get("headPose") or {}
    gaze_dict = norm.get("gaze") or {}

    if ear_dict:
        l_ear, r_ear, avg_ear = calc.calculate_instant_ear(ear_dict)
        calib_row["ear_calib"] = float(avg_ear)
        calib_row["ear_left_calib"] = float(l_ear)
        calib_row["ear_right_calib"] = float(r_ear)

    if head_dict:
        yaw, roll, pitch = calc.calculate_head_pose(head_dict)
        calib_row["head_yaw_calib"] = float(yaw)
        calib_row["head_roll_calib"] = float(roll)
        calib_row["head_pitch_calib"] = float(pitch)

    if gaze_dict:
        merged = {**ear_dict, **gaze_dict}
        gaze_h, gaze_v = calc.calculate_eye_rotation(merged)
        calib_row["gaze_h_deg_calib"] = float(gaze_h)
        calib_row["gaze_v_deg_calib"] = float(gaze_v)
        calib_row["gaze_yaw_calib"] = float(gaze_h)
        calib_row["gaze_pitch_calib"] = float(gaze_v)

    return calib_row


def _merge_pause_intervals(
    pause_intervals: Optional[Sequence[tuple[float, float]]],
) -> list[tuple[float, float]]:
    """Sort and merge overlapping ``(pause_start, resume_end)`` intervals."""
    if not pause_intervals:
        return []

    valid = sorted(
        (float(s), float(e))
        for s, e in pause_intervals
        if np.isfinite(s) and np.isfinite(e) and float(e) > float(s)
    )
    if not valid:
        return []

    merged: list[tuple[float, float]] = [valid[0]]
    for start, end in valid[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end:
            merged[-1] = (prev_start, max(prev_end, end))
        else:
            merged.append((start, end))
    return merged


def build_active_timeline(
    raw_times: np.ndarray,
    pause_intervals: Optional[Sequence[tuple[float, float]]] = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Exclude paused intervals and return ``(keep_mask, active_times)``.

    Any timestamp falling within a ``[pause_start, resume_end)`` interval is marked
    excluded. For kept frames, cumulative completed pause durations are subtracted
    so the active elapsed timeline remains continuous across pauses and resumes.
    """
    times = np.asarray(raw_times, dtype=np.float64)
    n = len(times)
    if n == 0:
        return np.zeros(0, dtype=bool), np.zeros(0, dtype=np.float64)

    merged_pauses = _merge_pause_intervals(pause_intervals)
    keep_mask = np.isfinite(times)
    paused_offset = np.zeros(n, dtype=np.float64)

    for p_start, p_end in merged_pauses:
        in_pause = (times >= p_start) & (times < p_end)
        keep_mask &= ~in_pause
        paused_offset += np.where(times >= p_end, p_end - p_start, 0.0)

    active_times = times[keep_mask] - paused_offset[keep_mask]

    # Enforce strictly increasing timestamps after filtering duplicates if any.
    if len(active_times) > 1:
        kept_indices = np.flatnonzero(keep_mask)
        monotonic = np.concatenate(([True], np.diff(active_times) > 1e-9))
        if not np.all(monotonic):
            final_mask = np.zeros(n, dtype=bool)
            final_mask[kept_indices[monotonic]] = True
            return final_mask, active_times[monotonic]

    return keep_mask, active_times


def _extract_raw_timestamps(df: pd.DataFrame) -> np.ndarray:
    """Resolve raw timestamps in seconds from ``time``, ``clientPerfMs``, or ``clientEpochMs``."""
    if "time" in df.columns:
        t = pd.to_numeric(df["time"], errors="coerce").to_numpy(dtype=np.float64)
        if np.isfinite(t).any():
            return t

    for col in ("clientPerfMs", "clientEpochMs"):
        if col in df.columns:
            ms = pd.to_numeric(df[col], errors="coerce").to_numpy(dtype=np.float64)
            finite_vals = ms[np.isfinite(ms)]
            if len(finite_vals) > 0:
                return (ms - finite_vals[0]) / 1000.0

    raise ValueError("Frames must contain a finite 'time', 'clientPerfMs', or 'clientEpochMs'.")


def _merge_lm_rgb_in_memory(df_lm: pd.DataFrame, df_rgb: pd.DataFrame) -> pd.DataFrame:
    """Merge 50Hz LM and RGB DataFrames identically to ``DataPipeline.merge_dataframes``."""
    target_cols = {
        "bvp_selected",
        "selected_roi",
        "snr_db",
        "bpm",
        "bpm_raw",
        "ppg_peaks",
        "bvp_clean",
        "bvp_clean_both",
        "bpm_diff",
        "bvp_selected_diff",
        "bpm_base_10s",
        "bvp_selected_base_10s",
    }
    rppg_feature_cols = [c for c in df_rgb.columns if c in target_cols]
    df_out = df_lm.copy()

    if "time" in df_out.columns and "time" in df_rgb.columns:
        if len(df_out) == len(df_rgb) and np.allclose(
            df_out["time"].to_numpy(dtype=np.float64),
            df_rgb["time"].to_numpy(dtype=np.float64),
            atol=1e-3,
        ):
            for col in rppg_feature_cols:
                df_out[col] = df_rgb[col].to_numpy()
        else:
            df_out = pd.merge_asof(
                df_out.sort_values("time"),
                df_rgb[["time"] + rppg_feature_cols].sort_values("time"),
                on="time",
                direction="nearest",
                tolerance=0.05,
            )
    else:
        min_len = min(len(df_out), len(df_rgb))
        df_out = df_out.iloc[:min_len].copy()
        for col in rppg_feature_cols:
            df_out[col] = df_rgb[col].iloc[:min_len].to_numpy()

    return df_out


def _compute_visual_stats_16d(visual_window_2d: np.ndarray) -> np.ndarray:
    """Compute the 16 explicit visual statistics matching ``learning/features/explicit_stats.py``.

    Args:
        visual_window_2d: Array of shape ``(T, 6)`` ordered according to ``VISUAL_6_COLS``.
    """
    col_to_idx = {col: idx for idx, col in enumerate(VISUAL_6_COLS)}
    vals: list[float] = []

    # 1. Means (6d)
    for col in VISUAL_6_COLS:
        vals.append(float(np.nanmean(visual_window_2d[:, col_to_idx[col]])))

    # 2. Stds (6d)
    for col in VISUAL_6_COLS:
        vals.append(float(np.nanstd(visual_window_2d[:, col_to_idx[col]])))

    # 3. Movement variances (4d)
    head_var = sum(
        float(np.nanvar(visual_window_2d[:, col_to_idx[col]]))
        for col in HEAD_POSE_DIFF_COLS
    )
    gaze_var = sum(
        float(np.nanvar(visual_window_2d[:, col_to_idx[col]]))
        for col in GAZE_DIFF_COLS
    )
    vals.extend(
        [
            float(head_var),
            float(gaze_var),
            float(np.nanvar(visual_window_2d[:, col_to_idx["head_pitch_diff"]])),
            float(np.nanvar(visual_window_2d[:, col_to_idx["head_yaw_diff"]])),
        ]
    )

    arr = np.asarray(vals, dtype=np.float32)
    return np.nan_to_num(arr, nan=0.0)


def _compute_tail_hrv_metrics(
    df_hr: pd.DataFrame,
    hrv_window_sec: float,
    fs: float,
    min_peaks: int,
) -> tuple[bool, dict[str, float]]:
    """Compute 45s causal HRV 3 metrics matching ``learning/features/hrv_features.py``."""
    nan_metrics = {
        "hrv_mean_pp": float("nan"),
        "hrv_sdnn": float("nan"),
        "hrv_rmssd": float("nan"),
    }
    required = {"time", "bvp_selected", "ppg_peaks"}
    if df_hr.empty or not required.issubset(df_hr.columns):
        return False, nan_metrics

    time_arr = df_hr["time"].to_numpy(dtype=np.float64)
    bvp_arr = df_hr["bvp_selected"].to_numpy(dtype=np.float64)
    peaks_raw = np.where(df_hr["ppg_peaks"].to_numpy() > 0)[0]

    if len(time_arr) < 4 or len(peaks_raw) < 4:
        return False, nan_metrics

    active_duration = float(time_arr[-1] - time_arr[0])
    if active_duration < hrv_window_sec:
        return False, nan_metrics

    dt = float(np.median(np.diff(time_arr))) if len(time_arr) > 1 else (1.0 / fs)
    fs_sub = (1.0 / dt) if dt > 0 else float(fs)

    peaks_ref_samples, _ = refine_peaks_parabolic(peaks_raw, bvp_arr, fs=fs_sub)
    peaks_clean_samples = correct_ibi_outliers(
        peaks_ref_samples, fs=fs_sub, method="Kubios"
    )
    if len(peaks_clean_samples) < 4:
        return False, nan_metrics

    t0 = float(time_arr[0])
    peaks_clean_sec = np.sort(t0 + peaks_clean_samples.astype(np.float64) / fs_sub)
    w_end = float(time_arr[-1])
    w_start = max(t0, w_end - float(hrv_window_sec))

    lo = int(np.searchsorted(peaks_clean_sec, w_start, side="left"))
    hi = int(np.searchsorted(peaks_clean_sec, w_end, side="right"))
    w_peaks = peaks_clean_sec[lo:hi]
    if len(w_peaks) < min_peaks:
        return False, nan_metrics

    # H-4: オンライン推論では時間領域 3 指標 (mean_pp, sdnn, rmssd) のみを使用するため、
    # 未使用の非線形解析 (nk.hrv_nonlinear / DFA_alpha2) を省き nk.hrv_time と同一式で直接算出する。
    peaks_samples = (w_peaks - w_start) * fs_sub
    sr = max(1, int(round(fs_sub)))
    ibi_ms = np.diff(peaks_samples) / float(sr) * 1000.0
    if len(ibi_ms) < 2:
        return False, nan_metrics

    mean_pp = round(float(np.mean(ibi_ms)), 2)
    sdnn = round(float(np.std(ibi_ms, ddof=1)), 2)
    rmssd = round(float(np.sqrt(np.mean(np.diff(ibi_ms) ** 2))), 2)
    out = {
        "hrv_mean_pp": mean_pp,
        "hrv_sdnn": sdnn,
        "hrv_rmssd": rmssd,
    }
    is_valid = all(np.isfinite(v) for v in out.values())
    return is_valid, out


def _last_finite_value(df: pd.DataFrame, col: str) -> float:
    """Return the last finite float in ``df[col]``, or NaN if unavailable."""
    if col not in df.columns or df.empty:
        return float("nan")
    vals = pd.to_numeric(df[col], errors="coerce").to_numpy(dtype=np.float64)
    finite = vals[np.isfinite(vals)]
    return float(finite[-1]) if len(finite) > 0 else float("nan")


class RealtimePreprocessor:
    """Stateless in-memory preprocessor executing ``preprocess/`` on ring-buffer frames."""

    def __init__(self, config: Optional[PreprocessConfig] = None) -> None:
        self.config = config or PreprocessConfig()

    def process_frames(
        self,
        frames: Sequence[Mapping[str, Any]],
        mean_landmarks: Optional[Mapping[str, Any]] = None,
        calib_dict: Optional[Mapping[str, float]] = None,
        pause_intervals: Optional[Sequence[tuple[float, float]]] = None,
        return_debug_df: bool = False,
        pre_flattened: bool = False,
        columnar_data: Optional[Mapping[str, Sequence[Any]]] = None,
    ) -> PreprocessResult:
        """Transform raw frames into aligned 15s visual and 45s causal vital features."""
        if columnar_data is not None:
            if not columnar_data:
                return PreprocessResult(
                    ready_visual=False,
                    ready_vital_hrv=False,
                    active_duration_sec=0.0,
                    valid_frame_ratio=0.0,
                    nan_ratio_visual_window=1.0,
                )
            raw_df = pd.DataFrame(columnar_data)
        else:
            if not frames:
                return PreprocessResult(
                    ready_visual=False,
                    ready_vital_hrv=False,
                    active_duration_sec=0.0,
                    valid_frame_ratio=0.0,
                    nan_ratio_visual_window=1.0,
                )

            if pre_flattened:
                flat_rows = frames
            else:
                flat_rows = [
                    f["_flat"] if isinstance(f, Mapping) and "_flat" in f else flatten_ws_frame(f)
                    for f in frames
                ]
            raw_df = pd.DataFrame(flat_rows)
        if raw_df.empty:
            return PreprocessResult(
                ready_visual=False,
                ready_vital_hrv=False,
                active_duration_sec=0.0,
                valid_frame_ratio=0.0,
                nan_ratio_visual_window=1.0,
            )

        raw_times = _extract_raw_timestamps(raw_df)
        keep_mask, active_times = build_active_timeline(raw_times, pause_intervals)
        if not np.any(keep_mask):
            return PreprocessResult(
                ready_visual=False,
                ready_vital_hrv=False,
                active_duration_sec=0.0,
                valid_frame_ratio=0.0,
                nan_ratio_visual_window=1.0,
            )

        df_active = raw_df.loc[keep_mask].copy().reset_index(drop=True)
        df_active["time"] = active_times
        active_duration = float(active_times[-1] - active_times[0]) if len(active_times) > 1 else 0.0
        active_end_time = float(active_times[-1])

        base_cols = [
            c
            for c in ("time", "clientEpochMs", "clientPerfMs", "label", "username")
            if c in df_active.columns
        ]
        lm_cols = [
            c
            for c in df_active.columns
            if (c.startswith("lm_") or c.startswith("centroid_")) and c not in base_cols
        ]
        rgb_cols = [
            c
            for c in df_active.columns
            if c.startswith("rppg_") and c not in base_cols
        ]

        actual_lm_cols = [c for c in lm_cols if c.startswith("lm_")]
        required_lm_cols = (
            "lm_gaze_473_x",
            "lm_gaze_468_x",
            "lm_headPose_4_x",
            "lm_headPose_10_x",
        )
        if not actual_lm_cols or not all(c in df_active.columns for c in required_lm_cols):
            return PreprocessResult(
                ready_visual=False,
                ready_vital_hrv=False,
                active_duration_sec=active_duration,
                valid_frame_ratio=0.0,
                nan_ratio_visual_window=1.0,
                warning_code="LOW_FACE_DETECTION_RATE",
                active_end_time_sec=active_end_time,
            )

        # H-7: Compute valid_frame_ratio over the trailing 15s visual window rather than
        # the full 65s HRV buffer so recovery after a brief face-missing gap is not blocked for ~1 min.
        valid_face_mask = ~df_active[actual_lm_cols].isna().all(axis=1)
        tail_start_t = active_end_time - self.config.visual_window_sec - 1e-6
        tail_mask = df_active["time"] >= tail_start_t
        if bool(tail_mask.any()):
            valid_frame_ratio = float(valid_face_mask[tail_mask].mean())
        else:
            valid_frame_ratio = float(valid_face_mask.mean())

        if (
            len(df_active) < 4
            or int(valid_face_mask.sum()) < 4
            or int(df_active["time"].nunique()) < 2
            or active_duration < self.config.visual_window_sec
        ):
            warning = (
                "LOW_FACE_DETECTION_RATE"
                if valid_frame_ratio < (1.0 - self.config.max_nan_ratio)
                else None
            )
            return PreprocessResult(
                ready_visual=False,
                ready_vital_hrv=False,
                active_duration_sec=active_duration,
                valid_frame_ratio=valid_frame_ratio,
                nan_ratio_visual_window=1.0,
                warning_code=warning,
                active_end_time_sec=active_end_time,
            )

        # Build calibration dictionary if only mean_landmarks was supplied.
        calib_row: dict[str, float] = {}
        if calib_dict is not None:
            calib_row = {k: float(v) for k, v in calib_dict.items() if v is not None}
        elif mean_landmarks is not None:
            calib_row = compute_calibration_baseline(
                mean_landmarks, r_eye=self.config.calib_r_eye
            )

        # ── 1. Landmark Branch (preprocess/pipeline/lm_pipeline.py) ──────────
        df_lm_in = df_active[base_cols + lm_cols].copy()
        df_lm_clean = clean_landmark_outliers(df_lm_in, fps=self.config.lm_clean_fps)

        # H-3: Visual 推論は末尾 visual_window_sec (15s) のみを使用するため、
        # clean_rppg_outliers 用の全区間 df_lm_clean は保持しつつ、50Hz 補間・ローパスは
        # 末尾 (visual_window_sec + 7.0s フィルタ端マージン) のみ実行する。
        lm_tail_span_sec = self.config.visual_window_sec + 7.0
        if not return_debug_df and active_duration > lm_tail_span_sec:
            lm_cutoff_t = active_end_time - lm_tail_span_sec
            df_lm_tail_src = df_lm_clean.loc[df_lm_clean["time"] >= lm_cutoff_t].reset_index(
                drop=True
            )
        else:
            df_lm_tail_src = df_lm_clean

        # 長時間のフレーム空白（22秒超のギャップ）直後などで末尾区間に2点未満しか残らない場合は
        # PCHIP 補間不能なため、エラーにせず安全に推論スキップする
        if int(df_lm_tail_src["time"].nunique()) < 2:
            return PreprocessResult(
                ready_visual=False,
                ready_vital_hrv=False,
                active_duration_sec=active_duration,
                valid_frame_ratio=valid_frame_ratio,
                nan_ratio_visual_window=1.0,
                warning_code="LOW_FACE_DETECTION_RATE",
                active_end_time_sec=active_end_time,
            )

        df_lm_resamp = resample_lm_dataframe(
            df_lm_tail_src,
            target_fps=self.config.target_fs,
            time_col="time",
            method="pchip",
        )
        if len(df_lm_resamp) < 2:
            return PreprocessResult(
                ready_visual=False,
                ready_vital_hrv=False,
                active_duration_sec=active_duration,
                valid_frame_ratio=valid_frame_ratio,
                nan_ratio_visual_window=1.0,
                warning_code="LOW_FACE_DETECTION_RATE",
                active_end_time_sec=active_end_time,
            )
        df_lm_filt = apply_lowpass_to_dataframe(
            df_lm_resamp,
            fs=self.config.target_fs,
            default_cutoff=self.config.lowpass_cutoff_hz,
        )
        df_lm_detrend = detrend_landmark_dataframe(df_lm_filt, fs=self.config.target_fs)
        win_steps = int(round(self.config.visual_window_sec * self.config.target_fs))
        # Visual 推論は末尾 15 秒 (win_steps) のみを使用するため、特徴抽出は末尾のみ実行する
        df_lm_for_feat = (
            df_lm_detrend.iloc[-win_steps:].copy()
            if (not return_debug_df and len(df_lm_detrend) > win_steps)
            else df_lm_detrend
        )
        df_lm_feat = extract_lm_features_dataframe(
            df_lm_for_feat, r_eye=self.config.r_eye
        )
        df_lm_calib = calibrate_landmarks(df_lm_feat, calib_row, self.config.calib_cfg)

        # ── 2. RGB / rPPG Branch (preprocess/pipeline/rgb_pipeline.py) ───────
        df_hr = pd.DataFrame()
        selected_roi: Optional[str] = None
        snr_db = float("nan")

        if rgb_cols:
            df_rgb_in = df_active[base_cols + rgb_cols].copy()
            df_rgb_clean = clean_rppg_outliers(
                df_rgb_in, df_lm=df_lm_clean, fps=self.config.rgb_clean_fps
            )
            df_rgb_resamp = resample_rgb_dataframe(
                df_rgb_clean,
                target_fps=self.config.target_fs,
                time_col="time",
            )
            if len(df_rgb_resamp) >= 2:
                df_pos = extract_pos_bvp_dataframe(
                    df_rgb_resamp,
                    region_prefix=DEFAULT_ROI_REGIONS,
                    fs=self.config.target_fs,
                    window_sec=self.config.pos_window_sec,
                )
                df_bvp_filt = process_filtering_dataframe(
                    df_pos,
                    target_col="bvp_raw",
                    fs=self.config.target_fs,
                    lowcut=self.config.bvp_lowcut_hz,
                    highcut=self.config.bvp_highcut_hz,
                    order=self.config.bvp_filter_order,
                )
                df_hr, selected_roi, snr_val = process_hr_extraction(
                    df_bvp_filt,
                    roi_cols=DEFAULT_ROI_BVP_COLS,
                    fs=self.config.target_fs,
                    ma_window_sec=self.config.bpm_ma_window_sec,
                    ma_enabled=self.config.bpm_ma_enabled,
                    ma_center=self.config.bpm_ma_center,
                    compute_hrv=False,
                )
                snr_db = float(snr_val) if np.isfinite(snr_val) else float("nan")
                if self.config.rppg_calib_enabled:
                    df_hr = calibrate_rppg_dataframe(
                        df=df_hr,
                        target_cols=self.config.rppg_calib_target_cols,
                        window_sec=self.config.rppg_calib_window_sec,
                        fs=self.config.target_fs,
                        method=self.config.rppg_calib_method,
                        center=self.config.rppg_calib_center,
                    )

        # ── 3. Merge LM & RGB 50Hz DataFrames (debug 出力時のみ実行、本番高速パスでは省略) ──
        df_merged: Optional[pd.DataFrame] = None
        if return_debug_df:
            df_merged = (
                _merge_lm_rgb_in_memory(df_lm_calib, df_hr)
                if not df_hr.empty
                else df_lm_calib.copy()
            )
            df_vis_source = df_merged
        else:
            df_vis_source = df_lm_calib

        # ── 4. Tail 15s Window & Explicit Stats ──────────────────────────────
        if len(df_vis_source) < win_steps or not set(VISUAL_6_COLS).issubset(df_vis_source.columns):
            return PreprocessResult(
                ready_visual=False,
                ready_vital_hrv=False,
                active_duration_sec=active_duration,
                valid_frame_ratio=valid_frame_ratio,
                nan_ratio_visual_window=1.0,
                warning_code=(
                    "LOW_FACE_DETECTION_RATE"
                    if valid_frame_ratio < (1.0 - self.config.max_nan_ratio)
                    else None
                ),
                selected_roi=selected_roi,
                snr_db=snr_db,
                active_end_time_sec=active_end_time,
                debug_df=df_merged if return_debug_df else None,
            )

        sub_df = df_vis_source.iloc[-win_steps:]
        raw_window_data = sub_df[list(VISUAL_6_COLS)].to_numpy(dtype=np.float64)
        # H-8: Normalize ±inf to NaN before computing missingness ratio and interpolation
        if not np.isfinite(raw_window_data).all():
            raw_window_data = np.where(
                np.isfinite(raw_window_data), raw_window_data, np.nan
            )
        nan_ratio_window = float(np.isnan(raw_window_data).mean())

        latest_visual_features = {
            col: _last_finite_value(sub_df, col) for col in VISUAL_6_COLS
        }

        if nan_ratio_window > self.config.max_nan_ratio or valid_frame_ratio < (
            1.0 - self.config.max_nan_ratio
        ):
            return PreprocessResult(
                ready_visual=False,
                ready_vital_hrv=False,
                active_duration_sec=active_duration,
                valid_frame_ratio=valid_frame_ratio,
                nan_ratio_visual_window=nan_ratio_window,
                warning_code="LOW_FACE_DETECTION_RATE",
                selected_roi=selected_roi,
                snr_db=snr_db,
                latest_visual_features=latest_visual_features,
                active_end_time_sec=active_end_time,
                debug_df=df_merged if return_debug_df else None,
            )

        if np.isnan(raw_window_data).any():
            window_filled = (
                pd.DataFrame(raw_window_data)
                .interpolate(method="linear")
                .bfill()
                .ffill()
                .fillna(0.0)
                .to_numpy(dtype=np.float32)
            )
        else:
            window_filled = raw_window_data.astype(np.float32)

        visual_window = window_filled[np.newaxis, :, :]  # (1, 750, 6)
        visual_stats_16d = _compute_visual_stats_16d(window_filled)

        # 本番高速パスでは merge を省略し、df_hr の末尾 win_steps から直接 BPM 系を取得
        if return_debug_df:
            sub_hr_df = sub_df
        elif not df_hr.empty:
            sub_hr_df = df_hr.iloc[-win_steps:]
        else:
            sub_hr_df = df_hr

        bpm_val = _last_finite_value(sub_hr_df, "bpm")
        bpm_diff_val = _last_finite_value(sub_hr_df, "bpm_diff")
        bpm_base_10s_val = _last_finite_value(sub_hr_df, "bpm_base_10s")
        bpm_base_mean = (
            float(np.nanmean(sub_hr_df["bpm_base_10s"]))
            if "bpm_base_10s" in sub_hr_df.columns
            and np.isfinite(sub_hr_df["bpm_base_10s"]).any()
            else float("nan")
        )

        # ── 5. 45s Causal Window HRV 3 Metrics ───────────────────────────────
        ready_hrv, hrv_metrics = _compute_tail_hrv_metrics(
            df_hr=df_hr,
            hrv_window_sec=self.config.hrv_window_sec,
            fs=self.config.target_fs,
            min_peaks=self.config.hrv_min_peaks,
        )

        return PreprocessResult(
            ready_visual=True,
            ready_vital_hrv=ready_hrv,
            active_duration_sec=active_duration,
            valid_frame_ratio=valid_frame_ratio,
            nan_ratio_visual_window=nan_ratio_window,
            warning_code=None,
            visual_window=visual_window,
            visual_stats_16d=visual_stats_16d,
            bpm=bpm_val,
            bpm_diff=bpm_diff_val,
            bpm_base_10s=bpm_base_10s_val,
            bpm_base_mean=bpm_base_mean,
            selected_roi=selected_roi,
            snr_db=snr_db,
            hrv_mean_pp=hrv_metrics["hrv_mean_pp"],
            hrv_sdnn=hrv_metrics["hrv_sdnn"],
            hrv_rmssd=hrv_metrics["hrv_rmssd"],
            latest_visual_features=latest_visual_features,
            active_end_time_sec=active_end_time,
            debug_df=df_merged if return_debug_df else None,
        )


_WORKER_PREPROCESSOR_CACHE: dict[tuple[Any, ...], RealtimePreprocessor] = {}


def _config_cache_key(cfg: PreprocessConfig) -> tuple[Any, ...]:
    return (
        cfg.target_fs,
        cfg.visual_window_sec,
        cfg.hrv_window_sec,
        cfg.hrv_min_peaks,
        cfg.max_nan_ratio,
        cfg.lm_clean_fps,
        cfg.rgb_clean_fps,
        cfg.lowpass_cutoff_hz,
        cfg.r_eye,
        cfg.calib_r_eye,
        cfg.pos_window_sec,
        cfg.bvp_lowcut_hz,
        cfg.bvp_highcut_hz,
        cfg.bvp_filter_order,
        cfg.bpm_ma_window_sec,
        cfg.bpm_ma_enabled,
        cfg.bpm_ma_center,
        cfg.rppg_calib_enabled,
        cfg.rppg_calib_window_sec,
        cfg.rppg_calib_method,
        cfg.rppg_calib_center,
        cfg.rppg_calib_target_cols,
    )


def run_preprocess_worker(
    pre_cfg: PreprocessConfig,
    flat_rows: Sequence[Mapping[str, Any]],
    mean_landmarks: Optional[Mapping[str, Any]] = None,
    calib_dict: Optional[Mapping[str, float]] = None,
    pause_intervals: Optional[Sequence[tuple[float, float]]] = None,
    columnar_data: Optional[Mapping[str, Sequence[Any]]] = None,
) -> PreprocessResult:
    """Top-level picklable worker for ``ProcessPoolExecutor`` (C-1 GIL elimination)."""
    key = _config_cache_key(pre_cfg)
    preprocessor = _WORKER_PREPROCESSOR_CACHE.get(key)
    if preprocessor is None:
        preprocessor = RealtimePreprocessor(pre_cfg)
        _WORKER_PREPROCESSOR_CACHE[key] = preprocessor

    return preprocessor.process_frames(
        frames=flat_rows,
        mean_landmarks=mean_landmarks,
        calib_dict=calib_dict,
        pause_intervals=pause_intervals,
        return_debug_df=False,
        pre_flattened=True,
        columnar_data=columnar_data,
    )
