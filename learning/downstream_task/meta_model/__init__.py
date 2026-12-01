"""
learning/downstream_task/meta_model パッケージ初期化モジュール
Visual / Vital ベースモデルの予測値を統合するメタモデル (LogisticRegression, Ridge, Lasso, ElasticNet)
"""

from .models import (
    BaseMetaRegressor,
    LogisticMetaRegressorModel,
    RidgeMetaRegressorModel,
    LassoMetaRegressorModel,
    ElasticNetMetaRegressorModel,
    DEFAULT_META_MODELS,
    META_MODEL_REGISTRY,
    normalize_meta_model_name,
    create_meta_model,
)
from .runner import (
    META_2FEAT_NAMES,
    META_4FEAT_NAMES,
    build_meta_interaction_features,
    run_production_p7a_meta_loso,
    run_single_meta_model_loso,
    train_and_save_production_p7a_meta,
)
from .pipeline import MetaModelPipeline
from .reporter import save_meta_model_comparison_report

__all__ = [
    "BaseMetaRegressor",
    "LogisticMetaRegressorModel",
    "RidgeMetaRegressorModel",
    "LassoMetaRegressorModel",
    "ElasticNetMetaRegressorModel",
    "DEFAULT_META_MODELS",
    "META_MODEL_REGISTRY",
    "normalize_meta_model_name",
    "create_meta_model",
    "META_2FEAT_NAMES",
    "META_4FEAT_NAMES",
    "build_meta_interaction_features",
    "run_single_meta_model_loso",
    "run_production_p7a_meta_loso",
    "train_and_save_production_p7a_meta",
    "MetaModelPipeline",
    "save_meta_model_comparison_report",
]
