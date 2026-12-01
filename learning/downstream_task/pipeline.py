"""
下流タスク 3段階 (Step 7-0: 学習前 閾値決定 [Youden's J] ➔ Step 7-1: Base Model [Visual/Vital] ➔ Step 7-2: Meta Model) 統合パイプライン
(learning/downstream_task/pipeline.py)
"""

from __future__ import annotations
import argparse
import copy
from datetime import datetime, timezone
import json
import logging
from pathlib import Path
import sys
import time
from typing import Dict, List, Optional, Sequence, Tuple, Union
import joblib
import numpy as np
import pandas as pd

_CURRENT_DIR = Path(__file__).resolve().parent
_LEARNING_ROOT = _CURRENT_DIR.parent
for _p in (_CURRENT_DIR, _LEARNING_ROOT):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

try:
    from config_loader import load_config, log
except ImportError:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    log = logging.getLogger("downstream_task")

    def load_config(cfg_file: str = "config.yaml") -> dict:
        return {}

try:
    from .threshold_decision import (
        ThresholdDecisionPipeline,
        SUPPORTED_THRESHOLD_CRITERIA,
        summarize_fold_thresholds,
    )
    from .base_model import (
        BaseModelPipeline,
        DEFAULT_BASE_MODELS,
        create_base_model,
        prepare_loso_folds,
        run_production_p7a_base_loso,
        train_and_save_production_p7a_base,
    )
    from .meta_model import (
        META_2FEAT_NAMES,
        META_4FEAT_NAMES,
        MetaModelPipeline,
        DEFAULT_META_MODELS,
        build_meta_interaction_features,
        create_meta_model,
        train_and_save_production_p7a_meta,
    )
    from .data_loader import (
        VITAL_7D_FEATURES,
        assemble_visual_and_vital_features,
        load_production_p7a_dataset,
        standardize_subject_wise,
    )
    from .pls import DualStreamPLS
    from .temporal_smoothing import apply_causal_temporal_smoothing
except (ImportError, ValueError):
    from downstream_task.threshold_decision import (
        ThresholdDecisionPipeline,
        SUPPORTED_THRESHOLD_CRITERIA,
        summarize_fold_thresholds,
    )
    from downstream_task.base_model import (
        BaseModelPipeline,
        DEFAULT_BASE_MODELS,
        create_base_model,
        prepare_loso_folds,
        run_production_p7a_base_loso,
        train_and_save_production_p7a_base,
    )
    from downstream_task.meta_model import (
        META_2FEAT_NAMES,
        META_4FEAT_NAMES,
        MetaModelPipeline,
        DEFAULT_META_MODELS,
        build_meta_interaction_features,
        create_meta_model,
        train_and_save_production_p7a_meta,
    )
    from downstream_task.data_loader import (
        VITAL_7D_FEATURES,
        assemble_visual_and_vital_features,
        load_production_p7a_dataset,
        standardize_subject_wise,
    )
    from downstream_task.pls import DualStreamPLS
    from downstream_task.temporal_smoothing import apply_causal_temporal_smoothing


DEFAULT_DOWNSTREAM_MODELS = DEFAULT_BASE_MODELS


class DownstreamTaskPipeline:
    """
    下流タスク LOSO-CV 学習前閾値決定 + 2段階学習・推論パイプライン:
      0. ThresholdDecisionPipeline : 学習前に各 LOSO Fold の Train データ (GMM ソフトラベル & 正解ラベル) から
                                     Balanced Accuracy 最大化 (Youden's J Index: `youden_j`) で最適閾値 th*_k を決定
      1. BaseModelPipeline         : 決定された最適閾値 th*_k を設定し、visual, vital 各モダリティで
                                     5モデル (RF, XGB, LGBM, CatBoost, AdaBoost) を Early Stopping 付きで学習・評価・保存
      2. MetaModelPipeline         : 決定された最適閾値 th*_k を設定し、選択された visual, vital モデルを用いて
                                     4種のメタモデル (LogisticRegression, Ridge, Lasso, ElasticNet) を学習・評価・最終推論
    """

    def __init__(self, cfg: Optional[dict] = None):
        if cfg is None:
            cfg = load_config()
        self.cfg = cfg
        self.downstream_cfg = cfg.get("downstream_task", {})
        self.th_cfg = self.downstream_cfg.get("threshold_decision", {})
        self.threshold_pipeline = ThresholdDecisionPipeline(cfg)
        self.base_pipeline = BaseModelPipeline(cfg)
        self.meta_pipeline = MetaModelPipeline(cfg)

    def run_threshold_decision(
        self,
        criteria: Optional[Sequence[str]] = None,
        weights: Optional[Union[Tuple[float, float], List[float]]] = None,
        covariance_type: Optional[str] = None,
        apply_subject_norm: Optional[bool] = None,
    ) -> Dict:
        """Step 7-0: 学習前に Balanced Accuracy 最大化 (Youden's J Index) で各 Fold の最適閾値を決定・保存"""
        return self.threshold_pipeline.run(
            criteria=criteria,
            weights=weights,
            covariance_type=covariance_type,
            apply_subject_norm=apply_subject_norm,
        )

    def run_base_models(
        self,
        modalities: Optional[Sequence[str]] = None,
        models: Optional[Sequence[str]] = None,
        weights: Optional[Union[Tuple[float, float], List[float]]] = None,
        covariance_type: Optional[str] = None,
        apply_subject_norm: Optional[bool] = None,
        precomputed_folds: Optional[Dict] = None,
    ):
        """Step 7-1: 学習前に決定された最適閾値 th*_k を用いて Visual / Vital ベースモデル群を学習・評価・保存"""
        if precomputed_folds is None and bool(self.th_cfg.get("enabled", True)):
            precomputed_folds = self.run_threshold_decision(
                weights=weights,
                covariance_type=covariance_type,
                apply_subject_norm=apply_subject_norm,
            )
        return self.base_pipeline.run(
            modalities=modalities,
            models=models,
            weights=weights,
            covariance_type=covariance_type,
            apply_subject_norm=apply_subject_norm,
            precomputed_folds=precomputed_folds,
        )

    def run_meta_models(
        self,
        models: Optional[Sequence[str]] = None,
        visual_model: Optional[str] = None,
        vital_model: Optional[str] = None,
    ):
        """Step 7-2: 選択されたベースモデルと最適閾値 th*_k を用いてメタモデル群を学習・評価・最終推論"""
        return self.meta_pipeline.run(
            models=models,
            visual_model=visual_model,
            vital_model=vital_model,
        )

    def run_downstream_task(
        self,
        stage: str = "all",
        modalities: Optional[Sequence[str]] = None,
        base_models: Optional[Sequence[str]] = None,
        meta_models: Optional[Sequence[str]] = None,
        visual_model: Optional[str] = None,
        vital_model: Optional[str] = None,
        threshold_criteria: Optional[Sequence[str]] = None,
        weights: Optional[Union[Tuple[float, float], List[float]]] = None,
        covariance_type: Optional[str] = None,
        apply_subject_norm: Optional[bool] = None,
        models: Optional[Sequence[str]] = None,
        skip_train: bool = False,
        **kwargs,
    ) -> Dict:
        """
        指定ステージ ("threshold_decision", "base_model", "meta_model", "production_p7a", または "all") に応じて実行します。
        学習実行時 ("all" や "base_model") は必ず学習前に Step 7-0: Threshold Decision (Youden's J) を実行します。
        """
        stage_norm = (stage or self.downstream_cfg.get("default_stage", "all")).lower().strip()
        results: Dict = {}
        th_res: Optional[Dict] = None

        if stage_norm in ("production_p7a", "p7a"):
            out_dir = self.run_production_p7a(skip_train=skip_train)
            results["production_p7a"] = {"output_dir": str(out_dir)}
            return results

        th_enabled = bool(self.th_cfg.get("enabled", True))
        explicit_th_stage = stage_norm in ("threshold_decision", "threshold", "th")
        run_base = stage_norm in (
            "all",
            "base", "base_model", "base_models",
            "downstream_task", "downstream", "loso_cv", "loso",
        )
        run_meta = stage_norm in (
            "all",
            "meta", "meta_model", "meta_models",
            "downstream_task", "downstream", "loso_cv", "loso",
        )
        run_th = explicit_th_stage or (run_base and th_enabled)

        if run_th:
            th_res = self.run_threshold_decision(
                criteria=threshold_criteria,
                weights=weights,
                covariance_type=covariance_type,
                apply_subject_norm=apply_subject_norm,
            )
            results["threshold_decision"] = th_res

        if run_base:
            df_base = self.run_base_models(
                modalities=modalities,
                models=base_models or models,
                weights=weights,
                covariance_type=covariance_type,
                apply_subject_norm=apply_subject_norm,
                precomputed_folds=th_res,
            )
            results["base_model"] = df_base

        if run_meta:
            df_meta = self.run_meta_models(
                models=meta_models,
                visual_model=visual_model,
                vital_model=vital_model,
            )
            results["meta_model"] = df_meta

        return results

    def build_and_save_production_p7a(self) -> Path:
        """
        本番モデル一式 (Production P7-A: y_soft_vital + 因果EMA both alpha=0.5 + LogReg 2feat/4feat)
        のリークフリー LOSO-CV 検証および全被験者データ学習・保存を実行します。
        """
        cfg = copy.deepcopy(self.cfg)
        dt_cfg = cfg.get("downstream_task", {})
        p7a_cfg = dt_cfg.get("production_p7a", {})
        ts_cfg = dt_cfg.get("temporal_smoothing", {})

        window_size = str(cfg.get("dataset", {}).get("window_size", "15s"))
        ema_alpha = float(ts_cfg.get("alpha", 0.5))
        ema_target = str(ts_cfg.get("target", "both"))
        ema_method = str(ts_cfg.get("method", "ema"))
        seed = int(cfg.get("loso_cv", {}).get("random_state", dt_cfg.get("random_state", 42)))
        imbalance_penalty = float(dt_cfg.get("imbalance_penalty", 4.0))

        learning_root = _LEARNING_ROOT
        raw_hr_dir = Path(p7a_cfg.get("data_dir", f"hr_only/data/windowed/{window_size}"))
        hr_dir = raw_hr_dir if raw_hr_dir.is_absolute() else (learning_root / raw_hr_dir)
        raw_out_dir = Path(p7a_cfg.get("output_dir", f"models/{window_size}/production_p7a"))
        output_dir = raw_out_dir if raw_out_dir.is_absolute() else (learning_root / raw_out_dir)
        output_dir.mkdir(parents=True, exist_ok=True)

        vital_feats = list(dt_cfg.get("base_model", {}).get("vital_selected_features") or VITAL_7D_FEATURES)
        vital_xgb_overrides = dict(
            p7a_cfg.get("vital_xgboost_params", {"max_depth": 2, "n_estimators": 50, "reg_lambda": 5.0})
        )

        log.info("=" * 78)
        log.info(f"🚀 [Production P7-A Build] Window={window_size} | Data={hr_dir}")
        log.info(f"   Output Dir : {output_dir}")
        log.info(f"   Smoothing  : method={ema_method}, target={ema_target}, alpha={ema_alpha}")
        log.info(f"   Vital XGB  : ES=disabled, overrides={vital_xgb_overrides}")
        log.info("=" * 78)

        quiet_log = logging.getLogger("production_p7a_quiet")
        quiet_log.setLevel(logging.WARNING)
        if not quiet_log.handlers:
            quiet_log.addHandler(logging.NullHandler())

        emb_vis, emb_bio, meta_df, explicit_feats, explicit_names = load_production_p7a_dataset(
            hr_dir=hr_dir, learning_root=learning_root, window_size=window_size, log=log
        )
        subjects = meta_df["username"].astype(str).values
        labels = meta_df["label"].values.astype(float)
        n_samples = len(meta_df)
        n_users = int(meta_df["username"].nunique())

        cfg_loso = copy.deepcopy(cfg)
        cfg_loso["clustering"]["gmm"]["mode"] = "class_conditional"
        cfg_loso["clustering"]["gmm"]["prior_mode"] = "balanced"
        cfg_loso["downstream_task"]["gmm_mode"] = "class_conditional"
        cfg_loso["downstream_task"]["base_model"]["vital_selected_features"] = vital_feats

        folds, vis_feat_names, vit_feat_names, oof_gmm_soft_vis, oof_sample_weight = prepare_loso_folds(
            emb_vis=emb_vis,
            emb_bio=emb_bio,
            meta_df=meta_df,
            explicit_feats=explicit_feats,
            explicit_names=explicit_names,
            cfg=cfg_loso,
            log=quiet_log,
            n_vis_pls=3,
            n_bio_pls=3,
            cov_type="full",
            weights=(1.0, 0.0),
            apply_subject_norm=True,
        )
        oof_thresholds, mean_optimal_threshold, std_optimal_threshold = summarize_fold_thresholds(
            folds, n_samples
        )

        cfg_vit = copy.deepcopy(cfg_loso)
        cfg_vit["downstream_task"]["base_model"]["early_stopping"]["enabled"] = False
        cfg_vit["downstream_task"]["base_model"]["xgboost_params"].update(vital_xgb_overrides)

        base_res = run_production_p7a_base_loso(
            folds=folds,
            vis_feat_names=vis_feat_names,
            vit_feat_names=vit_feat_names,
            meta_df=meta_df,
            oof_thresholds=oof_thresholds,
            cfg_loso=cfg_loso,
            cfg_vit=cfg_vit,
            seed=seed,
            imbalance_penalty=imbalance_penalty,
            ema_method=ema_method,
            ema_alpha=ema_alpha,
        )

        meta_res = train_and_save_production_p7a_meta(
            output_dir=output_dir,
            oof_vis_ema=base_res["oof_vis_ema"],
            oof_vit_ema=base_res["oof_vit_ema"],
            oof_gmm_soft_vis=oof_gmm_soft_vis,
            oof_sample_weight=oof_sample_weight,
            meta_df=meta_df,
            oof_thresholds=oof_thresholds,
            mean_optimal_threshold=mean_optimal_threshold,
            cfg_loso=cfg_loso,
            window_size=window_size,
            seed=seed,
            ema_target=ema_target,
            ema_method=ema_method,
            ema_alpha=ema_alpha,
        )

        loso_metrics = dict(base_res["base_loso_metrics"])
        loso_metrics["meta_logreg_2feat_ema"] = meta_res["metrics_2feat"]
        loso_metrics["meta_logreg_4feat_ema"] = meta_res["metrics_4feat"]

        log.info(
            f"✓ [LOSO-CV Verified] Visual(EMA) AUC={loso_metrics['visual_ema']['roc_auc_oof']:.4f} | "
            f"Vital(EMA) AUC={loso_metrics['vital_ema']['roc_auc_oof']:.4f} | "
            f"Meta-2f(EMA) AUC={loso_metrics['meta_logreg_2feat_ema']['roc_auc_oof']:.4f} "
            f"(B-Acc={loso_metrics['meta_logreg_2feat_ema']['balanced_acc']*100:.2f}%) | "
            f"Meta-4f(EMA) AUC={loso_metrics['meta_logreg_4feat_ema']['roc_auc_oof']:.4f} "
            f"(B-Acc={loso_metrics['meta_logreg_4feat_ema']['balanced_acc']*100:.2f}%)"
        )

        log.info(f"▶ 全{n_users}名データで本番モデル一式を学習・保存します...")
        vis_all_norm = standardize_subject_wise(emb_vis, subjects)
        bio_all_norm = standardize_subject_wise(emb_bio, subjects)
        pls_model = DualStreamPLS(n_vis=3, n_bio=3, scale=True).fit(vis_all_norm, bio_all_norm, labels)
        pls_path = output_dir / "pls_model.joblib"
        joblib.dump(
            {
                "pls_model": pls_model,
                "n_vis": 3,
                "n_bio": 3,
                "apply_subject_norm_before_pls": True,
                "target": "task_label_y",
                "n_samples": n_samples,
                "n_users": n_users,
            },
            pls_path,
        )

        vis_pls_all, X_vis_all, X_vit_all = assemble_visual_and_vital_features(
            pls_model=pls_model,
            emb_vis=emb_vis,
            emb_bio=emb_bio,
            explicit_feats=explicit_feats,
            explicit_names=explicit_names,
            subjects=subjects,
            vital_feature_names=vit_feat_names,
            apply_subject_norm=True,
        )

        train_and_save_production_p7a_base(
            output_dir=output_dir,
            vis_pls_all=vis_pls_all,
            X_vis_all=X_vis_all,
            X_vit_all=X_vit_all,
            vis_feat_names=vis_feat_names,
            vit_feat_names=vit_feat_names,
            labels=labels,
            vis_best_iters=base_res["vis_best_iters"],
            base_loso_metrics=base_res["base_loso_metrics"],
            cfg_loso=cfg_loso,
            cfg_vit=cfg_vit,
            window_size=window_size,
            seed=seed,
            imbalance_penalty=imbalance_penalty,
            vital_xgb_overrides=vital_xgb_overrides,
        )

        manifest = {
            "pattern": "P7-A (y_soft_vital + Causal EMA both alpha=0.5 + LogReg 2feat & 4feat)",
            "created_at_utc": datetime.now(timezone.utc).isoformat(),
            "window_size": window_size,
            "dataset": {
                "source_dir": str(hr_dir),
                "n_samples": n_samples,
                "n_users": n_users,
                "ts2vec_vital_input": "bpm_diff (1ch)",
            },
            "preprocessing": {
                "pre_pls_subject_wise_zscore": True,
                "explicit_subject_wise_zscore": True,
                "pls_target": "task_label_y",
                "n_vis_pls": 3,
                "n_bio_pls": 3,
            },
            "temporal_smoothing": {
                "enabled": True,
                "target": ema_target,
                "method": ema_method,
                "alpha": ema_alpha,
            },
            "decision_threshold": {
                "criterion": "youden_j",
                "optimal_threshold_mean": round(mean_optimal_threshold, 6),
                "optimal_threshold_std": round(std_optimal_threshold, 6),
            },
            "features": {
                "gmm_visual": ["vis_pls_1", "vis_pls_2", "vis_pls_3"],
                "gmm_vital": vit_feat_names,
                "base_visual_rf": vis_feat_names,
                "base_vital_xgb": vit_feat_names,
                "meta_logreg_2feat": META_2FEAT_NAMES,
                "meta_logreg_4feat": META_4FEAT_NAMES,
            },
            "artifacts": {
                "pls_model": "pls_model.joblib",
                "gmm_visual": "gmm_visual.joblib",
                "gmm_vital": "gmm_vital.joblib",
                "base_visual_rf": "base_visual_rf.joblib",
                "base_vital_xgb": "base_vital_xgb.joblib",
                "meta_logreg_2feat": "meta_logreg_2feat.joblib",
                "meta_logreg_4feat": "meta_logreg_4feat.joblib",
                "manifest": "model_manifest.json",
            },
            "meta_weights": {
                "meta_logreg_2feat": {
                    "full_oof_fit": meta_res["meta_2feat_coefs"],
                    "loso_16fold_mean_std": meta_res["loso_coefs_2feat"],
                },
                "meta_logreg_4feat": {
                    "full_oof_fit": meta_res["meta_4feat_coefs"],
                    "loso_16fold_mean_std": meta_res["loso_coefs_4feat"],
                },
            },
            "loso_cv_metrics": loso_metrics,
        }
        manifest_path = output_dir / "model_manifest.json"
        manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
        log.info(f"💾 本番モデル一式 (計8ファイル) を保存しました: {output_dir}")
        return output_dir

    def run_production_p7a(self, skip_train: bool = False) -> Path:
        """
        Production P7-A 本番モデル構築および保存済みアーティファクトからのスモークテストを実行します。
        """
        p7a_cfg = self.downstream_cfg.get("production_p7a", {})
        window_size = str(self.cfg.get("dataset", {}).get("window_size", "15s"))
        raw_out = Path(p7a_cfg.get("output_dir", f"models/{window_size}/production_p7a"))
        out_dir = raw_out if raw_out.is_absolute() else (_LEARNING_ROOT / raw_out)

        if not skip_train:
            out_dir = self.build_and_save_production_p7a()

        raw_hr = Path(p7a_cfg.get("data_dir", f"hr_only/data/windowed/{window_size}"))
        hr_dir = raw_hr if raw_hr.is_absolute() else (_LEARNING_ROOT / raw_hr)
        quiet_log = logging.getLogger("production_p7a_smoke_quiet")
        quiet_log.setLevel(logging.WARNING)
        if not quiet_log.handlers:
            quiet_log.addHandler(logging.NullHandler())

        emb_vis, emb_bio, meta_df, exp_feats, exp_names = load_production_p7a_dataset(
            hr_dir=hr_dir, learning_root=_LEARNING_ROOT, window_size=window_size, log=quiet_log
        )

        sample_users = meta_df["username"].astype(str).unique()[:2]
        mask = meta_df["username"].astype(str).isin(sample_users).values
        preds = run_production_p7a_inference(
            model_dir=out_dir,
            emb_vis=emb_vis[mask],
            emb_bio=emb_bio[mask],
            explicit_feats=exp_feats[mask],
            explicit_names=exp_names,
            meta_df=meta_df.loc[mask].reset_index(drop=True),
        )

        for k, arr in preds.items():
            assert len(arr) == int(mask.sum()), f"{k}: length mismatch"
            assert np.all(np.isfinite(arr)), f"{k}: contains NaN/Inf"
            assert float(np.min(arr)) >= 0.0 and float(np.max(arr)) <= 1.0, f"{k}: out of [0, 1]"
            log.info(
                f"  [SmokeTest] {k:<18}: shape={arr.shape}, min={float(arr.min()):.4f}, "
                f"mean={float(arr.mean()):.4f}, max={float(arr.max()):.4f}"
            )

        gmm_vis_obj = joblib.load(out_dir / "gmm_visual.joblib")
        gmm_vit_obj = joblib.load(out_dir / "gmm_vital.joblib")
        assert hasattr(gmm_vis_obj["gmm"], "predict_proba") and hasattr(gmm_vit_obj["gmm"], "predict_proba")
        log.info("✅ PRODUCTION_P7A_SMOKE_TEST_PASSED")
        return out_dir

    run_all = run_downstream_task
    run_loso_regression = run_downstream_task


def run_production_p7a_inference(
    model_dir: Path,
    emb_vis: np.ndarray,
    emb_bio: np.ndarray,
    explicit_feats: np.ndarray,
    explicit_names: List[str],
    meta_df: pd.DataFrame,
) -> Dict[str, np.ndarray]:
    """
    保存済み Production P7-A 本番モデル一式のみをロードして一気通貫推論を実行します。
    """
    manifest = json.loads((model_dir / "model_manifest.json").read_text(encoding="utf-8"))
    ts_cfg = manifest["temporal_smoothing"]
    ema_alpha = float(ts_cfg["alpha"])
    ema_method = str(ts_cfg["method"])
    vit_feat_names = list(manifest["features"]["base_vital_xgb"])

    pls_bundle = joblib.load(model_dir / manifest["artifacts"]["pls_model"])
    pls_model: DualStreamPLS = pls_bundle["pls_model"]
    base_vis_rf = create_base_model("random_forest", modality="visual").load(
        model_dir / manifest["artifacts"]["base_visual_rf"]
    )
    base_vit_xgb = create_base_model("xgboost", modality="vital").load(
        model_dir / manifest["artifacts"]["base_vital_xgb"]
    )
    meta_2f = create_meta_model("logistic_regression").load(
        model_dir / manifest["artifacts"]["meta_logreg_2feat"]
    )
    meta_4f = create_meta_model("logistic_regression").load(
        model_dir / manifest["artifacts"]["meta_logreg_4feat"]
    )

    subjects = meta_df["username"].astype(str).values
    _, X_vis, X_vit = assemble_visual_and_vital_features(
        pls_model=pls_model,
        emb_vis=emb_vis,
        emb_bio=emb_bio,
        explicit_feats=explicit_feats,
        explicit_names=explicit_names,
        subjects=subjects,
        vital_feature_names=vit_feat_names,
        apply_subject_norm=True,
    )

    p_vis_raw = base_vis_rf.predict(X_vis).astype(np.float32)
    p_vit_raw = base_vit_xgb.predict(X_vit).astype(np.float32)
    p_vis_ema = apply_causal_temporal_smoothing(
        p_vis_raw, meta_df, method=ema_method, window=3, alpha=ema_alpha
    ).astype(np.float32)
    p_vit_ema = apply_causal_temporal_smoothing(
        p_vit_raw, meta_df, method=ema_method, window=3, alpha=ema_alpha
    ).astype(np.float32)

    X_m2 = build_meta_interaction_features(p_vis_ema, p_vit_ema, variant="2feat")
    X_m4 = build_meta_interaction_features(p_vis_ema, p_vit_ema, variant="4feat")

    p_meta_2f_raw = meta_2f.predict(X_m2).astype(np.float32)
    p_meta_4f_raw = meta_4f.predict(X_m4).astype(np.float32)
    p_meta_2f_ema = apply_causal_temporal_smoothing(
        p_meta_2f_raw, meta_df, method=ema_method, window=3, alpha=ema_alpha
    ).astype(np.float32)
    p_meta_4f_ema = apply_causal_temporal_smoothing(
        p_meta_4f_raw, meta_df, method=ema_method, window=3, alpha=ema_alpha
    ).astype(np.float32)

    return {
        "p_vis_raw": p_vis_raw,
        "p_vit_raw": p_vit_raw,
        "p_vis_ema": p_vis_ema,
        "p_vit_ema": p_vit_ema,
        "p_meta_2feat_ema": p_meta_2f_ema,
        "p_meta_4feat_ema": p_meta_4f_ema,
    }


def build_and_save_production_p7a(cfg_path: Optional[str] = None) -> Path:
    """単体関数としての Production P7-A 構築エントリーポイント。"""
    cfg = load_config(cfg_path) if cfg_path else load_config()
    return DownstreamTaskPipeline(cfg).build_and_save_production_p7a()


LOSORegressionPipeline = DownstreamTaskPipeline


def main():
    parser = argparse.ArgumentParser(
        description="下流タスク LOSO-CV パイプライン (Step 7-0: Threshold Decision [Youden's J] ➔ Step 7-1: Base Model ➔ Step 7-2: Meta Model)"
    )
    parser.add_argument("--config", type=str, default="config.yaml", help="設定YAMLファイル名")
    parser.add_argument(
        "--stage",
        type=str,
        default="all",
        choices=[
            "all",
            "threshold_decision", "threshold", "th",
            "base_model", "base",
            "meta_model", "meta",
            "production_p7a", "p7a",
        ],
        help="実行ステージ: threshold_decision / base_model / meta_model / production_p7a / all"
    )
    parser.add_argument(
        "--skip-train",
        action="store_true",
        help="production_p7a ステージ実行時に学習をスキップしてスモークテストのみ実行"
    )
    parser.add_argument(
        "--window-size", "--window-sizes", "-w",
        nargs="+",
        default=None,
        help="ウィンドウサイズ指定 (例: 10s / 5s 10s 15s / all)"
    )
    parser.add_argument(
        "--criteria",
        nargs="+",
        default=None,
        help=f"閾値決定基準 (デフォルト: youden_j, 選択肢: {list(SUPPORTED_THRESHOLD_CRITERIA)})"
    )
    parser.add_argument(
        "--modalities",
        nargs="+",
        choices=["visual", "vital"],
        default=None,
        help="Base Model 対象モダリティ (visual / vital)"
    )
    parser.add_argument(
        "--base-models",
        nargs="+",
        default=None,
        help=f"対象ベースモデル (デフォルト: {DEFAULT_BASE_MODELS})"
    )
    parser.add_argument(
        "--meta-models",
        nargs="+",
        default=None,
        help=f"対象メタモデル (デフォルト: {DEFAULT_META_MODELS})"
    )
    parser.add_argument(
        "--visual-model",
        type=str,
        default=None,
        help="Meta Model で使用する Visual ベースモデル指定"
    )
    parser.add_argument(
        "--vital-model",
        type=str,
        default=None,
        help="Meta Model で使用する Vital ベースモデル指定"
    )
    parser.add_argument(
        "--weights",
        type=float,
        nargs="+",
        default=None,
        help="ソフトラベル重み指定 (例: --weights 1.0 0.0)"
    )
    parser.add_argument(
        "--covariance-type", "--cov",
        type=str,
        default=None,
        choices=["full", "tied", "diag", "spherical"],
        help="GMM 共分散タイプ"
    )
    parser.add_argument(
        "--no-subj-norm",
        action="store_true",
        help="被験者別Zスコア標準化を無効化"
    )

    args = parser.parse_args()
    ALL_SUPPORTED_WINDOWS = ["5s", "10s", "15s"]
    base_cfg = load_config(args.config)

    if args.window_size:
        raw_list = [w.strip() for w in args.window_size]
        if "all" in [w.lower() for w in raw_list]:
            target_windows = ALL_SUPPORTED_WINDOWS
        else:
            target_windows = []
            for w in raw_list:
                wl = w.lower()
                if wl in ("5", "5s"):
                    target_windows.append("5s")
                elif wl in ("10", "10s"):
                    target_windows.append("10s")
                elif wl in ("15", "15s"):
                    target_windows.append("15s")
                else:
                    target_windows.append(w)
            target_windows = list(dict.fromkeys(target_windows))
    else:
        default_ws = base_cfg.get("dataset", {}).get("window_size", "10s")
        target_windows = [default_ws]

    total_start = time.time()
    for ws in target_windows:
        cfg = copy.deepcopy(base_cfg)
        cfg.setdefault("dataset", {})["window_size"] = ws
        pipeline = DownstreamTaskPipeline(cfg)
        pipeline.run_downstream_task(
            stage=args.stage,
            modalities=args.modalities,
            base_models=args.base_models,
            meta_models=args.meta_models,
            visual_model=args.visual_model,
            vital_model=args.vital_model,
            threshold_criteria=args.criteria,
            weights=args.weights,
            covariance_type=args.covariance_type,
            apply_subject_norm=not args.no_subj_norm,
            skip_train=args.skip_train,
        )

    log.info(f"🎉 全ウィンドウ ({target_windows}) の下流タスクが完了しました ({time.time() - total_start:.2f}s)")


if __name__ == "__main__":
    main()
