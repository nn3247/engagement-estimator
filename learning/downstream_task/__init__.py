"""
learning/downstream_task パッケージ初期化モジュール
Visual / Vital モダリティ別 Base Model (Early Stopping 対応 5種) & Meta Model (4種) 2段階構成

軽量推論環境（lightgbm / catboost / matplotlib 非導入）から ``downstream_task.pls`` 等を
単体 import した際に学習用依存を強制ロードしないよう、PEP 562 による遅延 import を採用。
"""

from __future__ import annotations

import importlib
from typing import Any

_LAZY_EXPORTS: dict[str, tuple[str, str]] = {
    # pipeline
    "DEFAULT_DOWNSTREAM_MODELS": (".pipeline", "DEFAULT_DOWNSTREAM_MODELS"),
    "DownstreamTaskPipeline": (".pipeline", "DownstreamTaskPipeline"),
    "LOSORegressionPipeline": (".pipeline", "LOSORegressionPipeline"),
    "build_and_save_production_p7a": (".pipeline", "build_and_save_production_p7a"),
    "run_production_p7a_inference": (".pipeline", "run_production_p7a_inference"),
    # pls
    "DualStreamPLS": (".pls", "DualStreamPLS"),
    # data_loader
    "VITAL_7D_FEATURES": (".data_loader", "VITAL_7D_FEATURES"),
    "assemble_visual_and_vital_features": (".data_loader", "assemble_visual_and_vital_features"),
    "build_modality_feature_names": (".data_loader", "build_modality_feature_names"),
    "load_embeddings_and_meta": (".data_loader", "load_embeddings_and_meta"),
    "load_explicit_features": (".data_loader", "load_explicit_features"),
    "load_production_p7a_dataset": (".data_loader", "load_production_p7a_dataset"),
    "split_modality_feature_indices": (".data_loader", "split_modality_feature_indices"),
    "standardize_subject_wise": (".data_loader", "standardize_subject_wise"),
    # metrics
    "build_summary_row": (".metrics", "build_summary_row"),
    "compute_fold_metrics": (".metrics", "compute_fold_metrics"),
    "compute_oof_and_fold_summary": (".metrics", "compute_oof_and_fold_summary"),
    "evaluate_oof_by_subject": (".metrics", "evaluate_oof_by_subject"),
    "extract_production_metrics_summary": (".metrics", "extract_production_metrics_summary"),
    # reporter
    "plot_model_comparison": (".reporter", "plot_model_comparison"),
    "generate_visualizations": (".reporter", "generate_visualizations"),
    "save_markdown_report": (".reporter", "save_markdown_report"),
    # base_model
    "BaseModelPipeline": (".base_model", "BaseModelPipeline"),
    "BaseModalityRegressor": (".base_model", "BaseModalityRegressor"),
    "DEFAULT_BASE_MODELS": (".base_model", "DEFAULT_BASE_MODELS"),
    "create_base_model": (".base_model", "create_base_model"),
    # meta_model
    "MetaModelPipeline": (".meta_model", "MetaModelPipeline"),
    "BaseMetaRegressor": (".meta_model", "BaseMetaRegressor"),
    "DEFAULT_META_MODELS": (".meta_model", "DEFAULT_META_MODELS"),
    "create_meta_model": (".meta_model", "create_meta_model"),
    # threshold_decision
    "ThresholdDecisionPipeline": (".threshold_decision", "ThresholdDecisionPipeline"),
    "SUPPORTED_THRESHOLD_CRITERIA": (".threshold_decision", "SUPPORTED_THRESHOLD_CRITERIA"),
    "find_optimal_threshold": (".threshold_decision", "find_optimal_threshold"),
    "normalize_criterion_name": (".threshold_decision", "normalize_criterion_name"),
    "load_saved_fold_thresholds": (".threshold_decision", "load_saved_fold_thresholds"),
    # temporal_smoothing
    "apply_causal_temporal_smoothing": (".temporal_smoothing", "apply_causal_temporal_smoothing"),
    "resolve_temporal_smoothing_config": (".temporal_smoothing", "resolve_temporal_smoothing_config"),
    # main
    "main": (".main", "main"),
}

__all__ = list(_LAZY_EXPORTS.keys())


def __getattr__(name: str) -> Any:
    target = _LAZY_EXPORTS.get(name)
    if target is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    rel_module, attr = target
    mod = importlib.import_module(rel_module, __name__)
    val = getattr(mod, attr)
    globals()[name] = val
    return val


def __dir__() -> list[str]:
    return sorted(set(globals().keys()) | set(__all__))
