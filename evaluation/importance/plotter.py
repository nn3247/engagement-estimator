"""
本番モデル (production_p7a) 内蔵重要度・GMM 判別寄与度 可視化プロットモジュール
(evaluation/importance/plotter.py)
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Patch
import numpy as np
import pandas as pd


def plot_base_visual_importance(df: pd.DataFrame, cat_df: pd.DataFrame, out_path: Path) -> None:
    """Visual Base Model (RandomForest, 19d) の重要度棒グラフを保存します。"""
    cat_colors = {
        "vis_pls (3d)": "#2563EB",
        "mean stats (6d)": "#059669",
        "std stats (6d)": "#D97706",
        "movement/gaze var (4d)": "#DC2626",
    }
    df_plot = df.iloc[::-1].reset_index(drop=True)
    colors = [cat_colors.get(c, "#6B7280") for c in df_plot["category"]]

    fig, ax = plt.subplots(figsize=(11.5, 7.6))
    bars = ax.barh(df_plot["feature"], df_plot["share_pct"], color=colors, edgecolor="#1F2937", linewidth=0.5)
    ax.set_xlabel("Feature Importance (% of Total Impurity Reduction)", fontsize=11, fontweight="bold")
    ax.set_title("Production P7-A: Visual Base Model (RandomForest, 19d) Importance", fontsize=13, fontweight="bold", pad=12)
    ax.grid(axis="x", linestyle="--", alpha=0.35)
    ax.set_axisbelow(True)

    max_x = float(df_plot["share_pct"].max())
    ax.set_xlim(0, max_x * 1.22)
    for bar, (_, row) in zip(bars, df_plot.iterrows()):
        ax.text(
            bar.get_width() + max_x * 0.015,
            bar.get_y() + bar.get_height() / 2.0,
            f"{row['share_pct']:.2f}% ({row['importance']:.4f})",
            va="center",
            ha="left",
            fontsize=9,
            color="#111827",
        )

    cat_share_map = dict(zip(cat_df["category"], cat_df["share_pct"]))
    legend_handles = [
        Patch(facecolor=col, edgecolor="#1F2937", label=f"{cat}: {cat_share_map.get(cat, 0.0):.2f}%")
        for cat, col in cat_colors.items()
    ]
    ax.legend(handles=legend_handles, title="Category Share", loc="lower right", frameon=True, fontsize=9, title_fontsize=9.5)
    plt.tight_layout()
    fig.savefig(out_path, dpi=180)
    plt.close(fig)


def plot_base_vital_importance(df: pd.DataFrame, cat_df: pd.DataFrame, out_path: Path) -> None:
    """Vital Base Model (XGBoost, 7d) の Gain 重要度棒グラフを保存します。"""
    cat_colors = {
        "Standardized z (4d)": "#0284C7",
        "Abs Deviation |z| (3d)": "#7C3AED",
    }
    df_plot = df.iloc[::-1].reset_index(drop=True)
    colors = [cat_colors.get(c, "#6B7280") for c in df_plot["category"]]

    fig, ax = plt.subplots(figsize=(10.5, 5.2))
    bars = ax.barh(df_plot["feature"], df_plot["share_pct"], color=colors, edgecolor="#1F2937", linewidth=0.5)
    ax.set_xlabel("Gain Importance Share (%)", fontsize=11, fontweight="bold")
    ax.set_title("Production P7-A: Vital Base Model (XGBoost, 7d) Gain Importance", fontsize=13, fontweight="bold", pad=12)
    ax.grid(axis="x", linestyle="--", alpha=0.35)
    ax.set_axisbelow(True)

    max_x = float(df_plot["share_pct"].max())
    ax.set_xlim(0, max_x * 1.38)
    for bar, (_, row) in zip(bars, df_plot.iterrows()):
        ax.text(
            bar.get_width() + max_x * 0.015,
            bar.get_y() + bar.get_height() / 2.0,
            f"{row['share_pct']:.2f}% | Gain={row['booster_gain']:.1f}, Splits={int(row['split_weight'])}",
            va="center",
            ha="left",
            fontsize=9,
            color="#111827",
        )

    cat_share_map = dict(zip(cat_df["category"], cat_df["share_pct"]))
    legend_handles = [
        Patch(facecolor=col, edgecolor="#1F2937", label=f"{cat}: {cat_share_map.get(cat, 0.0):.2f}%")
        for cat, col in cat_colors.items()
    ]
    ax.legend(handles=legend_handles, title="Category Share", loc="lower right", frameon=True, fontsize=9, title_fontsize=9.5)
    plt.tight_layout()
    fig.savefig(out_path, dpi=180)
    plt.close(fig)


def plot_gmm_separation(vis_gmm_info: Dict[str, Any], vit_gmm_info: Dict[str, Any], out_path: Path) -> None:
    """Visual / Vital Class-Conditional GMM の Cohen's d と Fisher 寄与率グラフを保存します。"""
    fig, axes = plt.subplots(1, 2, figsize=(14.5, 5.6))

    for ax, info, title in [
        (axes[0], vis_gmm_info, "Visual GMM (vis_pls_1..3): Class Separation"),
        (axes[1], vit_gmm_info, "Vital GMM (7d Features): Class Separation"),
    ]:
        df_p = info["df"].iloc[::-1].reset_index(drop=True)
        d_vals = df_p["cohens_d"].to_numpy()
        colors = ["#DC2626" if d >= 0 else "#2563EB" for d in d_vals]

        bars = ax.barh(df_p["feature"], d_vals, color=colors, edgecolor="#1F2937", linewidth=0.5)
        ax.axvline(0.0, color="#111827", linewidth=1.0)
        ax.set_xlabel("Standardized Mean Difference (Cohen's d: Focus y=1 vs y=0)", fontsize=10, fontweight="bold")
        ax.set_title(title, fontsize=11.5, fontweight="bold", pad=10)
        ax.grid(axis="x", linestyle="--", alpha=0.35)
        ax.set_axisbelow(True)

        span = max(float(np.max(np.abs(d_vals))), 0.1)
        has_neg = bool(np.any(d_vals < 0))
        if has_neg:
            ax.set_xlim(-span * 2.35, span * 2.35)
        else:
            ax.set_xlim(-span * 0.25, span * 1.95)
        for bar, (_, row) in zip(bars, df_p.iterrows()):
            val = float(row["cohens_d"])
            txt = f"d={val:+.3f} (Fisher {row['fisher_share_pct']:.1f}%)"
            if val >= 0:
                ax.text(val + span * 0.04, bar.get_y() + bar.get_height() / 2.0, txt, va="center", ha="left", fontsize=8.5)
            else:
                ax.text(val - span * 0.04, bar.get_y() + bar.get_height() / 2.0, txt, va="center", ha="right", fontsize=8.5)

        legend_handles = [
            Patch(facecolor="#DC2626", edgecolor="#1F2937", label="Higher in Focus (y=1)"),
            Patch(facecolor="#2563EB", edgecolor="#1F2937", label="Lower in Focus (y=1)"),
        ]
        ax.legend(handles=legend_handles, loc="lower right", frameon=True, fontsize=8.5)

    plt.suptitle("Production P7-A: Class-Conditional GMM Standardized Effect Size (Cohen's d) & Fisher Share", fontsize=13, fontweight="bold", y=1.01)
    plt.tight_layout()
    fig.savefig(out_path, dpi=180, bbox_inches="tight")
    plt.close(fig)
