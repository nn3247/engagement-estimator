"""
メタモデル (Visual + Vital 予測値統合) LOSO-CV 学習・評価・最終推論実行エンジン
(learning/downstream_task/meta_model/runner.py)
"""

from __future__ import annotations
from pathlib import Path
import time
from typing import Dict, List, Optional
import joblib
import numpy as np
import pandas as pd
from sklearn.model_selection import LeaveOneGroupOut

try:
    from ..metrics import (
        compute_fold_metrics,
        compute_oof_and_fold_summary,
        evaluate_oof_by_subject,
        extract_production_metrics_summary,
    )
    from ..temporal_smoothing import apply_causal_temporal_smoothing, resolve_temporal_smoothing_config
    from ..threshold_decision.criteria import find_optimal_threshold, normalize_criterion_name
    from .models import create_meta_model, normalize_meta_model_name
    from .reporter import generate_visualizations, save_markdown_report
except (ImportError, ValueError):
    from downstream_task.metrics import (
        compute_fold_metrics,
        compute_oof_and_fold_summary,
        evaluate_oof_by_subject,
        extract_production_metrics_summary,
    )
    from downstream_task.temporal_smoothing import apply_causal_temporal_smoothing, resolve_temporal_smoothing_config
    from downstream_task.threshold_decision.criteria import find_optimal_threshold, normalize_criterion_name
    from downstream_task.meta_model.models import create_meta_model, normalize_meta_model_name
    from downstream_task.meta_model.reporter import generate_visualizations, save_markdown_report


def run_single_meta_model_loso(
    meta_model_name: str,
    selected_visual_model: str,
    selected_vital_model: str,
    y_pred_visual_oof: np.ndarray,
    y_pred_vital_oof: np.ndarray,
    y_gmm_soft_oof: np.ndarray,
    sample_weight_oof: np.ndarray,
    meta_df: pd.DataFrame,
    window_size: str,
    meta_output_dir: Path,
    cfg: Optional[dict],
    log,
    oof_thresholds: Optional[np.ndarray] = None,
) -> Dict:
    """
    指定された Visual ベースモデルと Vital ベースモデルの OOF 予測値を入力特徴量とし、
    単一のメタモデル (logistic_regression, ridge, lasso, elastic_net) を
    LOSO-CV で学習・評価・保存します。
    """
    canonical_name = normalize_meta_model_name(meta_model_name)

    dt_cfg = cfg.get("downstream_task", {}) if cfg else {}
    loso_cfg = cfg.get("loso_cv", {}) if cfg else {}
    th_cfg = dt_cfg.get("threshold_decision", {})
    ts_cfg = resolve_temporal_smoothing_config(cfg, stage="meta_model")
    ts_tag = (
        f"{ts_cfg['method']}(w={ts_cfg['window']},a={ts_cfg['alpha']})"
        if ts_cfg["active_for_stage"]
        else "none"
    )
    ts_desc = (
        f"{ts_cfg['method']}(window={ts_cfg['window']}, alpha={ts_cfg['alpha']})"
        if ts_cfg["active_for_stage"]
        else "off"
    )

    seed = int(loso_cfg.get("random_state", dt_cfg.get("random_state", 42)))
    save_plots = bool(dt_cfg.get("save_plots", True))
    save_models = bool(dt_cfg.get("save_models", True))

    th_enabled = bool(th_cfg.get("enabled", True))
    th_criterion = normalize_criterion_name(th_cfg.get("default_criterion", "youden_j"))
    th_sr = th_cfg.get("search_range", [0.05, 0.95])
    th_search_range = (float(th_sr[0]), float(th_sr[1]))
    th_search_step = float(th_cfg.get("search_step", 0.005))
    th_use_exact = bool(th_cfg.get("use_exact_curve_points", True))
    th_fallback = float(th_cfg.get("fallback_threshold", 0.5))

    subject_col = "username" if "username" in meta_df.columns else "subject_id"
    label_col = "label" if "label" in meta_df.columns else "label_mean"

    subjects = meta_df[subject_col].astype(str).values
    labels = meta_df[label_col].values.astype(float)
    unique_users = np.unique(subjects)
    n_users = len(unique_users)
    n_samples = len(meta_df)

    feature_names = [
        f"visual_{selected_visual_model}",
        f"vital_{selected_vital_model}",
    ]
    X_meta_all = np.column_stack([
        np.asarray(y_pred_visual_oof, dtype=np.float64),
        np.asarray(y_pred_vital_oof, dtype=np.float64),
    ])
    y_soft_all = np.asarray(y_gmm_soft_oof, dtype=np.float64)
    w_all = np.asarray(sample_weight_oof, dtype=np.float64)

    oof_meta_preds = np.full(n_samples, np.nan, dtype=np.float32)
    fold_thresholds_arr = np.full(n_samples, float(th_fallback), dtype=np.float32)
    fold_records: List[Dict] = []
    fold_models = []
    vis_weights: List[float] = []
    vit_weights: List[float] = []
    intercepts: List[float] = []

    meta_output_dir.mkdir(parents=True, exist_ok=True)
    tag = f"meta_{canonical_name}"

    log.info("-" * 75)
    log.info(
        f"▶ [Meta Model: {canonical_name.upper()}] LOSO-CV 開始 "
        f"(Visual='{selected_visual_model}', Vital='{selected_vital_model}', "
        f"Folds={n_users}, Threshold={th_criterion}, TemporalSmoothing={ts_desc})"
    )
    start_time = time.time()

    logo = LeaveOneGroupOut()
    for fold, (train_idx, test_idx) in enumerate(logo.split(X_meta_all, labels, groups=subjects), 1):
        test_user = str(subjects[test_idx[0]])

        X_tr = X_meta_all[train_idx]
        y_tr = y_soft_all[train_idx]
        w_tr = w_all[train_idx]
        X_te = X_meta_all[test_idx]

        # 学習前決定の最適閾値 th*_k の取得 (未指定時は Train の GMM ソフトラベルから Youden's J で決定)
        if oof_thresholds is not None and np.isfinite(oof_thresholds[test_idx[0]]):
            th_k = float(oof_thresholds[test_idx[0]])
        elif th_enabled:
            th_res = find_optimal_threshold(
                y_true=labels[train_idx],
                y_pred=y_tr,
                criterion=th_criterion,
                search_range=th_search_range,
                search_step=th_search_step,
                use_exact_curve_points=th_use_exact,
                fallback_threshold=th_fallback,
            )
            th_k = float(th_res.optimal_threshold)
        else:
            th_k = float(th_fallback)

        fold_thresholds_arr[test_idx] = th_k

        meta_reg = create_meta_model(
            model_name=canonical_name,
            cfg=cfg,
            random_state=seed,
        )
        meta_reg.fit(
            X=X_tr,
            y=y_tr,
            sample_weight=w_tr,
            feature_names=feature_names,
        )

        y_pred_te = meta_reg.predict(X_te).astype(np.float32)
        if ts_cfg["active_for_stage"]:
            y_pred_te = apply_causal_temporal_smoothing(
                y_pred_te,
                meta_df=meta_df.iloc[test_idx],
                method=ts_cfg["method"],
                window=ts_cfg["window"],
                alpha=ts_cfg["alpha"],
            ).astype(np.float32)
        oof_meta_preds[test_idx] = y_pred_te
        fold_models.append(meta_reg)

        coefs = meta_reg.get_coefficients()
        w_v = float(coefs.get(feature_names[0], 0.0))
        w_b = float(coefs.get(feature_names[1], 0.0))
        b_0 = float(coefs.get("intercept", 0.0))
        vis_weights.append(w_v)
        vit_weights.append(w_b)
        intercepts.append(b_0)

        f_metrics = compute_fold_metrics(
            fold=fold,
            test_user=test_user,
            y_true=labels[test_idx],
            y_pred=y_pred_te,
            threshold=th_k,
        )
        f_metrics["visual_weight"] = round(w_v, 4)
        f_metrics["vital_weight"] = round(w_b, 4)
        f_metrics["intercept"] = round(b_0, 4)
        fold_records.append(f_metrics)

        auc_str = f"{f_metrics['roc_auc']:.3f}" if pd.notna(f_metrics["roc_auc"]) else "N/A"
        pr_str = f"{f_metrics['pr_auc']:.3f}" if pd.notna(f_metrics["pr_auc"]) else "N/A"
        r_str = f"{f_metrics['pearson_r']:.3f}" if pd.notna(f_metrics["pearson_r"]) else "N/A"
        bacc_str = f"{f_metrics['balanced_acc']:.3f}" if pd.notna(f_metrics["balanced_acc"]) else "N/A"
        log.info(
            f"  Fold [{fold:2d}/{n_users:2d}] User: {test_user:<13} | "
            f"th*: {th_k:.3f} | MAE: {f_metrics['mae']:.4f} | r: {r_str} | "
            f"B-Acc: {bacc_str} | AUC: {auc_str} | PR-AUC: {pr_str} | "
            f"w_vis={w_v:.3f}, w_vital={w_b:.3f}"
        )

    elapsed = time.time() - start_time

    eval_res = compute_oof_and_fold_summary(
        y_true_all=labels,
        y_pred_all=oof_meta_preds,
        fold_records=fold_records,
        threshold=fold_thresholds_arr,
    )
    fold_df = eval_res["fold_df"]
    stats_dict = eval_res["stats_dict"]

    mean_vis_w = float(np.mean(vis_weights)) if vis_weights else 0.0
    mean_vit_w = float(np.mean(vit_weights)) if vit_weights else 0.0
    mean_intercept = float(np.mean(intercepts)) if intercepts else 0.0

    log.info(
        f"✅ [Meta Model: {canonical_name.upper()}] 完了 ({elapsed:.2f}s) | "
        f"Mean th*={eval_res['optimal_threshold_mean']:.4f} | "
        f"BalancedAcc={eval_res['balanced_acc']:.4f} | F1-Macro={eval_res['f1_macro']:.4f} | "
        f"ROC-AUC={eval_res['roc_auc']:.4f} | PR-AUC={eval_res['pr_auc']:.4f} | "
        f"Pearson r={eval_res['pearson_r']:.4f} | MAE={eval_res['mae']:.4f} | "
        f"MeanWeights=(vis:{mean_vis_w:.3f}, vital:{mean_vit_w:.3f})"
    )

    # 1. Fold別詳細 CSV 保存
    fold_csv = meta_output_dir / f"loso_{tag}_folds.csv"
    fold_df.to_csv(fold_csv, index=False)

    # 2. OOF 最終予測値 CSV 保存 (学習前決定の最適閾値 th*_k による二値判定を含む)
    oof_df = meta_df.copy()
    oof_df["y_gmm_soft_oof"] = y_gmm_soft_oof
    oof_df[f"y_pred_visual_{selected_visual_model}"] = y_pred_visual_oof
    oof_df[f"y_pred_vital_{selected_vital_model}"] = y_pred_vital_oof
    oof_df["optimal_threshold"] = fold_thresholds_arr
    oof_df["threshold_criterion"] = th_criterion
    oof_df["y_pred_oof"] = oof_meta_preds
    oof_df["y_pred_binary"] = (oof_meta_preds >= fold_thresholds_arr).astype(int)
    oof_df["temporal_smoothing"] = ts_tag
    oof_csv = meta_output_dir / f"loso_{tag}_oof_predictions.csv"
    oof_df.to_csv(oof_csv, index=False)

    # 3. メタモデルの保存 (全データ学習済み最終メタモデル + Fold別モデル群 + 最適閾値情報)
    model_path = meta_output_dir / f"{canonical_name}_model.joblib"
    if save_models:
        final_meta_reg = create_meta_model(
            model_name=canonical_name,
            cfg=cfg,
            random_state=seed,
        )
        final_meta_reg.fit(
            X=X_meta_all,
            y=y_soft_all,
            sample_weight=w_all,
            feature_names=feature_names,
        )
        extra_meta = {
            "meta_model_name": canonical_name,
            "window_size": window_size,
            "selected_visual_model": selected_visual_model,
            "selected_vital_model": selected_vital_model,
            "threshold_criterion": th_criterion,
            "temporal_smoothing": ts_cfg,
            "mean_optimal_threshold": eval_res["optimal_threshold_mean"],
            "std_optimal_threshold": eval_res["optimal_threshold_std"],
            "final_coefficients": final_meta_reg.get_coefficients(),
            "mean_fold_coefficients": {
                "visual_weight": mean_vis_w,
                "vital_weight": mean_vit_w,
                "intercept": mean_intercept,
            },
            "fold_models": [
                {
                    "fold": int(r["fold"]),
                    "test_user": r["test_user"],
                    "optimal_threshold": float(r["optimal_threshold"]),
                    "estimator": m.model,
                    "coefficients": m.get_coefficients(),
                }
                for r, m in zip(fold_records, fold_models)
            ],
            "metrics": {
                "optimal_threshold_mean": eval_res["optimal_threshold_mean"],
                "optimal_threshold_std": eval_res["optimal_threshold_std"],
                "roc_auc": eval_res["roc_auc"],
                "pr_auc": eval_res["pr_auc"],
                "pearson_r": eval_res["pearson_r"],
                "spearman_rho": eval_res["spearman_rho"],
                "mae": eval_res["mae"],
                "rmse": eval_res["rmse"],
                "r2": eval_res["r2"],
                "accuracy": eval_res["accuracy"],
                "balanced_acc": eval_res["balanced_acc"],
                "f1_macro": eval_res["f1_macro"],
            },
        }
        final_meta_reg.save(model_path, extra_metadata=extra_meta)
        log.info(f"💾 学習済みメタモデルを保存しました: {model_path}")

    # 4. 可視化プロット保存
    plot_path = None
    if save_plots:
        plot_path = generate_visualizations(
            output_dir=meta_output_dir,
            y_true=labels,
            y_pred=oof_meta_preds,
            fold_df=fold_df,
            model_name=tag,
            mae=eval_res["mae"],
            rmse=eval_res["rmse"],
            r2=eval_res["r2"],
            r_val=eval_res["pearson_r"],
            acc=eval_res["accuracy"],
            balanced_acc=eval_res["balanced_acc"],
            auc=eval_res["roc_auc"],
            pr_auc=eval_res["pr_auc"],
            log=log,
            threshold=fold_thresholds_arr,
        )

    # 5. 個別 Markdown レポート保存
    report_path = save_markdown_report(
        output_dir=meta_output_dir,
        window_size=window_size,
        model_name=tag,
        n_users=n_users,
        mae=eval_res["mae"],
        rmse=eval_res["rmse"],
        r2=eval_res["r2"],
        r_val=eval_res["pearson_r"],
        rho_val=eval_res["spearman_rho"],
        acc=eval_res["accuracy"],
        balanced_acc=eval_res["balanced_acc"],
        auc=eval_res["roc_auc"],
        pr_auc=eval_res["pr_auc"],
        f1_macro=eval_res["f1_macro"],
        stats_dict=stats_dict,
        fold_df=fold_df,
        log=log,
        threshold_criterion=th_criterion,
    )

    eval_res.update({
        "model_name": canonical_name,
        "selected_visual_model": selected_visual_model,
        "selected_vital_model": selected_vital_model,
        "visual_weight": mean_vis_w,
        "vital_weight": mean_vit_w,
        "intercept": mean_intercept,
        "oof_preds": oof_meta_preds,
        "oof_thresholds": fold_thresholds_arr,
        "oof_csv": str(oof_csv),
        "model_path": str(model_path) if save_models else None,
        "plot_path": str(plot_path) if plot_path else None,
        "report_path": str(report_path),
    })
    return eval_res


META_2FEAT_NAMES: List[str] = ["p_vis", "p_vital"]
META_4FEAT_NAMES: List[str] = ["p_vis", "p_vital", "p_vis_x_vital", "p_vis_minus_vital"]


def build_meta_interaction_features(
    p_vis: np.ndarray,
    p_vital: np.ndarray,
    variant: str = "4feat",
) -> np.ndarray:
    """
    Visual / Vital 予測確率配列から Meta Model 用の特徴量行列 (2変数 または 4変数交互作用版) を構築します。
    """
    pv = np.asarray(p_vis, dtype=np.float64).ravel()
    pb = np.asarray(p_vital, dtype=np.float64).ravel()
    if str(variant).lower().startswith("2"):
        return np.column_stack([pv, pb])
    return np.column_stack([pv, pb, pv * pb, pv - pb])


def run_production_p7a_meta_loso(
    X_meta: np.ndarray,
    fnames: List[str],
    meta_df: pd.DataFrame,
    oof_gmm_soft_vis: np.ndarray,
    oof_sample_weight: np.ndarray,
    oof_thresholds: np.ndarray,
    cfg_loso: dict,
    seed: int,
    ema_method: str,
    ema_alpha: float,
) -> tuple[Dict[str, float], Dict]:
    """
    Production P7-A 用の Meta Model (LogisticRegression) LOSO-CV 検証を実行します。
    """
    subject_col = "username" if "username" in meta_df.columns else "subject_id"
    label_col = "label" if "label" in meta_df.columns else "label_mean"
    subjects = meta_df[subject_col].astype(str).values
    labels = meta_df[label_col].values.astype(float)
    n_samples = len(meta_df)

    logo = LeaveOneGroupOut()
    oof_m = np.full(n_samples, np.nan, dtype=np.float32)
    fold_coefs: List[Dict[str, float]] = []

    for train_idx, test_idx in logo.split(X_meta, labels, groups=subjects):
        mreg = create_meta_model("logistic_regression", cfg=cfg_loso, random_state=seed)
        mreg.fit(
            X=X_meta[train_idx],
            y=oof_gmm_soft_vis[train_idx],
            sample_weight=oof_sample_weight[train_idx],
            feature_names=fnames,
        )
        fold_coefs.append(mreg.get_coefficients())
        yp = mreg.predict(X_meta[test_idx]).astype(np.float32)
        yp = apply_causal_temporal_smoothing(
            yp, meta_df=meta_df.iloc[test_idx], method=ema_method, window=3, alpha=ema_alpha
        ).astype(np.float32)
        oof_m[test_idx] = yp

    eval_m = evaluate_oof_by_subject(oof_m, meta_df, oof_thresholds)
    coef_stats: Dict[str, Dict[str, float]] = {}
    for k in list(fnames) + ["intercept"]:
        vals = [float(c.get(k, 0.0)) for c in fold_coefs]
        coef_stats[k] = {
            "mean": round(float(np.mean(vals)), 6),
            "std": round(float(np.std(vals, ddof=1)), 6),
        }
    return extract_production_metrics_summary(eval_m), coef_stats


def train_and_save_production_p7a_meta(
    output_dir: Path,
    oof_vis_ema: np.ndarray,
    oof_vit_ema: np.ndarray,
    oof_gmm_soft_vis: np.ndarray,
    oof_sample_weight: np.ndarray,
    meta_df: pd.DataFrame,
    oof_thresholds: np.ndarray,
    mean_optimal_threshold: float,
    cfg_loso: dict,
    window_size: str,
    seed: int,
    ema_target: str,
    ema_method: str,
    ema_alpha: float,
) -> Dict:
    """
    Production P7-A 用の Meta Model (2変数版 & 4変数交互作用版 LogisticRegression) の
    LOSO-CV 検証および本番モデル保存を実行します。
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    X_meta_2f = build_meta_interaction_features(oof_vis_ema, oof_vit_ema, variant="2feat")
    X_meta_4f = build_meta_interaction_features(oof_vis_ema, oof_vit_ema, variant="4feat")

    metrics_2f, loso_coefs_2f = run_production_p7a_meta_loso(
        X_meta=X_meta_2f,
        fnames=META_2FEAT_NAMES,
        meta_df=meta_df,
        oof_gmm_soft_vis=oof_gmm_soft_vis,
        oof_sample_weight=oof_sample_weight,
        oof_thresholds=oof_thresholds,
        cfg_loso=cfg_loso,
        seed=seed,
        ema_method=ema_method,
        ema_alpha=ema_alpha,
    )
    metrics_4f, loso_coefs_4f = run_production_p7a_meta_loso(
        X_meta=X_meta_4f,
        fnames=META_4FEAT_NAMES,
        meta_df=meta_df,
        oof_gmm_soft_vis=oof_gmm_soft_vis,
        oof_sample_weight=oof_sample_weight,
        oof_thresholds=oof_thresholds,
        cfg_loso=cfg_loso,
        seed=seed,
        ema_method=ema_method,
        ema_alpha=ema_alpha,
    )

    meta_2f = create_meta_model("logistic_regression", cfg=cfg_loso, random_state=seed)
    meta_2f.fit(
        X=X_meta_2f,
        y=oof_gmm_soft_vis,
        sample_weight=oof_sample_weight,
        feature_names=META_2FEAT_NAMES,
    )
    meta_2f_path = output_dir / "meta_logreg_2feat.joblib"
    meta_2f.save(
        meta_2f_path,
        extra_metadata={
            "production_pattern": "P7-A",
            "variant": "2feat",
            "window_size": window_size,
            "optimal_threshold": mean_optimal_threshold,
            "temporal_smoothing": {
                "enabled": True,
                "target": ema_target,
                "method": ema_method,
                "alpha": ema_alpha,
            },
            "production_coefficients": meta_2f.get_coefficients(),
            "loso_fold_coefficients": loso_coefs_2f,
            "loso_metrics": metrics_2f,
        },
    )

    meta_4f = create_meta_model("logistic_regression", cfg=cfg_loso, random_state=seed)
    meta_4f.fit(
        X=X_meta_4f,
        y=oof_gmm_soft_vis,
        sample_weight=oof_sample_weight,
        feature_names=META_4FEAT_NAMES,
    )
    meta_4f_path = output_dir / "meta_logreg_4feat.joblib"
    meta_4f.save(
        meta_4f_path,
        extra_metadata={
            "production_pattern": "P7-A",
            "variant": "4feat_interaction",
            "window_size": window_size,
            "optimal_threshold": mean_optimal_threshold,
            "temporal_smoothing": {
                "enabled": True,
                "target": ema_target,
                "method": ema_method,
                "alpha": ema_alpha,
            },
            "production_coefficients": meta_4f.get_coefficients(),
            "loso_fold_coefficients": loso_coefs_4f,
            "loso_metrics": metrics_4f,
        },
    )

    return {
        "metrics_2feat": metrics_2f,
        "metrics_4feat": metrics_4f,
        "loso_coefs_2feat": loso_coefs_2f,
        "loso_coefs_4feat": loso_coefs_4f,
        "meta_2feat_coefs": {k: round(float(v), 6) for k, v in meta_2f.get_coefficients().items()},
        "meta_4feat_coefs": {k: round(float(v), 6) for k, v in meta_4f.get_coefficients().items()},
        "meta_2feat_path": meta_2f_path,
        "meta_4feat_path": meta_4f_path,
    }
