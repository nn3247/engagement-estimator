import numpy as np
import pandas as pd


def clean_landmark_outliers(
    df: pd.DataFrame,
    fps: int = 30,
    scale_threshold: float = 0.20,
    speed_threshold: float = 0.10,
    geo_std_threshold: float = 3.0,
    interp_limit: int = 6,
) -> pd.DataFrame:
    """
    3つのアプローチ（スケール・幾何構造・移動速度）を用いて異常値を検知・NaN化し、線形補完を行います。
    2D NumPy 行列演算により列ループと Pandas 代入オーバーヘッドを削減しています。
    """
    lm_cols = [
        c
        for c in df.columns
        if c.startswith("lm_") or c.startswith("centroid_") or c.startswith("calc_")
    ]

    # ─── 1. 「顔のスケール（目間距離 D_eye）」によるチェック ───
    lx = df["lm_gaze_473_x"].to_numpy(dtype=np.float64, copy=False)
    ly = df["lm_gaze_473_y"].to_numpy(dtype=np.float64, copy=False)
    lz = df["lm_gaze_473_z"].to_numpy(dtype=np.float64, copy=False)
    rx = df["lm_gaze_468_x"].to_numpy(dtype=np.float64, copy=False)
    ry = df["lm_gaze_468_y"].to_numpy(dtype=np.float64, copy=False)
    rz = df["lm_gaze_468_z"].to_numpy(dtype=np.float64, copy=False)

    d_eye_arr = np.sqrt((lx - rx) ** 2 + (ly - ry) ** 2 + (lz - rz) ** 2)
    d_eye = pd.Series(d_eye_arr, index=df.index)

    window_size = max(1, int(fps * 0.5))
    d_eye_rolling = d_eye.rolling(
        window=window_size, min_periods=1, center=True
    ).mean()

    # ±20% 以上の急激なスケール変動を検知
    mask_scale = (
        (d_eye - d_eye_rolling).abs() / d_eye_rolling > scale_threshold
    ).to_numpy()

    # ─── 2. 「三角形の形状（幾何構造 Ratio R）」による型崩れチェック ───
    nx = df["lm_headPose_4_x"].to_numpy(dtype=np.float64, copy=False)
    ny = df["lm_headPose_4_y"].to_numpy(dtype=np.float64, copy=False)
    nz = df["lm_headPose_4_z"].to_numpy(dtype=np.float64, copy=False)
    mx, my, mz = (lx + rx) * 0.5, (ly + ry) * 0.5, (lz + rz) * 0.5
    d_nose_arr = np.sqrt((nx - mx) ** 2 + (ny - my) ** 2 + (nz - mz) ** 2)

    ratio_r = pd.Series(d_nose_arr / d_eye_arr, index=df.index)
    ratio_roll = ratio_r.rolling(window=window_size, min_periods=1, center=True)
    ratio_r_rolling = ratio_roll.mean()
    ratio_r_std = ratio_roll.std().fillna(0.0)

    diff_r = (ratio_r - ratio_r.shift(1)).abs()
    mask_geo = (
        ((ratio_r - ratio_r_rolling).abs() > geo_std_threshold * ratio_r_std.replace(0, 0.01))
        | (diff_r > 0.15)
    ).to_numpy()

    # ─── 3. 「移動速度（1次差分）」による物理限界チェック ───
    fx = df["lm_headPose_10_x"].to_numpy(dtype=np.float64, copy=False)
    fy = df["lm_headPose_10_y"].to_numpy(dtype=np.float64, copy=False)
    fz = df["lm_headPose_10_z"].to_numpy(dtype=np.float64, copy=False)

    n = len(df)
    disp_nose = np.full(n, np.nan, dtype=np.float64)
    disp_forehead = np.full(n, np.nan, dtype=np.float64)
    if n > 1:
        disp_nose[1:] = np.sqrt(
            np.diff(nx) ** 2 + np.diff(ny) ** 2 + np.diff(nz) ** 2
        )
        disp_forehead[1:] = np.sqrt(
            np.diff(fx) ** 2 + np.diff(fy) ** 2 + np.diff(fz) ** 2
        )

    mask_speed = (disp_nose > speed_threshold) | (disp_forehead > speed_threshold)

    # ─── 4. マスクの結合と 2D 行列での一括 NaN 化 ───
    combined_mask = mask_scale | mask_geo | mask_speed
    if not lm_cols:
        return df.copy()

    mat = df[lm_cols].to_numpy(dtype=np.float64, copy=True)
    if np.any(combined_mask):
        mat[combined_mask, :] = np.nan

    # ─── 5. 補完処理 (NaN がある列のみ短時間線形補完) ───
    nan_cols_mask = np.isnan(mat).any(axis=0)
    if np.any(nan_cols_mask):
        nan_col_indices = np.flatnonzero(nan_cols_mask)
        sub_df = pd.DataFrame(mat[:, nan_col_indices])
        mat[:, nan_col_indices] = sub_df.interpolate(
            method="linear", limit=interp_limit
        ).to_numpy(dtype=np.float64, copy=False)

    lm_col_to_idx = {col: i for i, col in enumerate(lm_cols)}
    out_cols = {
        col: (
            mat[:, lm_col_to_idx[col]]
            if col in lm_col_to_idx
            else df[col].to_numpy(copy=True)
        )
        for col in df.columns
    }
    return pd.DataFrame(out_cols, index=df.index)
