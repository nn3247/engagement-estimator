# Tetris Data Collector (生体信号・ランドマーク計測テトリス)

Unity WebGL テトリスプレイ中の顔ランドマーク（Landmarks）および rPPG（脈波計測用RGB値）を収集し、計測終了時にローカルへ JSON ファイルとして自動保存する Next.js アプリケーションです。

---

## 🌟 特徴・仕様

1. **認証・規約画面スキップ**: ログインや多段階の同意手続きを省き、起動後すぐにワンクリックで計測可能。
2. **5秒間キャリブレーション**: 
   - 計測開始直後に 5 秒間の静止キャリブレーションを実施。
   - `data_collect` と同一ロジックで基準となる平均ランドマーク座標（`meanLandmarks`）を算出。
3. **Unity WebGL テトリス統合**:
   - キャリブレーション完了後、自動的に Unity テトリスが起動・プレイ可能。
   - プレイ中もリアルタイムで顔認識およびデータ収集を継続。
   - 顔が外れた際の自動警告オーバーレイを搭載。
4. **データ完全互換（`data_collect_eval` 準拠）**:
   - **ランドマーク（20特徴点）**: EAR（16点）、頭部姿勢（2点）、視線（2点）
   - **重心座標**: 468点顔メッシュの重心 `{ x, y, z }`
   - **rPPG（左右各6点計12点ROI）**: `lm330`, `lm347`, `lm348`, `lm280`, `lm266`, `lm425`, `lm101`, `lm118`, `lm119`, `lm50`, `lm36`, `lm205` および左右・全体平均RGB
   - **ラベル**: テトリスプレイ中は `label: 3` 固定
5. **ローカル自動ダウンロード**:
   - Unity のゲームオーバー検知（`"GAME OVER"` / `"TIME UP!"`）、終了検知、または「計測終了」ボタン押下時に、`data_collect_eval` と同一の 112 列 CSV 形式でローカルに自動ダウンロード保存（必要に応じて完了画面から詳細 JSON の保存も可能）。

---

## 🚀 起動方法

```bash
cd tetris
npm run dev
```

ブラウザで `http://localhost:3000` を開きます。

---

## 📁 ディレクトリ構造

```
tetris/
├── package.json
├── tsconfig.json
├── next.config.ts
├── postcss.config.mjs
├── scripts/
│   └── prepare-unity.mjs       # unity/ から public/unity/ へのコピー & manifest.json 自動生成
├── public/
│   └── unity/                  # Unity WebGL 静的配信ディレクトリ (Vercel CDN 対応)
│       ├── index.html
│       ├── manifest.json       # predev / prebuild で自動生成
│       └── (ビルドファイル群)  # predev / prebuild で unity/ から自動コピー
├── app/
│   ├── layout.tsx
│   ├── page.tsx
│   ├── globals.css
│   ├── types.ts                # データ型定義 (data_collect_eval 互換)
│   ├── lib/
│   │   ├── landmarks.ts        # ランドマーク抽出 & 平均値計算
│   │   ├── rppg.ts             # 12点ROI rPPG RGB抽出
│   │   └── download.ts         # CSV / 補助JSON 自動ダウンロード
│   ├── hooks/
│   │   ├── useWebcam.ts        # カメラ制御
│   │   ├── useFaceLandmarker.ts# MediaPipe FaceLandmarker初期化
│   │   └── useTetrisMeasurement.ts # キャリブレーション & 計測ループ
│   └── components/
│       ├── TetrisApp.tsx       # Tailwind メインUI
│       └── UnityPlayer.tsx     # Unity WebGL キャンバス制御
└── unity/                      # Unity WebGL ビルド配置ディレクトリ (*.loader.js, *.data[.gz|.br], *.framework.js[.gz|.br], *.wasm[.gz|.br])
```

---

## 📊 出力 JSON データ構造

```json
{
  "clientCreatedAtMs": 1726321234567,
  "timestamp": "2026-09-14T13:45:00.000Z",
  "task": "tetris",
  "durationSec": 180.05,
  "frameCount": 5400,
  "calibration": {
    "durationSec": 5,
    "frameCount": 150,
    "meanLandmarks": {
      "ear": { ... },
      "headPose": { ... },
      "gaze": { ... }
    }
  },
  "tetrisResult": {
    "score": 1400,
    "linesCleared": 12,
    "playTime": 184.52,
    "reason": "GAME OVER"
  },
  "tetrisResults": [
    {
      "score": 1400,
      "linesCleared": 12,
      "playTime": 184.52,
      "reason": "GAME OVER"
    }
  ],
  "data": [
    {
      "time": 0.033,
      "clientEpochMs": 1726321234600,
      "clientPerfMs": 12345.67,
      "label": 3,
      "rppg": {
        "lm330": { "r": 120, "g": 95, "b": 80 },
        ...
        "leftCheek": { "r": 122, "g": 96, "b": 81 },
        "rightCheek": { "r": 121, "g": 94, "b": 79 },
        "bothCheeks": { "r": 121, "g": 95, "b": 80 }
      },
      "landmarks": {
        "ear": { ... },
        "headPose": { ... },
        "gaze": { ... }
      },
      "landmarkCentroid": { "x": 0.498, "y": 0.452, "z": -0.032 }
    }
  ]
}
```
