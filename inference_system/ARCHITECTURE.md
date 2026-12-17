# リアルタイム集中度推論システム アーキテクチャ概要 (`inference_system`)

本ドキュメントは `inference_system` 全体の入口（インデックス）であり、プロジェクトの目的・技術スタック・全体構成を定義する。
詳細仕様は役割ごとに [`docs/`](./docs/) 配下へ分割している。**タスクに関係するドキュメントのみを参照すること。**

---

## ドキュメント索引（ルーティング表）

| 作業対象・知りたいこと | 参照ファイル | 主な内容 |
| :--- | :--- | :--- |
| **WebSocket 通信・JSON型定義** | [`docs/websocket-api.md`](./docs/websocket-api.md) | `/ws/infer` エンドポイント、認証、C→S / S→C 全メッセージスキーマ（FE/BE 唯一の契約） |
| **フロントエンド共通基盤** | [`docs/frontend-core.md`](./docs/frontend-core.md) | 画面状態遷移、QR/パスワード認証、利用規約同意・事前ウォームアップ、カメラ制御、MediaPipe抽出、WS通信、検証ログCSV出力 |
| **「ダッシュボード」画面（開発者モード）** | [`docs/frontend-dashboard.md`](./docs/frontend-dashboard.md) | 開発者モードとして切り替えるPC向け2カラム固定モニタリング画面、`HeaderBar`、`CameraPreview`、5種SVGチャート仕様、Figmaデザイン参照 |
| **「アシスト」画面（デフォルト）** | [`docs/frontend-assist.md`](./docs/frontend-assist.md) | 講義動画視聴、チャット型文字起こし/4択クイズ、Claude API要約、Decision Makerリフレッシュ提案、終了後集中度(%)グラフ＆一言メッセージ |
| **バックエンド・推論エンジン** | [`docs/backend-inference.md`](./docs/backend-inference.md) | Cloud Run 内3層独立・非干渉設計（`api/`・`inference/`・`decision/`）、FastAPI責務、セッション/リングバッファ、前処理、`production_p7a` 推論、Decision Maker |
| **インフラ・デプロイ・非機能要件** | [`docs/infra-deploy.md`](./docs/infra-deploy.md) | Vercel / Cloud Run 分離、Cloud Run制約・スケーリング、Docker軽量化（ONNX）・Cloud Build手順、性能/セキュリティ要件 |
| **タスク・未決定事項管理** | [`task.md`](./task.md) | 設計決定事項（Open Questions）および Phase 別実装タスク |

---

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
  1. クライアント（Webブラウザ）：カメラ取得、MediaPipe特徴抽出、キャリブレーション、WebSocket通信、推論結果表示（デフォルトの「アシスト」画面および開発者モードとしての「ダッシュボード」画面）。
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
| **外部 LLM API** | **Claude API**（Anthropic / Next.js API Route 経由） | アシスト画面でユーザーが「要約」ボタン押下時に現在位置までの講義文字起こしを要約 |
| **インフラ（BE）** | **Google Cloud Run**（+ Artifact Registry / Docker） | 前処理・固定済みモデル推論・Decision Maker・FastAPI を統合した 1 コンテナの実行環境 |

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
        UI["UI (デフォルト: アシスト / 開発者モード: ダッシュボード)"] <--- BUF_C
        UI -->|"POST /api/summarize"| LLM["Claude API (動画文字起こし要約)"]
    end

    subgraph CloudRun ["バックエンド 1コンテナ・3層独立構成 (Google Cloud Run)"]
        WS_EP["1. API通信・調整層 (api/: FastAPI + Coordinator)"] -->|"IDトークン検証 / asyncio.to_thread + セッション排他"| SESS["2. 前処理・推論層 (inference/: バッファ / 50Hz PCHIP / 15s・45s窓)"]
        SESS -->|"Visual 6ch [1,750,6] & Vital 7d"| INF["固定済みモデル推論 (production_p7a)"]
        INF -->|"読み取り専用 DTO (PredictionResult)"| WS_EP
        WS_EP -->|"PredictionResult + SessionContext (例外隔離)"| DM["3. Decision Maker層 (decision/: 純粋入出力で判定)"]
        DM -->|"DecisionResult (提案 / 終了メッセージ)"| WS_EP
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

## 3. ディレクトリ構成概要（`inference_system/`）

各コンポーネントの詳細ファイル構成は [`docs/backend-inference.md`](./docs/backend-inference.md)・[`docs/frontend-core.md`](./docs/frontend-core.md)・[`docs/frontend-dashboard.md`](./docs/frontend-dashboard.md) を参照。

```text
inference_system/
├── ARCHITECTURE.md               # 本ドキュメント（全体構成・インデックス）
├── task.md                       # 決定事項・実装タスク管理
├── README.md                     # セットアップ・起動・デプロイ手順（実装時に作成）
├── docs/                         # 機能・設計・API・インフラ詳細仕様
│   ├── websocket-api.md          # WebSocket 通信プロトコル・データ仕様
│   ├── backend-inference.md      # バックエンド・前処理・推論パイプライン仕様
│   ├── frontend-core.md          # フロントエンド共通基盤（認証/同意/カメラ/MediaPipe/WS/CSV）
│   ├── frontend-dashboard.md     # 「ダッシュボード」画面 UI・設計仕様（開発者モード）
│   ├── frontend-assist.md        # 「アシスト」画面 UI・機能仕様（デフォルト画面）
│   └── infra-deploy.md           # インフラ・デプロイ・非機能要件
├── backend/                      # Google Cloud Run 推論サーバー (FastAPI + WebSocket)
└── frontend/                     # クライアント (Vercel: Next.js / React / TS / Tailwind CSS)
```
