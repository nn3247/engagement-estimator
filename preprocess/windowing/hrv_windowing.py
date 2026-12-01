"""
HRV特徴量（mean_pp, rmssd, sdnn, sd2_sd1）をフレーム時系列へ統合し、
スライディングウィンドウ（5s / 10s / 15s）を生成・保存するモジュール。

既存の preprocess/data/windowed/ は上書きせず、
デフォルトでは preprocess/data/windowed_hrv/ に出力します。
"""
from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import numpy as np
import pandas as pd

_BASE_DIR = Path(__file__).resolve().parent.parent
if str(_BASE_DIR) not in sys.path:
    sys.path.insert(0, str(_BASE_DIR))

from config_loader import load_config, log
from features.rppg.hrv_extraction import process_hrv_pipeline

try:
    from .batch_processor import process_all_files_for_windowing
except ImportError:
    from batch_processor import process_all_files_for_windowing

HRV_COLS = ["mean_pp", "rmssd", "sdnn", "sd2_sd1"]
VISUAL_COLS = [
    "ear_ratio",
    "head_pitch_diff",
    "head_yaw_diff",
    "head_roll_diff",
    "gaze_v_deg_diff",
    "gaze_h_deg_diff",
]
HR_COLS = ["bvp_selected", "bpm_diff"]


def attach_hrv_features_to_df(
    df: pd.DataFrame,
    fs: float = 50.0,
    hrv_window_sec: float = 45.0,
    hrv_stride_sec: float = 1.0,
    time_col: str = "time",
) -> pd.DataFrame:
    """特徴量 DataFrame に HRV 4大指標を因果的（過去窓終端基準）にマージします。"""
    df_out = df.copy()
    for col in HRV_COLS:
        df_out[col] = np.nan

    if "bvp_selected" not in df_out.columns or "ppg_peaks" not in df_out.columns:
        log.warning("⚠️ bvp_selected または ppg_peaks 列が存在しないため HRV を算出できません")
        return df_out

    bvp_clean = (
        df_out["bvp_selected"]
        .interpolate(method="linear")
        .bfill()
        .ffill()
        .fillna(0.0)
        .to_numpy(dtype=float)
    )
    rough_peaks = np.where(df_out["ppg_peaks"].fillna(0).to_numpy() > 0)[0]

    if len(rough_peaks) < 4:
        log.warning("⚠️ 検出ピーク数が不足しているため HRV はすべて NaN になります")
        return df_out

    df_hrv, _, _ = process_hrv_pipeline(
        bvp_signal=bvp_clean,
        rough_peak_indices=rough_peaks,
        fs=fs,
        window_sec=hrv_window_sec,
        stride_sec=hrv_stride_sec,
    )
    if df_hrv is None or df_hrv.empty:
        return df_out

    t0 = float(df_out[time_col].iloc[0]) if time_col in df_out.columns else 0.0
    hrv_ts = df_hrv[["window_end", *HRV_COLS]].copy()
    hrv_ts[time_col] = t0 + hrv_ts["window_end"].astype(float)
    hrv_ts = hrv_ts.sort_values(time_col).drop(columns=["window_end"])

    # 元のフレーム順を保持しつつ、過去窓終端基準で直近の HRV 指標を割り当て（未来リーク防止）
    df_out["_orig_order"] = np.arange(len(df_out))
    df_sorted = df_out.drop(columns=HRV_COLS).sort_values(time_col)
    merged = pd.merge_asof(
        df_sorted,
        hrv_ts,
        on=time_col,
        direction="backward",
    )
    return merged.sort_values("_orig_order").drop(columns=["_orig_order"]).reset_index(drop=True)


def run_hrv_windowing(
    cfg: dict | None = None,
    output_dir: str | Path | None = None,
) -> Path:
    """config.yaml に基づき HRV 特徴量を追加したスライディングウィンドウを生成します。"""
    if cfg is None:
        cfg = load_config()

    paths_cfg = cfg.get("paths", {})
    win_cfg = cfg.get("windowing", {})
    hrv_cfg = cfg.get("hrv", cfg.get("rppg", {}).get("hrv", {}))

    features_dir = Path(paths_cfg.get("output_dir", "data/features"))
    if not features_dir.is_absolute():
        features_dir = _BASE_DIR / features_dir

    out_dir = Path(output_dir) if output_dir else _BASE_DIR / "data" / "windowed_hrv"
    if not out_dir.is_absolute():
        out_dir = _BASE_DIR / out_dir

    fs = float(win_cfg.get("target_fs", 50.0))
    window_secs = [float(w) for w in win_cfg.get("window_secs", [5, 10, 15])]
    stride_sec = float(win_cfg.get("stride_sec", 1.0))
    max_nan_ratio = float(win_cfg.get("max_nan_ratio", 0.1))
    trim_margins = win_cfg.get("trim_margins")

    hrv_window_sec = float(hrv_cfg.get("window_sec", 45.0))
    hrv_stride_sec = float(hrv_cfg.get("stride_sec", 1.0))

    feature_groups = {
        "visual": VISUAL_COLS,
        "vital": HR_COLS + HRV_COLS,
        "hrv": HRV_COLS,
        "combined": VISUAL_COLS + HR_COLS + HRV_COLS,
    }
    feature_cols = feature_groups["combined"]

    csv_files = sorted(features_dir.glob("*.csv"))
    if not csv_files:
        raise FileNotFoundError(f"特徴量CSVが見つかりません: {features_dir}")

    log.info(f"HRV特徴量付与を開始します (対象: {len(csv_files)} 件, HRV窓: {hrv_window_sec}s / {hrv_stride_sec}s)")

    with tempfile.TemporaryDirectory(prefix="hrv_features_") as tmp_dir:
        tmp_path = Path(tmp_dir)
        for file_path in csv_files:
            df = pd.read_csv(file_path)
            df_with_hrv = attach_hrv_features_to_df(
                df,
                fs=fs,
                hrv_window_sec=hrv_window_sec,
                hrv_stride_sec=hrv_stride_sec,
            )
            df_with_hrv.to_csv(tmp_path / file_path.name, index=False)
            log.info(
                f"  - {file_path.name}: "
                f"RMSSD平均={df_with_hrv['rmssd'].mean():.2f}ms, "
                f"SDNN平均={df_with_hrv['sdnn'].mean():.2f}ms"
            )

        process_all_files_for_windowing(
            input_dir=tmp_path,
            output_base_dir=out_dir,
            window_secs=window_secs,
            stride_sec=stride_sec,
            feature_cols=feature_cols,
            feature_groups=feature_groups,
            fs=fs,
            max_nan_ratio=max_nan_ratio,
            trim_margins=trim_margins,
        )

    return out_dir


if __name__ == "__main__":
    run_hrv_windowing()
