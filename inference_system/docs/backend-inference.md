# バックエンド・リアルタイム推論エンジン仕様 (`inference_system/backend`)

本ドキュメントは Google Cloud Run 上で稼働する推論サーバー（FastAPI + リアルタイム前処理 + 固定済みモデル推論）の仕様を定義する。
WebSocket メッセージ型定義は [`websocket-api.md`](./websocket-api.md) を参照。

> [!IMPORTANT]
> **バックエンドにおける不変ルール**:
> - **3層独立・非干渉原則**: 1つの Cloud Run コンテナ内で **① API通信層（FastAPI）**・**② 前処理・推論エンジン層**・**③ Decision Maker 層** をサブパッケージ（`api/`・`inference/`・`decision/`）として物理的・責務的に独立させ、`inference` と `decision` は相互参照（`import`）や状態変更を行わない。
> - **完全推論専用・再学習なし**: `learning/models/15s/production_p7a/` の固定済みモデルをそのまま使用し、再学習・ファインチューニングは一切行わない。
> - **Training-Serving Skew 防止**: 前処理および特徴量算出ロジックは既存の `preprocess/` および `learning/features/` と完全に一致させる。
> - **状態リセットの区別**: ユーザー操作によるカメラ OFF（`pause`）時はバッファ・Welford・EMA を保持し、カメラ ON 状態での連続顔未検出（例: 5秒超）時のみ EMA 状態をリセットする。

---

## 0. Cloud Run 内 3層独立・非干渉アーキテクチャ（決定事項）

1つの Google Cloud Run コンテナ内で稼働するバックエンドを、責務の異なる **3つの独立レイヤー** に分離し、機能改修や障害が互いに波及・干渉しない設計とする。

```mermaid
flowchart LR
    subgraph CloudRunContainer ["Google Cloud Run 1コンテナ内"]
        API["1. API通信・調整層 (api/)<br/>FastAPI / Auth / CORS / WS送受信<br/>薄いセッション調整役 (Coordinator)"]
        INF["2. 前処理・推論層 (inference/)<br/>リングバッファ / 50Hz PCHIP / rPPG<br/>production_p7a 推論 (asyncio.to_thread + 排他)"]
        DM["3. Decision Maker層 (decision/)<br/>ステートレスな純粋入出力判定<br/>リフレッシュ提案 / 終了メッセージ選択"]

        API -->|"フレーム / pause / calib"| INF
        INF -->|"読み取り専用 DTO (PredictionResult)"| API
        API -->|"PredictionResult + SessionContext (例外隔離)"| DM
        DM -->|"DecisionResult (提案 / 一言メッセージ)"| API
    end
```

### 各層の独立責務と非干渉の4原則
1. **責務と依存方向の単一化（相互非依存）**:
   - **API通信・調整層 (`api/`)**: HTTP `/health`、CORS、Firebase ID トークン検証、WebSocket (`/ws/infer`) 送受信、および各層を呼び出す薄いセッション調整役（Coordinator）のみを担う。前処理や推論、判断ロジック自体は一切持たない。
   - **前処理・推論層 (`inference/`)**: リングバッファ・前処理・推論を実行し、1秒ごとの純粋な推論結果生成に専念する。**Decision Maker 層の存在・ロジックを一切参照（`import`）しない**。
   - **Decision Maker 層 (`decision/`)**: 推論結果を受け取り、リフレッシュ提案・終了時一言メッセージの判断に専念する。**前処理・推論モデルの内部実装やリングバッファを一切参照（`import`）しない**。
2. **読み取り専用 DTO による状態分離と Decision Maker のステートレス化**:
   - `decision/decision_maker.py` には「前回介入した時刻」や「直近のクールダウン状態」といった**隠れ状態を一切持たせず、状態を受け取って判断結果を返す純粋な入出力（ステートレス）**とする。
   - セッションごとの経過時間・前回介入からの経過秒数・リフレッシュ回数・推論履歴サマリー等は `api/coordinator.py` が保持し、`PredictionResult` とあわせて読み取り専用の **`SessionContext` DTO** として `decision/` へ渡す。これにより `decision/` 側から `inference/` 側のリングバッファ・Welford・EMA 状態を書き換えることを構造上不可とし、かつ `test_decision_maker.py` で時系列境界ケース（連続低下秒数・クールダウン解除等）を容易に単体テストできる。
3. **例外隔離（障害非伝播）**:
   - `api/` 層のセッション調整役が `decision/` 層の呼び出しを例外境界（`try-except`）で隔離し、Decision Maker 側で予期せぬエラーが発生してもリアルタイム推論と WebSocket 通信を継続させる。同様に推論スキップ時（`LOW_FACE_DETECTION_RATE` 等）も Decision Maker 側の履歴破壊を起こさない。
4. **実行リソース・設定分離（`asyncio.to_thread` ＋ セッション単位排他優先）**:
   - **実行方式は `asyncio.to_thread` ＋ セッション単位の排他制御（処理中フラグまたは `asyncio.Lock`）を優先・標準**とする（[`config.yaml`](../backend/config.yaml) の `preprocess_workers` デフォルトは `0` 相当とし、Cloud Run 2vCPU / 2〜4GiB 構成で数百フレーム配列のシリアライズ負荷やモデルメモリ複製を招く `ProcessPoolExecutor` は原則使用しない）。
   - NumPy / SciPy / Scikit-learn / XGBoost / ONNX Runtime は C++ 演算時に GIL を解放するため、`asyncio.to_thread` とセッション単位の重複実行防止によりイベントループをブロックせず軽量・高速に動作する。
   - [`config.yaml`](../backend/config.yaml) の設定構造も `auth`（API層）・`inference`（前処理・推論層）・`decision_maker`（Decision Maker層）で独立セクション化する。

---

## 1. FastAPI の採用理由と責務（役割分担）

- **採用理由**:
  - ブラウザ（Next.js）から 25fps でストリーミング送信される時系列データを受信しつつ、サーバー側で推論が完了したタイミングで集中度確率をリアルタイムにプッシュ返却する**双方向通信（WebSocket）**を実現するため。
  - Cloud Run の単一ポート（`$PORT=8080`）制約下で、推論用 WebSocket（`/ws/infer`）と Cloud Run 死活監視用 HTTP（`/health`）を同一プロセス・同一ポートで同時に扱うため。
- **FastAPI の責務（計算ロジック自体は持たず、通信・ライフサイクル制御に徹する）**:
  1. `lifespan` によるコンテナ起動時の固定済みモデル一括メモリロード（コールドスタート対策）。
  2. `GET /health` ヘルスチェックおよび CORS・Firebase IDトークン検証の入り口制御。
  3. 接続（WebSocket ハンドラ関数スコープ）単位での独立したリングバッファ管理（複数ユーザー同時接続時のデータ混在防止・切断時の即時メモリ解放）。
  4. `Pydantic` による 25fps 受信 JSON の高速バリデーション・欠損ガード。
  5. 非同期通信（I/O）をブロックしないよう、`asyncio.to_thread` を用いた CPU バウンド処理（前処理・モデル推論）の別スレッド実行。

---

## 2. 認証・セッション・バッファ管理

- **Firebase IDトークン検証**: WebSocket ハンドシェイク時（または接続直後の認証ステップ）に `firebase-admin` SDK（`firebase_admin.auth.verify_id_token`）を用いてクライアントの Firebase IDトークンを検証する。無効・期限切れ・未指定の場合は接続を拒否（Close Code `4001` / `1008` 等）する。
- WebSocket接続（ハンドラ関数スコープ）ごとに検証済み `uid` と紐づく一意なセッションを発行し、インメモリで以下を独立管理する（切断時に即時解放）：
  - キャリブレーション基準値（`meanLandmarks` から算出する `ear_calib`, `head_*_calib`, `gaze_*_calib`）。
  - 時系列リングバッファ（生フレームデータ：`time`, `landmarks`, `rppg`）。
  - オンライン標準化用の累積統計量（Welford アルゴリズムのカウント・平均・二乗和）。
  - 2段階因果 EMA の状態変数（`p_vis_ema`, `p_vit_ema`, `p_meta_ema`）。
  - 一時停止管理状態（`paused_at`, `total_paused_ms`）。
  - Decision Maker 判定用のセッション内状態（集中度・特徴量サマリー履歴、最終評価・最終提案時刻、クールダウン状態、リフレッシュ実施回数）。
- **一時停止（`pause`）〜再開（`resume`）時の状態保持・アクティブフレーム抽出**:
  - カメラ OFF による `pause` 中は上記のリングバッファ・Welford 累積統計量・EMA 状態変数を破棄せず保持し、5分以内の `resume` 時にそのまま引き継ぐ（5分タイムアウトまたは明示的切断時のみ即時解放）。
  - `resume` 後のウィンドウ切り出し時は **一時停止区間を除外し、直近のアクティブフレームのみを対象とする**（`total_paused_ms` を差し引いたアクティブ経過時間軸上で `15s` / `45s` 分を取り出す）。
- **バッファ保持長**: 推論ウィンドウ長 **`15s`** に加え、HRV 指標算出用の **45秒因果窓** および rPPG/フィルタの過渡応答安定・BPM移動平均（5s）のためのマージンを含め、**最低 50〜60秒分（25fps換算で 1,250〜1,500フレーム以上）** を確保する。

---

## 3. リアルタイム前処理パイプライン（`preprocess` 準拠）

リングバッファ上の直近データに対し、推論周期（例: 1秒ごと）で以下の前処理を実行する。

1. **欠損値・スパイク除去・顔未検出時の状態リセット**:
   - 顔未検出フレーム（`null` / 全0 / NaN）のマスク処理および線形補間。
   - 連続欠損が許容閾値（`max_nan_ratio = 0.1`：ウィンドウ内の欠損10%超／顔検出率90%未満）を超えた場合は推論をスキップし、クライアントへ `warning`（`LOW_FACE_DETECTION_RATE`）を返却する。
   - **EMA 状態リセット**: カメラ ON 状態でのユーザーの離席等により顔未検出状態が一定時間（例: 5秒以上）連続した場合、復帰直後に古い履歴を引きずらないよう **EMA 状態変数（`p_vis_ema`, `p_vit_ema`, `p_meta_ema`）をリセット**する（または欠損区間中は EMA 更新をスキップする）。なお、ユーザー操作による明示的なカメラ OFF（`pause`）時はリセットせず保持する。
2. **50Hz 等間隔リサンプリング**:
   - クライアントから送信される不均一タイムスタンプ（~25Hz、マイクロバッチ到着時はタイムスタンプ昇順ソート済み）に対し、一時停止区間を除外したアクティブ経過時間軸上で PCHIP 補間により `50.0 Hz`（20ms間隔）へリサンプリングする。
3. **ランドマーク特徴量抽出・正規化（6チャネル）**:
   - バターワース・ローパスフィルタ（3〜5Hz）およびトレンド除去を適用。
   - 幾何特徴量（`ear_avg`, `head_pitch`, `head_yaw`, `head_roll`, `gaze_v_deg`, `gaze_h_deg`）を算出。
   - キャリブレーション基準値との比率・差分を算出：
     - `ear_ratio`
     - `head_pitch_diff`, `head_yaw_diff`, `head_roll_diff`
     - `gaze_v_deg_diff`, `gaze_h_deg_diff`（視覚系6チャネル）
4. **rPPG 脈波・心拍数・HRV 抽出（45秒因果窓）**:
   - 頬RGB値（`bothCheeks`, `leftCheek`, `rightCheek`）から POS アルゴリズム（`window_sec: 1.6`）により BVP 脈波を抽出。
   - 2次バターワース・バンドパスフィルタ（`0.75〜2.5 Hz` ≒ 45〜150 BPM）を適用。
   - SNR評価により最適ROIを選択し、`bvp_selected` を得る。
   - ピーク検出および5秒移動平均により `bpm`（および `bpm_base_mean`）を算出する。
   - バッファが **45秒以上** 蓄積された時点で、45秒因果窓により HRV 3指標（`hrv_mean_pp`, `hrv_sdnn`, `hrv_rmssd`）および絶対乖離度 `|z|` 3次元（`hrv_mean_pp_abs`, `hrv_sdnn_abs`, `hrv_rmssd_abs`）を算出する。
5. **段階的ウォームアップ期間制御**:
   - **0〜15秒未満**: Visual ウィンドウ（`15s`）が未充足のため推論を行わず、`warmup` ステータスを返却する。
   - **15秒〜45秒未満**: Visual 特徴量のみ算出可能なため、Visual Base Model の暫定スコアを返却する（`inference_mode: "visual_only"`）。
   - **45秒以降**: HRV 45秒因果窓が充足するため、Visual + Vital + Meta Model によるフル推論へ移行する（`inference_mode: "full_fusion"`）。

---

## 4. 推論パイプライン（`production_p7a` 完全推論専用・パラメータ固定済みモデル配置）

再学習・追加学習は一切行わず、Cloud Run コンテナ起動時（FastAPI `lifespan`）に `learning/models/15s/production_p7a/` 配下のパラメータ固定済みモデル群をメモリへプリロードし、リクエスト毎のファイルI/Oを排除する。

### 4.1 配置するパラメータ固定済みモデル構成（`production_p7a` / `15s` 窓）
| モデル種別 | ファイル名 | 役割・入出力仕様 |
| :--- | :--- | :--- |
| **Visual専用 TS2Vec（ONNX化済み）** | `ts2vec_model_visual_15s.onnx` | `ts2vec_model_visual_15s.pt` から事前変換・PyTorch版との出力一致検証済み。視覚 6ch → 32d を `onnxruntime` で軽量・高速推論（※**Vital 側の TS2Vec 埋め込み生成は行わない軽量化仕様**） |
| **Visual専用 教師あり PLS** | `pls_model.joblib` | Visual 32d → `vis_pls_1..3` 3d（※Vital 側の PLS も使用しない） |
| **Visual Base Model（木モデル）** | `base_visual_rf.joblib` | Random Forest、19次元入力：`vis_pls_1..3` ＋ 視覚統計量 16d |
| **Vital Base Model（木モデル）** | `base_vital_xgb.joblib` | XGBoost、厳選 7次元入力：`hrv_mean_pp`, `hrv_sdnn`, `hrv_rmssd`, `bpm_base_mean`, `hrv_mean_pp_abs`, `hrv_sdnn_abs`, `hrv_rmssd_abs` |
| **Meta Model（回帰モデル）** | `meta_logreg_4feat.joblib` | 4変数交互作用版 LogisticRegression：`[p_vis_ema, p_vit_ema, p_vis_ema * p_vit_ema, p_vis_ema - p_vit_ema]` |
| **マニフェスト・設定** | `model_manifest.json` | 2値判定最適閾値 `0.5175`、EMA `alpha = 0.5` 等の定義 |

### 4.2 推論時の入力データ
- **Visual 6ch 時系列ウィンドウ**: `X_vis`（形状 `[1, 750, 6]`、`T = 15s * 50Hz = 750`）
  - チャネル順: `ear_ratio`, `head_pitch_diff`, `head_yaw_diff`, `head_roll_diff`, `gaze_v_deg_diff`, `gaze_h_deg_diff`
- **Vital 厳選 7次元特徴量**: `X_vit`（形状 `[1, 7]`、45秒因果窓ベース）
  - `hrv_mean_pp`, `hrv_sdnn`, `hrv_rmssd`, `bpm_base_mean`, `hrv_mean_pp_abs`, `hrv_sdnn_abs`, `hrv_rmssd_abs`

### 4.3 オンライン被験者別 Z スコア標準化ルール
- 計測開始後の最初の `15s` ウィンドウ（初期ウォームアップ区間）の統計量を初期ベースライン $(\mu_0, \sigma_0)$ として設定し、以降はセッション経過とともに **Welford アルゴリズム** 等を用いて累積平均 $\mu$・標準偏差 $\sigma$ をオンライン更新する。
- 標準偏差が極小となる区間でのゼロ除算を防ぐため、分母に `max(std, 1e-6)` のガードを設ける。

### 4.4 推論ステップ & 2段階因果 EMA 平滑化（`alpha = 0.5`）
1. **TS2Vec エンコード（Visual専用）**: 固定済み Visual TS2Vec で 6ch→32d の潜在表現を抽出。
2. **オンライン Z スコア標準化**: Visual 埋め込み（32d）および明示的物理統計量・Vital 7d 特徴量に対し、セッション累積 $(\mu, \sigma)$ で Z スコア標準化を適用（絶対乖離度 `|z|` 3次元もここで算出）。
3. **PLS 次元削減（Visual専用）**: `pls_model.joblib` により Visual 32d→3d を算出し、視覚統計量 16d と結合して Visual 19d 特徴量を構築。
4. **Base Model 推論 & 第1段因果 EMA（`alpha = 0.5`）**:
   - `base_visual_rf.joblib` で `p_vis_raw` を算出し、第1段 EMA を適用して `p_vis_ema` を得る。
   - **15秒〜45秒未満（`visual_only` モード）**: HRV 45秒窓が未充足のため Vital / Meta は実行せず、`p_vis_ema` を暫定の `concentration_score` として返却する（`vital_score = null`）。
   - **45秒以降（`full_fusion` モード）**: `base_vital_xgb.joblib` で `p_vit_raw` を算出し、第1段 EMA を適用して `p_vit_ema` を得る。
5. **Meta Model 推論 & 第2段因果 EMA（`alpha = 0.5`）**:
   - 4変数 `[p_vis_ema, p_vit_ema, p_vis_ema * p_vit_ema, p_vis_ema - p_vit_ema]` を構築し、`meta_logreg_4feat.joblib` で統合予測値を算出。
   - 第2段因果 EMA（`alpha = 0.5`）を適用して最終集中度スコア `concentration_score ∈ [0.0, 1.0]` を得る。
6. **2値判定**: 確定閾値 **`0.5175`**（`model_manifest.json` 記載の Youden's J 最適値）で `is_concentrated` を判定する。

---

## 5. MediaPipe Decision Maker（二段構えルールベース判定・Cloud Run 統合）

アシスト画面向けの「リフレッシュ提案」および「動画終了後の一言メッセージ選択」を担う意思決定モジュール（Decision Maker）を、別サービスに分離せず**既存の Cloud Run 推論サーバー（1コンテナ）内に統合**する。

- **ステートレスな純粋入出力設計**:
  - `decision/decision_maker.py` 自体はミュータブルな内部状態（前回介入時刻やクールダウンタイマー等）を持たない。
  - `api/coordinator.py` が保持・構築した読み取り専用 DTO（`PredictionResult` および経過時間・前回介入からの経過秒数等を含む `SessionContext`）を受け取り、判定結果 DTO（`DecisionResult`）を返す純粋関数的な設計とすることで、時系列境界ケースの単体テスト容易性を確保する。
- **二段構えの軽量純Python判定方式（ばたつき防止・`mediapipe` パッケージ不使用）**:
  - 生の数値を直接渡すと閾値付近で判定がばたつきやすいため、① 前段のルール集計で状態と原因を抽出 → ② 英語の記述テキスト（例: `"Concentration dropped for 24s with low EAR indicating eye fatigue."`）および重み付きスコアへ変換して最終採択（`dm_score_threshold >= 0.60` で発火）する二段構えを採用する。
  - コンテナ軽量化方針（`mediapipe` 除外・再学習なし）に従い、外部モデルや `mediapipe` / `.tflite` パッケージは追加せず、純Pythonのルール集計＋重み付きスコア判定として実装する。

### 5.1 リフレッシュ提案の判定パラメータ（`backend/config.yaml` の `decision_maker:` セクション）

| パラメータ項目 | 確定初期値 | 設計根拠・判定ルール |
| :--- | :--- | :--- |
| `eval_interval_sec`（評価周期） | **`30` 秒** | 推論は1秒周期で回るため、30ウィンドウ分の集計値で評価することで一瞬のよそ見や瞬きによる誤発火を防ぐ。 |
| `warmup_grace_sec`（開始猶予） | **`90` 秒** | 0〜45秒はウォームアップ〜Visual単体区間であるため、マルチモーダル推論安定後の 90秒以降から介入を有効化する。 |
| `low_focus_ratio_threshold`（主条件） | **`0.70`**（30秒中 21秒以上） | `concentration_score < 0.5175` が直近30秒の 70%以上を占めた場合を「持続的な集中低下」とみなす。 |
| 補助特徴量条件（原因特定用） | 以下のいずれか該当で理由付与 | ・**眠気・疲労**: `ear_ratio < 0.85` が直近30秒の 50%以上<br>・**視線散漫**: `|gaze_h_deg_diff| > 15.0°` または `|gaze_v_deg_diff| > 10.0°`（もしくは `|head_yaw_diff| > 15.0°`）が直近30秒の 50%以上（`config.yaml` で調整可能） |
| `dm_score_threshold`（採択閾値） | **`0.60`** | 上記状況を英語記述（例: `"Concentration dropped for 24s with low EAR indicating eye fatigue."`）と採択スコアへ変換し、`0.60` 以上で発火する。 |
| `cooldown_sec`（再発火抑止） | **`300` 秒**（5分） | 10〜15分程度の講義視聴を想定し、提案が煩わしくならない上限として5分間隔を設定（ユーザー休憩中 `pause` 中も判定を停止）。 |
| `recommended_break_sec`（推奨休憩時間） | **`180` 秒**（3分） | 既存の `pause` 5分（300秒）タイムアウト内で安全に `resume` できる 3分間を指定する。 |

### 5.2 動画再生終了後の一言メッセージ（選択条件と候補テキスト）

クライアントから `finish_session` を受信した際、セッション全体の統計量（全体平均 `avg_score`、集中時間割合 `focus_ratio`、前半と後半の差分 `second_half_delta`、リフレッシュ実行回数 `refresh_count`、休憩再開後のスコア回復度）からカテゴリを判定し、**親しみやすく寄り添う応援トーンの候補テキスト**を選択して `session_summary` として返却する（集中度(%)推移グラフのデータ自体はフロントエンド側で CSV 出力用に保持済みのため、バックエンドからは時系列配列を再送しない）。

- **判定優先順位**: **4. リフレッシュ回復 → 1. 高集中キープ → 2. 後半追い上げ → 3. 後半息切れ → 5. マイペース・散漫**（1〜4に該当しない中間帯もカテゴリ5をフォールバックとして扱う）。

| カテゴリ（`message_id`） | 選択条件の目安 | 候補メッセージ（2〜3文・画面表示向け） |
| :--- | :--- | :--- |
| **4. リフレッシュ回復** (`refresh_recovery`) | `refresh_count >= 1` かつ 休憩再開後60秒平均が休憩前比 `+0.05` 以上改善、または `>= 0.5175` へ回復 | 「途中でしっかりリフレッシュを入れて持ち直せましたね！無理せず切り替えられたのはナイス判断です！」 |
| **1. 高集中キープ** (`high_focus_sustained`) | `avg_score >= 0.65` かつ `second_half_delta >= -0.05` | 「最後までバッチリ集中できていましたね！この調子なら内容もしっかり身についているはずです。お疲れさまでした！」 |
| **2. 後半追い上げ** (`second_half_rally`) | `second_half_delta >= +0.05` | 「後半にかけてグッと集中力が上がっていましたね！尻上がりにペースを掴めていて素晴らしいです！」 |
| **3. 後半息切れ** (`second_half_fatigue`) | `avg_score >= 0.52` かつ `second_half_delta <= -0.08` | 「前半はとても集中できていましたが、後半は少し疲れが出てきたみたいです。復習タイムスタンプから後半のポイントだけ軽く見直してみましょう！」 |
| **5. マイペース・散漫** (`paced_or_distracted`) | `avg_score < 0.5175`（および上記1〜4に未該当の中間帯フォールバック） | 「長時間の視聴お疲れさまでした！少し気が散りやすいタイミングがあったみたいなので、記録された復習ポイントから気になる箇所だけチェックしてみてくださいね。」 |

---

## 6. バックエンド ディレクトリ構成（`inference_system/backend/`）

3層独立アーキテクチャに基づき `api/`・`inference/`・`decision/` のサブパッケージへ分離する（既存のテストや外部参照向けの `app/session.py`, `app/preprocessor.py`, `app/predictor.py`, `app/schemas.py` は必要に応じて再エクスポート互換を維持する）。

```text
inference_system/backend/
├── app/
│   ├── main.py               # FastAPI アプリ構築 (create_app / lifespan 初期化)
│   ├── api/                  # 【1. API通信・調整層】
│   │   ├── routes.py         # /health & /ws/infer エンドポイント、認証・CORS入り口制御
│   │   ├── coordinator.py    # 薄いセッション調整役 (inference と decision を非干渉に仲介・例外隔離)
│   │   └── schemas.py        # Pydantic WebSocket メッセージ & 内部読み取り専用 DTO (PredictionResult / SessionContext) 型定義
│   ├── inference/            # 【2. 前処理・推論エンジン層】(decision/ を参照しない)
│   │   ├── session.py        # セッション別リングバッファ・pause/resume・推論ステップ管理
│   │   ├── preprocessor.py   # リアルタイム前処理 (preprocess/ 準拠)
│   │   └── predictor.py      # 固定済みモデルロード & 推論実行 (learning/ 準拠)
│   └── decision/             # 【3. Decision Maker層】(inference/ 内部を参照せずステートレス)
│       └── decision_maker.py # 純粋入出力なルールベース Decision Maker (リフレッシュ提案 / 終了時メッセージ選択)
├── tests/
│   ├── test_preprocessor_equivalence.py  # 既存バッチ前処理との等価性テスト
│   ├── test_predictor_and_session.py     # 推論エンジン・セッション制御テスト
│   ├── test_decision_maker.py            # Decision Maker 時系列境界ケース単体テスト (連続低下・クールダウン等)
│   └── test_ws_server.py                 # FastAPI /health & /ws/infer 結合テスト
├── config.yaml               # 設定 (auth / inference / decision_maker セクション分離)
├── requirements.txt          # 推論専用軽量依存関係 (PyTorch 除外)
└── Dockerfile                # Cloud Run デプロイ用コンテナ定義
```
