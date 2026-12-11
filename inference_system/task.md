# リアルタイム集中度推論システム タスク・検討事項 (`inference_system/task.md`)

本ドキュメントは、[`requirement.md`](./requirement.md) および [`design.md`](./design.md) に基づく実装前の決定事項（Open Questions）と実装タスクを管理する。

---

## 1. 設計フェーズに向けた確認・決定事項（Open Questions）

### 1.1 新たに確定した UI / 運用仕様（`design.md`・`frontend/` 関連）
1. **【決定済み】対象端末と2カラム固定レイアウト（`design.md` 改定版）**:
   - PCデスクトップ専用（モバイル・タブレット非想定）の左右2カラム固定構成（`50% : 50%`、`lg:col-span-6`）とし、シンプルモードや表示モード切替は設けない。
   - **左カラム**: 上段にカメラ画面＆操作バー、下段に **集中度スコアの時系列グラフ**（`ConcentrationChart`）。
   - **右カラム（縦3段）**: 上から **① EAR（`EarChart`: 単一Y軸・`1.0`基準線）**、**② 眼球回転角・頭部回転角（`HeadGazeChart`: `deg`単一Y軸・`0°`基準線・頭部=実線/視線=破線で区別）**、**③ 心拍数 BPM（`HeartRateChart`）**。
2. **【決定済み】カメラ映像上の顔検出フィードバック**:
   - 映像上への顔バウンディング枠・ランドマーク点の描画（Canvasオーバーレイ）は行わず、クリーンな生映像＋左上の `25 FPS` / `顔認識 OK・未検出` HUDバッジ＋顔未検出時オーバーレイで表現する。
3. **【決定済み】カメラ起動・停止・再開フローと未保存 CSV 誤消去防止**:
   - カメラ画面下の操作バーから `[ カメラ起動・測定開始 ]` で開始し、計測中の `[ 停止 ]` 押下時はカメラを停止しつつ WebSocket・リングバッファ・Welford・EMA 状態を最大5分間保持する。
   - 停止後の画面には **`[ 再開 ]`**（5分以内なら状態保持で継続）と **`[ カメラ起動・測定開始 ]`**（新規セッション開始）の2ボタンを配置し、未保存の検証ログが残っている状態で新規開始を押した場合は確認ダイアログ（「前回データを自動保存して新規開始しますか？」）を表示して誤消去を防止する。
4. **【決定済み】グラフ技術選定・共通ツールチップ・同意画面 UX**:
   - React 19 環境での依存競合回避と描画負荷低減のため、**外部ライブラリ非依存の自作インライン SVG チャート**（アニメーション無効、直近120秒スライディング保持）を採用し、4グラフすべてに統一のホバー数値確認ツールチップを設ける。
   - 同意画面（`InferenceApp.tsx`）および `/api/content` は `data_collect_eval` 準拠の **縦並び2段構成（`terms.md`・`privacy.md`）** とし、双方のチェックボックス同意で進行する（ステップ表示・サーバー待機中バッジは非表示、裏でサイレント `GET /health` ウォームアップを実施）。
   - モニター画面は `lg:h-dvh lg:overflow-hidden` と `ResizeObserver` 適応 SVG により、PC 画面サイズを問わずスクロールなしで全グラフを表示し、`ConcentrationChart` は閾値以上を緑色でハイライトする。

5. **【決定済み】グラフ時間幅の固定**:
   - 4つの時系列グラフすべての時間幅は **120秒（直近120点）固定** とし、`60秒 / 120秒` 切替 UI は設けない。
6. **【決定済み】Vercel・Firebase 本番構成方針**:
   - フロントエンドのホスティング先は既存の `data_collect` 用リンク（[../.vercel/repo.json](../.vercel/repo.json)）とは別に、**新規 Vercel プロジェクト**（Root Directory = `inference_system/frontend`）を作成して運用する。
   - 本番環境の Firebase Auth（匿名認証・合言葉設定）は **既存の `data_collect` 用 Firebase プロジェクトを共用** し、認証設定を揃える。
7. **【決定済み】停止後の再測定時セッションリセット & CSV 自動ダウンロード仕様**:
   - `停止` 後に再度「カメラ起動・測定開始」を押下した際、未保存の検証ログ（`verificationLogs`）が存在する場合は「前回データを自動保存して新規開始しますか？」の確認ダイアログを表示し、**OK 時にリセット直前で CSV を自動ダウンロード（停止／一時停止区間はカットしてアクティブ測定データのみ出力）**したうえで、前回セッションの `chartHistory` と `verificationLogs` をリセットして新規測定を開始する（停止中の手動 CSV エクスポートも維持）。
8. **【決定済み】Phase 4 UI 改修における仕様・デザイン参照分担（Figma 反映済み）**:
   - 機能面・項目仕様は [`design.md`](./design.md)・[`requirement.md`](./requirement.md) に準拠し、UI レイアウト・カラー・シグナル品質表示・注意事項等のデザイン面は共有 Figma（`kIOZkHpJ8RwWaQkSGlzoQx`, `node-id=5-27`）を反映済み。
9. **【決定済み】顔未検出スキップ許容閾値（`max_nan_ratio`）**:
   - 現行実装（[`backend/config.yaml`](./backend/config.yaml)）の `max_nan_ratio: 0.1`（欠損10%超＝顔検出率90%未満で `LOW_FACE_DETECTION_RATE` 警告・推論スキップ）を基準とする。
10. **【決定済み】推論コンテナ依存パッケージ管理方針**:
   - 推論専用 [`backend/requirements.txt`](./backend/requirements.txt)（ランタイムで必須の `pandas` 追記を含む）を Dockerfile のインストール基準とし、`pyproject.toml` / `uv.lock` との混在を解消する。
11. **【決定済み】Figma 照合に伴う追加仕様確定（UI・信号品質・時間軸）**:
   - **再キャリブレーションボタン**: **不要**（計測開始時の5秒正面キャリブレーションのみとし、計測中の再キャリブレーションボタンは設けない）。
   - **rPPG 信号品質（SNR）**: バックエンド（[`preprocessor.py`](./backend/app/preprocessor.py) で算出済みの `snr_db`）から推論結果（`details.snr_db`）として値を返却し、ヘッダーの「rPPG 信号品質」表示に対応する。UI 判定閾値は **良好 `>= 3.0 dB` / 注意 `0.0 〜 3.0 dB` / 不良 `< 0.0 dB`**（`-99.0` または `null` は待機／算出不可）とし、**検証ログ CSV への `snr_db` カラム追加は不要**（現行 16 カラム固定を維持）。
   - **映像プレビュー**: 左カラム上段は講義動画プレイヤーを併設せず、**Webカメラ映像プレビューのまま**とする。
   - **グラフ X 軸**: 停止・一時停止区間を除外した**アクティブ経過時間（`MM:SS`）**を表示する。
12. **【決定済み】Phase 5 結合確認およびクラウドビルド・検証方針**:
   - 最初にローカル環境で `uvicorn`（既存 `.venv` をそのまま利用）＋ `npm run dev` を実行して実機結合確認を行った後、ローカルでの Docker コンテナビルドは行わず **Google Cloud Build（`gcloud builds submit`）＋ Cloud Run** 上でコンテナビルド・本番同等検証を実施する。

### 1.2 今後決定・確認が必要な事項（未決定事項）
1. **【未決定】Cloud Run 本番デプロイ先インフラ情報（GCP プロジェクト ID・リージョン）**:
   - Cloud Run デプロイ先の **GCP プロジェクト ID・リージョン（例: `asia-northeast1`）** が未確定（現時点ではローカル開発段階であり、Cloud Run / Vercel デプロイは未実施）。
2. **【未決定】本番用環境変数・シークレットの準備（デプロイ時確認）**:
   - 共用する `data_collect` Firebase プロジェクトの環境変数・サービスアカウント、`EXPERIMENT_PASSWORD`、本番 WebSocket URL、および `ALLOWED_ORIGINS`（新規 Vercel 本番ドメイン・プレビューURL許容方針）の設定（`INFERENCE_REQUIRE_AUTH=false` 等の開発用バイパスはローカル開発のみとし本番では無効化する運用確認を含む）。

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

### Phase 4: フロントエンドの構築（`inference_system/frontend`）
- [x] `data_collect` をベースに、QRコード読み取り（`html5-qrcode`）・パスワード認証画面および `/api/content` 検証 API Route を実装する（QR用カメラと MediaPipe 用カメラの競合回避・完全解放に注意）。
- [x] 利用規約・プライバシーポリシー表示・同意取得フロー（`terms.md`, `privacy.md`）を実装し、**同意画面表示タイミングでバックエンド `GET /health` へ事前ウォームアップリクエストを送信**する。
- [x] Firebase Auth 匿名認証・MediaPipe 抽出・5秒キャリブレーション・5フレームマイクロバッチ WebSocket 送受信・集中度スコア/BPM/視覚特徴量のリアルタイム表示 UI（初版）を実装する。
- [x] `design.md` 改定仕様へフロントエンドを追従改修する（シンプルモードおよび切替トグルの完全削除、`ConcentrationChart` の左下配置への移動、`VisualFeaturesChart` の `EarChart`（比率・`1.0` 基準線）と `HeadGazeChart`（`deg`・`0°` 基準線）への分離）。
- [x] カメラ ON/OFF 切り替えボタン（WebSocket 維持での `pause` / `resume` 制御、5分経過時切断対応）および検証モード（推論ログ一時保持・手動ボタンのみによる **CSV 固定** ローカルエクスポート、切断後も履歴保持）を実装する（カメラ起動・停止・一時停止/再生コントロールはカメラ画面下へ配置）。
- [x] 認証・同意画面・キャリブレーション・1画面収容・集中ゾーン着色の UI/UX 改修を反映する（認証画面のアプリバッジ／ステップ表示削除、QR 読み取り後の全 `MediaStreamTrack` 完全解放と再起動待機、`terms.md`/`privacy.md` 縦並び同意画面＆サーバー状態表示削除、`data_collect_eval` 準拠キャリブレーション表示、`lg:h-dvh`＋`ResizeObserver` によるスクロール不要レイアウト、`ConcentrationChart` 閾値超過ゾーンの緑ハイライト）。
- [x] バックエンドから返却される `details.snr_db` をフロントエンド（`types.ts`, `HeaderBar.tsx`）で受信し、ヘッダー「rPPG 信号品質」表示に反映する（良好 `>= 3.0 dB` / 注意 `0.0 〜 3.0 dB` / 不良 `< 0.0 dB` / `-99.0`・`null` は待機表示。CSV カラム追加は行わない。心拍数グラフ表示は `45〜150 BPM` の範囲内であれば SNR に関わらず描画し、範囲外のみ `--.-`／ギャップ表示とする）。

### Phase 5: ローカル結合確認・コンテナ軽量化 & クラウド検証・デプロイ

#### Phase 5 実施前の確認・決定事項
- [x] Vercel デプロイ構成の確認：既存の `data_collect` プロジェクト（[../.vercel/repo.json](../.vercel/repo.json)）とは別に、新規 Vercel プロジェクト（Root Directory = `inference_system/frontend`）を作成する運用で確定。
- [ ] インフラ環境情報・認証設定の確認：共用する `data_collect` Firebase プロジェクトの環境変数・サービスアカウント、および Cloud Run 用の GCP プロジェクト ID・リージョン（例: `asia-northeast1`）を確定・準備する（デプロイ実施時に `.env.local` / Vercel Env / Cloud Run Env へ設定）。

#### 実装・デプロイタスク
- [ ] ローカル環境で `uvicorn`（既存 `.venv`）＋ `npm run dev` を起動し、カメラ連携・キャリブレーション・リアルタイム推論・停止/再開・CSV 出力の End-to-End 動作を確認する。
- [ ] 推論専用 `backend/requirements.txt` へ不足している `pandas` を追記し、推論専用 `Dockerfile`（依存 → 固定モデル → アプリコードの `COPY` 順、重い学習・可視化ライブラリおよび PyTorch 除外、`onnxruntime` 搭載）と `.dockerignore` / `.gcloudignore`（`learning/models/15s/production_p7a/` を含める設定）を整備する。
- [ ] Google Cloud Build（`gcloud builds submit`）でイメージをビルドして Artifact Registry へプッシュし、Google Cloud Run へデプロイする（通常 `min-instances=0` / デモ・実験時のみ `1`、タイムアウト `3600s`、メモリ `2〜4GiB`、CPU `2 vCPU` 以上、Firebase サービスアカウント環境変数設定）。
- [ ] Cloud Run 上での End-to-End 接続・コールドスタート・推論レイテンシ（500ms 以内）を検証し、フロントエンドを Vercel へデプロイして本番疎通確認を行う。
