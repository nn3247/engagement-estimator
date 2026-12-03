# リアルタイム集中度推論システム 画面・UI設計書 (`inference_system/design.md`)

## 1. 概要・設計方針

本ドキュメントは、`inference_system/frontend`（Next.js / React / TypeScript / Tailwind CSS）における画面構成、レイアウト、および画面遷移仕様を定義する。

### 設計コンセプト
- **リアルタイム・モニタリングダッシュボード（2カラム構成）**: カメラ映像と全指標（EAR・眼球回転角・頭部回転角、心拍数、集中度スコア）を1画面で同時に監視・可視化する。
- **状態を一元管理した安定した計測**: カメラストリーム・WebSocket 接続・時系列グラフ用の履歴バッファは親コンポーネント（またはカスタムフック）で一元管理し、キャリブレーションからウォームアップ、リアルタイム推論までシームレスに遷移する。

---

## 2. 画面遷移・状態遷移設計

### 2.1 アプリケーション状態遷移フロー

```mermaid
stateDiagram-v2
    [*] --> QrLogin : アプリ起動 (QRコード / パスワード認証)
    QrLogin --> TermsConsent : クレデンシャル検証成功 (カメラ解放)
    TermsConsent --> Authenticating : 利用規約 & ポリシー同意完了 (裏で GET /health 事前ウォームアップ)
    Authenticating --> Ready : Firebase匿名認証成功 & 推論用カメラ初期化完了
    Ready --> Calibrating : 計測開始ボタン押下 (WS接続)
    Calibrating --> Warmup : 5秒正面注視完了 (meanLandmarks送信)
    Warmup --> Inferring : バッファ充足 (15s経過で暫定推論 / 45sでフル推論)
    Inferring --> CameraOff : カメラOFFボタン押下 (WS維持・pause送信・推論ストップ)
    Ready --> CameraOff : カメラOFFボタン押下
    CameraOff --> Inferring : 5分以内にカメラON (resume送信・バッファ/EMA保持のまま再開)
    CameraOff --> Ready : 5分経過タイムアウト (WS自動切断)
    Inferring --> Ready : 計測終了ボタン押下 (WS切断)
    Calibrating --> Error : 顔未検出タイムアウト / 通信エラー
    Inferring --> Reconnecting : WS一時切断 (自動再接続)
    Reconnecting --> Inferring : 再接続成功
```

### 2.2 画面構成・遷移ルール
- **構成画面**: 「QRコード / パスワード認証画面」→「利用規約・ポリシー同意画面」→「モニタリングダッシュボード画面（左右2カラム構成）」の単一メイン画面構成とする。
- **ルーティング方式**: セッション中のカメラストリーム（`MediaStream`）および WebSocket インスタンスを破棄しないため、同一ルート配下の状態管理で各フェーズ（待機 / キャリブレーション / ウォームアップ / 推論中）を切り替える。

---

## 3. 画面レイアウト・コンポーネント設計

### 3.1 モニタリングダッシュボード画面（左右2カラム構成）

モックに準拠した、左側にカメラ映像、右側に 3 種類の時系列グラフを並列表示するダッシュボード画面。

#### レイアウト構成（デスクトップ基準：`lg` 以上で2カラム）
```text
+-----------------------------------------------------------------------+
| [ヘッダー] タイトル / ステータス / [カメラON/OFF] [開始/停止] [ログ出力] |
+-----------------------------------+-----------------------------------+
|                                   |  [グラフ1]                        |
|                                   |  EAR, 眼球回転角, 頭部回転角      |
|          カメラ画面               |  の時系列グラフ                   |
|    (映像プレビュー + 警告表示)    +-----------------------------------+
|                                   |  [グラフ2]                        |
|                                   |  心拍数 (BPM) の時系列グラフ      |
|                                   +-----------------------------------+
|                                   |  [グラフ3]                        |
|                                   |  集中度スコアの時系列グラフ       |
+-----------------------------------+-----------------------------------+
```

- **ヘッダーバー (`HeaderBar`)**:
  - アプリタイトル、接続・推論ステータスバッジ（待機中 / キャリブレーション中 / ウォームアップ中 / 暫定推論中 / 推論中 / カメラオフ）。
  - **カメラ ON/OFF 切り替えボタン**: カメラをオフにすると映像取得と推論をストップ（WS維持で `pause` 送信）し、5分以内に再度オンにすることでバッファ・EMA を保持したまま推論を再開（`resume`）する。
  - **計測開始 / 停止ボタン**、**検証ログ出力ボタン（手動操作時のみ CSV ダウンロード、自動ダウンロードなし）**。
- **左カラム（約 55〜60% / Tailwind `lg:col-span-7`）**:
  - **カメラ画面 (`CameraPreview`)**:
    - Webカメラ映像（16:9 比率維持、左右反転ミラー表示）。
    - カメラオフ時はプレビュー領域に「カメラオフ中（推論停止中）」のプレースホルダーを表示。
    - MediaPipe 顔検出状態の枠表示・顔未検出時の半透明警告オーバーレイ（「顔が検出されていません」）。
    - キャリブレーション中（5秒カウントダウン）およびウォームアップ中（進捗バー）のオーバーレイ表示。
- **右カラム（約 40〜45% / Tailwind `lg:col-span-5`、縦3段均等配置）**:
  1. **EAR, 眼球回転角, 頭部回転角の時系列グラフ (`VisualFeaturesChart`)**:
     - 表示系列：`ear_ratio`（瞬目比率）、眼球回転角（`gaze_h_deg_diff`, `gaze_v_deg_diff`）、頭部回転角（`head_pitch_diff`, `head_yaw_diff`, `head_roll_diff`）。
     - 単位・スケールが異なるため、**左右2軸**（左軸：角度 `deg`［眼球回転角・頭部回転角］、右軸：比率［`ear_ratio`］）で描画して視認性を確保する。
  2. **心拍数の時系列グラフ (`HeartRateChart`)**:
     - 表示系列：平滑化心拍数 `bpm`（BPM）。
     - 想定レンジ（45〜150 BPM）をY軸とし、最新の現在値をカード右上に数値表示する。
  3. **集中度スコアの時系列グラフ (`ConcentrationChart`)**:
     - 表示系列：`concentration_score`（`0.0〜1.0`）。
     - 2値判定閾値（`0.5175`）の破線（リファレンスライン）と、現在の集中状態バッジ（集中 / 非集中）を表示する。

---

## 4. 時系列グラフ・データ保持仕様

### 4.1 クライアント側グラフ履歴バッファ
- **保持期間**: 直近 **60秒〜120秒**（1秒ストライド推論のため、最大 60〜120 点のスライディングデータ）。
- **更新タイミング**: サーバーから WebSocket で `prediction` メッセージを受信するたび（1秒周期）に履歴配列の末尾へ追加し、古いデータをシフトする。

### 4.2 描画パフォーマンス方針
- 1秒ごとの更新かつ最大120点程度の軽量データのため、React ベースのレスポンシブなチャートライブラリ（**Recharts** 等）または軽量 Canvas チャートを採用する。
- アニメーションによる描画遅延を防ぐため、リアルタイム更新時は `isAnimationActive={false}` 相当の設定とし、25fps の MediaPipe 抽出ループに悪影響を与えないようにする。

---

## 5. バックエンド API（`requirement.md`）との連携仕様

詳細モニタリング画面の「EAR, 眼球回転角, 頭部回転角の時系列グラフ」を描画するため、サーバーから返却される `prediction` メッセージの `details` に以下の前処理済み特徴量（直近ウィンドウの最新値または1秒平均値）を含める設計とする。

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

---

## 6. フロントエンド コンポーネント構成案 (`inference_system/frontend/app/`)

```text
inference_system/frontend/app/
├── page.tsx                        # エントリーポイント (認証・メイン画面)
├── InferenceApp.tsx                # 全体状態管理 (同意画面・計測制御・グラフ履歴バッファ保持)
├── types.ts                        # CapturedFrame, PredictionMessage, ChartPoint 型定義
├── hooks/
│   ├── useWebcam.ts                # カメラ映像取得 (data_collect 踏襲)
│   ├── useFaceLandmarker.ts        # MediaPipe 初期化 (data_collect 踏襲)
│   ├── useFirebaseAuth.ts          # Firebase 匿名認証 & IDトークン管理
│   └── useInferenceSession.ts      # キャリブレーション + WebSocket送受信 + 履歴更新
├── lib/
│   ├── landmarks.ts                # 20点ランドマーク・重心抽出 (data_collect 踏襲)
│   ├── rppg.ts                     # 頬12点ROI RGB抽出 (data_collect 踏襲)
│   └── firebase.ts                 # Firebase 初期化
└── components/
    ├── HeaderBar.tsx               # 接続状態・カメラON/OFF・開始/停止・検証ログ出力ボタン
    ├── CameraPreview.tsx           # カメラ映像 + カメラOFFプレースホルダー + キャリブレーション/未検出オーバーレイ
    ├── MonitoringDashboard.tsx     # モニタリングダッシュボード (2カラム構成)
    └── charts/
        ├── VisualFeaturesChart.tsx # EAR, 眼球回転角, 頭部回転角の時系列グラフ
        ├── HeartRateChart.tsx      # 心拍数 (BPM) の時系列グラフ
        └── ConcentrationChart.tsx  # 集中度スコアの時系列グラフ
```
