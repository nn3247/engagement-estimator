# WebSocket 通信プロトコル・データ仕様

本ドキュメントは、`inference_system/frontend` と `inference_system/backend` 間の WebSocket API 仕様を定義する**唯一の正（Single Source of Truth）**である。

> [!IMPORTANT]
> **プロトコル上の不変ルール**:
> - Webカメラ生映像は送信せず、座標・領域平均RGB値のみを送信する。
> - 本番環境では TLS 暗号化通信（`wss://`）を必須とする。
> - 1フレームずつの送信ではなく、25fps のフレームを **5フレーム（0.2秒ごと）** にまとめたマイクロバッチで送信する。

---

## 1. エンドポイント・認証方式

- **プロトコル**: `wss://`（本番環境 / Cloud Run）、`ws://`（ローカル開発）
- **パス**: `/ws/infer`
- **認証パラメータ**: クエリパラメータ `?token=<Firebase_ID_Token>`（または接続直後の初回 `auth` メッセージ）にて Firebase Auth 匿名認証の ID トークンを送信し、サーバー側で検証成功後に推論セッションを開始する。
- **データ形式**: UTF-8 JSON テキストフレーム

---

## 2. クライアント → サーバー メッセージ

### 2.1 キャリブレーション登録 (`calibration`)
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

### 2.2 フレームデータ送信 (`frames` マイクロバッチ)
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

### 2.3 一時停止・再開 (`pause` / `resume`)
カメラ OFF 時は `pause` を送信して推論をストップし、5分以内にカメラ再 ON された場合は `resume` を送信して推論を再開する。
```json
{ "type": "pause", "timestamp_ms": 1732600020000 }
```
```json
{ "type": "resume", "timestamp_ms": 1732600050000 }
```

### 2.4 ハートビート (`ping`)
```json
{ "type": "ping", "timestamp_ms": 1732600015000 }
```

### 2.5 セッション終了通知 (`finish_session`)
アシスト画面にて講義動画の再生が最後まで終了した際、Decision Maker による終了後一言メッセージ判定を要求するために送信する。
```json
{
  "type": "finish_session",
  "timestamp_ms": 1732600900000,
  "active_duration_sec": 600.0
}
```

---

## 3. サーバー → クライアント メッセージ

### 3.1 接続完了 (`ready`)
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

### 3.2 ウォームアップ中 (`warmup`)
```json
{
  "type": "warmup",
  "elapsed_sec": 6.4,
  "required_sec": 15.0
}
```

### 3.3 推論結果 (`prediction`)
モニタリングダッシュボードの「EAR グラフ」「眼球回転角・頭部回転角グラフ」およびヘッダー信号品質表示（今後追加するアシスト画面での活用を含む）のため、`details` に rPPG SNR（`snr_db`）および前処理済みの視覚系特徴量（`features`：直近ウィンドウの最新値または1秒平均値）を含めて返却する。15秒〜45秒未満は `inference_mode: "visual_only"`（`vital_score: null`）、45秒以降は `inference_mode: "full_fusion"` とする。

※ `bpm` が非生理的異常値（`< 45` または `> 150`）の場合、表示用の `prediction.bpm` は `null` にマスクされる一方、`details.raw_bpm` には正確な算出値が返却される。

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

### 3.4 警告 / エラー (`warning` / `error`)
```json
{
  "type": "warning",
  "code": "LOW_FACE_DETECTION_RATE",
  "message": "直近ウィンドウ内の顔検出率が低下しています"
}
```

### 3.5 リフレッシュ期間提案 (`refresh_suggestion`)
Cloud Run 内の Decision Maker が一定間隔（30秒ごと、開始90秒以降）に集中度推移・視覚特徴量を二段構えルールベース評価し、`dm_score >= 0.60` でリフレッシュを推奨すべきと判断した場合に送信する。
```json
{
  "type": "refresh_suggestion",
  "reason_code": "LOW_CONCENTRATION_SUSTAINED",
  "reason_summary": "Concentration dropped for 24s with low EAR indicating eye fatigue.",
  "dm_score": 0.72,
  "message": "集中度が少し低下しています。3分間リフレッシュしませんか？",
  "recommended_break_sec": 180,
  "cooldown_sec": 300
}
```

### 3.6 セッション終了サマリー (`session_summary`)
`finish_session` 受信時に Decision Maker がセッション全体の傾向を評価し、あらかじめ用意した5カテゴリの候補から選択した一言メッセージを返却する。
※ 終了後グラフ用の集中度(%)推移データおよび復習タイムスタンプはフロントエンド側がメモリ（CSV出力用履歴）に保持しているため、本メッセージでは再送しない。
```json
{
  "type": "session_summary",
  "message_id": "high_focus_sustained",
  "message": "最後までバッチリ集中できていましたね！この調子なら内容もしっかり身についているはずです。お疲れさまでした！",
  "summary_stats": {
    "mean_concentration_pct": 74.2,
    "concentrated_ratio_pct": 68.5,
    "second_half_delta": 0.02,
    "refresh_count": 1
  }
}
```
