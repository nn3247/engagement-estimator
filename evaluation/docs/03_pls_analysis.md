# 03. PLS (`pls_vis`) の 3 ベクトル解析要件

## 1. 目的と対象範囲

- 対象: [`learning/models/15s/production_p7a/pls_model.joblib`](file:///home/shigure/pbl/learning/models/15s/production_p7a/pls_model.joblib) 内の **`pls_vis`（32d → 3d）のみ**。
  - ※同ファイルに保存されている `pls_bio` は本番 `production_p7a` で未使用のため**対象外**とする。
- 保存仕様の確認値: `x_weights_.shape = (32, 3)`, `y_loadings_.shape = (1, 3)`, `vis_signs_ = [1, -1, 1]`, `n_samples=8,864`, `n_users=16`, 学習ターゲット `task_label_y`。
- 目的:
  1. `vis_pls_1`, `vis_pls_2`, `vis_pls_3` の**3つのベクトルが具体的にどの潜在次元・どの物理現象を表しているか**を明らかにする。
  2. 評価データ上で実際にラベル（Track A / Track B）を分離できているか、学習時の符号・向きが維持されているかを確認する。

## 2. 必須解析項目

### 2.1 モデル内部ベクトルの完全展開（重み・負荷量・符号）
`pls_vis` から以下を抽出し、すべて **`vis_signs_` による符号整列後の実効方向**と生値の両方を明記して一覧化する。
- `x_weights_`（$W$, shape `32×3`）: 各 PLS 成分の直接重み
- `x_rotations_`（$W^*$, shape `32×3`）: 標準化済み 32d 埋め込み `emb_vis_z` を直接 `vis_pls_1..3` へ写像する実効射影ベクトル
- `x_loadings_`（$P$, shape `32×3`）: 埋め込み空間での説明方向
- `y_loadings_`（$Q$, shape `1×3`）: 学習ターゲット `task_label_y` への寄与
- `vis_signs_`（shape `3`）: 符号整列フラグ
- 各成分の**L2寄与上位次元（例: Top-5 / Top-10）**、重みのスパース性（エントロピー／ Gini 係数）、および 3成分間の直交性（コサイン類似度行列）

> ※`pls_vis` 内部に保持されている `scale` 変換パラメータ（`_x_mean`, `_x_std`, `_y_mean`, `_y_std`）も確認・出力し、被験者別 Z スコア後の再スケーリングによる実効倍率を明示する。

### 2.2 物理特徴量・TS2Vec 潜在次元との意味付け
評価データ（および比較用の学習データ）において、各成分 `vis_pls_1`, `vis_pls_2`, `vis_pls_3` と以下の指標との相関（Pearson $r$ および Spearman $\rho$）を算出し、「各ベクトルが物理的に何を見ているか」を解釈する。
- Visual 明示的物理統計量 16次元（`ear_ratio_*`, `head_*`, `gaze_*`）
- TS2Vec 埋め込み `emb_vis_0..31`（32次元）
- 必要に応じて `hrv_*` / `bpm_base_mean` との交差相関（間接的な生理状態連動の確認）
- 各成分の上位スコア／下位スコアに該当する代表ウィンドウの特徴プロファイル（上位10% vs 下位10% の物理統計量平均差・代表時系列波形サンプル）

### 2.3 評価データ上での分離度・有効性評価（Track A / Track B × 2標準化モード）
`vis_pls_1`, `vis_pls_2`, `vis_pls_3` それぞれおよび 3次元全体について、以下を算出する。
- ラベル別平均・標準偏差・中央値
- **Cohen's $d$**（集中 vs 非集中の効果量と符号）
- **単体 ROC-AUC**（0.5 未満の場合は**符号反転**として明示）
- **説明分散比**（3成分それぞれの寄与率）
- `y_video`（Track A）および `y_survey`（Track B）に対する相関係数（Pearson $r$, Point-Biserial / Spearman）
- **学習時（[`model_importance_report.md`](file:///home/shigure/pbl/learning/models/15s/production_p7a/model_importance_report.md) の `vis_pls_1: d=+1.0800`, `vis_pls_2: d=+0.5825`, `vis_pls_3: d=+0.3363`）との比較表**

### 2.4 3次元空間の可視化と符号反転診断
- `(vis_pls_1, vis_pls_2)`, `(vis_pls_1, vis_pls_3)`, `(vis_pls_2, vis_pls_3)` の2D散布図（Track A / Track B、`experienced=0/1`、学習データ重畳）
- 3成分ごとのラベル別 KDE / バイオリンプロット
- **被験者別の符号反転・分離度テーブル**: 各 `subjectId` について `vis_pls_1..3` の Cohen's $d$・AUC を算出し、学習時と逆向き（$d < 0$ / $\text{AUC} < 0.5$）になっている被験者をハイライトする。
- **標準化モード差**: `offline_z` と `welford_z` で `vis_pls_1..3` のベクトル値・ランキング・分離度がどれだけ変化するか。

## 3. 必須成果物

- `pls_vis_vectors.csv`（32次元 × `x_weights_`, `x_rotations_`, `x_loadings_`, 符号整列前後）
- `pls_vis_physical_interpretation.csv`（`vis_pls_1..3` × 16d 物理統計量相関、上位/下位10% プロファイル差）
- `pls_vis_separation_comparison.csv`（Train vs Eval、`offline_z` vs `welford_z`、Track A/B 別、被験者別・`experienced` 別）
- `pls_vis_vectors_heatmap.png`（32d × 3成分の `x_rotations_` / `x_weights_` ヒートマップ）
- `pls_vis_distributions.png`（3成分のラベル別分布 & 学習データ比較）
- `pls_vis_scatter_pairs.png`（3成分ペア散布図）
- `pls_vis_subject_sign_flip.png`（被験者 × `vis_pls_1..3` の Cohen's d / AUC ヒートマップ）
