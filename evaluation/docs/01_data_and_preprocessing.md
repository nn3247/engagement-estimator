# 01. 評価データ・前処理契約・データ品質チェック要件

## 1. 対象データ仕様

- **収集元**: [`data_collect_eval/`](file:///home/shigure/pbl/data_collect_eval/)（Normal モード限定: `video_mode == 0`）
- **動画ラベル (`label`)**:
  - `1`: `cnn.mp4`（集中タスク動画）
  - `0`: `relax.mp4`（リラックス動画）
  - `2`: `ts2vec.mp4`（Custom モード）が混入している場合は**フィルタ除外し警告ログを出力**する
- **被験者属性メタデータ（必須列）**:
  - `subjectId`: 10桁英数字の被験者識別子
  - `experienced`: `0`（学習データ収集未経験） / `1`（協力経験あり）
  - ウィンドウ時刻情報: `start_time` / `end_time`（動画開始基準秒および経過時刻。時系列ソート・境界判定・アンケート結合に使用）

## 2. 評価データの格納先・`preprocess` 非変更ラッパー設計

### 2.1 格納先と Firebase 接続
- **出力ルート**: **`evaluation/data/`**（`.gitignore` の `**/data/` に自動該当し、学習データ `preprocess/data/` とも完全に分離）
  - `evaluation/data/raw/`: 生データ・ダウンロード済みファイル
  - `evaluation/data/features/`: `preprocess` 特徴量 CSV（`snr_db` 列を含む）
  - `evaluation/data/windowed_hrv/15s/`: 最終ウィンドウ化データ（`X_visual.npy`, `X_windows.npy`, `metadata.csv` 等）
  - `evaluation/data/subject_metadata.csv`: 生 JSON から抽出したサイドカーメタデータ（`subjectId`, `username`, `experienced`, `video_mode`）
- **Firebase 取得設定**: `preprocess` と同じ DB を使用するため、[`preprocess/config.yaml`](file:///home/shigure/pbl/preprocess/config.yaml) の `firebase` 設定（`key_path`, `storage_bucket`, `storage_prefix`）を参照・再利用する。**認証情報や API キー自体は本ドキュメント・新規コードへ直書きしない。**

### 2.2 `preprocess/` 非変更ラッパー要件（`preprocess_eval.py`）
現状の `preprocess/` 配下のコードは**一切変更せず**、評価側ラッパーから既存モジュール（`DataPipeline`, `LandmarkPipeline`, `RGBPipeline`, `windowing` 等）を呼び出して次を実現する。
1. **Normal モード限定フィルタ**: 生 JSON ルートおよびフレームの `video_mode == 0` かつ `label in {0, 1}` のみを通し、`video_mode == 1` / `label == 2` は除外して警告ログを残す。
2. **`experienced` の抽出（サイドカー方式）**: 生 JSON ルートの `experienced`（`0` / `1`）・`subjectId`・`video_mode` をラッパー側で `evaluation/data/subject_metadata.csv` へ保存し、ウィンドウ化後の `metadata.csv` に `subjectId` / `username` で結合する。
3. **`snr_db` の付与**: `preprocess` が出力する特徴量 CSV にはすでに [`snr_db`](file:///home/shigure/pbl/preprocess/pipeline/pipeline.py#L213) 列が存在するため、ラッパー側で各ウィンドウの `(start_time, end_time)` 範囲から **`snr_db_mean` / `snr_db_min`** を集計して `metadata.csv` に付与する。

## 3. `preprocess` ウィンドウ化後の入力契約

### 3.1 時系列入力（TS2Vec Visual 用）
- ウィンドウ長・周波数: **15秒 × 50Hz（`T = 750`）**
- 形状: `(N, 750, 6)`, `float32`
- チャネル順序（[`learning/features/constants.py`](file:///home/shigure/pbl/learning/features/constants.py) および `X_visual.npy` 準拠）:
  1. `ear_ratio`
  2. `head_pitch_diff`
  3. `head_yaw_diff`
  4. `head_roll_diff`
  5. `gaze_v_deg_diff`
  6. `gaze_h_deg_diff`

### 3.2 明示的特徴量（`model_manifest.json` 準拠）
- **Visual 明示的統計量（16次元）**:
  - 平均 (6): `ear_ratio_mean`, `head_pitch_diff_mean`, `head_yaw_diff_mean`, `head_roll_diff_mean`, `gaze_v_deg_diff_mean`, `gaze_h_deg_diff_mean`
  - 標準偏差 (6): `ear_ratio_std`, `head_pitch_diff_std`, `head_yaw_diff_std`, `head_roll_diff_std`, `gaze_v_deg_diff_std`, `gaze_h_deg_diff_std`
  - 移動量・分散 (4): `head_movement_var`, `gaze_movement_var`, `head_pitch_diff_var`, `head_yaw_diff_var`
- **Vital ベース特徴量（4次元 → 標準化後 `|z|` 3次元を付与し計7次元）**:
  - 入力4指標: `hrv_mean_pp`, `hrv_sdnn`, `hrv_rmssd`, `bpm_base_mean`
  - 絶対乖離度3指標（標準化後に計算）: `hrv_mean_pp_abs`, `hrv_sdnn_abs`, `hrv_rmssd_abs`

### 3.3 比較基準（学習データ）
- 参照ディレクトリ: [`learning/hr_only/data/windowed/15s/`](file:///home/shigure/pbl/learning/hr_only/data/windowed/15s/)（`X_visual.npy`, `emb_*_visual.npy`, `metadata.csv` 等）
- ベースライン特徴量の標準化・分布は、学習済みモデルが学習した `N=8,864`, 16被験者と同じ前処理条件で再構成し、必要に応じて `model_manifest.json` の値と整合チェックを行う。

### 3.4 入力整合性バリデーション
解析開始前に以下を自動検証し、不一致時は明確なエラーで停止する（暗黙の列ズレを禁止）。
- Visual 時系列形状が `(N, 750, 6)` であること（`T != 750` の場合は理由を明記し停止）
- 明示的特徴量列名と順序が `model_manifest.json` と完全一致すること
- `subjectId`, `experienced`, `label`, `start_time` が存在し、`video_mode == 0` かつ `label in {0, 1}` のみになっていること
- `subjectId` 内で時刻順に重複ウィンドウがないか検査すること
- 動画ファイル単位の境界（`cnn.mp4` ↔ `relax.mp4` の切り替え時刻）が特定できること

## 3. Dual-Track 正解ラベル定義

| Track | ラベル名 | 定義 | 欠損・対象外扱い |
| :--- | :--- | :--- | :--- |
| **Track A** | `y_video` | `cnn.mp4` → `1`, `relax.mp4` → `0` | `label == 2` は事前除外 |
| **Track B** | `y_survey` | `cnn.mp4` セクション 1〜5 内で `y_survey_mean >= 0.5` → `1`、未満 → `0`（`preprocess` 準拠） | `sec-00`（0–75s）・`431s+`・`relax.mp4`・未回答被験者は Track B のみ `NaN`（Track A 集計には影響させない） |

> **注記（`preprocess` トリミング規約）**: [`preprocess/windowing/window_generator.py`](file:///home/shigure/pbl/preprocess/windowing/window_generator.py) / [`trim_margins.py`](file:///home/shigure/pbl/preprocess/windowing/trim_margins.py) により、`label=1` (`cnn.mp4`) は開始 15s・末尾 4s、`label=0` (`relax.mp4`) は開始 15s が除外される。Track B のセクション秒数対応は [`09_survey_focus_analysis.md`](file:///home/shigure/pbl/evaluation/docs/09_survey_focus_analysis.md) を参照。

> すべての主要分析（PLS 分離度、相関マップ、GMM 判別寄与、TS2Vec 可視化・帰属、被験者別／`experienced` 別集計、Permutation Importance、Meta ゲート評価）を Track A / Track B の**独立した2系統**で出力できるようにする。

## 4. 前処理後のデータ品質チェック要件

評価結果の解釈を歪める欠損・ノイズ・スパイクを事前に切り分けるため、以下の品質レポートを必須出力する。

### 4.1 必須集計項目
1. **サンプル数・時間長サマリー**: 全体・被験者別・`experienced` 別・ラベル別（`y_video` / `y_survey`）のウィンドウ数および有効時間長。
2. **Visual 6ch 欠損率（NaN 率）**:
   - ウィンドウ単位の NaN 比率分布（全欠損 / 高欠損 / 軽微欠損 / 欠損なし）
   - チャネル別・被験者別の NaN 率ヒートマップ
   - `preprocess` 時の顔ロストに相当する連続欠損長（最大連続秒数）の分布
3. **スパイク・外れ値率**:
   - 差分特徴量（`head_*_diff`, `gaze_*_diff`）および `ear_ratio` の極端値（例: 学習データの IQR 外 / `|z| > 5` 超過率）
   - 欠損直後・顔再検出直後に発生しやすいスパイク件数の確認
4. **HRV ウォームアップ区間 & Vital 品質**:
   - 計測開始後 `< 45s`（ウォームアップ区間）と `>= 45s`（HRV 安定区間）の明確なフラグ付け（`is_hrv_ready`）
   - `hrv_mean_pp`, `hrv_sdnn`, `hrv_rmssd`, `bpm_base_mean` の有限値率・定数化（分散 0）チェック
   - `preprocess` 出力の評価用 `metadata.csv` に付与された `snr_db_mean` / `snr_db_min` を必須集計項目として、被験者別・`experienced` 別・ラベル別の rPPG 信号品質（SNR 分布）および低 SNR ウィンドウ率を出力する。

### 4.2 品質フラグによる層別・感度確認
- 低品質ウィンドウ（例: 高欠損率ウィンドウ）を**除外せず全件集計**した結果を標準としつつ、品質フィルタ適用後（例: `NaN率 < 10%` かつ `is_hrv_ready == True`）の指標も**補助比較表**として出力し、結論がノイズに引きずられていないか確認できるようにする。
- 欠損・スパイクが多い被験者は `quality_warning` フラグを付与し、後続の被験者別レポートに転記する。

## 5. 必須成果物

- `data_quality_summary.csv`（全体 / 被験者別 / `experienced` 別）
- `data_quality_channel_nan.png`（被験者 × 6ch NaN率ヒートマップ）
- `data_quality_hrv_availability.png`（経過時間ごとの HRV 有効化状況・値分布）
- `data_quality_snr.png`（被験者別・ラベル別 `snr_db_mean` / `snr_db_min` 分布）
- `data_quality_report.md`（品質概要・警告被験者一覧）
