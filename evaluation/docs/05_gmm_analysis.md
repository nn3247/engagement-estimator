# 05. GMM 判別寄与の比較・分布当てはまり解析要件

## 1. 目的と対象モデル

対象モデル（`production_p7a` の `ClassConditionalGMM`）:
- **Visual GMM**: [`gmm_visual.joblib`](file:///home/shigure/pbl/learning/models/15s/production_p7a/gmm_visual.joblib)（入力: `vis_pls_1..3` 3次元、`gmm_0`: K=1, `gmm_1`: K=2, weights `[0.643, 0.357]`）
- **Vital GMM**: [`gmm_vital.joblib`](file:///home/shigure/pbl/learning/models/15s/production_p7a/gmm_vital.joblib)（入力: Vital 7次元、`gmm_0`: K=1, `gmm_1`: K=2, weights `[0.5962, 0.4038]`）

既存レポート（[`model_importance_report.md`](file:///home/shigure/pbl/learning/models/15s/production_p7a/model_importance_report.md)）にある**学習時パラメータ由来の判別比**（Visual Fisher 合計 `0.8094`, Vital Fisher 合計 `0.1299`）と、**評価データ上での実測値・当てはまり・サブクラスタ帰属**を比較する。

> ※`gmm_visual` / `gmm_vital` は学習時のソフトラベル生成用でオンライン推論では呼ばれないが、評価データを固定済み GMM に通すことで、潜在分布の妥当性・外れ値・モード崩壊を診断できる。

## 2. 必須解析項目

### 2.1 判別寄与指標の学習時 vs 評価データ比較
Visual 3d・Vital 7d の各次元について、以下の比較表（Track A / Track B × `offline_z` / `welford_z`）を作成する。
- クラス別平均 $\mu_0, \mu_1$、分散 $\sigma_0^2, \sigma_1^2$
- **Cohen's $d$**（学習時パラメータ値 vs 評価データ実測値、**符号反転チェック**）
- **Fisher 判別比 $F_d = (\mu_1 - \mu_0)^2 / (\sigma_0^2 + \sigma_1^2)$** と全次元合計に対する**Fisher 寄与率 (%)**
- 次元別寄与順位の変動（例: Vital 1位が `hrv_sdnn_abs` のまま維持されているか、順位相関 Spearman $\rho$）

### 2.2 事後確率（ソフトラベル `y_soft_vis` / `y_soft_vital`）の評価
固定済み GMM から評価データの事後確率 $P(y=1 \mid x)$ を算出し、評価ラベル（Track A / Track B）との整合性を検証する。
- `y_soft_vis` と `y_soft_vital` の分布ヒストグラム（ラベル別）
- 単体 **ROC-AUC / PR-AUC / Brier Score / Pearson $r$**（学習データ上の参考値と比較）
- **確信度分布**: 境界付近（$0.4 \le p \le 0.6$）に滞留しているサンプル比率

### 2.3 `gmm_1`（$K=2$）サブクラスタ帰属とモード崩壊チェック
`gmm_1` は集中クラスを2つのガウス成分（Component 0 / Component 1）で表現している。
- 評価サンプルを `gmm_1.predict_proba(x)` に通した際の**サブクラスタ帰属比率**（学習時重み `[0.643, 0.357]` / `[0.596, 0.404]` との比較）
- **被験者別・`experienced` 別の帰属偏り**: 特定の被験者や属性が片方のサブクラスタに極端に偏っていないか（個人差表現として機能しているか／モード崩壊していないか）
- 各サブクラスタに落ちた評価サンプルの物理特徴プロファイル平均

### 2.4 対数尤度・OOD（分布外）検知
- `gmm_0.score_samples(x)` / `gmm_1.score_samples(x)` および最大対数尤度の分布を、**学習データ（ベースライン） vs 評価データ**で比較する。
- 学習データの低パーセンタイル（例: 下位 5%・1%）を下回る**分布外（OOD）率**を全体・被験者別・`experienced` 別・ラベル別に算出する。
- 対数尤度が極端に低いサンプルと、データ品質（NaN 率・スパイク率）や予測誤差の関連を確認する。

## 3. 可視化要件

- **学習時 vs 評価データ Fisher 寄与率・Cohen's $d$ 並列バーチャート**（Visual 3d / Vital 7d）
- **1次元密度オーバーレイ図**: 学習済み `gmm_0` / `gmm_1`（混合および各コンポーネント点線）の確率密度曲線の上に、評価データのラベル別ヒストグラム／KDE を重ねて表示（全 Visual 3d・Vital 7d）
- **Visual GMM 2D 等高線図**: `(vis_pls_1, vis_pls_2)` 上に `gmm_0` / `gmm_1`（2コンポーネント）の 1σ/2σ 楕円と評価データ散布図を重畳
- **対数尤度分布図**: Train vs Eval の `score_samples` 分布および OOD 閾値ライン
- **サブクラスタ帰属率バーチャート**: 被験者別・`experienced` 別の Component 0 / Component 1 比率

## 4. 必須成果物

- `gmm_separation_comparison.csv`（Visual / Vital × 次元 × Train / Eval × Track A/B × 標準化モード）
- `gmm_posterior_metrics.csv`（`y_soft_vis`, `y_soft_vital` の ROC-AUC / PR-AUC / Brier / 境界滞留率）
- `gmm_subcluster_assignment.csv`（`gmm_1` K=2 帰属比率、全体 / 被験者別 / `experienced` 別）
- `gmm_log_likelihood_ood.csv`（Train vs Eval 尤度統計・OOD 率）
- `gmm_separation_comparison.png`
- `gmm_density_overlay_visual.png` / `gmm_density_overlay_vital.png`
- `gmm_visual_contours.png`
- `gmm_subcluster_and_ood.png`
