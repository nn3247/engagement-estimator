from functools import lru_cache
import numpy as np
import pandas as pd
from scipy.signal import butter, filtfilt


@lru_cache(maxsize=64)
def _butter_lowpass_coeffs(order: int, normal_cutoff: float) -> tuple[np.ndarray, np.ndarray]:
    b, a = butter(order, normal_cutoff, btype="low", analog=False)
    return b, a


def apply_butterworth_lowpass(
    series: pd.Series,
    cutoff: float = 3.0,
    fs: float = 50.0,
    order: int = 2,
) -> np.ndarray:
    """
    1次元の時系列データ（Series）に対して Butterworth ゼロ位相ローパスフィルタを適用します。
    """
    nyquist = 0.5 * fs
    normal_cutoff = cutoff / nyquist

    if normal_cutoff >= 1.0:
        return series.values

    b, a = _butter_lowpass_coeffs(order, float(normal_cutoff))

    vals = series.to_numpy(dtype=np.float64, copy=False)
    nan_mask = np.isnan(vals)
    valid_count = len(vals) - int(nan_mask.sum())

    if valid_count < (order * 3):
        return vals

    if nan_mask.any():
        s_filled = series.interpolate(method="linear").bfill().ffill().to_numpy(dtype=np.float64)
        filtered = filtfilt(b, a, s_filled)
        filtered[nan_mask] = np.nan
        return filtered

    return filtfilt(b, a, vals)


def _resolve_col_cutoff(col: str, default_cutoff: float) -> float:
    if any(k in col for k in ("headPose", "centroid")):
        return 2.0
    if "gaze" in col or "eye" in col:
        return 4.5
    if "calc_" in col or "ear" in col.lower() or "blink" in col.lower():
        return 5.0
    return default_cutoff


def apply_lowpass_to_dataframe(
    df: pd.DataFrame,
    fs: float = 50.0,
    default_cutoff: float = 3.0,
) -> pd.DataFrame:
    """
    DataFrame内の各データ列の特性に合わせたカットオフ周波数でローパスフィルタを一括適用します。
    欠損のない同一カットオフ列群は 2D 行列として一括 filtfilt することで高速化します。
    """
    df_filtered = df.copy()
    skip_cols = {"time", "clientEpochMs", "clientPerfMs", "label", "username"}
    nyquist = 0.5 * fs
    order = 2
    min_valid = order * 3

    # 同一カットオフかつ欠損なしの列群をまとめて 2D filtfilt する
    grouped_clean: dict[float, list[str]] = {}
    nan_cols: list[tuple[str, float]] = []

    for col in df_filtered.columns:
        if col in skip_cols:
            continue
        if not np.issubdtype(df_filtered[col].dtype, np.number):
            continue
        cutoff = _resolve_col_cutoff(col, default_cutoff)
        if cutoff / nyquist >= 1.0:
            continue
        vals = df_filtered[col].to_numpy(dtype=np.float64, copy=False)
        if len(vals) < min_valid:
            continue
        if np.isnan(vals).any():
            nan_cols.append((col, cutoff))
        else:
            grouped_clean.setdefault(cutoff, []).append(col)

    for cutoff, cols in grouped_clean.items():
        b, a = _butter_lowpass_coeffs(order, float(cutoff / nyquist))
        mat = df_filtered[cols].to_numpy(dtype=np.float64)
        filt_mat = filtfilt(b, a, mat, axis=0)
        for i, col in enumerate(cols):
            df_filtered[col] = filt_mat[:, i]

    for col, cutoff in nan_cols:
        df_filtered[col] = apply_butterworth_lowpass(
            df_filtered[col], cutoff=cutoff, fs=fs, order=order
        )

    return df_filtered