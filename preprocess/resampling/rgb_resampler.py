import numpy as np
import pandas as pd
from scipy.interpolate import PchipInterpolator

from resampling.lm_resampler import (
    _DISCRETE_COLS,
    _fill_nan_linear_bfill_ffill,
    _nearest_mask_indices,
)


def resample_rgb_dataframe(
    df: pd.DataFrame,
    target_fps: float = 50.0,
    time_col: str = "time",
) -> pd.DataFrame:
    """
    RGB (rPPG) 時系列データを 50Hz の等間隔格子へリサンプリングします。
    脈波波形（ピーク）の崩れを防ぐため PCHIP 補間を 2D 一括ベクトル化で適用します。
    """
    if time_col not in df.columns:
        raise ValueError(f"時間カラム '{time_col}' が存在しません。")

    # 重複除去 & 昇順ソート（単調増加なら高速パス）
    t_raw = df[time_col].to_numpy()
    if len(t_raw) > 1 and np.all(t_raw[1:] > t_raw[:-1]):
        df_sorted = df
        t_orig = t_raw.astype(np.float64, copy=False)
    else:
        df_sorted = (
            df.drop_duplicates(subset=[time_col])
            .sort_values(by=time_col)
            .reset_index(drop=True)
        )
        t_orig = df_sorted[time_col].to_numpy(dtype=np.float64, copy=False)

    if (
        len(t_orig) < 2
        or not np.isfinite(t_orig[0])
        or not np.isfinite(t_orig[-1])
        or t_orig[-1] <= t_orig[0]
    ):
        return pd.DataFrame(columns=df_sorted.columns)

    # 50Hz グリッド生成
    dt = 1.0 / target_fps
    t_new = np.arange(t_orig[0], t_orig[-1], dt)
    n_new = len(t_new)
    if n_new == 0:
        return pd.DataFrame(columns=df_sorted.columns)

    col_order = list(df_sorted.columns)
    resampled_data: dict[str, np.ndarray | float] = {time_col: t_new}

    ffill_idx: np.ndarray | None = None
    clean_cols: list[str] = []
    clean_arrays: list[np.ndarray] = []
    partial_cols: list[str] = []
    partial_filled: list[np.ndarray] = []
    partial_nan_masks: list[np.ndarray] = []

    for col in col_order:
        if col == time_col:
            continue

        y_orig = df_sorted[col].to_numpy()

        # 非数値列および離散メタデータ列（label, username等）は直近値保持 (Forward Fill)
        if not np.issubdtype(y_orig.dtype, np.number) or col in _DISCRETE_COLS:
            if ffill_idx is None:
                ffill_idx = np.clip(
                    np.searchsorted(t_orig, t_new, side="right") - 1,
                    0,
                    len(t_orig) - 1,
                )
            resampled_data[col] = y_orig[ffill_idx]
            continue

        y_f64 = y_orig.astype(np.float64, copy=False)
        nan_mask = np.isnan(y_f64)
        if np.all(nan_mask):
            resampled_data[col] = np.full(n_new, np.nan, dtype=np.float64)
            continue

        if np.any(nan_mask):
            partial_cols.append(col)
            partial_filled.append(_fill_nan_linear_bfill_ffill(y_f64, nan_mask))
            partial_nan_masks.append(nan_mask)
        else:
            clean_cols.append(col)
            clean_arrays.append(y_f64)

    if clean_cols:
        mat_clean = np.column_stack(clean_arrays)
        interp_clean = PchipInterpolator(
            t_orig, mat_clean, axis=0, extrapolate=True
        )(t_new)
        for i, col in enumerate(clean_cols):
            resampled_data[col] = interp_clean[:, i]

    if partial_cols:
        mat_partial = np.column_stack(partial_filled)
        interp_partial = PchipInterpolator(
            t_orig, mat_partial, axis=0, extrapolate=True
        )(t_new)
        nearest_idx, out_of_bounds = _nearest_mask_indices(t_orig, t_new)
        for i, col in enumerate(partial_cols):
            arr = interp_partial[:, i]
            mask_new = partial_nan_masks[i][nearest_idx] | out_of_bounds
            arr[mask_new] = np.nan
            resampled_data[col] = arr

    ordered = {col: resampled_data[col] for col in col_order}
    return pd.DataFrame(ordered)
