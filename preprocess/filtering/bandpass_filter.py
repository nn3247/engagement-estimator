from functools import lru_cache
import numpy as np
import pandas as pd
from scipy.signal import butter, sosfiltfilt


@lru_cache(maxsize=64)
def _butter_bandpass_sos(
    order: int, lowcut: float, highcut: float, fs_int: int
) -> np.ndarray:
    return butter(
        order,
        [lowcut, highcut],
        btype="bandpass",
        output="sos",
        fs=fs_int,
    )


def apply_bvp_bandpass_filter(
    bvp_signal: np.ndarray,
    fs: float = 50.0,
    lowcut: float = 0.75,
    highcut: float = 2.5,
    order: int = 2,
) -> np.ndarray:
    """
    1次元脈波 (bvp_raw) に対し、心拍帯域 (0.75Hz - 2.5Hz) の
    ゼロ位相 Butterworth バンドパスフィルタを適用します（NeuroKit2 method='butterworth' と数値完全一致）。
    """
    vals = np.asarray(bvp_signal, dtype=np.float64)
    nan_mask = np.isnan(vals)
    valid_count = len(vals) - int(nan_mask.sum())

    if valid_count < order * 3:
        return vals

    sos = _butter_bandpass_sos(order, float(lowcut), float(highcut), int(fs))

    if nan_mask.any():
        valid_idx = np.flatnonzero(~nan_mask)
        missing_idx = np.flatnonzero(nan_mask)
        s_filled = vals.copy()
        s_filled[missing_idx] = np.interp(missing_idx, valid_idx, vals[valid_idx])
        bvp_clean = sosfiltfilt(sos, s_filled)
        bvp_clean[nan_mask] = np.nan
        return bvp_clean

    return sosfiltfilt(sos, vals)


def process_filtering_dataframe(
    df: pd.DataFrame,
    target_col: str | list[str] = "bvp_raw",
    fs: float = 50.0,
    lowcut: float = 0.75,
    highcut: float = 2.5,
    order: int = 2,
) -> pd.DataFrame:
    """
    DataFrame 内の target_col（または存在するすべての bvp_raw* 列）にバンドパスフィルタを一括適用し、
    対応する 'bvp_clean*' カラムを追加します。
    """
    if isinstance(target_col, str):
        candidates = [target_col] if target_col in df.columns else []
        for c in df.columns:
            if c.startswith("bvp_raw") and c not in candidates:
                candidates.append(c)
    else:
        candidates = [c for c in target_col if c in df.columns]

    if not candidates:
        raise ValueError("フィルタ適用対象の脈波カラムが見つかりません。")

    sos = _butter_bandpass_sos(order, float(lowcut), float(highcut), int(fs))
    min_valid = order * 3

    clean_pairs: list[tuple[str, str]] = []
    other_pairs: list[tuple[str, str]] = []
    for col in candidates:
        clean_col = col.replace("bvp_raw", "bvp_clean")
        arr = df[col].to_numpy(dtype=np.float64, copy=False)
        if len(arr) >= min_valid and not np.isnan(arr).any():
            clean_pairs.append((col, clean_col))
        else:
            other_pairs.append((col, clean_col))

    new_cols: dict[str, np.ndarray] = {}
    if clean_pairs:
        src_cols = [p[0] for p in clean_pairs]
        mat = df[src_cols].to_numpy(dtype=np.float64, copy=False)
        filt_mat = sosfiltfilt(sos, mat, axis=0)
        for i, (_, clean_col) in enumerate(clean_pairs):
            new_cols[clean_col] = filt_mat[:, i]

    for col, clean_col in other_pairs:
        new_cols[clean_col] = apply_bvp_bandpass_filter(
            df[col].to_numpy(dtype=np.float64, copy=False),
            fs=fs,
            lowcut=lowcut,
            highcut=highcut,
            order=order,
        )

    out_cols = {col: df[col].to_numpy(copy=True) for col in df.columns}
    out_cols.update(new_cols)
    return pd.DataFrame(out_cols, index=df.index)
