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
   - 同意画面（`InferenceApp.tsx`）および `/api/content` は **`privacy.md`（プライバシーポリシー同意チェックボックス）と `introduction.md`（手順案内表示）の2ファイル構成に縮小**し、`terms.md`・`informed_consent.md` は使用しない（強制スクロールなし）。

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

### 1.2 今後決定・確認が必要な事項（未決定事項）
1. **【未決定】Cloud Run 本番デプロイ先インフラ情報（GCP プロジェクト ID・リージョン）**:
   - Cloud Run デプロイ先の **GCP プロジェクト ID・リージョン（例: `asia-northeast1`）** が未確定（現時点ではローカル開発段階であり、Cloud Run / Vercel デプロイは未実施）。
2. **【未決定】本番用環境変数・シークレットの準備（デプロイ時確認）**:
   - 共用する `data_collect` Firebase プロジェクトの環境変数・サービスアカウント、`EXPERIMENT_PASSWORD`、本番 WebSocket URL、および `ALLOWED_ORIGINS`（新規 Vercel 本番ドメイン・プレビューURL許容方針）の設定（`INFERENCE_REQUIRE_AUTH=false` 等の開発用バイパスはローカル開発のみとし本番では無効化する運用確認を含む）。
3. **【未決定】Figma ヘッダー「再キャリブレーション」ボタンの採用是非・仕様（Figma 照合により新規発生）**:
   - Figma ヘッダー右上に配置されている「再キャリブレーション」ボタンを実装採用するかどうか、および採用時に計測中セッションのリングバッファ・Welford 累積統計量・EMA 状態を保持するかリセットするかの仕様定義。
4. **【未決定】「rPPG 信号品質」表示における SNR（dB）バックエンド出力対応（Figma 照合により新規発生）**:
   - Figma ではヘッダーの「rPPG 信号品質」カードに `良好 / SNR 24.8 dB` を表示しているが、現行の推論レスポンス（[`schemas.py`](./backend/app/schemas.py)）には SNR 値が存在しないため暫定的に推論遅延（`ms`）を表示している。バックエンドから SNR 値を返却する拡張を行うかどうか。
5. **【未決定】同一画面への講義動画プレイヤー併設／切替有無（Figma 照合により新規発生）**:
   - Figma（フレーム名「リアルタイム集中度モニタリング（動画側）」）では左カラム上部に講義動画プレイヤーが配置されているが、現行要件では Web カメラ映像プレビューを配置している。将来的に同じ画面内で講義動画再生とカメラ切替／PiP 表示を行う予定があるかどうか。
6. **【未決定】グラフ X 軸・経過時間表記（アクティブ経過 `MM:SS` vs 実時刻 `HH:MM:SS`）（Figma 照合により新規発生）**:
   - Figma の軸ラベルは実時刻（`12:32:00`〜`12:34:00`）表記となっているが、停止・一時停止区間を除外するバックエンド推論タイムラインと整合させるため現行はアクティブ経過時間（`MM:SS`）を表示している。どちらを最終表記とするか。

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

### Phase 4: フロントエンドの構築（`inference_system/frontend`）
- [x] `data_collect` をベースに、QRコード読み取り（`html5-qrcode`）・パスワード認証画面および `/api/content` 検証 API Route を実装する（QR用カメラと MediaPipe 用カメラの競合回避・完全解放に注意）。
- [x] 利用規約・プライバシーポリシー表示・同意取得フロー（`terms.md`, `privacy.md`）を実装し、**同意画面表示タイミングでバックエンド `GET /health` へ事前ウォームアップリクエストを送信**する。
- [x] Firebase Auth 匿名認証・MediaPipe 抽出・5秒キャリブレーション・5フレームマイクロバッチ WebSocket 送受信・集中度スコア/BPM/視覚特徴量のリアルタイム表示 UI（初版）を実装する。
- [x] `design.md` 改定仕様へフロントエンドを追従改修する（シンプルモードおよび切替トグルの完全削除、`ConcentrationChart` の左下配置への移動、`VisualFeaturesChart` の `EarChart`（比率・`1.0` 基準線）と `HeadGazeChart`（`deg`・`0°` 基準線）への分離）。
- [x] カメラ ON/OFF 切り替えボタン（WebSocket 維持での `pause` / `resume` 制御、5分経過時切断対応）および検証モード（推論ログ一時保持・手動ボタンのみによる **CSV 固定** ローカルエクスポート、切断後も履歴保持）を実装する（カメラ起動・停止・一時停止/再生コントロールはカメラ画面下へ配置）。
- [x] `design.md` 改定仕様（UI改善第2弾）および Figma デザインを `inference_system/frontend/` へ反映する（①計測中 `[停止]` のみ→`Paused` 状態（5分WS維持）＋停止後 `[再開]`/`[カメラ起動・測定開始]` 併置へのボタン統一、②再測定開始時の確認ダイアログOKでの停止区間カットCSV自動ダウンロード＋リセット、③`InferenceApp.tsx`・`api/content/route.ts`・`page.tsx` の `privacy.md`/`introduction.md` 2ファイル限定化による 404 解消、④`ConcentrationChart`・`HeartRateChart` へのホバーツールチップ追加と `HeadGazeChart` の頭部実線/視線破線区別、⑤Figma ダークスレート配色・シグナル品質3カード・注意事項表示の適用）。

### Phase 5: コンテナ軽量化・ローカル結合テスト & デプロイ

#### Phase 5 実施前の確認・決定事項
- [x] Vercel デプロイ構成の確認：既存の `data_collect` プロジェクト（[../.vercel/repo.json](../.vercel/repo.json)）とは別に、新規 Vercel プロジェクト（Root Directory = `inference_system/frontend`）を作成する運用で確定。
- [ ] インフラ環境情報・認証設定の確認：共用する `data_collect` Firebase プロジェクトの環境変数・サービスアカウント、および Cloud Run 用の GCP プロジェクト ID・リージョン（例: `asia-northeast1`）を確定・準備する（デプロイ実施時に `.env.local` / Vercel Env / Cloud Run Env へ設定）。

#### 実装・デプロイタスク
- [ ] 推論専用 `backend/requirements.txt` へ不足している `pandas` を追記し、推論専用 `Dockerfile`（依存 → 固定モデル → アプリコードの `COPY` 順、重い学習・可視化ライブラリおよび PyTorch 除外、`onnxruntime` 搭載）と `.dockerignore` を整備する。
- [ ] ローカル（`--platform linux/amd64`）でコンテナをビルドし、フロントエンドとの End-to-End 接続・推論レイテンシ（500ms 以内）を確認する。
- [ ] Artifact Registry へイメージをプッシュし、Google Cloud Run へデプロイする（通常 `min-instances=0` / デモ・実験時のみ `1`、タイムアウト `3600s`、メモリ `2〜4GiB`、CPU `2 vCPU` 以上、Firebase サービスアカウント環境変数設定）。
- [ ] フロントエンドを Vercel へデプロイし、本番環境での疎通確認を行う。
