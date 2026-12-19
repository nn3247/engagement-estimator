"""Fixed-parameter model loader, Welford Z-score normalizer, and two-stage causal EMA predictor.

Executes the pre-trained ``production_p7a`` artifacts cleanly in memory using ``onnxruntime``
for Visual TS2Vec embeddings and scikit-learn / XGBoost joblib artifacts without PyTorch.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

import joblib
import joblib.numpy_pickle as _joblib_numpy_pickle
import numpy as np
import onnxruntime as ort

from inference_system.backend.app.inference.preprocessor import PreprocessResult


class DualStreamPLSAdapter:
    """Lightweight inference-only stand-in for pickled ``downstream_task.pls.DualStreamPLS``.

    Unpickling ``pls_model.joblib`` via this adapter avoids importing ``learning/`` and
    training-only libraries (``lightgbm``, ``catboost``, ``matplotlib``) that are excluded
    from ``inference_system/backend/requirements.txt``.
    """

    def __init__(self, n_vis: int = 3, n_bio: int = 3, scale: bool = True) -> None:
        self.n_vis = n_vis
        self.n_bio = n_bio
        self.scale = scale
        self.pls_vis: Any = None
        self.pls_bio: Any = None
        self.vis_signs_: np.ndarray = np.ones(n_vis, dtype=np.float32)
        self.bio_signs_: np.ndarray = np.ones(n_bio, dtype=np.float32)

    def transform(self, x_vis: np.ndarray, x_bio: np.ndarray) -> np.ndarray:
        z_v, _ = self.pls_vis.transform(x_vis, np.zeros((len(x_vis), 1)))
        z_b, _ = self.pls_bio.transform(x_bio, np.zeros((len(x_bio), 1)))
        z_v = z_v * self.vis_signs_[: z_v.shape[1]]
        z_b = z_b * self.bio_signs_[: z_b.shape[1]]
        return np.concatenate([z_v, z_b], axis=1).astype(np.float32)


class _InferenceOnlyJoblibUnpickler(_joblib_numpy_pickle.NumpyUnpickler):
    """Redirect pickled training-side DualStreamPLS references to ``DualStreamPLSAdapter``."""

    _CLASS_REDIRECTS: dict[tuple[str, str], type[Any]] = {
        ("downstream_task.pls", "DualStreamPLS"): DualStreamPLSAdapter,
        ("learning.downstream_task.pls", "DualStreamPLS"): DualStreamPLSAdapter,
    }

    def find_class(self, module: str, name: str) -> Any:
        redirect = self._CLASS_REDIRECTS.get((module, name))
        if redirect is not None:
            return redirect
        return super().find_class(module, name)


def _load_pls_joblib(path: Path) -> Any:
    """Load ``pls_model.joblib`` without importing ``learning/`` or training dependencies."""
    filepath = str(path)
    with open(filepath, "rb") as fp:
        with _joblib_numpy_pickle._validate_fileobject_and_memmap(
            fp, filepath, mmap_mode=None
        ) as (fobj, validated_mmap_mode):
            if isinstance(fobj, str):
                raise RuntimeError(
                    f"Legacy joblib format is not supported for standalone unpickling: {filepath}"
                )
            unpickler = _InferenceOnlyJoblibUnpickler(
                filepath,
                fobj,
                ensure_native_byte_order=True,
                mmap_mode=validated_mmap_mode,
            )
            return unpickler.load()


@dataclass
class ModelBundle:
    """Thread-safe container of immutable ``production_p7a`` inference models."""

    ort_session: ort.InferenceSession
    onnx_input_name: str
    onnx_output_name: str
    pls_model: Any  # downstream_task.pls.DualStreamPLS
    base_visual_rf: Any
    base_vital_xgb: Any
    meta_logreg: Any
    manifest: dict[str, Any]
    default_threshold: float
    default_ema_alpha: float


@dataclass
class PredictionOutput:
    """Single-step concentration inference output."""

    inference_mode: str  # "visual_only" | "full_fusion"
    concentration_score: float
    is_concentrated: bool
    threshold: float
    visual_score: float
    vital_score: Optional[float]
    raw_visual_score: float
    raw_vital_score: Optional[float]
    vis_pls_3d: np.ndarray


def load_production_models(
    model_dir: Path | str,
    model_files: Optional[dict[str, str]] = None,
) -> ModelBundle:
    """Load pre-trained ONNX and joblib models into memory once at server startup."""
    base_dir = Path(model_dir).resolve()
    files = {
        "ts2vec_onnx": "ts2vec_model_visual_15s.onnx",
        "pls_model": "pls_model.joblib",
        "base_visual_rf": "base_visual_rf.joblib",
        "base_vital_xgb": "base_vital_xgb.joblib",
        "meta_logreg": "meta_logreg_4feat.joblib",
        "manifest": "model_manifest.json",
    }
    if model_files:
        files.update(model_files)

    onnx_path = base_dir / files["ts2vec_onnx"]
    sess_opts = ort.SessionOptions()
    sess_opts.inter_op_num_threads = 1
    sess_opts.intra_op_num_threads = 2
    ort_session = ort.InferenceSession(
        str(onnx_path),
        sess_options=sess_opts,
        providers=["CPUExecutionProvider"],
    )
    onnx_input_name = ort_session.get_inputs()[0].name
    onnx_output_name = ort_session.get_outputs()[0].name

    pls_artifact = _load_pls_joblib(base_dir / files["pls_model"])
    pls_model = (
        pls_artifact["pls_model"]
        if isinstance(pls_artifact, dict) and "pls_model" in pls_artifact
        else pls_artifact
    )

    vis_rf_art = joblib.load(base_dir / files["base_visual_rf"])
    base_visual_rf = (
        vis_rf_art["model"]
        if isinstance(vis_rf_art, dict) and "model" in vis_rf_art
        else vis_rf_art
    )

    vit_xgb_art = joblib.load(base_dir / files["base_vital_xgb"])
    base_vital_xgb = (
        vit_xgb_art["model"]
        if isinstance(vit_xgb_art, dict) and "model" in vit_xgb_art
        else vit_xgb_art
    )

    meta_art = joblib.load(base_dir / files["meta_logreg"])
    meta_logreg = (
        meta_art["model"]
        if isinstance(meta_art, dict) and "model" in meta_art
        else meta_art
    )

    manifest_path = base_dir / files["manifest"]
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}

    raw_threshold = float(
        manifest.get("decision_threshold", {}).get("optimal_threshold_mean", 0.5175)
    )
    # Match spec rounding (0.5175) unless overridden in config.yaml.
    default_threshold = round(raw_threshold, 4)
    default_ema_alpha = float(
        manifest.get("temporal_smoothing", {}).get("alpha", 0.5)
    )

    return ModelBundle(
        ort_session=ort_session,
        onnx_input_name=onnx_input_name,
        onnx_output_name=onnx_output_name,
        pls_model=pls_model,
        base_visual_rf=base_visual_rf,
        base_vital_xgb=base_vital_xgb,
        meta_logreg=meta_logreg,
        manifest=manifest,
        default_threshold=default_threshold,
        default_ema_alpha=default_ema_alpha,
    )


class OnlineWelfordStandardizer:
    """Element-wise Welford online Z-score standardizer with ``max(std, min_std)`` guard."""

    def __init__(self, dim: int, min_std: float = 1e-6) -> None:
        self.dim = int(dim)
        self.min_std = float(min_std)
        self.count = np.zeros(self.dim, dtype=np.int64)
        self.mean = np.zeros(self.dim, dtype=np.float64)
        self.m2 = np.zeros(self.dim, dtype=np.float64)

    def update_and_transform(self, x: np.ndarray) -> np.ndarray:
        """Update running statistics with ``x`` (1D shape ``(dim,)``) and return Z-scores."""
        vec = np.asarray(x, dtype=np.float64).ravel()
        if len(vec) != self.dim:
            raise ValueError(f"Expected {self.dim} features, got {len(vec)}.")

        z = np.zeros(self.dim, dtype=np.float32)
        for j in range(self.dim):
            val = vec[j]
            if not np.isfinite(val):
                continue

            self.count[j] += 1
            n = self.count[j]
            delta = val - self.mean[j]
            self.mean[j] += delta / n
            delta2 = val - self.mean[j]
            self.m2[j] += delta * delta2

            if n <= 1:
                z[j] = 0.0
            else:
                std = float(np.sqrt(max(0.0, self.m2[j] / n)))
                denom = max(std, self.min_std)
                z[j] = float((val - self.mean[j]) / denom)

        return z


class CausalEMA:
    """Causal exponential moving average (``pandas.Series.ewm(alpha=alpha, adjust=False)``)."""

    def __init__(self, alpha: float = 0.5) -> None:
        if not (0.0 < alpha <= 1.0):
            raise ValueError(f"EMA alpha must be in (0, 1], got {alpha}.")
        self.alpha = float(alpha)
        self.value: Optional[float] = None

    def update(self, x: float) -> float:
        """Advance EMA by one sample and return the clipped probability in [0, 1]."""
        val = float(x)
        if not np.isfinite(val):
            return float(self.value) if self.value is not None else 0.5
        clipped = float(np.clip(val, 0.0, 1.0))
        if self.value is None:
            self.value = clipped
        else:
            self.value = float(
                np.clip(
                    self.alpha * clipped + (1.0 - self.alpha) * self.value,
                    0.0,
                    1.0,
                )
            )
        return self.value

    def reset(self) -> None:
        """Clear EMA history (e.g. after >5s continuous camera-ON face loss)."""
        self.value = None


class SessionPredictor:
    """Per-connection stateful inference engine using preloaded ``production_p7a`` models."""

    def __init__(
        self,
        bundle: ModelBundle,
        ema_alpha: Optional[float] = None,
        threshold: Optional[float] = None,
        min_std_guard: float = 1e-6,
    ) -> None:
        self.bundle = bundle
        self.ema_alpha = (
            float(ema_alpha) if ema_alpha is not None else bundle.default_ema_alpha
        )
        self.threshold = (
            float(threshold) if threshold is not None else bundle.default_threshold
        )
        self.min_std_guard = float(min_std_guard)

        # Subject-wise online Welford normalizers (preserved across pause/resume & short missingness).
        self.emb_vis_welford = OnlineWelfordStandardizer(32, min_std=self.min_std_guard)
        self.vis_stats_welford = OnlineWelfordStandardizer(16, min_std=self.min_std_guard)
        self.vital_base_welford = OnlineWelfordStandardizer(4, min_std=self.min_std_guard)

        # Two-stage causal EMA (preserved on explicit pause, reset after >5s active face loss).
        self.vis_ema = CausalEMA(alpha=self.ema_alpha)
        self.vit_ema = CausalEMA(alpha=self.ema_alpha)
        self.meta_ema = CausalEMA(alpha=self.ema_alpha)

    def reset_ema(self) -> None:
        """Reset both Stage 1 and Stage 2 EMAs without resetting Welford statistics."""
        self.vis_ema.reset()
        self.vit_ema.reset()
        self.meta_ema.reset()

    def _project_visual_pls(self, emb_vis_z_1d: np.ndarray) -> np.ndarray:
        """Project subject-standardized 32d visual embedding to signed-aligned 3d PLS space."""
        pls_obj = self.bundle.pls_model
        vis_in_2d = emb_vis_z_1d.reshape(1, -1).astype(np.float64)
        z_v, _ = pls_obj.pls_vis.transform(vis_in_2d, np.zeros((1, 1), dtype=np.float64))
        n_vis = int(getattr(pls_obj, "n_vis", 3))
        signs = np.asarray(getattr(pls_obj, "vis_signs_", np.ones(n_vis)), dtype=np.float32)
        z_v = (z_v[:, :n_vis] * signs[:n_vis]).astype(np.float32)
        return z_v

    def predict(self, pre: PreprocessResult) -> PredictionOutput:
        """Run Visual (+ Vital + Meta when >=45s HRV ready) inference on one preprocessed step."""
        if (
            not pre.ready_visual
            or pre.visual_window is None
            or pre.visual_stats_16d is None
        ):
            raise ValueError("PreprocessResult is not ready for visual inference.")

        # 1. Visual TS2Vec ONNX -> 32d embedding
        x_vis_seq = np.asarray(pre.visual_window, dtype=np.float32)
        emb_vis_raw = self.bundle.ort_session.run(
            [self.bundle.onnx_output_name],
            {self.bundle.onnx_input_name: x_vis_seq},
        )[0]  # (1, 32)

        # 2. Online Welford Subject-Wise Z-score (pre-PLS 32d + explicit 16d)
        emb_vis_z = self.emb_vis_welford.update_and_transform(emb_vis_raw[0])
        vis_stats_z = self.vis_stats_welford.update_and_transform(pre.visual_stats_16d)

        # 3. Supervised Visual PLS (32d -> 3d) & 19d Visual Base input
        vis_pls_2d = self._project_visual_pls(emb_vis_z)  # (1, 3)
        x_visual = np.concatenate(
            [vis_pls_2d, vis_stats_z.reshape(1, -1)], axis=1
        ).astype(np.float32)

        # 4. Visual Base Model + Stage 1 Causal EMA
        p_vis_raw = float(
            np.clip(self.bundle.base_visual_rf.predict(x_visual)[0], 0.0, 1.0)
        )
        p_vis_ema = self.vis_ema.update(p_vis_raw)

        # 5. Progressive warmup branching: visual_only (<45s) vs full_fusion (>=45s)
        vital_inputs_ready = (
            pre.ready_vital_hrv
            and np.isfinite(pre.hrv_mean_pp)
            and np.isfinite(pre.hrv_sdnn)
            and np.isfinite(pre.hrv_rmssd)
            and np.isfinite(pre.bpm_base_mean)
        )
        if not vital_inputs_ready:
            return PredictionOutput(
                inference_mode="visual_only",
                concentration_score=p_vis_ema,
                is_concentrated=bool(p_vis_ema >= self.threshold),
                threshold=self.threshold,
                visual_score=p_vis_ema,
                vital_score=None,
                raw_visual_score=p_vis_raw,
                raw_vital_score=None,
                vis_pls_3d=vis_pls_2d[0],
            )

        # 6. Full Fusion: Vital Z-score (4d) + |z| (3d) -> XGBoost -> Stage 1 EMA -> Meta LogReg -> Stage 2 EMA
        vital_raw_4d = np.array(
            [
                pre.hrv_mean_pp,
                pre.hrv_sdnn,
                pre.hrv_rmssd,
                pre.bpm_base_mean,
            ],
            dtype=np.float32,
        )
        vital_z_4d = self.vital_base_welford.update_and_transform(vital_raw_4d)
        abs_z_hrv_3d = np.abs(vital_z_4d[:3]).astype(np.float32)
        x_vital = np.concatenate([vital_z_4d, abs_z_hrv_3d])[np.newaxis, :].astype(
            np.float32
        )

        p_vit_raw = float(
            np.clip(self.bundle.base_vital_xgb.predict(x_vital)[0], 0.0, 1.0)
        )
        p_vit_ema = self.vit_ema.update(p_vit_raw)

        x_meta = np.array(
            [
                [
                    p_vis_ema,
                    p_vit_ema,
                    p_vis_ema * p_vit_ema,
                    p_vis_ema - p_vit_ema,
                ]
            ],
            dtype=np.float64,
        )
        p_meta_raw = float(
            np.clip(self.bundle.meta_logreg.predict_proba(x_meta)[0, 1], 0.0, 1.0)
        )
        p_meta_ema = self.meta_ema.update(p_meta_raw)

        return PredictionOutput(
            inference_mode="full_fusion",
            concentration_score=p_meta_ema,
            is_concentrated=bool(p_meta_ema >= self.threshold),
            threshold=self.threshold,
            visual_score=p_vis_ema,
            vital_score=p_vit_ema,
            raw_visual_score=p_vis_raw,
            raw_vital_score=p_vit_raw,
            vis_pls_3d=vis_pls_2d[0],
        )
