# リアルタイム集中度推論システム 要件定義書 (`inference_system`)

## 1. プロジェクト概要・目的

### 1.1 目的
本システムは、PCのWebカメラ映像から学習者・作業者の顔ランドマークおよび非接触脈波（rPPG）用RGB値をリアルタイムに計測し、Google Cloud Run 上にデプロイされた前処理パイプラインおよびパラメータ固定済みAIモデルへ WebSocket 経由で送信することで、**現在の集中度スコア（0.0〜1.0）をリアルタイムに推定・返却する推論システム**を構築することを目的とする。

### 1.2 背景と既存資産の活用
本リポジトリ内の既存モジュールを基盤として統合・リアルタイム化する。
- **`data_collect/`**: ブラウザ上で MediaPipe FaceLandmarker を用いてランドマーク座標（20点 + 重心）および頬ROI（左右各6点・計12点）のRGB値を抽出するフロントエンド実装。
- **`preprocess/`**: 抽出データに対するクリーニング、50Hzリサンプリング（PCHIP補間）、フィルタリング、EAR/HeadPose/Gaze算出、POSアルゴリズムによるrPPG脈波・心拍数（BPM）算出ロジック。
- **`learning/`**: `production_p7a` 本番モデル群（Visual専用 TS2Vec + PLS + Random Forest、Vital厳選7次元 + XGBoost、2段階因果 EMA 平滑化、4変数 LogisticRegression メタモデル）の**学習済み・パラメータ固定済みモデル群**。

### 1.3 スコープ
- **対象範囲**:
  1. クライアント（Webブラウザ）：カメラ取得、MediaPipe特徴抽出、キャリブレーション、WebSocket通信、推論結果表示。
  2. 推論サーバー（Google Cloud Run）：WebSocketセッション管理、リングバッファ保持、リアルタイム前処理、パラメータ固定済みモデルによる推論実行、結果返却。
- **対象外（完全推論専用・再学習なし）**:
  - **モデルの再学習・追加学習・ファインチューニングは一切行わない**。`learning/` で作成・パラメータ固定済みのモデル群をそのまま推論コンテナへ同梱して使用する。
  - ユーザー毎の長期間データのデータベース永続保存（推論セッション中のメモリ上バッファリングのみを基本とする）。

### 1.4 使用技術スタック
| 領域 | 採用技術 | 用途 |
| :--- | :--- | :--- |
| **フロントエンド** | **Next.js**, **React**, **TypeScript**, **Tailwind CSS** | Webカメラ取得、MediaPipe特徴量抽出、WebSocket通信、推論結果のリアルタイムUI表示 |
| **ホスティング（FE）** | **Vercel** | フロントエンド（Next.js）のホスティング・配信 |
| **認証** | **Firebase**（Firebase Auth 匿名認証 / `firebase-admin`） | クライアントの匿名サインイン、IDトークン発行・バックエンドでの検証 |
| **バックエンドAPI** | **FastAPI**（Python / Uvicorn） | WebSocket 双方向通信（`/ws/infer`）、ヘルスチェック（`/health`）、ライフサイクル・セッション管理 |
| **インフラ（BE）** | **Google Cloud Run**（+ Artifact Registry / Docker） | 前処理・固定済みモデル推論・FastAPI を統合した 1 コンテナの実行環境 |

---

## 2. システム全体アーキテクチャ

### 2.1 コンポーネント構成図

本システムは、長時間の WebSocket 維持や重い Python 推論ライブラリがエッジ/サーバーレス関数の制約に合わないことを踏まえ、**フロントエンド（Vercel：Next.js / React / TypeScript / Tailwind CSS）** と **バックエンド（Google Cloud Run 上の 1 コンテナ統合構成：FastAPI + 前処理 + 推論モデル）** を明確に分離してホスティングする。

```mermaid
flowchart LR
    subgraph Client ["フロントエンド (Vercel: Next.js / React / TS / Tailwind CSS)"]
        CAM["Webカメラ (25fps)"] --> MP["MediaPipe FaceLandmarker"]
        MP -->|"20点LM + 重心 + 頬12点RGB"| BUF_C["送信制御 / キャリブレーション"]
        AUTH["Firebase Auth (匿名認証)"] -->|"IDトークン"| BUF_C
        BUF_C <-->|"WSS (WebSocket / JSON + Token)"| WS_EP
        UI["結果表示UI (集中度・BPM・警告)"] <--- BUF_C
    end

    subgraph CloudRun ["バックエンド 1コンテナ構成 (Google Cloud Run: FastAPI + preprocess + learning)"]
        WS_EP["WebSocket Endpoint (/ws/infer)"] -->|"IDトークン検証 (firebase-admin)"| SESS["接続スコープ別 リングバッファ (50〜60s)"]
        SESS --> PRE["リアルタイム前処理 (50Hz PCHIP / 15s窓 / 45s HRV窓)"]
        PRE -->|"Visual 6ch [1,750,6] & Vital 7d"| INF["推論エンジン (production_p7a 固定モデル群)"]
        INF -->|"Visual(TS2Vec->PLS->RF) / Vital(XGB) -> 2段EMA -> LogReg(4feat)"| SCORE["集中度スコア (0.0〜1.0) & BPM"]
        SCORE --> WS_EP
    end
```

### 2.2 処理シーケンス

```mermaid
sequenceDiagram
    autonumber
    actor User as ユーザー
    participant FE as クライアント (Next.js + MediaPipe)
    participant Auth as Firebase Auth
    participant WS as Cloud Run (WebSocket Server)
    participant Pre as リアルタイム前処理
    participant Model as 固定済み推論モデル

    User->>FE: アクセス / 参加用QRコード読み取り (またはパスワード入力)
    FE->>FE: クレデンシャル検証 (Next.js API Route)
    FE->>FE: 利用規約・プライバシーポリシー表示 & 同意確認
    FE->>Auth: 匿名サインインリクエスト (signInAnonymously)
    Auth-->>FE: UID & Firebase IDトークン (JWT) 発行
    FE->>WS: WebSocket 接続 (wss://.../ws/infer?token=IDトークン)
    WS->>WS: firebase-admin で IDトークン検証
    WS-->>FE: 接続確立 (ready: session_id, uid, config)

    Note over FE: 5秒間 正面注視キャリブレーション
    loop キャリブレーション (5秒 / 25fps)
        FE->>FE: MediaPipe 抽出 & 20点平均算出
    end
    FE->>WS: calibration メッセージ送信 (meanLandmarks)
    WS-->>FE: キャリブレーション受理 (status: buffering)

    loop リアルタイム計測 & 推論 (0.2秒毎5フレーム送信 / 1秒ごと推論)
        FE->>FE: MediaPipe で 25fps フレーム抽出 (LM + 頬平均RGB)
        FE->>WS: frames マイクロバッチ送信 (5フレーム / 0.2s毎)
        WS->>WS: タイムスタンプ昇順ソート & リングバッファ格納

        alt バッファが 15秒未満
            WS-->>FE: status: warmup (進捗秒数 / 15.0秒)
        else 15秒以上 45秒未満 (Visual暫定推論)
            WS->>Pre: 直近15s切り出し (Visual 6ch)
            Pre-->>WS: Visual 特徴量 + BPM
            WS->>Model: Visual Base Model (RF) + EMA(0.5) 推論
            Model-->>WS: 暫定スコア (visual_only)
            WS-->>FE: prediction メッセージ返却
        else 45秒以上 (フル推論: Meta Model)
            WS->>Pre: 直近15s(Visual) & 45s(HRV) 切り出し
            Pre-->>WS: Visual 6ch [1, 750, 6] + Vital 7d + BPM
            WS->>Model: Visual(RF) + Vital(XGB) -> EMA -> LogReg(4feat) -> EMA
            Model-->>WS: 集中度スコア [0.0〜1.0], 状態ラベル (閾値 0.5175)
            WS-->>FE: prediction メッセージ返却
            FE-->>User: 集中度・心拍数・状態をリアルタイム表示
        end
    end

    User->>FE: 終了操作
    FE->>WS: WebSocket 切断 (close)
    WS->>WS: セッション・バッファ破棄
```

---

## 3. 機能要件

### 3.1 クライアント側要件（フロントエンド）
`data_collect` の設計・実装（`page.tsx`, `QrScanner.tsx`, `useWebcam.ts`, `useFaceLandmarker.ts`, `useMeasurement.ts`, `landmarks.ts`, `rppg.ts`）を踏襲する。

1. **QRコード / パスワード認証画面（初期画面）**:
   - 推論画面へ遷移する前に、`data_collect`（`app/page.tsx`, `components/QrScanner.tsx`）と同様に **参加用QRコードの読み取り（`html5-qrcode`）またはパスワード入力によるログイン画面** を表示する。
   - Next.js API Route（`app/api/...`）にて環境変数に設定されたパスワード等と照合し、レートリミット超過（`429`）や無効な入力長（`400`）のエラーハンドリングを行う。
   - QRコード読み取り完了後は、`QrScanner` が使用したカメラの `MediaStream` トラックを確実に停止・解放してから推論画面（MediaPipe 用カメラ起動）へ遷移する。

   > [!WARNING]
   > **実装上の注意事項（カメラ競合エラー）**:
   > QRコード読み取りに使用するカメラ処理（`html5-qrcode`）と、その後の推論画面で使用する MediaPipe 用カメラ取得（`getUserMedia`）が競合し、カメラ起動エラーやストリーム取得失敗が発生しやすい点に注意すること。遷移前にスキャナ停止（`scanner.stop()`）および全 `MediaStreamTrack.stop()` による完全なカメラ解放を確実に行うこと（`data_collect/app/components/QrScanner.tsx` 参照）。
2. **利用規約・プライバシーポリシー確認画面（同意取得 & サイレント事前ウォームアップ）**:
   - QRコード／パスワード認証の完了後、推論画面へ遷移する前に `data_collect_eval` と同様に **利用規約（`terms.md`）およびプライバシーポリシー（`privacy.md`）** を縦並びレイアウトで見やすく表示する（ステップ表示やサーバー待機中バッジは非表示）。
   - 認証時に取得したクレデンシャルを `x-experiment-password` ヘッダに付与して Next.js API Route（`/api/content?file=all` 等）から Markdown コンテンツを取得・描画（`react-markdown`）する。
   - **事前ウォームアップ（コールドスタート対策）**: 通常運用時（Cloud Run `min-instances=0`）のコールドスタート遅延を吸収するため、本画面を表示したタイミングでバックエンドの `GET /health` へバックグラウンド（UI 非表示）で事前ウォームアップリクエストを送信し、ユーザーが規約同意および5秒キャリブレーションを行う間にコンテナ起動を完了させる。
   - ユーザーが利用規約・プライバシーポリシーの双方にチェックボックスで同意した後にのみ、推論画面（カメラ起動ボタン待機状態）へ進める制御とする。
3. **映像取得とMediaPipe抽出・カメラ ON/OFF 制御**:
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
4. **キャリブレーション機能**:
   - 推論開始直後に **5秒間の正面注視キャリブレーション** を実施し、20特徴点の平均座標（`meanLandmarks`）を算出してサーバーへ送信する。
   - キャリブレーション中に顔が未検出となった場合は、ユーザーへ即時警告を表示し、必要フレーム数が集まるまで計測を延長またはリトライする。
5. **顔未検出時のハンドリング**:
   - 計測中に顔が検出できないフレームが発生した場合は、`landmarks: null, rppg: null` としてタイムスタンプと共に送信（または欠損フラグを通知）し、UI上に顔認識警告オーバーレイを表示する。
6. **認証・WebSocket通信・切断制御**:
   - **Firebase Auth 匿名認証**: `data_collect` と同様に `signInAnonymously()` で匿名サインインし、取得した Firebase ID トークン（JWT）を WebSocket 接続時にサーバーへ送信する。
   - **マイクロバッチ送信**: 25fps で抽出したフレームを 5フレーム（0.2秒）ごとにまとめて `frames` 配列として送信し、WebSocket オーバーヘッドを削減する（RGB値は領域平均のみ送信）。
   - 接続状態の表示（認証中 / 接続中 / ウォームアップ中 / 暫定推論中 / 推論中 / 停止中 / エラー）。
   - サーバーとの疎通維持のため定期的に `ping` / `pong` ハートビートを行う。
   - 予期せぬネットワーク断・WebSocket切断発生時は、自動再接続や自動再キャリブレーション（新たなグラフ生成）は行わず、グラフ履歴・検証ログを保持したまま安全に終了してユーザーへ通知する（再測定は明示的な「カメラ起動・測定開始」押下時のみ実行）。
7. **推論結果の可視化・画面構成（[`design.md`](./design.md) 準拠）**:
   - サーバーから返却された集中度スコア（0.0〜1.0）、推定状態（集中 / 非集中、閾値 `0.5175`）、平滑化心拍数（BPM）、rPPG SNR（`details.snr_db`：良好 `>= 3.0 dB` / 注意 `0.0 〜 3.0 dB` / 不良 `< 0.0 dB`）・信号品質、視覚系前処理特徴量（EAR・眼球回転角・頭部回転角）、警告をリアルタイムに表示する。
   - **モニタリングダッシュボード画面（PC向け1画面収容・2カラム固定構成）**: 全 PC 画面サイズでスクロールせずに全グラフを視認できるようビューポート高へ自動適応し（`lg:h-dvh lg:overflow-hidden`＋`ResizeObserver` 描画）、左カラム上段に Web カメラ映像プレビュー・左カラム下段に「集中度スコア（閾値以上を集中ゾーンとして緑着色）」の時系列グラフと注意事項、右カラム縦3段均等に「EAR」「眼球回転角・頭部回転角」「心拍数（BPM）」の時系列グラフを配置して直近 **120秒分（固定）** の履歴をアクティブ経過時間（`MM:SS`）軸で表示する（再キャリブレーションボタンや講義動画プレイヤーは設けない）。
   - **セッション再開と CSV 自動保存**: `停止` 後に再度測定開始を押下した際、前回セッションの未保存検証ログがある場合は確認ダイアログ（「前回データを自動保存して新規開始しますか？」）を表示し、OK 時にリセット直前で停止・一時停止区間をカットした CSV を自動ダウンロードしたうえで、グラフ履歴および検証ログを初期化して新規測定を開始する。
8. **検証モード（推論ログ一時保持・手動ローカルエクスポート機能）**:
   - サーバー側にはデータを永続保存しない（6.2節のプライバシー要件を維持）一方、未知タスク（難解講義動画やテトリス等）での精度検証を容易にするため、ブラウザのメモリ上にセッション中の全 `prediction` 履歴（時刻、`concentration_score`, `visual_score`, `vital_score`, `bpm`, 各特徴量、`inference_mode`）を一時保持する。
   - 5分タイムアウト等で WebSocket が自動切断された場合も**自動ダウンロードは行わず**ブラウザ上の履歴を保持し、UI上に配置する **「検証ログ出力ボタン」による手動操作時** または上記 **停止後の再測定開始確認ダイアログで OK した場合** に、**CSV ファイル（形式固定）** としてローカルダウンロードを実行する。
   - 出力カラム：`time`, `inference_mode`, `concentration_score`, `is_concentrated`, `threshold`, `visual_score`, `vital_score`, `bpm`, `valid_frame_ratio`, `ear_ratio`, `head_pitch_diff`, `head_yaw_diff`, `head_roll_diff`, `gaze_v_deg_diff`, `gaze_h_deg_diff`, `inference_ms`（`null` 値は空欄として出力。なお表示用の `prediction.bpm` が `45〜150` 範囲外で `null` にマスクされた場合でも、CSV の `bpm` 列には `details.raw_bpm` の正確な算出値を出力する）。

### 3.2 サーバー側要件（Google Cloud Run）

#### 3.2.1 FastAPI の採用理由と責務（役割分担）
- **採用理由**:
  - ブラウザ（Next.js）から 25fps でストリーミング送信される時系列データを受信しつつ、サーバー側で推論が完了したタイミングで集中度確率をリアルタイムにプッシュ返却する**双方向通信（WebSocket）**を実現するため。
  - Cloud Run の単一ポート（`$PORT=8080`）制約下で、推論用 WebSocket（`/ws/infer`）と Cloud Run 死活監視用 HTTP（`/health`）を同一プロセス・同一ポートで同時に扱うため。
- **FastAPI の責務（計算ロジック自体は持たず、通信・ライフサイクル制御に徹する）**:
  1. `lifespan` によるコンテナ起動時の固定済みモデル一括メモリロード（コールドスタート対策）。
  2. `GET /health` ヘルスチェックおよび CORS・Firebase IDトークン検証の入り口制御。
  3. 接続（WebSocket ハンドラ関数スコープ）単位での独立したリングバッファ管理（複数ユーザー同時接続時のデータ混在防止・切断時の即時メモリ解放）。
  4. `Pydantic` による 25fps 受信 JSON の高速バリデーション・欠損ガード。
  5. 非同期通信（I/O）をブロックしないよう、`asyncio.to_thread` を用いた CPU バウンド処理（前処理・モデル推論）の別スレッド実行。

#### 3.2.2 認証・セッション・バッファ管理
- **Firebase IDトークン検証**: WebSocket ハンドシェイク時（または接続直後の認証ステップ）に `firebase-admin` SDK（`firebase_admin.auth.verify_id_token`）を用いてクライアントの Firebase IDトークンを検証する。無効・期限切れ・未指定の場合は接続を拒否（Close Code `4001` / `1008` 等）する。
- WebSocket接続（ハンドラ関数スコープ）ごとに検証済み `uid` と紐づく一意なセッションを発行し、インメモリで以下を独立管理する（切断時に即時解放）：
  - キャリブレーション基準値（`meanLandmarks` から算出する `ear_calib`, `head_*_calib`, `gaze_*_calib`）。
  - 時系列リングバッファ（生フレームデータ：`time`, `landmarks`, `rppg`）。
  - オンライン標準化用の累積統計量（Welford アルゴリズムのカウント・平均・二乗和）。
  - 2段階因果 EMA の状態変数（`p_vis_ema`, `p_vit_ema`, `p_meta_ema`）。
  - 一時停止管理状態（`paused_at`, `total_paused_ms`）。
- **一時停止（`pause`）〜再開（`resume`）時の状態保持・アクティブフレーム抽出**:
  - カメラ OFF による `pause` 中は上記のリングバッファ・Welford 累積統計量・EMA 状態変数を破棄せず保持し、5分以内の `resume` 時にそのまま引き継ぐ（5分タイムアウトまたは明示的切断時のみ即時解放）。
  - `resume` 後のウィンドウ切り出し時は **一時停止区間を除外し、直近のアクティブフレームのみを対象とする**（`total_paused_ms` を差し引いたアクティブ経過時間軸上で `15s` / `45s` 分を取り出す）。
- **バッファ保持長**: 推論ウィンドウ長 **`15s`** に加え、HRV 指標算出用の **45秒因果窓** および rPPG/フィルタの過渡応答安定・BPM移動平均（5s）のためのマージンを含め、**最低 50〜60秒分（25fps換算で 1,250〜1,500フレーム以上）** を確保する。

#### 3.2.3 リアルタイム前処理パイプライン（`preprocess` 準拠）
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

#### 3.2.4 推論パイプライン（`production_p7a` 完全推論専用・パラメータ固定済みモデル配置）
再学習・追加学習は一切行わず、Cloud Run コンテナ起動時（FastAPI `lifespan`）に `learning/models/15s/production_p7a/` 配下のパラメータ固定済みモデル群をメモリへプリロードし、リクエスト毎のファイルI/Oを排除する。

- **配置するパラメータ固定済みモデル構成（`production_p7a` / `15s` 窓）**:
  - **Visual専用 TS2Vec（ONNX化済み）**: `ts2vec_model_visual_15s.onnx`（`ts2vec_model_visual_15s.pt` から事前変換・PyTorch版との出力一致検証済み。視覚 6ch → 32d を `onnxruntime` で軽量・高速推論）。※**Vital 側の TS2Vec 埋め込み生成は行わない（軽量化仕様）**。
  - **Visual専用 教師あり PLS**: `pls_model.joblib`（Visual 32d → `vis_pls_1..3` 3d）。※Vital 側の PLS も使用しない。
  - **Visual Base Model（木モデル）**: `base_visual_rf.joblib`（Random Forest、19次元入力：`vis_pls_1..3` ＋ 視覚統計量 16d）。
  - **Vital Base Model（木モデル）**: `base_vital_xgb.joblib`（XGBoost、厳選 7次元入力：`hrv_mean_pp`, `hrv_sdnn`, `hrv_rmssd`, `bpm_base_mean`, `hrv_mean_pp_abs`, `hrv_sdnn_abs`, `hrv_rmssd_abs`）。
  - **Meta Model（回帰モデル）**: `meta_logreg_4feat.joblib`（4変数交互作用版 LogisticRegression：`[p_vis_ema, p_vit_ema, p_vis_ema * p_vit_ema, p_vis_ema - p_vit_ema]`）。
  - **マニフェスト・設定**: `model_manifest.json`（2値判定最適閾値 `0.5175`、EMA `alpha = 0.5` 等の定義）。
- **推論時の入力データ**:
  - **Visual 6ch 時系列ウィンドウ**: `X_vis`（形状 `[1, 750, 6]`、`T = 15s * 50Hz = 750`）
    - チャネル順: `ear_ratio`, `head_pitch_diff`, `head_yaw_diff`, `head_roll_diff`, `gaze_v_deg_diff`, `gaze_h_deg_diff`
  - **Vital 厳選 7次元特徴量**: `X_vit`（形状 `[1, 7]`、45秒因果窓ベース）
    - `hrv_mean_pp`, `hrv_sdnn`, `hrv_rmssd`, `bpm_base_mean`, `hrv_mean_pp_abs`, `hrv_sdnn_abs`, `hrv_rmssd_abs`
- **オンライン被験者別 Z スコア標準化ルール**:
  - 計測開始後の最初の `15s` ウィンドウ（初期ウォームアップ区間）の統計量を初期ベースライン $(\mu_0, \sigma_0)$ として設定し、以降はセッション経過とともに **Welford アルゴリズム** 等を用いて累積平均 $\mu$・標準偏差 $\sigma$ をオンライン更新する。
  - 標準偏差が極小となる区間でのゼロ除算を防ぐため、分母に `max(std, 1e-6)` のガードを設ける。
- **推論ステップ & 2段階因果 EMA 平滑化（`alpha = 0.5`）**:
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

## 4. 通信プロトコル・データ仕様（WebSocket API）

### 4.1 エンドポイント・認証方式
- プロトコル: `wss://`（本番環境 / Cloud Run）、`ws://`（ローカル開発）
- パス: `/ws/infer`
- 認証パラメータ: クエリパラメータ `?token=<Firebase_ID_Token>`（または接続直後の初回 `auth` メッセージ）にて Firebase Auth 匿名認証の ID トークンを送信し、サーバー側で検証成功後に推論セッションを開始する。
- データ形式: UTF-8 JSON テキストフレーム

### 4.2 クライアント → サーバー メッセージ

1. **キャリブレーション登録 (`calibration`)**
   ```json
   {
     "type": "calibration",
     "timestamp_ms": 1732600000000,
     "duration_sec": 5.0,
     "frame_count": 125,
     "mean_landmarks": {
       "ear": { "lm[362]": {"x": 0.12345, "y": 0.23456, "z": -0.01234}, "...": {} },
       "headPose": { "lm[4]": {}, "lm[10]": {} },
       "gaze": { "lm[473]": {}, "lm[468]": {} }
     }
   }
   ```

2. **フレームデータ送信 (`frames` マイクロバッチ)**
   通信オーバーヘッド削減のため、個別12点RGB（`lm330`等）は送信せずクライアント側で算出済みの領域平均（`leftCheek`, `rightCheek`, `bothCheeks`）のみを送信する。また、25fps のフレームを **5フレーム（0.2秒ごと）** にまとめて `frames` 配列としてマイクロバッチ送信する（サーバー側は受信後に `client_perf_ms` / `time` で昇順ソートしてリングバッファへ格納する）。
   ```json
   {
     "type": "frames",
     "frames": [
       {
         "time": 12.345,
         "client_epoch_ms": 1732600012345,
         "client_perf_ms": 12345.67,
         "rppg": {
           "leftCheek":  {"r": 180, "g": 140, "b": 120},
           "rightCheek": {"r": 182, "g": 141, "b": 121},
           "bothCheeks": {"r": 181, "g": 140, "b": 120}
         },
         "landmarks": { "...": "抜粋20点座標 (未検出時は null)" },
         "landmark_centroid": {"x": 0.5, "y": 0.5, "z": 0.0}
       }
     ]
   }
   ```

3. **一時停止・再開 (`pause` / `resume`)**
   カメラ OFF 時は `pause` を送信して推論をストップし、5分以内にカメラ再 ON された場合は `resume` を送信して推論を再開する。
   ```json
   { "type": "pause", "timestamp_ms": 1732600020000 }
   ```
   ```json
   { "type": "resume", "timestamp_ms": 1732600050000 }
   ```

4. **ハートビート (`ping`)**
   ```json
   { "type": "ping", "timestamp_ms": 1732600015000 }
   ```

### 4.3 サーバー → クライアント メッセージ

1. **接続完了 (`ready`)**
   ```json
   {
     "type": "ready",
     "session_id": "sess_xxxxxxxx",
     "window_sec": 15,
     "warmup_sec": 15,
     "full_fusion_sec": 45,
     "stride_sec": 1
   }
   ```

2. **ウォームアップ中 (`warmup`)**
   ```json
   {
     "type": "warmup",
     "elapsed_sec": 6.4,
     "required_sec": 15.0
   }
   ```

3. **推論結果 (`prediction`)**
   詳細モニタリング画面での時系列グラフ描画およびヘッダー信号品質表示のため、`details` に rPPG SNR（`snr_db`）および前処理済みの視覚系特徴量（`features`：直近ウィンドウの最新値または1秒平均値）を含めて返却する。15秒〜45秒未満は `inference_mode: "visual_only"`（`vital_score: null`）、45秒以降は `inference_mode: "full_fusion"` とする。
   ```json
   {
     "type": "prediction",
     "time": 46.0,
     "inference_mode": "full_fusion",
     "concentration_score": 0.784,
     "is_concentrated": true,
     "threshold": 0.5175,
     "bpm": 72.4,
     "details": {
       "visual_score": 0.81,
       "vital_score": 0.69,
       "valid_frame_ratio": 0.98,
       "snr_db": 8.4,
       "raw_bpm": 72.4,
       "features": {
         "ear_ratio": 0.96,
         "head_pitch_diff": -1.2,
         "head_yaw_diff": 0.8,
         "head_roll_diff": 0.3,
         "gaze_v_deg_diff": -0.5,
         "gaze_h_deg_diff": 1.1
       }
     },
     "inference_ms": 42.5
   }
   ```

4. **警告 / エラー (`warning` / `error`)**
   ```json
   {
     "type": "warning",
     "code": "LOW_FACE_DETECTION_RATE",
     "message": "直近ウィンドウ内の顔検出率が低下しています"
   }
   ```

---

## 5. インフラ・デプロイ要件（ホスティング分離 & Google Cloud Run）

### 5.1 ホスティング分離と Cloud Run 1コンテナ構成
- **フロントエンド / バックエンドの分離**:
  - **フロントエンド（`inference_system/frontend`）**: Next.js / React / TypeScript / Tailwind CSS で構築し、**新規の Vercel プロジェクト**（既存の `data_collect` 用プロジェクト [../.vercel/repo.json](../.vercel/repo.json) とは分離し、Root Directory = `inference_system/frontend` を設定）にホスティングする（長時間の WebSocket 維持や重い Python 推論ライブラリがエッジ/サーバーレス関数の制約に合わないため分離）。なお、本番の Firebase Auth（匿名認証・合言葉認証）は既存の `data_collect` 用 Firebase プロジェクトを共用する。
  - **バックエンド（`inference_system/backend`）**: **「FastAPI ＋ リアルタイム前処理（`preprocess`） ＋ 固定済みモデル推論（`learning`）」を 1 つの Docker コンテナに統合**し、**Google Cloud Run** 上で稼働させる。
- **コンテナ・ランタイム構成**:
  - 既存のルート [`Dockerfile`](../Dockerfile)（Python 3.13 + `uv` マルチステージビルド、非rootユーザー `appuser`、`$PORT=8080` リスニング）をベースに推論サーバー用へ拡張する。
  - Webフレームワーク：**FastAPI + Uvicorn**（WebSocketネイティブサポート、`asyncio` ベース）。
  - モデル推論（TS2Vec / 木モデル / SciPy）はCPUバウンド処理となるため、イベントループをブロックしないよう `asyncio.to_thread` で非同期実行する。

### 5.2 Cloud Run 固有制約と設計方針
| 項目 | 制約・課題 | 対策方針 |
| :--- | :--- | :--- |
| **WebSocket タイムアウト** | Cloud Run のリクエストタイムアウト上限（最大 60分 / 3600秒） | サービス設定でタイムアウトを 3600秒 に設定。切断時は自動再接続・自動再キャリブレーションを行わず、グラフ履歴・検証ログを保持して安全に終了する。 |
| **ステートフル性（バッファ）** | 推論用リングバッファをメモリに持つため、同一セッションは同一インスタンスへ接続し続ける必要がある | WebSocketはTCPコネクションが維持されるため通信中は同一インスタンスに固定される。再接続時の引き継ぎ不要とするか、Session Affinity を検討。 |
| **コールドスタート & コスト設計** | ONNX 化により起動は数秒以内だが、待機コストと応答速度のバランスが必要 | **2段階設定を採用**：①通常運用・評価フェーズは `min-instances=0`（待機コスト0円）とし、同意画面表示時の `GET /health` 事前ウォームアップで起動を完了させる。②本番デモ・被験者実験時のみ一時的に `min-instances=1` に引き上げる。 |
| **リソース割り当て** | ONNX Runtime + 複数モデル + 同時セッションバッファ | メモリ **2GiB 〜 4GiB**、CPU **2 vCPU** 以上を推奨。`--concurrency` は1インスタンスあたり10〜30接続程度に制限し、CPU競合による遅延を防ぐ。 |

### 5.3 コンテナ軽量化・ビルド手順（Artifact Registry 経由）
ローカル SSD 容量の節約、ビルド高速化、および Cloud Run での高速起動のため、以下の方針でコンテナを構築・デプロイする。

- **ビルド・デプロイ方式（Cloud Build ＋ Artifact Registry 経由）**:
  - 事前にローカル環境（`uvicorn` + `npm run dev`）で実機結合確認を行った後、ローカルでの Docker ビルドを省略して **Google Cloud Build（`gcloud builds submit`）で `linux/amd64` イメージをビルドし、Artifact Registry 経由で Cloud Run へデプロイする方式**を採用する（`.gcloudignore` / `.dockerignore` で `learning/models/15s/production_p7a/` の固定モデルのみを含め、生データ・ノートブック等を除外する）。
  - `Dockerfile` の `COPY` 順序はキャッシュ効率を高めるため、変更頻度の低い順に以下の通り構成する：
    1. **依存ライブラリ**（`inference_system/backend/requirements.txt` のインストール層。※前処理モジュール `preprocess/` 用に必須の `pandas` を含む推論専用パッケージのみ）
    2. **固定済みモデルファイル**（Visual TS2Vec `.onnx`, PLS, `base_visual_rf`, `base_vital_xgb`, `meta_logreg_4feat`, `model_manifest.json`）
    3. **推論アプリケーションコード**（FastAPI アプリ・リアルタイム前処理コード）
- **推論専用イメージの軽量化（PyTorch 除外・ONNX 採用）**:
  - 学習・可視化・画像処理用の重いライブラリ（`matplotlib`, `seaborn`, `opencv`, `mediapipe` 等）および生データ・ノートブックは `.dockerignore` と推論専用依存関係定義によりコンテナから除外する（前処理モジュール `preprocess/` がランタイムで参照する `pandas` 等の必須最小限の依存パッケージのみ保持する）。
  - **TS2Vec の ONNX 化採用**: 固定済み Visual TS2Vec モデルは事前に `ts2vec_model_visual_15s.onnx` へ変換・検証済みであり、これを同梱することでコンテナから PyTorch 自体を完全に除外し、`onnxruntime` のみを搭載してイメージサイズ削減・コールドスタート短縮・CPU 推論高速化を実現する。

---

## 6. 非機能要件

### 6.1 性能要件
- **推論周期（ストライド）**: 1.0秒ごとに最新ウィンドウの推論を実行して結果を返却する。
- **推論レイテンシ**: 1回の前処理＋モデル推論にかかるサーバー内処理時間を **500ms以内**（目標 200ms以内）に収める。
- **サンプリング維持**: クライアント側の MediaPipe 抽出・送信処理がブラウザの描画FPSを著しく低下させないこと（25fps維持）。

### 6.2 セキュリティ・プライバシー要件
- **生映像の非送信**: Webカメラの映像ストリーム・顔画像は一切サーバーへ送信・保存しない。
- **通信暗号化**: 本番環境では TLS 暗号化通信（`wss://`）を必須とする。
- **オリジン検証 / Firebase 匿名認証**: WebSocket ハンドシェイク時に `Origin` ヘッダ検証（許可されたフロントエンドドメインのみ）および `data_collect` と同様の **Firebase Auth 匿名認証による ID トークン検証（`firebase-admin`）** を必須とし、未認証クライアントからの不正接続・推論リソース悪用を防止する。
- **匿名性の確保**: `uid` のみでセッション識別を行い、個人情報との紐付けは行わない。
- **データ非永続化**: 推論サーバー上のリングバッファはセッション終了（切断）と同時にメモリから即時破棄し、個人を特定できる生体ログをディスクへ保存しない。

### 6.3 可用性・保守性
- **ヘルスチェック**: Cloud Run 向けに HTTP `GET /health` エンドポイントを実装し、モデルロード完了状態を返却する。
- **再現性**: 前処理および特徴量算出ロジックは既存の `preprocess/` および `learning/features/` と完全に一致させ、学習時と推論時の特徴量ズレ（Training-Serving Skew）を防止する。

---

## 7. 想定ディレクトリ構成（`inference_system/`）

```text
inference_system/
├── requirement.md            # 本要件定義書
├── design.md                 # 画面・UI設計書
├── task.md                   # 決定事項・実装タスク管理
├── README.md                 # セットアップ・起動・デプロイ手順（実装時に作成）
├── backend/                  # Google Cloud Run 推論サーバー (FastAPI + WebSocket)
│   ├── app/
│   │   ├── main.py           # FastAPI エントリーポイント (/ws/infer, /health)
│   │   ├── session.py        # セッション管理・リングバッファ
│   │   ├── preprocessor.py   # リアルタイム前処理 (preprocess/ 準拠)
│   │   ├── predictor.py      # 固定済みモデルロード & 推論実行 (learning/ 準拠)
│   │   └── schemas.py        # Pydantic WebSocket メッセージ型定義
│   ├── tests/
│   │   ├── test_preprocessor_equivalence.py  # 既存バッチ前処理との等価性テスト
│   │   ├── test_predictor_and_session.py     # 推論エンジン・セッション制御テスト
│   │   └── test_ws_server.py                 # FastAPI /health & /ws/infer 結合テスト
│   ├── config.yaml           # 推論設定 (使用ウィンドウ長、モデルパス、閾値等)
│   ├── requirements.txt      # 推論専用軽量依存関係 (PyTorch 除外)
│   └── Dockerfile            # Cloud Run デプロイ用コンテナ定義
└── frontend/                 # クライアント (Vercel: Next.js / React / TS / Tailwind CSS)
    ├── content/              # 利用規約・プライバシーポリシー (data_collect_eval 準拠: terms.md, privacy.md)
    ├── app/
    │   ├── api/content/      # クレデンシャル検証 & Markdown取得 API Route
    │   ├── page.tsx          # 初期ログイン画面 (QRコード読み取り / パスワード入力)
    │   ├── InferenceApp.tsx  # 利用規約・プライバシーポリシー縦並び同意画面 & サイレント GET /health ウォームアップ制御
    │   ├── types.ts          # 送受信メッセージ & ログ型定義
    │   ├── hooks/            # useWebcam, useFaceLandmarker, useFirebaseAuth, useInferenceSession
    │   ├── lib/              # landmarks.ts, rppg.ts, firebase.ts, csvExport.ts, backendUrls.ts
    │   └── components/       # QrScanner, HeaderBar, CameraPreview, MonitoringDashboard, charts/*
    ├── .env.example          # フロントエンド環境変数テンプレート
    └── package.json
```
