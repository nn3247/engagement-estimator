# リアルタイム集中度推論システム タスク・検討事項 (`inference_system/task.md`)

本ドキュメントは、[`ARCHITECTURE.md`](./ARCHITECTURE.md) および [`docs/`](./docs/) 配下の詳細仕様ドキュメントに基づく実装前の未決定事項（Open Questions）と実装タスクを管理する。

> [!NOTE]
> 過去に確定したダッシュボード（開発者モード）・前処理・推論基盤の決定事項は、すべて [`ARCHITECTURE.md`](./ARCHITECTURE.md) および [`docs/`](./docs/) 配下の要件・設計ドキュメントへ統合済み。

---

## 1. 今後決定・確認が必要な事項（未決定事項）

1. **【決定済み → [`docs/frontend-assist.md`](./docs/frontend-assist.md) 反映済み】講義動画コンテンツ・静的配信方式・JSON 型仕様**:
   - 講義動画は [`data_collect_eval/public/cnn.mp4`](../data_collect_eval/public/cnn.mp4) を流用した **`cnn.mp4` 1本固定**（複数動画切り替えなし）とし、`inference_system/frontend/public/cnn.mp4` へコピーして **静的配信（`/cnn.mp4`）** する。
   - JSON は `sectionId` で紐付けた 2ファイル分離構成（`frontend/app/data/cnn_transcript.json`：時刻区切り・文字起こし、`frontend/app/data/cnn_quizzes.json`：4択クイズ/解説）とし、TypeScript から直接 `import` する。`frontend/app/types.ts` へ追加する型定義（`TranscriptSegment`, `LectureSection`, `LectureTranscriptData`, `QuizChoices`, `QuizChoiceIndex`, `LectureQuizItem`, `LectureQuizData`）も [`docs/frontend-assist.md`](./docs/frontend-assist.md) 2節にて確定済み（残作業：Phase 5.3 での動画コピー・型追加・JSON 本体作成）。
2. **【未決定】Cloud Run 本番デプロイ先インフラ情報 & 本番用環境変数・シークレットの準備**:
   - Cloud Run デプロイ先の **GCP プロジェクト ID・リージョン（例: `asia-northeast1`）** が未確定。
   - 共用する `data_collect` Firebase プロジェクトの環境変数・サービスアカウント、`EXPERIMENT_PASSWORD`、本番 WebSocket URL、`ALLOWED_ORIGINS`（新規 Vercel 本番ドメイン・プレビューURL許容方針）、および新規の **`ANTHROPIC_API_KEY` / `CLAUDE_MODEL_ID`（Vercel 環境変数）** の設定（`INFERENCE_REQUIRE_AUTH=false` 等の開発用バイパスはローカル開発のみとし本番では無効化する運用確認を含む）。

---

## 2. 実装タスク

### Phase 1: 本番推論用モデル・仕様の確定（再学習なし）
- [x] 採用するウィンドウサイズ（`15s` ＋ 45秒 HRV 因果窓）と段階的ウォームアップ挙動（15〜45s `visual_only` / 45s+ `full_fusion`）を決定する。
- [x] 既存のパラメータ固定済みモデル群（`production_p7a`: Visual TS2Vec + PLS + `base_visual_rf`, `base_vital_xgb`, `meta_logreg_4feat`, 閾値 `0.5175`）を特定する。
- [x] 推論時の特徴量標準化（初期 `15s` + Welford アルゴリズムによる累積オンライン更新）およびマイクロバッチ送信（5フレーム/0.2s）を確定する。
- [x] TS2Vec の `.onnx` 変換実施・カメラ一時停止（5分タイムアウト切断）・グラフ1左右2軸・Cloud Run 2段階スケーリング方針を確定する。
- [x] `pause` → `resume` 時のリングバッファ・EMA 非リセット方針、**一時停止区間除外（アクティブフレーム切り出し）**、および手動ログ出力（自動ダウンロードなし）を確定する。
- [x] 検証ログの出力形式を **CSV 固定**（`prediction` 全主要項目カラム）として確定する。
- [x] Visual TS2Vec（`ts2vec_model_visual_15s.pt`）を `.onnx` 形式へ変換し、PyTorch 版との出力一致を検証する（`learning/models/15s/production_p7a/ts2vec_model_visual_15s.onnx` 生成済み）。

### Phase 2: リアルタイム前処理・推論エンジンの実装（`inference_system/backend`）
- [x] `preprocess/` の処理（欠損補間、50Hz PCHIP リサンプリング、EAR/HeadPose/Gaze、POS法、BPM算出、45秒因果窓 HRV 3指標）を、ファイル I/O なしのインメモリ配列処理として切り出す（一時停止区間を除外したアクティブ経過時間軸でのリサンプリング・窓切り出し対応）。
- [x] 既存のバッチ前処理と出力特徴量が一致することをテストで確認する。
- [x] `onnxruntime` を用いた Visual TS2Vec 推論、Welford オンライン標準化、2段階因果 EMA（`alpha=0.5`）、顔未検出5秒超での EMA リセット（明示的 `pause` 時は非リセット）、段階的推論（`visual_only` / `full_fusion`）を含む推論クラスを実装する。

### Phase 3: WebSocket サーバー & 認証の実装（FastAPI）
- [x] 推論専用の軽量依存関係（`fastapi`, `uvicorn[standard]`, `websockets`, `onnxruntime` 等、PyTorch 除外）を整理する。
- [x] `/ws/infer`（WebSocket）と `/health`（ヘルスチェック）を実装し、`lifespan` モデルロード、`firebase-admin` による IDトークン検証、5フレームマイクロバッチ受信・タイムスタンプ昇順ソート、接続スコープ別リングバッファ（50〜60秒分）管理、`Pydantic` バリデーション、`asyncio.to_thread` 実行を組み込む。
- [x] カメラ OFF 時の `pause` / 再 ON 時の `resume` 制御（バッファ・EMA・Welford 統計量保持、`paused_at` / `total_paused_ms` による累積一時停止時間管理）、および 5分間（300秒）無再開時の自動 WebSocket 切断タイムアウト処理を実装する。
- [x] `prediction` メッセージ（[`schemas.py`](./backend/app/schemas.py)・[`session.py`](./backend/app/session.py)）の `details` に `preprocessor.py` 算出済みの rPPG SNR 値（`snr_db`）を追加して返却する。

### Phase 4: フロントエンド基盤・ダッシュボード（開発者モード）の構築（`inference_system/frontend`）
- [x] `data_collect` をベースに、QRコード読み取り（`html5-qrcode`）・パスワード認証画面および `/api/content` 検証 API Route を実装する（QR用カメラと MediaPipe 用カメラの競合回避・完全解放に注意）。
- [x] 利用規約・プライバシーポリシー表示・同意取得フロー（`terms.md`, `privacy.md`）を実装し、**同意画面表示タイミングでバックエンド `GET /health` へ事前ウォームアップリクエストを送信**する。
- [x] Firebase Auth 匿名認証・MediaPipe 抽出・5秒キャリブレーション・5フレームマイクロバッチ WebSocket 送受信・集中度スコア/BPM/視覚特徴量のリアルタイム表示 UI（初版）を実装する。
- [x] ダッシュボード仕様へフロントエンドを追従改修する（シンプルモードおよび切替トグルの完全削除、`ConcentrationChart` の左下配置への移動、`EarChart`（比率・`1.0` 基準線）・`GazeChart`（`deg`・`0°` 基準線）・`HeadPoseChart`（`deg`・`0°` 基準線）・`HeartRateChart` の右カラム縦4段構成）。
- [x] カメラ ON/OFF 切り替えボタン（WebSocket 維持での `pause` / `resume` 制御、5分経過時切断対応）および検証モード（推論ログ一時保持・手動ボタンのみによる **CSV 固定** ローカルエクスポート、切断後も履歴保持）を実装する（カメラ起動・停止・一時停止/再生コントロールはカメラ画面下へ配置）。
- [x] 認証・同意画面・キャリブレーション・1画面収容・集中ゾーン着色の UI/UX 改修を反映する（認証画面のアプリバッジ／ステップ表示削除、QR 読み取り後の全 `MediaStreamTrack` 完全解放と再起動待機、`terms.md`/`privacy.md` 縦並び同意画面＆サーバー状態表示削除、`data_collect_eval` 準拠キャリブレーション表示、`lg:h-dvh`＋`ResizeObserver` によるスクロール不要レイアウト、`ConcentrationChart` 閾値超過ゾーンの緑ハイライト）。
- [x] バックエンドから返却される `details.snr_db` をフロントエンド（`types.ts`, `HeaderBar.tsx`）で受信し、ヘッダー「rPPG 信号品質」表示に反映する（良好 `>= 3.0 dB` / 注意 `0.0 〜 3.0 dB` / 不良 `< 0.0 dB` / `-99.0`・`null` は待機表示。CSV カラム追加は行わない。心拍数グラフ表示は `45〜150 BPM` の範囲内であれば SNR に関わらず描画し、範囲外のみ `--.-`／ギャップ表示とする）。

### Phase 5: アシスト画面・Decision Maker・開始フロー統一の実装

#### 5.1 バックエンド 3層独立リファクタリング & Decision Maker・WS拡張（`inference_system/backend`）
- [x] [`backend/app/`](./backend/app/) を **API通信・調整層（`api/`）・前処理/推論層（`inference/`）・Decision Maker層（`decision/`）** の3サブパッケージへ分離し、既存の `session.py` / `preprocessor.py` / `predictor.py` / `schemas.py` は再エクスポート互換を維持する（[`docs/backend-inference.md`](./docs/backend-inference.md) 0節の非干渉原則に準拠）。
- [x] [`schemas.py`](./backend/app/schemas.py)（`api/schemas.py`）に C→S `finish_session`、S→C `refresh_suggestion` / `session_summary` メッセージ型定義、および読み取り専用 DTO（`PredictionResult` / `SessionContext` / `DecisionResult`）の型定義を追加する（[`docs/websocket-api.md`](./docs/websocket-api.md) 準拠）。
- [x] [`config.yaml`](./backend/config.yaml) を `auth` / `inference` / `decision_maker` の独立セクション構成に整理し、`preprocess_workers: 0`（`asyncio.to_thread` ＋ セッション単位排他優先）への変更と Decision Maker 設定項目（`eval_interval_sec: 30`, `warmup_grace_sec: 90`, `low_focus_ratio_threshold: 0.70`, `ear_ratio < 0.85`, 視線/頭部閾値, `dm_score_threshold: 0.60`, `cooldown_sec: 300`, `recommended_break_sec: 180`, 終了時5カテゴリ候補メッセージ群）を追加する。
- [x] `backend/app/decision/decision_maker.py` を新規実装し、`inference/` 内部へ一切依存せず、かつ「前回介入時刻・クールダウン状態」等の隠れ状態を持たない**純粋な入出力（ステートレス）**として、`PredictionResult` + `SessionContext` から二段構え（前段ルール集計＋英語理由・スコア `>= 0.60` 採択）によるリフレッシュ提案判定、および優先順位付きの終了時5カテゴリ候補メッセージ選択を行うロジックを組み込む。
- [x] `backend/app/api/coordinator.py`（薄いセッション調整役）および `routes.py` / [`main.py`](./backend/app/main.py) を実装し、`asyncio.to_thread` ＋ セッション単位排他制御による推論実行、経過時間・介入履歴・クールダウン状態の保持＆ `SessionContext` 組み立て、`try-except` による例外隔離のもとでの Decision Maker 連携（`finish_session` 受信・定期評価）を実装し、`backend/tests/test_decision_maker.py`（時系列境界ケースの単体テスト）および WS 結合テストを追加する。

#### 5.2 フロントエンド 統合ナビゲーション & 開始フロー統一（`inference_system/frontend`）
- [x] `HeaderBar.tsx` / `InferenceApp.tsx` 等を拡張し、同意後に **「アシスト」画面** と **「ダッシュボード（開発者モード）」画面** を WebSocket・カメラ・履歴を維持したまま切り替えられる上部タブ構成を実装する（アシスト画面完成時にデフォルト画面を「アシスト」へ切り替える）。
- [x] `useInferenceSession.ts` / `CameraPreview.tsx` 等を更新し、両モード共通で **「カメラ起動 → 待機状態（`CameraReady`：顔位置確認）→ 動画再生（アシスト）／測定開始（開発者モード）押下で 5秒キャリブレーション → 推論（＋動画再生）開始」** の状態遷移へ統一する（[`docs/frontend-core.md`](./docs/frontend-core.md) の `<video>` `AbortError` 再発防止ルールを厳守）。
- [x] `types.ts` / `useInferenceSession.ts` に `refresh_suggestion` / `session_summary` 受信および `finish_session` 送信ハンドリングを実装する。

#### 5.3 アシスト画面・各学習支援機能の実装（`inference_system/frontend`）
- [x] [`data_collect_eval/public/cnn.mp4`](../data_collect_eval/public/cnn.mp4) を `frontend/public/cnn.mp4` へコピーし、静的配信（`/cnn.mp4`）を配置する。
- [x] [`frontend/app/types.ts`](./frontend/app/types.ts) に [`docs/frontend-assist.md`](./docs/frontend-assist.md) 2節で定義した時刻区切り・文字起こし用型（`TranscriptSegment`, `LectureSection`, `LectureTranscriptData`）および 4択クイズ/解説用型（`QuizChoices`, `QuizChoiceIndex`, `LectureQuizItem`, `LectureQuizData`）を追加する。
- [x] `frontend/app/data/cnn_transcript.json`（時刻区切り・文字起こし）および `frontend/app/data/cnn_quizzes.json`（4択クイズ/解説）を作成・配置する（TS から直接 `import`）。
- [x] `frontend/app/api/summarize/route.ts`（Next.js API Route）を実装し、`CLAUDE_MODEL_ID`（デフォルト `claude-haiku-4-5-20251001`）で `0:00 〜 currentTime` までの文字起こし（`12,000文字` 上限・前後分割抽出）を約 250〜350文字固定構造で要約するエンドポイント（`x-experiment-password` ＋ Firebase `Authorization: Bearer <ID_TOKEN>` 検証、最小15秒間隔・セッション10回/1時間20回レート制限、429応答付き）を構築する。
- [x] `AssistWorkspace.tsx`・`VideoLecturePlayer.tsx`（左メイン動画プレイヤー・カメラ小窓プレビュー・再生トリガーでのキャリブレーション連動）を実装する。
- [x] `AssistChatPanel.tsx` を実装し、再生時刻に連動した文字起こし順次表示、セクション完了時／ボタン押下時の 4択クイズカード出題＆即時正誤・解説表示、Claude 要約ボタン（30秒クールダウンタイマー付き）＆要約結果表示を組み込む。
- [x] `RefreshSuggestionBanner.tsx` を実装し、`refresh_suggestion` 受信時の事前選択 UI（「リフレッシュ期間に入りますか？」で誤推定防止）および「休憩する」選択時の動画一時停止＋`pause` 送信・3分間（180秒）カウントダウンタイマー＋固定メッセージ休憩画面・`resume` 再開連携を構築する。
- [x] `SessionSummaryView.tsx` を実装し、動画再生終了時にフロントエンドの既存メモリ履歴（`verificationLogs`）から縦軸 `%`（`0% 〜 100%`）の集中度グラフ（インライン SVG）および「復習タイムスタンプ一覧」を描画し、Cloud Run から返却された Decision Maker の一言メッセージと共に表示する。

### Phase 6: ローカル結合確認・コンテナ軽量化 & クラウド検証・デプロイ

#### Phase 6 実施前の確認・決定事項
- [x] Vercel デプロイ構成の確認：既存の `data_collect` プロジェクト（[../.vercel/repo.json](../.vercel/repo.json)）とは別に、新規 Vercel プロジェクト（Root Directory = `inference_system/frontend`）を作成する運用で確定。
- [ ] インフラ環境情報・認証設定・シークレットの確認：共用する `data_collect` Firebase プロジェクトの環境変数・サービスアカウント、`EXPERIMENT_PASSWORD`、`ALLOWED_ORIGINS`、`ANTHROPIC_API_KEY` / `CLAUDE_MODEL_ID`（Vercel）、および Cloud Run 用の GCP プロジェクト ID・リージョン（例: `asia-northeast1`）を確定・準備する（デプロイ実施時に `.env.local` / Vercel Env / Cloud Run Env へ設定）。

#### 実装・デプロイタスク
- [x] 推論専用 [`backend/requirements.txt`](./backend/requirements.txt) へランタイム必須の `pandas` を追記する（追記済み確認）。
- [ ] ローカル環境で `uvicorn`（既存 `.venv`）＋ `npm run dev` を起動し、開発者モード（ダッシュボード）およびアシスト画面の双方でカメラ連携・キャリブレーション・リアルタイム推論・Claude 要約・4択クイズ・Decision Maker リフレッシュ提案・終了サマリー・CSV 出力の End-to-End 動作を確認する。
- [ ] 推論専用 `backend/Dockerfile`（依存 → 固定モデル → アプリコードの `COPY` 順、重い学習・可視化ライブラリおよび PyTorch 除外、`onnxruntime` 搭載）と `.dockerignore` / `.gcloudignore`（`learning/models/15s/production_p7a/` を含める設定）を整備する。
- [ ] Google Cloud Build（`gcloud builds submit`）でイメージをビルドして Artifact Registry へプッシュし、Google Cloud Run へデプロイする（通常 `min-instances=0` / デモ・実験時のみ `1`、タイムアウト `3600s`、メモリ `2〜4GiB`、CPU `2 vCPU` 以上、Firebase サービスアカウント環境変数設定）。
- [ ] Cloud Run 上での End-to-End 接続・コールドスタート・推論レイテンシ（500ms 以内）を検証し、フロントエンドを Vercel へデプロイして本番疎通確認を行う。
