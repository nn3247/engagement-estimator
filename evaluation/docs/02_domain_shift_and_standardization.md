# 02. 学習データとの分布ズレ（ドメインシフト）と標準化方式の差分比較要件

## 1. 目的

評価データにおける PLS・GMM・TS2Vec の挙動変化や精度低下が、
1. **モデル自体の汎化限界**によるものか、
2. **撮影環境・被験者層・前処理条件による分布ズレ（ドメインシフト）**によるものか、
3. **オフライン被験者別 Z スコア（学習時）と逐次 Welford Z スコア（本番推論時）の差**によるものか、

を切り分ける。

## 2. 比較対象の特徴量群

| 群 | 特徴量 | 次元 |
| :--- | :--- | :---: |
| TS2Vec 潜在表現 | `emb_vis_0..31`（生値 & 標準化後） | 32d |
| Visual PLS 特徴量 | `vis_pls_1..3` | 3d |
| Visual 明示的統計量 | `ear_ratio_*`, `head_*`, `gaze_*`（生値 & 標準化後） | 16d |
| Vital ベース特徴量 | `hrv_mean_pp`, `hrv_sdnn`, `hrv_rmssd`, `bpm_base_mean`（生値 & 標準化後） | 4d |
| Vital 絶対乖離度 | `hrv_mean_pp_abs`, `hrv_sdnn_abs`, `hrv_rmssd_abs` | 3d |
| Visual 入力波形統計 | 6ch 時系列のウィンドウ平均・標準偏差・振幅分布 | 6ch |

## 3. 学習データとの分布ズレ（ドメインシフト）解析要件

基準データ: [`learning/hr_only/data/windowed/15s/`](file:///home/shigure/pbl/learning/hr_only/data/windowed/15s/)（`N=8,864`, 16被験者）

### 3.1 統計量・距離指標
各特徴量について学習データ vs 評価データ（全体・`experienced=0`・`experienced=1`・Track A/B ラベル別）で以下を算出する。
- 平均・標準偏差・中央値・IQR・最小/最大・歪度・尖度
- **KS 統計量（Kolmogorov-Smirnov）** と p値
- **Wasserstein 距離（Earth Mover's Distance）**
- **PSI（Population Stability Index）**（目安: `< 0.1` 軽微, `0.1–0.25` 中程度, `>= 0.25` 大）
- `emb_vis`（32d）や `vis_pls`（3d）に対する多変量分布差（例: 平均ベクトルの L2/コサイン距離、共分散行列ノルム差、学習データ PCA 上への射影比較）

### 3.2 可視化
- 分布ズレ上位特徴量の **Train vs Eval 重ね合わせ KDE / ヒストグラム**（`vis_pls_1..3`、Vital 7d、`ear_ratio_mean` 等）
- `emb_vis_0..31` 各次元の Train vs Eval KS 統計量・PSI バーチャート
- 学習データで fit した 2D PCA 上への評価データ重畳散布図（`experienced=0/1` 別）
- 被験者単位で見た特徴量平均・分散の Train 被験者分布との比較（箱ひげ図 / ストリッププロット）

## 4. 標準化方式の差分比較要件（オフライン Z vs 逐次 Welford Z）

### 4.1 比較する2方式
1. **オフライン被験者別 Z スコア（`offline_z`）**:
   - 各 `subjectId` の評価セッション全ウィンドウの平均・標準偏差で標準化（学習時と同じ定義）。
2. **逐次 Welford Z スコア（`welford_z`）**:
   - 本番推論の [`OnlineWelfordStandardizer`](file:///home/shigure/pbl/inference_system/backend/app/inference/predictor.py#L196-L234)（`min_std=1e-6`, `n<=1` は `0.0`）を時刻昇順で各被験者ごとに適用。
   - `emb_vis` (32d), `vis_stats` (16d), `vital_base` (4d) を独立の Welford 器で更新し、Vital 絶対乖離度 `|z|` 3d は `welford_z` 適用後に算出する。

> **注記**: 本番 `data_collect_eval` Normal モードでは前半が `cnn.mp4` (`label=1`)・後半が `relax.mp4` (`label=0`) であるため、逐次 Welford では**前半（集中タスク）の統計が基準になりやすく、順序バイアスが発生する可能性がある**。本比較ではその影響を定量化する。

### 4.2 差分評価指標
`offline_z` と `welford_z` のそれぞれで下流（`vis_pls_1..3`, `gmm_visual/vital`, `base_visual_rf`, `base_vital_xgb`, `meta_logreg_2feat/4feat`）まで通した上で、次を比較する。
- **特徴量レベルの差**: `emb_vis`, `vis_stats`, `vital_base`, `vis_pls_1..3` ごとの MAE / RMSE / Pearson $r$ / Spearman $\rho$
- **時間経過別の収束挙動**: セッション開始後 `0–30s`, `30–60s`, `60–120s`, `120s+` ごとの `|offline_z - welford_z|` 推移（何秒で安定するか）
- **動画順序バイアスの確認**: `cnn.mp4` 区間と `relax.mp4` 区間それぞれでの平均シフト量（`mean(welford_z) - mean(offline_z)`）
- **下流出力への影響**: `p_vis`, `p_vital`, `p_meta_2feat`, `p_meta_4feat` の差分、2値判定一致率（閾値 `0.5175`）、ROC-AUC / Balanced Acc 差
- **被験者別・`experienced` 別の影響差**

## 5. 必須成果物

- `domain_shift_metrics.csv`（全特徴量 × KS / Wasserstein / PSI / 分位統計）
- `domain_shift_summary.png`（PSI / KS ランキング、主要分布比較、PCA 重畳図）
- `standardization_delta_features.csv`（特徴量・時間帯・被験者別の `offline_z` vs `welford_z` 差分）
- `standardization_delta_downstream.csv`（PLS・GMM・Base・Meta への影響比較表）
- `standardization_convergence.png`（時間経過に伴う誤差収束・タスク区間バイアス図）
