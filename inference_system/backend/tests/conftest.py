"""Shared pytest fixtures for inference_system backend tests.

Provides a lightweight deterministic ``ModelBundle`` so unit and WebSocket
integration tests run in CI without requiring gitignored binary model artifacts,
while still supporting production-artifact verification when models exist locally.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pytest

from inference_system.backend.app.inference.predictor import (
    ModelBundle,
    load_production_models,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
MODEL_DIR = REPO_ROOT / "learning" / "models" / "15s" / "production_p7a"
REQUIRED_MODEL_FILES: tuple[str, ...] = (
    "ts2vec_model_visual_15s.onnx",
    "pls_model.joblib",
    "base_visual_rf.joblib",
    "base_vital_xgb.joblib",
    "meta_logreg_4feat.joblib",
)


def has_production_models(model_dir: Path = MODEL_DIR) -> bool:
    """Return True iff all required production model artifacts exist locally."""
    return all((model_dir / name).is_file() for name in REQUIRED_MODEL_FILES)


class _DummyOrtSession:
    """Deterministic stand-in for ``onnxruntime.InferenceSession`` (1, T, 6) -> (1, 32)."""

    def run(
        self,
        output_names: list[str] | None,
        input_feed: dict[str, np.ndarray],
    ) -> list[np.ndarray]:
        x = np.asarray(next(iter(input_feed.values())), dtype=np.float32)
        if x.ndim != 3 or x.shape[2] != 6:
            raise ValueError(f"Expected visual sequence shape (B, T, 6), got {x.shape}")
        batch = x.shape[0]
        feat_mean = np.nanmean(x, axis=1)  # (B, 6)
        feat_std = np.nanstd(x, axis=1)  # (B, 6)
        base = np.concatenate([feat_mean, feat_std], axis=1)  # (B, 12)
        # Tile deterministically to 32 dims with non-zero variance across dimensions.
        tiled = np.tile(base, (1, 3))[:, :32]
        offsets = np.linspace(-0.5, 0.5, 32, dtype=np.float32)[np.newaxis, :]
        emb = np.tanh(tiled + offsets).astype(np.float32)
        return [emb.reshape(batch, 32)]


class _DummyPLSVis:
    """Deterministic stand-in for sklearn PLSRegression.transform (N, 32) -> (N, 3)."""

    def transform(
        self,
        x_vis: np.ndarray,
        y: np.ndarray | None = None,
    ) -> tuple[np.ndarray, np.ndarray | None]:
        arr = np.asarray(x_vis, dtype=np.float64)
        if arr.ndim != 2 or arr.shape[1] != 32:
            raise ValueError(f"Expected 32-d visual embedding, got {arr.shape}")
        z = np.stack(
            [
                np.mean(arr[:, 0:11], axis=1),
                np.mean(arr[:, 11:22], axis=1),
                np.mean(arr[:, 22:32], axis=1),
            ],
            axis=1,
        )
        return z, y


class _DummyPLSModel:
    """Deterministic stand-in for DualStreamPLSAdapter."""

    def __init__(self) -> None:
        self.n_vis = 3
        self.n_bio = 3
        self.pls_vis = _DummyPLSVis()
        self.vis_signs_ = np.ones(3, dtype=np.float32)
        self.bio_signs_ = np.ones(3, dtype=np.float32)


class _DummyProbabilityRegressor:
    """Deterministic stand-in validating expected feature dimensionality and returning [0, 1]."""

    def __init__(self, expected_dim: int, bias: float = 0.25) -> None:
        self.expected_dim = expected_dim
        self.bias = bias

    def predict(self, x: np.ndarray) -> np.ndarray:
        arr = np.asarray(x, dtype=np.float64)
        if arr.ndim != 2 or arr.shape[1] != self.expected_dim:
            raise ValueError(
                f"Expected input shape (N, {self.expected_dim}), got {arr.shape}"
            )
        logits = self.bias + 0.1 * np.mean(np.nan_to_num(arr, nan=0.0), axis=1)
        probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -10.0, 10.0)))
        return probs.astype(np.float32)


class _DummyMetaLogReg:
    """Deterministic stand-in for 4-feature meta LogisticRegression."""

    def predict_proba(self, x: np.ndarray) -> np.ndarray:
        arr = np.asarray(x, dtype=np.float64)
        if arr.ndim != 2 or arr.shape[1] != 4:
            raise ValueError(f"Expected 4 meta features, got {arr.shape}")
        p_pos = np.clip(0.5 * arr[:, 0] + 0.5 * arr[:, 1], 0.0, 1.0)
        return np.stack([1.0 - p_pos, p_pos], axis=1)


def build_dummy_model_bundle() -> ModelBundle:
    """Create an in-memory ModelBundle with strict shape validation and no disk I/O."""
    manifest: dict[str, Any] = {
        "decision_threshold": {"optimal_threshold_mean": 0.5175},
        "temporal_smoothing": {"alpha": 0.5},
        "dummy": True,
    }
    return ModelBundle(
        ort_session=_DummyOrtSession(),  # type: ignore[arg-type]
        onnx_input_name="input",
        onnx_output_name="output",
        pls_model=_DummyPLSModel(),
        base_visual_rf=_DummyProbabilityRegressor(expected_dim=19, bias=0.3),
        base_vital_xgb=_DummyProbabilityRegressor(expected_dim=7, bias=0.1),
        meta_logreg=_DummyMetaLogReg(),
        manifest=manifest,
        default_threshold=0.5175,
        default_ema_alpha=0.5,
    )


@pytest.fixture(scope="module")
def dummy_bundle() -> ModelBundle:
    """Lightweight deterministic ModelBundle usable without local model files."""
    return build_dummy_model_bundle()


@pytest.fixture(scope="module")
def production_bundle() -> ModelBundle:
    """Real production_p7a ModelBundle; skips automatically when artifacts are absent."""
    if not has_production_models():
        pytest.skip(
            f"Production model artifacts not found under {MODEL_DIR}; "
            "skipping model-dependent test."
        )
    return load_production_models(MODEL_DIR)
