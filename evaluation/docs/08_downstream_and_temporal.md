# 08. 下流モデル挙動・時系列ドリフト・因果 EMA・Meta ゲート検証要件

## 1. 目的

PLS・GMM・TS2Vec の解析結果を実際の最終出力（`p_vis`, `p_vital`, `p_meta_2feat`, `p_meta_4feat`）と結び付け、
1. 評価データ上で本当に効いている特徴量（過学習している特徴量の特定）、
2. セッション経過に伴うドリフトとタスク境界での追従性、
3. Meta 4変数版の Vital ゲート機構（$p_{\text{vis}}^* = 0.6796$）の有効性

を検証する。

## 2. 評価データ上での Permutation Importance（実効特徴量重要度）

既存レポート（[`model_importance_report.md`](file:///home/shigure/pbl/learning/models/15s/production_p7a/model_importance_report.md)）の学習時内蔵重要度と、未知の評価データ上での実効寄与度を対比する。

- **対象モデル**:
  - Visual Base Model（`base_visual_rf.joblib`, 19次元）
  - Vital Base Model（`base_vital_xgb.joblib`, 7次元、HRV 安定区間 `is_hrv_ready == True` で評価）
- **評価指標**: ROC-AUC 低下量（主）および PR-AUC / MAE 変化量（副）
- **シャッフル条件**:
  - `n_repeats = 20`（乱数シード固定）
  - 通常の全件シャッフルに加え、可能であれば**被験者内シャッフル**も併記（個人差リークの排除）
- **過学習・劣化検出**:
  - 内蔵重要度が上位なのに評価データ Permutation Importance が `<= 0`（シャッフルするとむしろ精度が上がる）の特徴量に警告フラグを付与
- **実行軸**: Track A / Track B、`offline_z` / `welford_z`、`experienced=0/1` 別

## 3. SHAP 寄与分解解析（TreeSHAP & Meta 線形厳密寄与）

Permutation Importance では捉えきれない「**寄与の向き（正/負）**」「**非線形・閾値挙動**」「**1 ウィンドウ・1 被験者単位の予測内訳**」を明らかにする。

### 3.1 対象モデル・算出方式・依存ライブラリ
- **依存関係**: `shap` パッケージを `pyproject.toml` の `[dependency-groups].dev` に追加して使用する。
- **対象モデルと手法**:
  - **Visual Base Model**（`base_visual_rf.joblib`: 58 本・平均深さ 6.0・総ノード数 7,144）: **TreeSHAP**（`shap.TreeExplainer`）
  - **Vital Base Model**（`base_vital_xgb.joblib`: 50 本・`max_depth=2`、HRV 安定区間 `is_hrv_ready == True`）: **TreeSHAP**（`shap.TreeExplainer`、または `pred_contribs=True` との整合確認付き）
  - **Meta Models**（`meta_logreg_2feat.joblib`, `meta_logreg_4feat.joblib`）: ロジスティック回帰ロジット空間での**線形厳密寄与** $w_i (x_i - \mathbb{E}[x_i])$（および生寄与 $w_i x_i$ と切片 $b$）
- **実行・キャッシュ方針（ローカル CPU 全件実行）**:
  - RF・XGB ともに木構造が軽量なため、**全モデルでデフォルト全件（`--shap-samples 0`）× `offline_z` / `welford_z` の両方**を算出する（任意の上限 `--shap-samples` も CLI でサポート）。
  - SHAP 値は **`offline_z` / `welford_z` ごとに 1 回だけ計算**し、Track A / Track B / 被験者別 / `experienced` 別 / `A1 vs A0` 乖離 / 誤分類ローカル説明へ共通再利用する（重複計算を禁止）。
  - `check_additivity` 等で予測値と `base_value + sum(shap)` の一致を確認・記録する。

### 3.2 必須集計・可視化
- **全体集計（Global）**:
  - `mean(|SHAP|)` バーチャート（学習時内蔵重要度・評価時 Permutation Importance との並列比較表を含む）
  - **Beeswarm（Summary）プロット**: 特徴量値の高低による押し上げ／押し下げ方向（Visual 19d / Vital 7d / Meta 2feat・4feat）
  - **Dependence プロット**: 上位特徴量（例: `vis_pls_1..3`, `head_roll_diff_mean`, `hrv_rmssd`, `hrv_sdnn_abs` 等）の値 × SHAP 値（重要交互作用の色分け付き）
- **層別・比較集計**:
  - **被験者別（`subjectId`）・`experienced`（`0` / `1`）別**の `mean(|SHAP|)` / 平均符号付き SHAP テーブルおよびヒートマップ
  - **Track A vs Track B（`A1` vs `A0`）** での SHAP 寄与プロファイル差
- **ローカル説明（Waterfall プロット等）**:
  - 警告フラグ被験者（`sign_flip_flag`, `low_auc_flag`, `ood_high_flag`）の代表ウィンドウ
  - 高確信度の誤分類例（FP / FN）および `A1` / `A0` 乖離の代表ウィンドウ
  - 各被験者の平均予測を説明する被験者別寄与内訳

## 4. 時系列ドリフト・タスク境界・因果 EMA 解析

### 4.1 セッション前半 vs 後半のドリフト検証
動画ラベルを固定した状態（例: `cnn.mp4` 内の前半 vs 後半、`relax.mp4` 内の前半 vs 後半）で、以下の時間変化を検証する。
- 対象指標: `vis_pls_1..3`, `emb_vis`（PCA 主成分・ノルム）, `ear_ratio_mean`, `head_movement_var`, `gaze_movement_var`, `hrv_rmssd`, `hrv_sdnn`, `bpm_base_mean`, `p_vis`, `p_vital`, `p_meta_4feat`
- 指標: 前半 vs 後半の平均差・Cohen's $d$・時刻との Spearman 相関 $\rho$（全体・被験者別・`experienced` 別）
- **疲労・姿勢崩れによる偽陽性／偽陰性リスク**の評価

### 4.2 タスク境界（`cnn.mp4` → `relax.mp4`）の追従性と因果 EMA（`alpha=0.5`）
- 切り替え時刻 `t = 0` を基準に、前後（例: `-60s`〜`+90s`）の**平均時系列推移（中央値 + IQR 帯）**をプロットする。
- **EMA 適用前（raw）vs 適用後（`alpha=0.5` 因果 EMA）**の比較:
  - 予測スパイク（1ステップ間の $|\Delta p|$ の平均・95パーセンタイル）の抑制率
  - 切り替え後に予測値が中央値基準を跨ぐまでの**追従遅延（秒 / ウィンドウ数）**
  - ROC-AUC / PR-AUC / Balanced Acc / F1-Macro の EMA 前後比較
  - 感度確認として `alpha in {0.3, 0.5, 0.7, 1.0}` の簡易比較も任意出力可能

## 5. Meta Model 2変数版 vs 4変数版 & Vital ゲート効果検証

[`model_importance_report.md`](file:///home/shigure/pbl/learning/models/15s/production_p7a/model_importance_report.md) における4変数版の理論上の実効傾き:
$$\frac{\partial \text{logit}}{\partial p_{\text{vital}}} = -0.867403 + 1.276338\, p_{\text{vis}}$$
- 境界値: **$p_{\text{vis}}^* = 0.6796$**（$p_{\text{vis}} > 0.6796$ で Vital が正のブースターになる）

評価データ（HRV 安定区間 `is_hrv_ready == True`）で以下を検証する。
1. **全体性能比較**: `p_vis_ema`, `p_vital_ema`, `p_meta_2feat_ema`, `p_meta_4feat_ema` の ROC-AUC / PR-AUC / Balanced Acc / F1-Macro / MAE（閾値 `0.5175`）
2. **ゲート境界（`p_vis = 0.6796`）上下での層別分析**:
   - `p_vis <= 0.6796` 群と `p_vis > 0.6796` 群それぞれのサンプル数・実ラベル正例率
   - 各群内での `p_vital` と実ラベル（Track A / Track B）の相関・ROC-AUC
   - 各群内での `p_meta_4feat - p_meta_2feat`（および `p_meta_4feat - p_vis`）が予測精度を改善したか悪化させたか
3. **2次元決定面ヒートマップ**: `(p_vis_ema, p_vital_ema)` 平面上に `meta_logreg_4feat` の出力等高線・ゲート境界縦線 `x = 0.6796`・評価データ（正解 / 不正解色分け）を重畳表示する。

## 6. 必須成果物

- `permutation_importance_visual.csv` / `.png`（内蔵重要度 vs 評価時 Permutation Importance 並列比較）
- `permutation_importance_vital.csv` / `.png`
- `shap_summary_visual.csv` / `shap_summary_vital.csv` / `shap_summary_meta.csv`（全体 / 被験者別 / `experienced` 別 / Track A/B 別）
- `shap_beeswarm_visual.png` / `shap_beeswarm_vital.png` / `shap_beeswarm_meta.png`
- `shap_dependence_visual.png` / `shap_dependence_vital.png`
- `shap_subject_heatmap.png`（被験者 × 上位特徴量の mean `|SHAP|`・符号付き平均）
- `shap_local_waterfalls.png`（警告被験者・誤分類 FP/FN・`A1/A0` 代表例）
- `importance_tri_comparison.csv`（内蔵重要度 × Permutation Importance × mean `|SHAP|` の順位・比較表）
- `temporal_drift_metrics.csv` / `.png`（動画内前半 vs 後半ドリフト）
- `boundary_and_ema_comparison.csv` / `task_boundary_ema_trace.png`（境界前後推移 & EMA 比較）
- `meta_gate_verification.csv` / `meta_gate_decision_surface.png`（ゲート境界上下比較 & 2D 決定面）
- `downstream_overall_metrics.csv`（Visual / Vital / Meta 2feat / Meta 4feat 総合比較）
