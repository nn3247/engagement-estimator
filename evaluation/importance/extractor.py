"""
本番モデル (production_p7a) 内蔵重要度・寄与度・GMM 判別寄与度 抽出モジュール
(evaluation/importance/extractor.py)
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Tuple

import joblib
import numpy as np
import pandas as pd


def categorize_visual_feature(name: str) -> str:
    """Visual Base Model の特徴量名をカテゴリに分類します。"""
    if name.startswith("vis_pls_"):
        return "vis_pls (3d)"
    if name.endswith("_mean"):
        return "mean stats (6d)"
    if name.endswith("_std"):
        return "std stats (6d)"
    if name.endswith("_var"):
        return "movement/gaze var (4d)"
    return "other"


def categorize_vital_feature(name: str) -> str:
    """Vital Base Model の特徴量名をカテゴリに分類します。"""
    if name.endswith("_abs"):
        return "Abs Deviation |z| (3d)"
    return "Standardized z (4d)"


def extract_base_visual_importance(
    model_dir: Path,
    manifest: Dict[str, Any],
) -> Tuple[pd.DataFrame, pd.DataFrame]:
    """Visual RandomForestRegressor の不純度減少量ベース重要度とカテゴリ別合計を算出します。"""
    payload = joblib.load(model_dir / manifest["artifacts"]["base_visual_rf"])
    rf = payload["model"]
    feat_names: List[str] = list(manifest["features"]["base_visual_rf"])
    importances = np.asarray(rf.feature_importances_, dtype=np.float64)

    if len(feat_names) != len(importances):
        raise ValueError(
            f"Visual feature count mismatch: manifest={len(feat_names)}, model={len(importances)}"
        )

    rows = [
        {
            "feature": fname,
            "category": categorize_visual_feature(fname),
            "importance": float(imp),
            "share_pct": float(imp * 100.0),
        }
        for fname, imp in zip(feat_names, importances)
    ]
    df = pd.DataFrame(rows).sort_values("importance", ascending=False).reset_index(drop=True)
    df.insert(0, "rank", np.arange(1, len(df) + 1))

    cat_order = ["vis_pls (3d)", "mean stats (6d)", "std stats (6d)", "movement/gaze var (4d)"]
    cat_df = (
        df.groupby("category", as_index=False)
        .agg(n_features=("feature", "count"), importance_sum=("importance", "sum"), share_pct=("share_pct", "sum"))
    )
    cat_df["_order"] = cat_df["category"].map({c: i for i, c in enumerate(cat_order)}).fillna(99)
    cat_df = (
        cat_df.sort_values(["importance_sum", "_order"], ascending=[False, True])
        .drop(columns=["_order"])
        .reset_index(drop=True)
    )
    return df, cat_df


def extract_base_vital_importance(
    model_dir: Path,
    manifest: Dict[str, Any],
) -> Tuple[pd.DataFrame, pd.DataFrame]:
    """Vital XGBRegressor の gain ベース重要度・Booster raw gain / split weight とカテゴリ別合計を算出します。"""
    payload = joblib.load(model_dir / manifest["artifacts"]["base_vital_xgb"])
    xgb_reg = payload["model"]
    feat_names: List[str] = list(manifest["features"]["base_vital_xgb"])
    importances = np.asarray(xgb_reg.feature_importances_, dtype=np.float64)

    if len(feat_names) != len(importances):
        raise ValueError(
            f"Vital feature count mismatch: manifest={len(feat_names)}, model={len(importances)}"
        )

    booster = xgb_reg.get_booster()
    raw_gain = booster.get_score(importance_type="gain")
    raw_weight = booster.get_score(importance_type="weight")

    def _lookup_booster_score(score_dict: Dict[str, float], idx: int, fname: str) -> float:
        if fname in score_dict:
            return float(score_dict[fname])
        return float(score_dict.get(f"f{idx}", 0.0))

    rows = []
    for idx, (fname, imp) in enumerate(zip(feat_names, importances)):
        gain_val = _lookup_booster_score(raw_gain, idx, fname)
        weight_val = _lookup_booster_score(raw_weight, idx, fname)
        rows.append(
            {
                "feature": fname,
                "category": categorize_vital_feature(fname),
                "importance_gain_norm": float(imp),
                "share_pct": float(imp * 100.0),
                "booster_gain": gain_val,
                "split_weight": int(round(weight_val)),
            }
        )

    df = pd.DataFrame(rows).sort_values("importance_gain_norm", ascending=False).reset_index(drop=True)
    df.insert(0, "rank", np.arange(1, len(df) + 1))

    cat_df = (
        df.groupby("category", as_index=False)
        .agg(
            n_features=("feature", "count"),
            importance_sum=("importance_gain_norm", "sum"),
            share_pct=("share_pct", "sum"),
            split_weight_sum=("split_weight", "sum"),
        )
        .sort_values("importance_sum", ascending=False)
        .reset_index(drop=True)
    )
    return df, cat_df


def extract_meta_contributions(
    model_dir: Path,
    manifest: Dict[str, Any],
) -> Dict[str, Any]:
    """2変数 / 4変数交互作用版 LogisticRegression メタモデルの係数・相対寄与率・実効勾配を解析します。"""
    out: Dict[str, Any] = {}
    for variant_key, artifact_key, feat_key in [
        ("meta_2feat", "meta_logreg_2feat", "meta_logreg_2feat"),
        ("meta_4feat", "meta_logreg_4feat", "meta_logreg_4feat"),
    ]:
        payload = joblib.load(model_dir / manifest["artifacts"][artifact_key])
        lr = payload["model"]
        feat_names: List[str] = list(manifest["features"][feat_key])
        coefs = np.asarray(lr.coef_, dtype=np.float64).ravel()
        intercept = float(np.asarray(lr.intercept_, dtype=np.float64).ravel()[0])
        abs_sum = float(np.sum(np.abs(coefs)))

        rows = [
            {
                "feature": fname,
                "coef": float(w),
                "abs_coef": float(abs(w)),
                "rel_contrib_pct": float(abs(w) / abs_sum * 100.0) if abs_sum > 0 else 0.0,
            }
            for fname, w in zip(feat_names, coefs)
        ]
        out[variant_key] = {
            "df": pd.DataFrame(rows),
            "intercept": intercept,
            "coef_map": {fn: float(w) for fn, w in zip(feat_names, coefs)},
        }

    c4 = out["meta_4feat"]["coef_map"]
    w_vital = c4["p_vital"]
    w_prod = c4["p_vis_x_vital"]
    w_diff = c4["p_vis_minus_vital"]
    const_term = w_vital - w_diff
    p_vis_star = (w_diff - w_vital) / w_prod if abs(w_prod) > 1e-12 else float("nan")
    out["meta_4feat"]["effective_vital_slope"] = {
        "w_vital": w_vital,
        "w_prod": w_prod,
        "w_diff": w_diff,
        "constant_term": float(const_term),
        "p_vis_threshold": float(p_vis_star),
        "slope_at_pvis_0": float(const_term),
        "slope_at_pvis_0_5": float(const_term + 0.5 * w_prod),
        "slope_at_pvis_0_7": float(const_term + 0.7 * w_prod),
        "slope_at_pvis_0_85": float(const_term + 0.85 * w_prod),
    }
    return out


def compute_mixture_mean_and_var(gmm) -> Tuple[np.ndarray, np.ndarray]:
    """diag GaussianMixture の混合平均 μ_d と混合分散 σ_d^2 を計算します。"""
    weights = np.asarray(gmm.weights_, dtype=np.float64)
    weights = weights / np.sum(weights)
    means = np.asarray(gmm.means_, dtype=np.float64)
    covs = np.asarray(gmm.covariances_, dtype=np.float64)
    if covs.ndim == 3:
        covs = np.diagonal(covs, axis1=1, axis2=2)

    mu_mix = np.sum(weights[:, None] * means, axis=0)
    var_mix = np.sum(weights[:, None] * (covs + (means - mu_mix[None, :]) ** 2), axis=0)
    return mu_mix, var_mix


def extract_gmm_separation(
    model_dir: Path,
    manifest: Dict[str, Any],
    artifact_key: str,
    feat_key: str,
) -> Dict[str, Any]:
    """ClassConditionalGMM (gmm_0: k=1, gmm_1: k=2) の Cohen's d および Fisher 判別比を算出します。"""
    payload = joblib.load(model_dir / manifest["artifacts"][artifact_key])
    cc_gmm = payload["gmm"]
    feat_names: List[str] = list(manifest["features"][feat_key])

    mu0, var0 = compute_mixture_mean_and_var(cc_gmm.gmm_0_)
    mu1, var1 = compute_mixture_mean_and_var(cc_gmm.gmm_1_)

    if len(feat_names) != len(mu0):
        raise ValueError(f"GMM feature mismatch ({artifact_key}): manifest={len(feat_names)}, gmm={len(mu0)}")

    pooled_sd = np.sqrt(0.5 * (var0 + var1))
    cohens_d = (mu1 - mu0) / np.where(pooled_sd > 1e-12, pooled_sd, 1.0)
    fisher_ratio = ((mu1 - mu0) ** 2) / np.where((var0 + var1) > 1e-12, (var0 + var1), 1.0)
    fisher_total = float(np.sum(fisher_ratio))
    fisher_share_pct = (fisher_ratio / fisher_total * 100.0) if fisher_total > 0 else np.zeros_like(fisher_ratio)

    rows = [
        {
            "feature": fname,
            "mu_0": float(mu0[i]),
            "var_0": float(var0[i]),
            "mu_1": float(mu1[i]),
            "var_1": float(var1[i]),
            "cohens_d": float(cohens_d[i]),
            "abs_cohens_d": float(abs(cohens_d[i])),
            "direction": "Focus Up (+)" if cohens_d[i] >= 0 else "Focus Down (-)",
            "fisher_ratio": float(fisher_ratio[i]),
            "fisher_share_pct": float(fisher_share_pct[i]),
        }
        for i, fname in enumerate(feat_names)
    ]

    df = pd.DataFrame(rows).sort_values("fisher_ratio", ascending=False).reset_index(drop=True)
    df.insert(0, "rank", np.arange(1, len(df) + 1))

    return {
        "df": df,
        "fisher_total": fisher_total,
        "gmm_0_weights": [float(x) for x in cc_gmm.gmm_0_.weights_],
        "gmm_1_weights": [float(x) for x in cc_gmm.gmm_1_.weights_],
        "gmm_1_means": np.asarray(cc_gmm.gmm_1_.means_, dtype=np.float64).tolist(),
        "gmm_1_vars": np.asarray(cc_gmm.gmm_1_.covariances_, dtype=np.float64).tolist(),
    }
