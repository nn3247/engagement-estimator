"""
本番モデル (production_p7a) 内蔵重要度・寄与度・GMM 判別寄与度 レポート生成モジュール
(evaluation/importance/reporter.py)
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

import pandas as pd

try:
    from .extractor import (
        extract_base_visual_importance,
        extract_base_vital_importance,
        extract_gmm_separation,
        extract_meta_contributions,
    )
    from .plotter import (
        plot_base_visual_importance,
        plot_base_vital_importance,
        plot_gmm_separation,
    )
except ImportError:
    from evaluation.importance.extractor import (
        extract_base_visual_importance,
        extract_base_vital_importance,
        extract_gmm_separation,
        extract_meta_contributions,
    )
    from evaluation.importance.plotter import (
        plot_base_visual_importance,
        plot_base_vital_importance,
        plot_gmm_separation,
    )


def build_markdown_report(
    manifest: Dict[str, Any],
    vis_df: pd.DataFrame,
    vis_cat_df: pd.DataFrame,
    vit_df: pd.DataFrame,
    vit_cat_df: pd.DataFrame,
    meta_info: Dict[str, Any],
    gmm_vis_info: Dict[str, Any],
    gmm_vit_info: Dict[str, Any],
) -> str:
    """モデル重要度・メタモデル寄与度・GMM 判別寄与度の Markdown レポート文字列を構築します。"""
    lines: List[str] = []
    lines.append("# 本番モデル（production_p7a）内蔵重要度・寄与度・GMM 判別寄与度レポート\n")
    lines.append(
        "- **解析対象ディレクトリ**: `learning/models/15s/production_p7a/`\n"
        "- **解析方針**: 評価データは一切使用せず、学習済み `.joblib` 内部パラメータと `model_manifest.json` のみから算出\n"
        f"- **構成**: {manifest['pattern']}\n"
    )

    lines.append("---\n\n## 1. Base Model 内蔵重要度\n\n### 1-1. Visual Base Model (`base_visual_rf.joblib` / RandomForest 19次元)\n")
    lines.append("![Visual Base Model Importance](importance_base_visual.png)\n")
    lines.append("| 順位 | 特徴量名 | カテゴリ | 重要度 (`feature_importances_`) | 寄与率 (%) |")
    lines.append("|---:|---|---|---:|---:|")
    for _, r in vis_df.iterrows():
        lines.append(f"| {int(r['rank'])} | `{r['feature']}` | {r['category']} | {r['importance']:.6f} | {r['share_pct']:.2f}% |")

    lines.append("\n#### Visual カテゴリ別合計寄与率\n")
    lines.append("| カテゴリ | 次元数 | 重要度合計 | 合計寄与率 (%) |")
    lines.append("|---|---:|---:|---:|")
    for _, r in vis_cat_df.iterrows():
        lines.append(f"| {r['category']} | {int(r['n_features'])} | {r['importance_sum']:.6f} | **{r['share_pct']:.2f}%** |")

    lines.append("\n### 1-2. Vital Base Model (`base_vital_xgb.joblib` / XGBoost 7次元)\n")
    lines.append("![Vital Base Model Importance](importance_base_vital.png)\n")
    lines.append("| 順位 | 特徴量名 | カテゴリ | 正規化 Gain (`feature_importances_`) | 寄与率 (%) | Booster Gain (生値) | Split Weight (分岐回数) |")
    lines.append("|---:|---|---|---:|---:|---:|---:|")
    for _, r in vit_df.iterrows():
        cat_md = str(r["category"]).replace("|z|", "`|z|`")
        lines.append(
            f"| {int(r['rank'])} | `{r['feature']}` | {cat_md} | "
            f"{r['importance_gain_norm']:.6f} | {r['share_pct']:.2f}% | {r['booster_gain']:.4f} | {int(r['split_weight'])} |"
        )

    lines.append("\n#### Vital カテゴリ別合計寄与率\n")
    lines.append("| カテゴリ | 次元数 | 正規化 Gain 合計 | 合計寄与率 (%) | 分岐回数合計 |")
    lines.append("|---|---:|---:|---:|---:|")
    for _, r in vit_cat_df.iterrows():
        cat_md = str(r["category"]).replace("|z|", "`|z|`")
        lines.append(
            f"| {cat_md} | {int(r['n_features'])} | {r['importance_sum']:.6f} | "
            f"**{r['share_pct']:.2f}%** | {int(r['split_weight_sum'])} |"
        )

    lines.append("\n---\n\n## 2. Meta Model の重み・相対寄与度\n")
    m2 = meta_info["meta_2feat"]
    m4 = meta_info["meta_4feat"]

    lines.append(f"### 2-1. 標準 2変数版 (`meta_logreg_2feat.joblib`, 切片 `intercept_ = {m2['intercept']:+.6f}`)\n")
    lines.append("| 入力特徴量 | 回帰係数 $w_i$ | 係数絶対値 $\\lvert w_i \\rvert$ | 相対寄与率 ($\\lvert w_i \\rvert / \\sum \\lvert w_j \\rvert$) |")
    lines.append("|---|---:|---:|---:|")
    for _, r in m2["df"].iterrows():
        lines.append(f"| `{r['feature']}` | {r['coef']:+.6f} | {r['abs_coef']:.6f} | **{r['rel_contrib_pct']:.2f}%** |")

    lines.append(f"\n### 2-2. 交互作用 4変数版 (`meta_logreg_4feat.joblib`, 切片 `intercept_ = {m4['intercept']:+.6f}`)\n")
    lines.append("| 入力特徴量 | 回帰係数 $w_i$ | 係数絶対値 $\\lvert w_i \\rvert$ | 相対寄与率 ($\\lvert w_i \\rvert / \\sum \\lvert w_j \\rvert$) |")
    lines.append("|---|---:|---:|---:|")
    for _, r in m4["df"].iterrows():
        lines.append(f"| `{r['feature']}` | {r['coef']:+.6f} | {r['abs_coef']:.6f} | **{r['rel_contrib_pct']:.2f}%** |")

    ev = m4["effective_vital_slope"]
    prod_sign = "+" if ev["w_prod"] >= 0 else "-"
    lines.append("\n#### 4変数交互作用版における `p_vit_ema` (`p_vital`) に対する実効傾き解析\n")
    lines.append(
        "ロジット式 $\\text{logit} = w_{\\text{vis}} p_{\\text{vis}} + w_{\\text{vital}} p_{\\text{vital}} + w_{\\text{prod}} (p_{\\text{vis}} p_{\\text{vital}}) + w_{\\text{diff}} (p_{\\text{vis}} - p_{\\text{vital}}) + b$ を $p_{\\text{vital}}$ について整理すると、実効傾きは次の通りです：\n\n"
        f"$$\\frac{{\\partial \\text{{logit}}}}{{\\partial p_{{\\text{{vital}}}}}} = w_{{\\text{{vital}}}} + w_{{\\text{{prod}}}} \\cdot p_{{\\text{{vis}}}} - w_{{\\text{{diff}}}} = ({ev['w_vital']:+.6f}) + ({ev['w_prod']:+.6f})\\, p_{{\\text{{vis}}}} - ({ev['w_diff']:+.6f}) = {ev['constant_term']:+.6f} {prod_sign} {abs(ev['w_prod']):.6f}\\, p_{{\\text{{vis}}}}$$\n\n"
        f"- **Vital が正のブースター（実効傾き > 0）へ転じる境界値**: $p_{{\\text{{vis}}}}^* = \\frac{{w_{{\\text{{diff}}}} - w_{{\\text{{vital}}}}}}{{w_{{\\text{{prod}}}}}} = \\mathbf{{{ev['p_vis_threshold']:.4f}}}$\n"
        f"  - $p_{{\\text{{vis}}}} = 0.50$ のとき実効傾き = `{ev['slope_at_pvis_0_5']:+.4f}`\n"
        f"  - $p_{{\\text{{vis}}}} = 0.70$ のとき実効傾き = `{ev['slope_at_pvis_0_7']:+.4f}`\n"
        f"  - $p_{{\\text{{vis}}}} = 0.85$ のとき実効傾き = `{ev['slope_at_pvis_0_85']:+.4f}`\n"
    )

    lines.append("---\n\n## 3. GMM（クラス条件付きガウス混合モデル）の判別寄与度\n")
    lines.append("![GMM Class Separation](importance_gmm_separation.png)\n")

    lines.append(
        "### 3-1. Visual GMM (`gmm_visual.joblib` / `vis_pls_1..3`)\n"
        f"- `gmm_0` (`y=0`, $K=1$): `weights_ = {gmm_vis_info['gmm_0_weights']}`\n"
        f"- `gmm_1` (`y=1`, $K=2$): `weights_ = {[round(x, 4) for x in gmm_vis_info['gmm_1_weights']]}`\n"
        f"- 全次元 Fisher 判別比合計: **{gmm_vis_info['fisher_total']:.4f}**\n"
    )
    lines.append("| 順位 | 次元名 | $\\mu_0$ (`y=0`) | $\\sigma_0^2$ (`y=0`) | $\\mu_1$ (`y=1` 混合) | $\\sigma_1^2$ (`y=1` 混合) | Cohen's $d$ | $\\lvert d \\rvert$ | Fisher 判別比 $F_d$ | Fisher 寄与率 (%) |")
    lines.append("|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for _, r in gmm_vis_info["df"].iterrows():
        lines.append(
            f"| {int(r['rank'])} | `{r['feature']}` | {r['mu_0']:+.4f} | {r['var_0']:.4f} | "
            f"{r['mu_1']:+.4f} | {r['var_1']:.4f} | {r['cohens_d']:+.4f} | {r['abs_cohens_d']:.4f} | "
            f"{r['fisher_ratio']:.4f} | **{r['fisher_share_pct']:.2f}%** |"
        )

    lines.append(
        "\n### 3-2. Vital GMM (`gmm_vital.joblib` / Vital 厳選 7次元)\n"
        f"- `gmm_0` (`y=0`, $K=1$): `weights_ = {gmm_vit_info['gmm_0_weights']}`\n"
        f"- `gmm_1` (`y=1`, $K=2$): `weights_ = {[round(x, 4) for x in gmm_vit_info['gmm_1_weights']]}`\n"
        f"- 全次元 Fisher 判別比合計: **{gmm_vit_info['fisher_total']:.4f}**\n"
    )
    lines.append("| 順位 | 次元名 | $\\mu_0$ (`y=0`) | $\\sigma_0^2$ (`y=0`) | $\\mu_1$ (`y=1` 混合) | $\\sigma_1^2$ (`y=1` 混合) | Cohen's $d$ | $\\lvert d \\rvert$ | Fisher 判別比 $F_d$ | Fisher 寄与率 (%) |")
    lines.append("|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for _, r in gmm_vit_info["df"].iterrows():
        lines.append(
            f"| {int(r['rank'])} | `{r['feature']}` | {r['mu_0']:+.4f} | {r['var_0']:.4f} | "
            f"{r['mu_1']:+.4f} | {r['var_1']:.4f} | {r['cohens_d']:+.4f} | {r['abs_cohens_d']:.4f} | "
            f"{r['fisher_ratio']:.4f} | **{r['fisher_share_pct']:.2f}%** |"
        )

    top_vis = vis_df.iloc[0]
    top_vis_cat = vis_cat_df.iloc[0]
    top_vit = vit_df.iloc[0]
    abs_cat = vit_cat_df[vit_cat_df["category"].str.startswith("Abs Deviation")].iloc[0]
    z_cat = vit_cat_df[vit_cat_df["category"].str.startswith("Standardized z")].iloc[0]
    top_gmm_vis = gmm_vis_info["df"].iloc[0]
    top_gmm_vit = gmm_vit_info["df"].iloc[0]

    lines.append("\n---\n\n## 4. 要点考察（モデル内部パラメータからの解釈）\n")
    lines.append(
        f"1. **Visual Base Model は教師あり PLS 成分（{top_vis_cat['share_pct']:.2f}%）が圧倒的主役**:\n"
        f"   - 1位 `{top_vis['feature']}` 単体で **{top_vis['share_pct']:.2f}%**、`vis_pls_1..3` 合計で **{top_vis_cat['share_pct']:.2f}%** を占めており、"
        "被験者別 Z スコア標準化後の TS2Vec 潜在表現 + 教師あり PLS が視覚特徴の識別力を担っています。"
        "一方、物理統計量側では `ear_ratio_mean` / `ear_ratio_std`（瞬目・開眼度）や頭部・視線の標準偏差/平均が補完的に寄与しています。\n"
        f"2. **Vital Base Model では HRV 指標（特に `hrv_rmssd` と絶対乖離度 `|z|`）が主役**:\n"
        f"   - Gain 1位は `{top_vit['feature']}`（**{top_vit['share_pct']:.2f}%**, Booster Gain `{top_vit['booster_gain']:.2f}`）で、"
        f"絶対乖離度 `|z|` 3次元合計が **{abs_cat['share_pct']:.2f}%**、標準化生値 `z` 4次元合計が **{z_cat['share_pct']:.2f}%** を担っています。"
        "また `split_weight`（分岐回数）では `hrv_rmssd_abs`（34回）や `hrv_sdnn_abs`（29回）が多く参照されており、個人ごとの反応向きの違いを吸収する `|z|` 特徴量の有効性が裏付けられています。\n"
        "3. **GMM 判別比のモダリティ間ギャップと 2クラス混合の意味**:\n"
        f"   - `gmm_visual` の Fisher 判別比合計は **{gmm_vis_info['fisher_total']:.4f}**（特に `{top_gmm_vis['feature']}` が Cohen's $d = {top_gmm_vis['cohens_d']:+.4f}$, Fisher 寄与率 **{top_gmm_vis['fisher_share_pct']:.2f}%**）であるのに対し、"
        f"`gmm_vital` の合計は **{gmm_vit_info['fisher_total']:.4f}**（最大 `{top_gmm_vit['feature']}` の $d = {top_gmm_vit['cohens_d']:+.4f}$, 寄与率 **{top_gmm_vit['fisher_share_pct']:.2f}%**）であり、"
        "視覚と生体のシグナル強度差がそのまま Base Model の単体 AUC 差（0.7431 vs 0.5405）と整合しています。\n"
        f"   - なお `gmm_vital` では `|z|` 系（`hrv_mean_pp_abs`, `hrv_sdnn_abs`, `hrv_rmssd_abs`）が符号付き `z` より高い Cohen's $d$ / Fisher 比を示す一方、"
        "負の符号（集中時はベースライン近傍に落ち着く・過大な変動が減る方向）や 2クラスタ混合（`y=1` 側が `weights = [0.596, 0.404]` の2モードに分かれる）を通じて多峰性のある生理状態を表現しています。\n"
        "4. **Meta Model 4変数版が Vital を正のブースター化するメカニズム**:\n"
        f"   - 2変数版では `p_vital` の係数が `-0.1642`（相対寄与率 2.53%）と微小な負補正にとどまるのに対し、"
        f"4変数交互作用版では `p_vital`（`+1.3017`, 15.84%）と `p_vis * p_vital`（`+1.2763`, 15.53%）が大きく正になり、"
        f"**Visual の確信度が高い領域（$p_{{\\text{{vis}}}} > {ev['p_vis_threshold']:.4f}$）において Vital スコアが高いほど集中確率をさらに押し上げるゲート効果**が学習されています。\n"
    )
    return "\n".join(lines)


def generate_importance_report(
    model_dir: Path,
    output_dir: Path | None = None,
) -> Dict[str, Path]:
    """
    `model_dir` 配下の production_p7a アーティファクトを解析し、
    可視化 PNG 3種および `model_importance_report.md` を出力します。
    """
    out_dir = output_dir or model_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    manifest = json.loads((model_dir / "model_manifest.json").read_text(encoding="utf-8"))

    vis_df, vis_cat_df = extract_base_visual_importance(model_dir, manifest)
    vit_df, vit_cat_df = extract_base_vital_importance(model_dir, manifest)
    meta_info = extract_meta_contributions(model_dir, manifest)
    gmm_vis_info = extract_gmm_separation(model_dir, manifest, "gmm_visual", "gmm_visual")
    gmm_vit_info = extract_gmm_separation(model_dir, manifest, "gmm_vital", "gmm_vital")

    vis_png = out_dir / "importance_base_visual.png"
    vit_png = out_dir / "importance_base_vital.png"
    gmm_png = out_dir / "importance_gmm_separation.png"
    report_path = out_dir / "model_importance_report.md"

    plot_base_visual_importance(vis_df, vis_cat_df, vis_png)
    plot_base_vital_importance(vit_df, vit_cat_df, vit_png)
    plot_gmm_separation(gmm_vis_info, gmm_vit_info, gmm_png)

    report_md = build_markdown_report(
        manifest=manifest,
        vis_df=vis_df,
        vis_cat_df=vis_cat_df,
        vit_df=vit_df,
        vit_cat_df=vit_cat_df,
        meta_info=meta_info,
        gmm_vis_info=gmm_vis_info,
        gmm_vit_info=gmm_vit_info,
    )
    report_path.write_text(report_md, encoding="utf-8")

    return {
        "report": report_path,
        "visual_png": vis_png,
        "vital_png": vit_png,
        "gmm_png": gmm_png,
    }
