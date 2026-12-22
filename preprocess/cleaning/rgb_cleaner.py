import numpy as np
import pandas as pd


def clean_rppg_outliers(
    df_rppg: pd.DataFrame,
    df_lm: pd.DataFrame = None,
    fps: int = 25,
    min_val: float = 5.0,
    max_val: float = 250.0,
    diff_threshold: float = 15.0,
    sigma_threshold: float = 3.0,
    interp_limit: int = 5,
) -> pd.DataFrame:
    """
    rPPG (輝度信号) データに対する外れ値・欠損値除去を行います。
    全 rppg_ 列を 2D 行列として一括ベクトル処理します。
    """
    rppg_cols = [c for c in df_rppg.columns if c.startswith("rppg_")]
    if not rppg_cols:
        return df_rppg.copy()

    rppg_df = df_rppg[rppg_cols]
    mat = rppg_df.to_numpy(dtype=np.float64, copy=True)

    # ─── 1. 物理的上限・下限チェック（輝度飽和・遮蔽） ───
    mask_physical = (mat <= min_val) | (mat >= max_val)

    # ─── 2. 急激な輝度変化（差分スパイク）の一括除去 ───
    window_size = max(3, int(fps * 1.0))
    diff_df = rppg_df.diff().abs()
    roll = diff_df.rolling(window=window_size, min_periods=1, center=True)
    roll_mean = roll.mean().to_numpy(dtype=np.float64, copy=False)
    roll_std = roll.std().fillna(0.0).to_numpy(dtype=np.float64, copy=False)
    diff_arr = diff_df.to_numpy(dtype=np.float64, copy=False)

    mask_spike = (diff_arr > (roll_mean + sigma_threshold * roll_std)) & (
        diff_arr > diff_threshold
    )

    # ─── 3. バウンディングボックス外（顔見切れ/未検出）時の欠損処理 ───
    mask_lm_nan = np.zeros(len(df_rppg), dtype=bool)
    if df_lm is not None:
        lm_cols = [c for c in df_lm.columns if c.startswith("lm_")]
        if lm_cols:
            lm_nan_rows = np.isnan(
                df_lm[lm_cols].to_numpy(dtype=np.float64, copy=False)
            ).all(axis=1)

            if (
                len(df_lm) == len(df_rppg)
                and "time" in df_lm.columns
                and "time" in df_rppg.columns
                and np.allclose(
                    df_lm["time"].to_numpy(dtype=np.float64, copy=False),
                    df_rppg["time"].to_numpy(dtype=np.float64, copy=False),
                    atol=1e-3,
                )
            ):
                mask_lm_nan = lm_nan_rows
            else:
                merged = pd.merge_asof(
                    df_rppg[["time"]].reset_index(),
                    df_lm[["time"]].assign(is_nan=lm_nan_rows),
                    on="time",
                    direction="nearest",
                )
                mask_lm_nan = merged["is_nan"].fillna(False).to_numpy(dtype=bool)

    # ─── 4. マスクの一括適用（NaN化） ───
    total_mask = mask_physical | mask_spike | mask_lm_nan[:, None]
    if np.any(total_mask):
        mat[total_mask] = np.nan

    # ─── 5. 短時間の欠損のみ線形補完（NaN が存在する列のみ） ───
    nan_cols_mask = np.isnan(mat).any(axis=0)
    if np.any(nan_cols_mask):
        nan_col_indices = np.flatnonzero(nan_cols_mask)
        sub_df = pd.DataFrame(mat[:, nan_col_indices])
        mat[:, nan_col_indices] = sub_df.interpolate(
            method="linear", limit=interp_limit
        ).to_numpy(dtype=np.float64, copy=False)

    rppg_col_to_idx = {col: i for i, col in enumerate(rppg_cols)}
    out_cols = {
        col: (
            mat[:, rppg_col_to_idx[col]]
            if col in rppg_col_to_idx
            else df_rppg[col].to_numpy(copy=True)
        )
        for col in df_rppg.columns
    }
    return pd.DataFrame(out_cols, index=df_rppg.index)
