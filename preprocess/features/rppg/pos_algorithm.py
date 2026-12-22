import numpy as np
import pandas as pd


def _fill_1d_if_nan(arr: np.ndarray) -> np.ndarray:
    """Fast NumPy equivalent of pd.Series(arr).interpolate('linear').bfill().ffill().values."""
    vals = np.asarray(arr, dtype=np.float64)
    nan_mask = np.isnan(vals)
    if not nan_mask.any():
        return vals
    valid_idx = np.flatnonzero(~nan_mask)
    if len(valid_idx) == 0:
        return vals
    out = vals.copy()
    if len(valid_idx) == 1:
        out[:] = out[valid_idx[0]]
        return out
    missing_idx = np.flatnonzero(nan_mask)
    out[missing_idx] = np.interp(missing_idx, valid_idx, out[valid_idx])
    return out


def pos_algorithm_paper(
    r: np.ndarray,
    g: np.ndarray,
    b: np.ndarray,
    fs: float = 50.0,
    window_sec: float = 1.6,
) -> np.ndarray:
    """
    原著論文 (Wang et al., 2016 Algorithm 1) に完全準拠した POS アルゴリズム。
    RGB 3チャンネルの時系列輝度データから 1次元の脈波 (bvp_raw) を抽出します。
    累積和を用いた O(N) アルゴリズムにより 2D 中間配列を確保せず原著と数値等価に算出します。
    """
    r_arr = np.asarray(r, dtype=np.float64)
    g_arr = np.asarray(g, dtype=np.float64)
    b_arr = np.asarray(b, dtype=np.float64)
    N = len(r_arr)
    l = int(window_sec * fs)

    if l <= 0 or N < l:
        return np.zeros(N, dtype=np.float64)

    # 非有限値（全NaN等）が含まれる場合は NaN 伝播を含め安全に処理
    if not (
        np.isfinite(r_arr).all()
        and np.isfinite(g_arr).all()
        and np.isfinite(b_arr).all()
    ):
        return np.full(N, np.nan, dtype=np.float64)

    M = N - l + 1
    inv_l = 1.0 / l

    cs_buf = np.empty(N + 1, dtype=np.float64)
    cs_buf[0] = 0.0

    def _win_mean(x: np.ndarray) -> np.ndarray:
        np.cumsum(x, out=cs_buf[1:])
        return (cs_buf[l:] - cs_buf[:-l]) * inv_l

    mr = _win_mean(r_arr)
    mg = _win_mean(g_arr)
    mb = _win_mean(b_arr)
    dr = 1.0 / (mr + 1e-8)
    dg = 1.0 / (mg + 1e-8)
    db = 1.0 / (mb + 1e-8)

    # 2次モーメント計算の桁落ち防止のため全体平均でシフト
    rc = r_arr - np.mean(r_arr)
    gc = g_arr - np.mean(g_arr)
    bc = b_arr - np.mean(b_arr)
    mrc = _win_mean(rc)
    mgc = _win_mean(gc)
    mbc = _win_mean(bc)

    vr = _win_mean(rc * rc) - mrc * mrc
    vg = _win_mean(gc * gc) - mgc * mgc
    vb = _win_mean(bc * bc) - mbc * mbc
    crg = _win_mean(rc * gc) - mrc * mgc
    crb = _win_mean(rc * bc) - mrc * mbc
    cgb = _win_mean(gc * bc) - mgc * mbc

    var_s1 = dg * dg * vg + db * db * vb - 2.0 * dg * db * cgb
    var_s2 = (
        4.0 * dr * dr * vr
        + dg * dg * vg
        + db * db * vb
        - 4.0 * dr * dg * crg
        - 4.0 * dr * db * crb
        + 2.0 * dg * db * cgb
    )
    std_s1 = np.sqrt(np.maximum(0.0, var_s1))
    std_s2 = np.sqrt(np.maximum(0.0, var_s2))
    alpha = std_s1 / (std_s2 + 1e-8)

    s1_mean = dg * mg - db * mb
    s2_mean = -2.0 * dr * mr + dg * mg + db * mb
    wr = -2.0 * alpha * dr
    wg = (1.0 + alpha) * dg
    wb = (-1.0 + alpha) * db
    c = -(s1_mean + alpha * s2_mean)

    # 重複加算 (Overlap-adding) を O(N) の累積和で一括計算
    t_idx = np.arange(N)
    lo = np.maximum(0, t_idx - l + 1)
    hi = np.minimum(M, t_idx + 1)

    cs_oa = np.empty(M + 1, dtype=np.float64)
    cs_oa[0] = 0.0

    def _oa_sum(w: np.ndarray) -> np.ndarray:
        np.cumsum(w, out=cs_oa[1:])
        return cs_oa[hi] - cs_oa[lo]

    return (
        r_arr * _oa_sum(wr)
        + g_arr * _oa_sum(wg)
        + b_arr * _oa_sum(wb)
        + _oa_sum(c)
    )


def extract_pos_bvp_dataframe(
    df: pd.DataFrame,
    region_prefix: str | dict = "rppg_bothCheeks",
    fs: float = 50.0,
    window_sec: float = 1.6,
) -> pd.DataFrame:
    """
    DataFrame 内の RGB 列から POS アルゴリズムで脈波を抽出します。
    複数ROI（辞書指定: {"both": "rppg_bothCheeks", "left": "rppg_leftCheek", "right": "rppg_rightCheek"}）
    または単一プレフィックス（文字列）に対応。
    """
    out_cols = {col: df[col].to_numpy(copy=True) for col in df.columns}

    if isinstance(region_prefix, dict):
        for key, prefix in region_prefix.items():
            r_col, g_col, b_col = f"{prefix}_r", f"{prefix}_g", f"{prefix}_b"
            if r_col in out_cols and g_col in out_cols and b_col in out_cols:
                r = _fill_1d_if_nan(out_cols[r_col])
                g = _fill_1d_if_nan(out_cols[g_col])
                b = _fill_1d_if_nan(out_cols[b_col])
                bvp_raw_roi = pos_algorithm_paper(r, g, b, fs=fs, window_sec=window_sec)
                out_cols[f"bvp_raw_{key}"] = bvp_raw_roi
                if key == "both" or "bvp_raw" not in out_cols:
                    out_cols["bvp_raw"] = bvp_raw_roi
    else:
        r_col, g_col, b_col = f"{region_prefix}_r", f"{region_prefix}_g", f"{region_prefix}_b"
        if r_col in out_cols and g_col in out_cols and b_col in out_cols:
            r = _fill_1d_if_nan(out_cols[r_col])
            g = _fill_1d_if_nan(out_cols[g_col])
            b = _fill_1d_if_nan(out_cols[b_col])
            out_cols["bvp_raw"] = pos_algorithm_paper(r, g, b, fs=fs, window_sec=window_sec)
        else:
            out_cols["bvp_raw"] = np.full(len(df), np.nan, dtype=np.float64)

    return pd.DataFrame(out_cols, index=df.index)
