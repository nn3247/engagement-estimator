# 00. 評価データによるモデル内部解析 要件定義（全体概要）

## 1. 背景と目的

本番モデル `production_p7a` については、すでに学習済みパラメータのみに基づく内蔵重要度・寄与度レポート（[`model_importance_report.md`](file:///home/shigure/pbl/learning/models/15s/production_p7a/model_importance_report.md)）が [`evaluation/importance/`](file:///home/shigure/pbl/evaluation/importance/main.py) で生成されている。

本要件定義は、新たに取得した**モデル評価用データ（[`data_collect_eval/`](file:///home/shigure/pbl/data_collect_eval/) で収集した Normal モード生データ → `preprocess` 既存モジュールを再利用する薄いラッパーで `evaluation/data/` 配下に 15s ウィンドウ化）**を用いて、未知データ上での PLS・GMM・TS2Vec および下流モデル群の**中身（内部表現・判別寄与・分布ズレ・挙動・時間／チャネル根拠）**を包括的に可視化・診断するための仕様を定める。

さらに、事後アンケートで回答された**「被験者がどの部分に集中したか」**という主観申告情報を取り込み、動画ラベル（Track A）と独立した評価軸（Track B）として分析できる設計とする。

## 2. スコープ・対象モデル

### 2.1 解析対象（`production_p7a` で実際に使用されるコンポーネントのみ）

| コンポーネント | 参照ファイル | 役割・解析対象 |
| :--- | :--- | :--- |
| Visual TS2Vec (PyTorch) | [`learning/hr_only/models/ts2vec_model_visual_15s.pt`](file:///home/shigure/pbl/learning/hr_only/models/ts2vec_model_visual_15s.pt) | 埋め込み抽出、Max Pooling 前特徴マップ `(B, 32, T)`、勾配帰属・チャネル遮蔽 |
| Visual TS2Vec (ONNX) | [`learning/models/15s/production_p7a/ts2vec_model_visual_15s.onnx`](file:///home/shigure/pbl/learning/models/15s/production_p7a/ts2vec_model_visual_15s.onnx) | 本番推論パス再現・PyTorch `.pt` との出力等価検証 |
| Visual PLS (`pls_vis`) | [`learning/models/15s/production_p7a/pls_model.joblib`](file:///home/shigure/pbl/learning/models/15s/production_p7a/pls_model.joblib) 内の `pls_vis` のみ | 32d → 3d 教師あり射影ベクトル (`vis_pls_1..3`)、重み・負荷量・符号確認 |
| Visual GMM | [`learning/models/15s/production_p7a/gmm_visual.joblib`](file:///home/shigure/pbl/learning/models/15s/production_p7a/gmm_visual.joblib) | `vis_pls_1..3` に対する `ClassConditionalGMM` (`gmm_0`: K=1, `gmm_1`: K=2) |
| Vital GMM | [`learning/models/15s/production_p7a/gmm_vital.joblib`](file:///home/shigure/pbl/learning/models/15s/production_p7a/gmm_vital.joblib) | Vital 7次元に対する `ClassConditionalGMM` (`gmm_0`: K=1, `gmm_1`: K=2) |
| Visual Base Model | [`learning/models/15s/production_p7a/base_visual_rf.joblib`](file:///home/shigure/pbl/learning/models/15s/production_p7a/base_visual_rf.joblib) | RandomForest（19次元） |
| Vital Base Model | [`learning/models/15s/production_p7a/base_vital_xgb.joblib`](file:///home/shigure/pbl/learning/models/15s/production_p7a/base_vital_xgb.joblib) | XGBoost（7次元） |
| Meta Models | [`meta_logreg_2feat.joblib`](file:///home/shigure/pbl/learning/models/15s/production_p7a/meta_logreg_2feat.joblib), [`meta_logreg_4feat.joblib`](file:///home/shigure/pbl/learning/models/15s/production_p7a/meta_logreg_4feat.joblib) | 2変数版 / 4変数交互作用版（ゲート境界 $p_{\text{vis}}^* = 0.6796$） |
| モデルメタ情報 | [`model_manifest.json`](file:///home/shigure/pbl/learning/models/15s/production_p7a/model_manifest.json) | 特徴量順序・閾値 (`0.5175`)・EMA `alpha=0.5`・学習時指標 |
| 学習データ（比較基準） | [`learning/hr_only/data/windowed/15s/`](file:///home/shigure/pbl/learning/hr_only/data/windowed/15s/) | `N=8,864`, 16被験者。分布ズレ・相関差分・GMM比較のベースライン |

### 2.2 対象外（明示的に除外）

- `pls_model.joblib` 内の **`pls_bio`**（`production_p7a` 本番構成で破棄され未使用のため除外）
- Vital 用 TS2Vec **`learning/hr_only/models/ts2vec_model_vital_15s.pt`**（同上、未使用のため除外）
- `learning/models/15s/` 直下の旧 `.pt` モデル群および `base_model/` / `meta_model/` 旧実験成果物
- Custom モード（`video_mode=1`, `ts2vec.mp4`, `label=2`）の評価データ
- 既存 [`evaluation/importance/`](file:///home/shigure/pbl/evaluation/importance/main.py) および [`preprocess/`](file:///home/shigure/pbl/preprocess/) のコード変更（そのまま維持し、評価前処理ラッパーおよび本解析は新規サブパッケージとして実装する）

## 3. 主要な設計方針

1. **Dual-Track 独立評価**: 動画ラベル（Track A: `cnn.mp4=1 / relax.mp4=0`）と事後アンケート申告ラベル（Track B: `cnn.mp4` セクション 1〜5 の選択=`1` / 非選択=`0`、`sec-00`・`relax.mp4` は `NaN`、使用列 B, D〜H のみ）の**2系統を独立の評価軸**として全分析を実行する。
2. **2種の標準化モード比較**: 学習時と同じ**オフライン被験者別 Z スコア**と、本番推論と同じ**逐次 Welford Z スコア**の両方を算出し、差分を比較する。
3. **3段階の層別集計**: 全分析で**全体集計 / 被験者別（`subjectId`） / 協力経験別（`experienced`: `0` vs `1`）**の層別出力を必須とする。
4. **完全リークフリー・再現性**: 評価データはモデルの再学習・パラメータ更新には一切使用しない（固定重みでの推論・診断のみ）。乱数シードを固定し、静的成果物（Markdown / PNG / CSV / JSON）として再現可能に出力する。
5. **ローカル CPU 効率重視**: TS2Vec 解析を含む全工程はローカル CPU 環境（14 コア / RAM 7.5 GB / GPU なし）で現実的な時間・省メモリに完了する設計とする（詳細は [`06_ts2vec_attribution.md`](file:///home/shigure/pbl/evaluation/docs/06_ts2vec_attribution.md)）。
6. **非破壊・日本語レポート**: 出力レポートは日本語 Markdown で作成し、表の数値とプロット、計算元 CSV を一貫して対応付ける。

## 4. ドキュメント構成一覧

| ファイル | 内容 |
| :--- | :--- |
| [00_overview.md](file:///home/shigure/pbl/evaluation/docs/00_overview.md) | 本書（全体概要・対象範囲・設計方針） |
| [01_data_and_preprocessing.md](file:///home/shigure/pbl/evaluation/docs/01_data_and_preprocessing.md) | 評価データ仕様、`preprocess` 出力契約、Dual-Track ラベル、データ品質チェック |
| [02_domain_shift_and_standardization.md](file:///home/shigure/pbl/evaluation/docs/02_domain_shift_and_standardization.md) | 学習データとの分布ズレ検証、オフライン vs Welford 標準化差分 |
| [03_pls_analysis.md](file:///home/shigure/pbl/evaluation/docs/03_pls_analysis.md) | PLS (`pls_vis`) 3ベクトルの具体的中身・相関・分離度・符号反転検査 |
| [04_correlation_maps.md](file:///home/shigure/pbl/evaluation/docs/04_correlation_maps.md) | 特徴量相関マップ・多重共線性・学習 vs 評価の相関差分 |
| [05_gmm_analysis.md](file:///home/shigure/pbl/evaluation/docs/05_gmm_analysis.md) | GMM 判別寄与の比較、`gmm_1` サブクラスタ帰属、対数尤度・OOD 検知 |
| [06_ts2vec_attribution.md](file:///home/shigure/pbl/evaluation/docs/06_ts2vec_attribution.md) | TS2Vec Visual (`.pt`/`.onnx`) 時間活性・勾配帰属・チャネル遮蔽・潜在空間可視化 |
| [07_subject_and_experience_analysis.md](file:///home/shigure/pbl/evaluation/docs/07_subject_and_experience_analysis.md) | 被験者別 (`subjectId`)・協力経験別 (`experienced`: 0/1) 横断層別分析 |
| [08_downstream_and_temporal.md](file:///home/shigure/pbl/evaluation/docs/08_downstream_and_temporal.md) | Permutation Importance・SHAP（TreeSHAP & Meta 厳密寄与）・時系列ドリフト・因果 EMA・Meta 4変数版ゲート効果 |
| [09_survey_focus_analysis.md](file:///home/shigure/pbl/evaluation/docs/09_survey_focus_analysis.md) | 事後アンケート「集中した箇所」調査（列 B, D〜H 仕様・`cnn_transcript.json` 秒数・Track A との比較） |
| [10_outputs_and_architecture.md](file:///home/shigure/pbl/evaluation/docs/10_outputs_and_architecture.md) | 出力ファイル構成、実装アーキテクチャ、CLI 仕様、優先度・受け入れ基準 |

## 5. 用語集

| 用語 | 定義 |
| :--- | :--- |
| **Track A** | 動画ラベル（`cnn.mp4` = 1, `relax.mp4` = 0）を正解軸とする評価系統 |
| **Track B** | 事後アンケートの `cnn.mp4` セクション 1〜5 選択／非選択を正解軸とする評価系統（[`09_survey_focus_analysis.md`](file:///home/shigure/pbl/evaluation/docs/09_survey_focus_analysis.md)） |
| **`experienced`** | `data_collect_eval` が記録する学習データ収集への協力経験（`1`: あり, `0`: なし） |
| **オフライン Z** | 各被験者の全ウィンドウ統計量（平均・標準偏差）を用いて行う Z スコア標準化 |
| **Welford Z** | 本番推論（[`OnlineWelfordStandardizer`](file:///home/shigure/pbl/inference_system/backend/app/inference/predictor.py#L196-L234)）と同じ逐次更新による Z スコア標準化（`min_std=1e-6`） |
| **HRV 安定区間** | 本番推論のフル融合条件（45秒以上経過し `hrv_mean_pp`, `hrv_sdnn`, `hrv_rmssd`, `bpm_base_mean` が有限値）を満たすウィンドウ区間 |
