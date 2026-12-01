"""
learning/downstream_task パッケージ初期化モジュール
Visual / Vital モダリティ別 Base Model (Early Stopping 対応 5種) & Meta Model (4種) 2段階構成
"""

from .pipeline import (
    DEFAULT_DOWNSTREAM_MODELS,
    DownstreamTaskPipeline,
    LOSORegressionPipeline,
    build_and_save_production_p7a,
    run_production_p7a_inference,
)
from .pls import DualStreamPLS
from .data_loader import (
    VITAL_7D_FEATURES,
    assemble_visual_and_vital_features,
    build_modality_feature_names,
    load_embeddings_and_meta,
    load_explicit_features,
    load_production_p7a_dataset,
    split_modality_feature_indices,
    standardize_subject_wise,
)
from .metrics import (
    build_summary_row,
    compute_fold_metrics,
    compute_oof_and_fold_summary,
    evaluate_oof_by_subject,
    extract_production_metrics_summary,
)
from .reporter import (
    plot_model_comparison,
    generate_visualizations,
    save_markdown_report,
)
from .base_model import (
    BaseModelPipeline,
    BaseModalityRegressor,
    DEFAULT_BASE_MODELS,
    create_base_model,
)
from .meta_model import (
    MetaModelPipeline,
    BaseMetaRegressor,
    DEFAULT_META_MODELS,
    create_meta_model,
)
from .threshold_decision import (
    ThresholdDecisionPipeline,
    SUPPORTED_THRESHOLD_CRITERIA,
    find_optimal_threshold,
    normalize_criterion_name,
    load_saved_fold_thresholds,
)
from .temporal_smoothing import (
    apply_causal_temporal_smoothing,
    resolve_temporal_smoothing_config,
)
from .main import main

__all__ = [
    "DownstreamTaskPipeline",
    "LOSORegressionPipeline",
    "DEFAULT_DOWNSTREAM_MODELS",
    "build_and_save_production_p7a",
    "run_production_p7a_inference",
    "DualStreamPLS",
    "VITAL_7D_FEATURES",
    "load_embeddings_and_meta",
    "load_explicit_features",
    "load_production_p7a_dataset",
    "assemble_visual_and_vital_features",
    "split_modality_feature_indices",
    "build_modality_feature_names",
    "standardize_subject_wise",
    "compute_fold_metrics",
    "compute_oof_and_fold_summary",
    "build_summary_row",
    "evaluate_oof_by_subject",
    "extract_production_metrics_summary",
    "plot_model_comparison",
    "generate_visualizations",
    "save_markdown_report",
    "BaseModelPipeline",
    "BaseModalityRegressor",
    "DEFAULT_BASE_MODELS",
    "create_base_model",
    "MetaModelPipeline",
    "BaseMetaRegressor",
    "DEFAULT_META_MODELS",
    "create_meta_model",
    "ThresholdDecisionPipeline",
    "SUPPORTED_THRESHOLD_CRITERIA",
    "find_optimal_threshold",
    "normalize_criterion_name",
    "load_saved_fold_thresholds",
    "apply_causal_temporal_smoothing",
    "resolve_temporal_smoothing_config",
    "main",
]
