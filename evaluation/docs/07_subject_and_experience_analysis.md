# 07. 被験者別・協力経験別（`experienced`）横断層別分析要件

## 1. 目的

学習時の LOSO-CV（[`model_manifest.json`](file:///home/shigure/pbl/learning/models/15s/production_p7a/model_manifest.json)）でも `visual_ema` の ROC-AUC は全体 `0.7431` に対して **被験者間 std = `0.195`** と個人差が非常に大きい。

さらに評価データ収集（[`data_collect_eval/`](file:///home/shigure/pbl/data_collect_eval/)）には学習データ収集への協力経験を示す **`experienced`（`0`: 未経験 / `1`: 経験あり）** が記録されている。全体平均に埋もれやすい**個人差・符号反転・特定属性への偏り・過学習の兆候**を検出するため、本要件を全分析に横断適用する。

## 2. 層別軸（すべて必須）

1. **全体集計（Overall）**
2. **被験者別（Per-Subject: `subjectId` 単位）**
3. **協力経験別（By Experience: `experienced == 0` vs `experienced == 1`）**
   - ※`experienced == 1`（過去協力者）が極端に高性能で `experienced == 0`（完全未知被験者）が大幅に低い場合、**実験慣れ・個人特徴の漏洩・環境適合**の可能性として明示的に警告する。

## 3. 被験者別ダッシュボード（サマリー表）の必須列

全 `subjectId` を1行として以下を統合した横断サマリー CSV を出力する（Track A / Track B それぞれ）。

| カテゴリ | 必須列 |
| :--- | :--- |
| 基本情報 | `subjectId`, `experienced`, `n_windows`, `n_pos`, `n_neg`, `n_hrv_ready` |
| データ品質 | `nan_rate_mean`, `max_consec_nan_sec`, `spike_rate`, `quality_warning` |
| 分布ズレ | `emb_vis_mean_psi`, `vis_pls_1_ks`, `gmm_vis_ood_rate`, `gmm_vit_ood_rate` |
| PLS 挙動 | `vis_pls_1_d`, `vis_pls_1_auc`, `vis_pls_2_d`, `vis_pls_3_d`, `sign_flip_flag` |
| GMM 挙動 | `y_soft_vis_auc`, `y_soft_vital_auc`, `gmm1_vis_comp0_ratio`, `gmm1_vit_comp0_ratio` |
| 下流予測 | `p_vis_ema_auc`, `p_vital_ema_auc`, `p_meta_2feat_auc`, `p_meta_4feat_auc`, `balanced_acc_4feat` |
| 標準化差 | `welford_vs_offline_p_vis_mae`, `welford_vs_offline_auc_diff` |
| アンケート（B, D〜H 結合時） | `overall_focus_raw/score`, `difficulty_raw/score`, `comprehension_raw/score`, `prior_knowledge_raw/score`, `n_selected_sections` |

> **単一クラス・少数被験者の扱い**: Track B（アンケート回答）等で特定被験者のラベルがすべて `0` またはすべて `1` になる場合、AUC / Cohen's $d$ は `NaN` とし、例外終了せず平均スコア・分布指標のみ正常出力する。また被験者数が少ない場合（例: アンケート回答 $N=5$ 程度）は、p 値に依存せず記述統計・効果量・個別ドットプロットを中心に解釈する。

## 4. 異常・符号反転・外れ値検出ルール

以下の条件に該当する被験者を自動フラグ付けし、レポート内で個別考察対象として一覧化する。
- **`sign_flip_flag`**: `vis_pls_1` の Cohen's $d < 0$ または単体 ROC-AUC `< 0.50`
- **`low_auc_flag`**: `p_meta_4feat_ema` の ROC-AUC `< 0.55`
- **`ood_high_flag`**: `gmm_visual` または `gmm_vital` の対数尤度が学習時下位 5% を下回る割合が `>= 20%`
- **`quality_warning`**: Visual 6ch 平均 NaN 率 `>= 10%` またはスパイク率が全体上位外れ値

## 5. `experienced=0` vs `experienced=1` 群間比較

- 上記主要指標の**群別平均・標準偏差・中央値・IQR**
- 群間差の検定（標本数が十分な場合: Mann-Whitney U 検定・Cohen's $d$。少数被験者の場合は効果量と個別ドットプロットを重視し、過剰な断定を避ける旨を注記）
- `experienced=0` vs `experienced=1` での相関行列差・PLS 分布差・GMM サブクラスタ帰属比率差・TS2Vec 6ch 帰属比率差

## 6. 必須成果物

- `subject_summary_track_a.csv` / `subject_summary_track_b.csv`
- `experience_comparison_track_a.csv` / `experience_comparison_track_b.csv`
- `subject_performance_and_sign_flip.png`（被験者別 AUC / Cohen's $d$ / OOD 率 / 品質警告の一覧図）
- `experience_comparison_overview.png`（`experienced=0` vs `1` の主要指標箱ひげ＋ストリッププロット）
- `flagged_subjects_report.md`（フラグ該当被験者の要因切り分けメモ）
