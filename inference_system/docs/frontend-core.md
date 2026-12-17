# フロントエンド共通基盤仕様 (`inference_system/frontend`)

本ドキュメントは、`inference_system/frontend`（Next.js / React / TypeScript / Tailwind CSS）において、**「ダッシュボード」画面（[`frontend-dashboard.md`](./frontend-dashboard.md)）および今後追加予定の「アシスト」画面（[`frontend-assist.md`](./frontend-assist.md)）の双方で共通利用する計測・認証・通信基盤**を定義する。
WebSocket メッセージの詳細型は [`websocket-api.md`](./websocket-api.md) を参照。

> [!IMPORTANT]
> **フロントエンド共通の不変ルール**:
> - **生映像は送信しない**: Webカメラ映像はブラウザ内のみで処理し、座標と頬平均RGBのみ送信する。
> - **QRスキャン後のカメラ完全解放**: `QrScanner` 使用後は `scanner.stop()` および全 `MediaStreamTrack.stop()` を行い、推論用カメラ取得との競合を防ぐ。
> - **`<video>` 再生制御の競合禁止（`AbortError` 対策）**: `<video>` 要素に `autoPlay` 属性と明示的 `video.play()` を併用しないこと。`srcObject` の書き換えや `pause()` は進行中の `play()` Promise 完了を待ってから行い、未処理の `AbortError` を絶対に発生させないこと（詳細は 3.3 節の注意事項を参照）。
> - **予期せぬ切断時・タイムアウト時の非破壊終了**: 自動再接続・自動再キャリブレーション・CSV自動ダウンロードは行わず、履歴・ログを保持したまま安全に終了・通知する。

---

## 1. 共通設計コンセプト（状態を一元管理した安定した計測）

`data_collect` の設計・実装（`page.tsx`, `QrScanner.tsx`, `useWebcam.ts`, `useFaceLandmarker.ts`, `useMeasurement.ts`, `landmarks.ts`, `rppg.ts`）を踏襲する。
カメラストリーム・WebSocket 接続・時系列グラフ／推論ログ用の履歴バッファは親コンポーネント（またはカスタムフック）で一元管理し、キャリブレーションからウォームアップ、リアルタイム推論までシームレスに遷移する。

---

## 2. アプリケーション状態遷移・ルーティング

### 2.1 アプリケーション状態遷移フロー

```mermaid
stateDiagram-v2
    [*] --> QrLogin : アプリ起動 (QRコード / パスワード認証)
    QrLogin --> TermsConsent : クレデンシャル検証成功 (カメラ完全停止・解放)
    TermsConsent --> Ready : 利用規約 & プライバシーポリシー同意完了 (裏でサイレント GET /health ウォームアップ)
    Ready --> CameraReady : 「カメラ起動」押下 (カメラ起動 & 待機状態 / 顔位置確認)
    CameraReady --> Calibrating : 動画再生(アシスト) / 測定開始(開発者モード) 押下 (WS接続 & 5sキャリブレーション開始)
    Calibrating --> Warmup : 5秒正面注視完了 (meanLandmarks送信)
    Warmup --> Inferring : バッファ充足 (15s経過で暫定推論 / 45sでフル推論)
    Inferring --> Paused : 「停止」またはリフレッシュ提案の「休憩する」押下 (カメラOFF・WS/バッファ/EMAは最大5分維持)
    Calibrating --> Paused : 「停止」押下 (カメラOFF・WS維持)
    Warmup --> Paused : 「停止」押下 (カメラOFF・WS維持)
    Paused --> Inferring : 5分以内に「再開」押下 (カメラ再ON・resume送信・履歴保持)
    Paused --> Calibrating : 「測定開始 / 新規開始」押下 (確認ダイアログOKでCSV自動保存後に新規計測)
    Paused --> Ready : 5分経過タイムアウト (WS自動切断・検証ログは保持)
    Inferring --> Finished : 動画再生終了 (アシスト画面: finish_session送信 & サマリー表示)
    Calibrating --> Error : 顔未検出 / 通信エラー
    Inferring --> Error : WS予期せぬ切断 (自動再接続・自動再キャリブレーションなし／グラフ履歴・検証ログ保持)
```

### 2.2 画面遷移・ルーティング・初期化ルール
- **構成画面**: 「QRコード / パスワード認証画面（ステップ表示・アプリバッジなしのシンプル構成、QR読み取り後はカメラを完全停止）」→「利用規約・プライバシーポリシー同意画面（`data_collect_eval` 準拠の縦並び2段構成：`terms.md`・`privacy.md` 双方へのチェックボックス同意で進行、ステップ表示およびサーバー状態表示なし、裏でサイレント `GET /health` ウォームアップ）」→「推論メイン画面（統合タブ構成）」とする。
- **デフォルト画面・統合タブ構成（決定事項）**:
  - 同意画面のあとに画面上部のタブ等で **「アシスト」画面（[`frontend-assist.md`](./frontend-assist.md)）** と **「ダッシュボード（開発者モード）」（[`frontend-dashboard.md`](./frontend-dashboard.md)）** を切り替えられる統合構成とする。
  - 目標仕様としては **「アシスト」画面をデフォルト画面**、「ダッシュボード」を **「開発者モード」** として位置づける（※アシスト画面の実装が完了するまでの移行期間は開発者モードを暫定デフォルト表示とする）。
  - タブ切り替え時も同一のカメラストリーム（`MediaStream`）・WebSocket セッション・グラフ履歴・検証ログを維持し、計測状態をリセットしない。
- **ルーティング方式**: セッション中のカメラストリーム（`MediaStream`）および WebSocket インスタンスを破棄しないため、同一ルート配下の状態管理で各フェーズ（待機 / カメラ待機 / キャリブレーション / ウォームアップ / 推論中 / 一時停止中 / 終了サマリー）および表示モード（アシスト / 開発者モード）を切り替える。
- **バックグラウンド初期化**: 同意完了後のメイン画面遷移時に Firebase 匿名認証と MediaPipe `FaceLandmarker` 初期化を非同期で進行させる（StrictMode 二重マウント対策として参照カウント付きシングルトンで管理）。

---

## 3. 共通機能要件（認証・計測・通信・ログ保存）

### 3.1 QRコード / パスワード認証画面（初期画面）
- 推論画面へ遷移する前に、`data_collect`（`app/page.tsx`, `components/QrScanner.tsx`）と同様に **参加用QRコードの読み取り（`html5-qrcode`）またはパスワード入力によるログイン画面** を表示する。
- Next.js API Route（`app/api/...`）にて環境変数に設定されたパスワード等と照合し、レートリミット超過（`429`）や無効な入力長（`400`）のエラーハンドリングを行う。
- QRコード読み取り完了後は、`QrScanner` が使用したカメラの `MediaStream` トラックを確実に停止・解放してから次の画面へ遷移する（推論画面での「カメラ起動・測定開始」押下までカメラは再起動しない）。

> [!WARNING]
> **実装上の注意事項（カメラ競合エラー）**:
> QRコード読み取りに使用するカメラ処理（`html5-qrcode`）と、その後の推論画面で使用する MediaPipe 用カメラ取得（`getUserMedia`）が競合し、カメラ起動エラーやストリーム取得失敗が発生しやすい点に注意すること。遷移前にスキャナ停止（`scanner.stop()`）および全 `MediaStreamTrack.stop()` による完全なカメラ解放を確実に行うこと（`data_collect/app/components/QrScanner.tsx` 参照）。

### 3.2 利用規約・プライバシーポリシー確認画面（同意取得 & サイレント事前ウォームアップ）
- QRコード／パスワード認証の完了後、推論画面へ遷移する前に `data_collect_eval` と同様に **利用規約（`terms.md`）およびプライバシーポリシー（`privacy.md`）** を縦並びレイアウトで見やすく表示する（ステップ表示やサーバー待機中バッジは非表示）。
- 認証時に取得したクレデンシャルを `x-experiment-password` ヘッダに付与して Next.js API Route（`/api/content?file=all` 等）から Markdown コンテンツを取得・描画（`react-markdown`）する。
- **事前ウォームアップ（コールドスタート対策）**: 通常運用時（Cloud Run `min-instances=0`）のコールドスタート遅延を吸収するため、本画面を表示したタイミングでバックエンドの `GET /health` へバックグラウンド（UI 非表示）で事前ウォームアップリクエストを送信し、ユーザーが規約同意および5秒キャリブレーションを行う間にコンテナ起動を完了させる。
- ユーザーが利用規約・プライバシーポリシーの双方にチェックボックスで同意した後にのみ、推論画面（カメラ起動ボタン待機状態）へ進める制御とする。

### 3.3 映像取得とMediaPipe抽出・カメラ ON/OFF 制御
- Webカメラ映像を Canvas へ描画し、`TARGET_FPS = 25`（40ms間隔）でフレーム処理を行う。
- **カメラ ON/OFF 切り替え**: UI 上の操作ボタンにより、ユーザーがいつでもカメラのオン／オフを切り替えられること。
- **カメラオフ時の推論ストップ（WebSocket 維持・5分タイムアウト）**: カメラをオフにした場合は、`MediaStreamTrack` を停止して映像取得・MediaPipe 抽出・フレーム送信を止め、サーバーへ `pause` メッセージを送信して**WebSocket 接続を維持したまま推論をストップ**する。再 ON 時は `resume` メッセージで推論を再開し、**一時停止前のリングバッファ・EMA 状態・Welford 統計量はリセットせず保持したまま継続**する。ただし **5分間（300秒）経過しても再開されない場合は接続を切断**しリソースを解放する。
- MediaPipe `FaceLandmarker` により以下を抽出する（映像画像そのものはサーバーへ送信しない）：
  - **顔ランドマーク座標（抜粋20点）**:
    - EAR用（16点）: `362, 133, 384, 157, 385, 158, 386, 159, 263, 33, 373, 144, 374, 145, 380, 153`
    - HeadPose用（2点）: `4, 10`
    - Gaze用（2点）: `473, 468`
  - **顔重心座標（`landmarkCentroid`）**: 全468点の平均 `(x, y, z)`。
  - **頬部ROI平均RGB値（`rppg`）**: 左頬6点（`330, 347, 348, 280, 266, 425`）・右頬6点（`101, 118, 119, 50, 36, 205`）の周辺20×20px矩形平均RGBおよび左右・両頬平均RGB。

> [!WARNING]
> **実装上の注意事項（`AbortError: The play() request was interrupted by a new load request / pause()` の再発防止）**:
> Webカメラ映像を扱う `<video>` 要素では、React StrictMode の二重マウント・停止/再開・認証モード切替・再測定などのタイミングで **`unhandledRejection: AbortError: The play() request was interrupted by a new load request.`**（または `by a call to pause()`）が非常に高頻度で再発する。新規画面（アシスト画面等）の実装や改修時は、以下を必ず遵守すること。
> 1. **`<video>` に `autoPlay` 属性を付けない**: `autoPlay` によるブラウザ内部の暗黙 `play()` と `useWebcam.ts` 内の明示的 `video.play()` が競合し、`srcObject` の設定・解除時に未処理の `AbortError` を引き起こすため、`<video playsInline muted>` のみとし、再生開始は `useWebcam.ts` の明示的 `play()` に一本化すること。
> 2. **`play()` Promise の直列化と即時ハンドリング**: `video.play()` の戻り値 Promise には必ずその場で `.catch()` を接続して `AbortError` を吸収しつつ `playPromiseRef` に保持すること。新たな `srcObject = stream` の代入（new load request）、`srcObject = null`、`video.pause()` を行う前には、進行中の `playPromiseRef` の完了（解決／拒否）を待機すること。
> 3. **`onloadedmetadata` の二重発火防止**: `readyState >= 1` のフォールバックとブラウザの `loadedmetadata` イベントが重複発火して `play()` が二重に呼ばれないよう、ハンドラ実行直後に `video.onloadedmetadata = null` で解除すること。
> 4. **`html5-qrcode` 内部の未ハンドル `play()` への配慮**: `html5-qrcode` ライブラリは内部（`RenderedCameraImpl.setupSurface`）で `this.surface.play()` の Promise を `.catch()` せずに呼び出すため、停止処理中に `v.srcObject = null` を強制代入しないこと（`track.stop()` でハードウェアを解放したうえで `scanner.stop()` に委ねる）。また `QrScanner` のマウント期間中は `play() request was interrupted` の `AbortError` に限定した `unhandledrejection` ガードを維持すること。

### 3.4 キャリブレーション機能
- **カメラ起動 → 待機 → 再生/開始トリガー連動（両モード共通）**:
  - カメラ起動ボタン押下後は即キャリブレーションを開始せず、まず**待機状態（`CameraReady`：プレビューで顔位置を確認できる待機状態）**へ移行する。
  - その後、ユーザーが **動画プレイヤーの再生ボタン（アシスト画面）** または **測定開始ボタン（開発者モード／ダッシュボード画面）** を押下したタイミングで **5秒間の正面注視キャリブレーション** を実施し、20特徴点の平均座標（`meanLandmarks`）を算出してサーバーへ送信する。
  - キャリブレーション完了後にリアルタイム推論（アシスト画面ではあわせて動画再生）を開始する。
- キャリブレーション中に顔が未検出となった場合は、ユーザーへ即時警告を表示し、必要フレーム数が集まるまで計測を延長またはリトライする。

### 3.5 顔未検出時のハンドリング
- 計測中に顔が検出できないフレームが発生した場合は、`landmarks: null, rppg: null` としてタイムスタンプと共に送信（または欠損フラグを通知）し、UI上に顔認識警告オーバーレイを表示する。

### 3.6 認証・WebSocket通信・切断制御
- **Firebase Auth 匿名認証**: `data_collect` と同様に `signInAnonymously()` で匿名サインインし、取得した Firebase ID トークン（JWT）を WebSocket 接続時にサーバーへ送信する。
- **マイクロバッチ送信**: 25fps で抽出したフレームを 5フレーム（0.2秒）ごとにまとめて `frames` 配列として送信し、WebSocket オーバーヘッドを削減する（RGB値は領域平均のみ送信）。
- 接続状態の表示（認証中 / 接続中 / ウォームアップ中 / 暫定推論中 / 推論中 / 停止中 / エラー）。
- サーバーとの疎通維持のため定期的に `ping` / `pong` ハートビートを行う。
- 予期せぬネットワーク断・WebSocket切断発生時は、自動再接続や自動再キャリブレーション（新たなグラフ生成）は行わず、グラフ履歴・検証ログを保持したまま安全に終了してユーザーへ通知する（再測定は明示的な開始操作時のみ実行）。

### 3.7 検証モード（推論ログ一時保持・ローカル CSV エクスポート機能）
- サーバー側にはデータを永続保存しない（[`infra-deploy.md`](./infra-deploy.md) のプライバシー要件を維持）一方、未知タスク（難解講義動画やテトリス等）での精度検証を容易にするため、ブラウザのメモリ上にセッション中の全 `prediction` 履歴（時刻、`concentration_score`, `visual_score`, `vital_score`, `bpm`, 各特徴量、`inference_mode`）を一時保持する。
- 5分タイムアウト等で WebSocket が自動切断された場合も**自動ダウンロードは行わず**ブラウザ上の履歴を保持し、UI上に配置する **「検証ログ出力ボタン」による手動操作時** または **停止後の再測定開始確認ダイアログ（「前回データを自動保存して新規開始しますか？」）で OK した場合** に、**CSV ファイル（形式固定）** としてローカルダウンロードを実行する（停止後新規開始時はリセット直前で停止・一時停止区間をカットした CSV を出力）。
- **出力カラム（固定16カラム）**：
  `time`, `inference_mode`, `concentration_score`, `is_concentrated`, `threshold`, `visual_score`, `vital_score`, `bpm`, `valid_frame_ratio`, `ear_ratio`, `head_pitch_diff`, `head_yaw_diff`, `head_roll_diff`, `gaze_v_deg_diff`, `gaze_h_deg_diff`, `inference_ms`
  （`null` 値は空欄として出力。なお表示用の `prediction.bpm` が `45〜150` 範囲外で `null` にマスクされた場合でも、CSV の `bpm` 列には `details.raw_bpm` の正確な算出値を出力する）。

---

## 4. 共通基盤ファイル構成（`inference_system/frontend/`）

```text
inference_system/frontend/
├── content/                        # 利用規約・プライバシーポリシー (data_collect_eval 準拠: terms.md, privacy.md)
├── app/
│   ├── page.tsx                    # エントリーポイント (QR/パスワード認証画面)
│   ├── InferenceApp.tsx            # 利用規約・プライバシーポリシー縦並び同意画面 + サイレント GET /health ウォームアップ
│   ├── types.ts                    # Frame, WsMessage, ChartPoint, VerificationLogRow 型定義
│   ├── api/content/route.ts        # パスワード保護 Markdown 取得 API Route (terms.md, privacy.md)
│   ├── hooks/
│   │   ├── useWebcam.ts            # カメラ映像起動・停止 (pause時MediaStreamTrack停止対応)
│   │   ├── useFaceLandmarker.ts    # MediaPipe 初期化
│   │   ├── useFirebaseAuth.ts      # Firebase 匿名認証 & IDトークン管理
│   │   └── useInferenceSession.ts  # 5sキャリブレーション + WS送受信 + pause/resume + CSVログ保持
│   ├── lib/
│   │   ├── landmarks.ts            # 20点ランドマーク・重心抽出
│   │   ├── rppg.ts                 # 頬12点ROI 領域平均RGB抽出
│   │   ├── firebase.ts             # Firebase 初期化
│   │   ├── csvExport.ts            # 手動・再測定時 CSV 固定エクスポート
│   │   └── backendUrls.ts          # Backend HTTP (/health) / WS (/ws/infer) URL解決
│   └── components/
│       └── QrScanner.tsx           # QRコードスキャナ (遷移前カメラ完全解放付き)
├── .env.example                    # フロントエンド環境変数テンプレート
└── package.json
```

※ ダッシュボード画面固有の UI コンポーネント構成は [`frontend-dashboard.md`](./frontend-dashboard.md) を参照。
