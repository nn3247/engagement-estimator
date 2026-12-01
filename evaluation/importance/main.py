"""
本番モデル (production_p7a) 内蔵重要度・寄与度・GMM 判別寄与度 解析 CLI エントリーポイント
(evaluation/importance/main.py)
"""

from __future__ import annotations

import argparse
from pathlib import Path
import sys

_CURRENT_DIR = Path(__file__).resolve().parent
_REPO_ROOT = _CURRENT_DIR.parents[1]
_LEARNING_ROOT = _REPO_ROOT / "learning"
for _p in (_REPO_ROOT, _LEARNING_ROOT):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

try:
    from .reporter import generate_importance_report
except ImportError:
    from evaluation.importance.reporter import generate_importance_report


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Inspect internal feature importances & GMM separation for production_p7a"
    )
    parser.add_argument(
        "--model-dir",
        type=str,
        default=str(_LEARNING_ROOT / "models" / "15s" / "production_p7a"),
        help="Path to production_p7a directory",
    )
    parser.add_argument(
        "--output-dir",
        type=str,
        default=None,
        help="Output directory for report & plots (defaults to --model-dir)",
    )
    args = parser.parse_args()

    model_dir = Path(args.model_dir)
    output_dir = Path(args.output_dir) if args.output_dir else None

    outputs = generate_importance_report(model_dir=model_dir, output_dir=output_dir)
    print(f"REPORT_SAVED: {outputs['report']}")
    print(f"PNG_SAVED: {outputs['visual_png']}")
    print(f"PNG_SAVED: {outputs['vital_png']}")
    print(f"PNG_SAVED: {outputs['gmm_png']}")


if __name__ == "__main__":
    main()
