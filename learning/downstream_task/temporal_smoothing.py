"""
時系列予測確率の因果的（Causal）平滑化後処理モジュール
(learning/downstream_task/temporal_smoothing.py)

被験者境界・セッション境界を厳密に分離し、未来ウィンドウを一切参照せず
現在および過去のウィンドウのみを用いて移動平均 (SMA / EMA) を適用します。
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional
import numpy as np
import pandas as pd


def resolve_temporal_smoothing_config(
    cfg: Optional[Dict[str, Any]],
    stage: str,
) -> Dict[str, Any]:
    """
    `downstream_task.temporal_smoothing` 設定を解決し、対象ステージで有効かどうかを返します。

    Parameters
    ----------
    cfg : Optional[dict]
        設定辞書
    stage : str
        "base_model" または "meta_model"
    """
    dt_cfg = cfg.get("downstream_task", {}) if isinstance(cfg, dict) else {}
    ts_cfg = dt_cfg.get("temporal_smoothing", {}) if isinstance(dt_cfg, dict) else {}

    enabled = bool(ts_cfg.get("enabled", False))
    target = str(ts_cfg.get("target", "meta_model")).strip().lower()
    method = str(ts_cfg.get("method", "sma")).strip().lower()
    window = max(1, int(ts_cfg.get("window", 3)))
    alpha = float(ts_cfg.get("alpha", 0.5))

    stage_norm = str(stage).strip().lower()
    if target in ("both", "all"):
        active = enabled
    else:
        active = enabled and (target == stage_norm)

    if method not in ("sma", "ema"):
        raise ValueError(f"未対応の temporal_smoothing.method です: '{method}' ('sma' または 'ema' を指定)")
    if not (0.0 < alpha <= 1.0):
        raise ValueError(f"temporal_smoothing.alpha は (0, 1] の範囲で指定してください: {alpha}")

    return {
        "enabled": enabled,
        "active_for_stage": active,
        "target": target,
        "method": method,
        "window": window,
        "alpha": alpha,
    }


def apply_causal_temporal_smoothing(
    preds: np.ndarray,
    meta_df: pd.DataFrame,
    method: str = "sma",
    window: int = 3,
    alpha: float = 0.5,
) -> np.ndarray:
    """
    被験者（およびセッション）境界ごとに時間順ソートした上で、
    因果的（過去と現在のみ、未来参照なし）な時系列平滑化を適用します。

    Parameters
    ----------
    preds : np.ndarray
        予測確率配列 shape=(N,)
    meta_df : pd.DataFrame
        `username` / `subject_id` および時間列 (`start_time`, `start_idx` 等) を含むメタデータ
    method : str
        "sma" (単純移動平均, min_periods=1) または "ema" (指数移動平均, adjust=False)
    window : int
        "sma" における過去ウィンドウ数 W (t, t-1, ..., t-W+1)
    alpha : float
        "ema" における平滑化係数 α ∈ (0, 1]
    """
    pred_arr = np.asarray(preds, dtype=np.float64).ravel()
    n_samples = len(pred_arr)
    if n_samples == 0:
        return pred_arr.copy()
    if len(meta_df) != n_samples:
        raise ValueError(
            f"予測配列長 ({n_samples}) と meta_df 行数 ({len(meta_df)}) が一致しません。"
        )

    method_norm = str(method).strip().lower()
    if method_norm not in ("sma", "ema"):
        raise ValueError(f"未対応の平滑化手法です: '{method}' ('sma' または 'ema' を指定)")

    win = max(1, int(window))
    alp = float(alpha)

    subject_cols: List[str] = [c for c in ("username", "subject_id") if c in meta_df.columns][:1]
    session_cols: List[str] = [c for c in ("session_id", "video_id", "video_name") if c in meta_df.columns]
    group_cols: List[str] = subject_cols + session_cols
    time_cols: List[str] = [
        c for c in ("start_time", "start_idx", "end_time", "end_idx", "time", "index")
        if c in meta_df.columns
    ]

    work_df = pd.DataFrame({"_orig_pos": np.arange(n_samples), "_pred": pred_arr})
    for col in group_cols + time_cols:
        vals = meta_df[col].to_numpy()
        work_df[col] = vals.astype(str) if col in group_cols else pd.to_numeric(vals, errors="coerce")

    out = pred_arr.copy()

    def _smooth_group(g: pd.DataFrame) -> None:
        g_sorted = g.sort_values(time_cols, kind="mergesort") if time_cols else g
        s = pd.Series(g_sorted["_pred"].to_numpy(dtype=np.float64))
        if method_norm == "sma":
            smoothed = s.rolling(window=win, min_periods=1).mean().to_numpy(dtype=np.float64)
        else:
            smoothed = s.ewm(alpha=alp, adjust=False, ignore_na=True).mean().to_numpy(dtype=np.float64)
        smoothed = np.clip(smoothed, 0.0, 1.0)
        out[g_sorted["_orig_pos"].to_numpy(dtype=int)] = smoothed

    if group_cols:
        for _, grp in work_df.groupby(group_cols, sort=False):
            _smooth_group(grp)
    else:
        _smooth_group(work_df)

    return out
