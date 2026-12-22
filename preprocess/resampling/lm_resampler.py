import numpy as np
import pandas as pd
from scipy.interpolate import interp1d, PchipInterpolator


_DISCRETE_COLS = frozenset(
    ("label", "username", "session_id", "clientEpochMs", "clientPerfMs")
)


def _fill_nan_linear_bfill_ffill(y: np.ndarray, nan_mask: np.ndarray) -> np.ndarray:
    """NumPy equivalent of pd.Series(y).interpolate('linear').bfill().ffill().values."""
    out = y.astype(np.float64, copy=True)
    valid_idx = np.flatnonzero(~nan_mask)
    if len(valid_idx) == 0:
        return out
    if len(valid_idx) == 1:
        out[:] = out[valid_idx[0]]
        return out
    missing_idx = np.flatnonzero(nan_mask)
    out[missing_idx] = np.interp(missing_idx, valid_idx, out[valid_idx])
    return out


def _nearest_mask_indices(t_orig: np.ndarray, t_new: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Match interp1d(t_orig, mask, kind='nearest', bounds_error=False, fill_value=1.0)."""
    out_of_bounds = (t_new < t_orig[0]) | (t_new > t_orig[-1])
    if len(t_orig) == 1:
        return np.zeros(len(t_new), dtype=np.intp), out_of_bounds
    midpoints = 0.5 * (t_orig[:-1] + t_orig[1:])
    # Match scipy interp1d(kind='nearest') tie-breaking (side='left' -> lower index on exact midpoint)
    nearest_idx = np.searchsorted(midpoints, t_new, side="left")
    return nearest_idx, out_of_bounds


def resample_lm_dataframe(
    df: pd.DataFrame,
    target_fps: float = 50.0,
    time_col: str = "time",
    method: str = "pchip",
) -> pd.DataFrame:
    """
    顔ランドマーク (x, y, z 座標等) データを 50Hz の等間隔格子へリサンプリングします。
    顔検出不可（NaN）区間の制御を厳密に行いつつ、数値列を 2D 行列として一括補間します。
    """
    if time_col not in df.columns:
        raise ValueError(f"時間カラム '{time_col}' が存在しません。")

    # 0. 重複除去 & 昇順ソート（すでに単調増加かつ重複なしなら高速パス）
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

    # 1. 50Hz グリッド生成 (dt = 0.02s)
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

        if method == "linear":
            clean_cols.append(col)
            clean_arrays.append(y_f64)
        elif np.any(nan_mask):
            partial_cols.append(col)
            partial_filled.append(_fill_nan_linear_bfill_ffill(y_f64, nan_mask))
            partial_nan_masks.append(nan_mask)
        else:
            clean_cols.append(col)
            clean_arrays.append(y_f64)

    # 2. 座標補完（欠損なし列を一括 2D 補間）
    if clean_cols:
        mat_clean = np.column_stack(clean_arrays)
        if method == "linear":
            interp_clean = interp1d(
                t_orig,
                mat_clean,
                kind="linear",
                axis=0,
                bounds_error=False,
                fill_value="extrapolate",
            )(t_new)
        else:
            interp_clean = PchipInterpolator(
                t_orig, mat_clean, axis=0, extrapolate=True
            )(t_new)
        for i, col in enumerate(clean_cols):
            resampled_data[col] = interp_clean[:, i]

    # 3. 部分 NaN 列を一括 2D 補間し、NaN 区間を正確に復元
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

    # 元の列順を維持して 1 回で DataFrame 構築
    ordered = {col: resampled_data[col] for col in col_order}
    return pd.DataFrame(ordered)
