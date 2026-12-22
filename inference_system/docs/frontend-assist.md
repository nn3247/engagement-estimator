# フロントエンド「アシスト」画面 UI・機能仕様

本ドキュメントは、`inference_system/frontend` におけるメイン画面である **「アシスト」画面** の UI 構成および各種学習支援機能の要件・仕様を定義する。

- 認証・同意・カメラ制御・MediaPipe抽出・WebSocketセッション・CSV出力などの共通基盤は [`frontend-core.md`](./frontend-core.md) を参照。
- 開発者モードとして切り替えるモニタリングUI（「ダッシュボード」画面）は [`frontend-dashboard.md`](./frontend-dashboard.md) を参照。
- WebSocket 送受信スキーマは [`websocket-api.md`](./websocket-api.md) を参照。

> [!IMPORTANT]
> **アシスト画面における不変ルール**:
> - **デフォルト表示**: 利用規約同意後は「アシスト」画面をデフォルト表示とし、画面上部のタブ等から「ダッシュボード（開発者モード）」へセッションを維持したまま切り替えられる。
> - **開始フローの統一**: カメラ起動後は即計測せず**待機状態（`CameraReady`）**となり、ユーザーが動画プレイヤーの**再生ボタン**を押したタイミングで「5秒キャリブレーション → 動画再生 & リアルタイム推論」を開始する。
> - **外部 LLM API の呼び出し境界**: Claude API キー保護と Cloud Run コンテナの軽量生体推論専用維持のため、要約処理は必ず **Next.js API Route（`POST /api/summarize`）** 経由で実行する。
> - **終了時グラフのデータソース**: 動画再生終了後の集中度（縦軸 `%`）グラフは、フロントエンド側で CSV 出力用に保持しているメモリ上の履歴データから直接描画する（終了後に Cloud Run から時系列推移データを再送させない）。

---

## 1. 画面レイアウト・基本構成

### 1.1 デスクトップ 2ペイン＋ミニカメラ小窓構成（PC 1画面収容）
講義動画への集中を妨げないよう、左側に動画視聴領域、右側にチャット型学習支援領域を配置し、カメラ映像は顔位置確認用の小窓（ミニプレビュー）として控えめに表示する。

```text
+-----------------------------------------------------------------------+
| [ヘッダー] タイトル / [アシスト | 開発者モード] タブ / 状態 / 経過時間 |
+--------------------------------------------+--------------------------+
|                                            | [チャット型パネル]       |
|                                            |  - 4択クイズカード       |
|          講義動画プレイヤー                |    & 即時解説            |
|         (再生操作・進捗シーク)             |  - Claude 要約結果       |
|                              | カメラ   |  |                          |
|                              | 小窓HUD  |  |                          |
|                              +----------+  |                          |
+--------------------------------------------+--------------------------+
| [カメラ起動 / 停止・再開]  [現在までの内容を要約 (Claude)] [クイズ]   |
+-----------------------------------------------------------------------+
```

- **カメラ小窓（ミニプレビュー）**: 顔が枠内に収まっているかを確認できる最小限のサイズ（＋顔未検出時の警告表示・HUD）で表示する。
- **モード切替タブ**: ヘッダー上部に「アシスト」「ダッシュボード（開発者モード）」タブを配置し、同じ WebSocket セッション・計測状態を維持したまま表示を切り替えられる（開発者モードへ切り替えても計測・セッションは継続する）。

### 1.2 計測・視聴開始フロー
1. **待機状態（`CameraReady`）**: 「カメラ起動」ボタン押下により Webカメラを起動し、小窓で顔位置を確認できる待機状態になる（この時点ではキャリブレーション・推論・動画再生は開始しない）。
2. **再生トリガー → キャリブレーション**: ユーザーが講義動画プレイヤーの再生ボタンを押下すると、5秒間の正面注視キャリブレーションを実施する（カメラ未起動時は起動を促す、または起動後に待機状態を経由する）。
3. **本視聴・リアルタイム推論開始**: キャリブレーション完了後、自動的に講義動画の再生およびリアルタイム集中度推論（WebSocket `/ws/infer`）を開始する。

---

## 2. 講義動画・セクション・JSON データ仕様

- **講義動画コンテンツ・配信方式**:
  - コンテンツは [`data_collect_eval/public/cnn.mp4`](../../data_collect_eval/public/cnn.mp4) を流用した **`cnn.mp4` 1本固定** とする（複数動画の切り替え UI・一覧管理は設けない）。
  - 配信方式は **静的配信** とし、`inference_system/frontend/public/cnn.mp4` に配置して Vercel から `/cnn.mp4` として配信する。
- **JSON ファイル構成・配置・読み込み方式**:
  - 用途別に **2つの JSON ファイルへ分離** し、`sectionId` で紐付けて管理する。
    1. **時刻区切り・文字起こし用 JSON**: `inference_system/frontend/app/data/cnn_transcript.json`
    2. **4択クイズ/解説用 JSON**: `inference_system/frontend/app/data/cnn_quizzes.json`
  - いずれも `inference_system/frontend/app/data/` に静的配置し、TypeScript から**直接 `import`** する（ビルド時の型チェックが効き、クライアント UI とサーバー側 `POST /api/summarize` の双方から追加 `fetch` なしで直接参照可能）。
- **TypeScript 型定義仕様（`inference_system/frontend/app/types.ts` へ追加）**:
  - 時刻区切り・文字起こし用 JSON は **セクション階層型**（動画メタ情報 + `sections[]` 配下に `transcripts[]`）、4択クイズ/解説用 JSON は **問題フラット配列型**（`quizzes[]`、4要素固定タプル `[string, string, string, string]`・`correctIndex: 0 | 1 | 2 | 3`・任意の `triggerSec?`）とする。

```ts
// ------------------------------------------------------------
// アシスト画面用 講義動画・文字起こし・4択クイズ JSON 型定義
// （inference_system/frontend/app/types.ts へ追加）
// ------------------------------------------------------------

/** 文字起こし1セグメント（発話・字幕単位） */
export interface TranscriptSegment {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string;
}

/** 講義セクション（時刻区切り単位） */
export interface LectureSection {
  sectionId: string;
  title: string;
  startSec: number;
  endSec: number;
  transcripts: TranscriptSegment[];
}

/** 時刻区切り・文字起こし用 JSON ルート型（app/data/cnn_transcript.json） */
export interface LectureTranscriptData {
  videoId: string;
  title: string;
  /** 静的配信パス（固定: "/cnn.mp4"） */
  videoSrc: string;
  durationSec: number;
  sections: LectureSection[];
}

/** 4択選択肢タプル */
export type QuizChoices = [string, string, string, string];

/** 正解選択肢インデックス（0〜3） */
export type QuizChoiceIndex = 0 | 1 | 2 | 3;

/** 4択クイズ1問（4択クイズ/解説用 JSON の要素） */
export interface LectureQuizItem {
  id: string;
  /** 対応する LectureSection.sectionId */
  sectionId: string;
  question: string;
  choices: QuizChoices;
  correctIndex: QuizChoiceIndex;
  explanation: string;
  /** 任意指定の出題時刻（秒）。未指定時は対応 sectionId の endSec で出題 */
  triggerSec?: number;
}

/** 4択クイズ/解説用 JSON ルート型（app/data/cnn_quizzes.json） */
export interface LectureQuizData {
  videoId: string;
  quizzes: LectureQuizItem[];
}
```

---

## 3. 各アシスト機能の詳細要件

### 3.1 チャット型 4択クイズ・解説（文字起こしは画面非表示・要約入力専用）
- **文字起こしの扱い**: `cnn_transcript.json` の文字起こし本文はチャットパネルへ画面表示せず、ユーザーが Claude 要約を要求した際にサーバー側（`POST /api/summarize`）で `0:00 〜 currentTime` 分を抽出・送信する内部ソースとして使用する。
- **4択クイズの出題**:
  - 各セクションの終了時刻（`endSec`）に到達したタイミング、またはユーザーがチャットパネル上のクイズ出題ボタンを押下したタイミングで、そのセクションの4択クイズカードをチャット欄へ出現させる。
  - **動画再生への非干渉**: クイズ出現時に動画の強制自動停止は行わない（視聴者は任意のタイミングで一時停止または視聴継続したまま回答できる）。
- **回答・解説表示**: 4択のうち1つを選択すると、即時に正誤判定結果と JSON に定義された解説メッセージがチャット欄へ返信表示される。

### 3.2 動画内容のリアルタイム要約（外部 LLM API：Claude API）
- **実行トリガー**: 画面上の「現在までの内容を要約」ボタンをユーザーが押下した際に実行する。
- **使用モデル ID**:
  - 応答速度とクレジット消費の抑制を重視し、**`claude-haiku-4-5-20251001`** をデフォルトモデルとする。
  - 環境変数 **`CLAUDE_MODEL_ID`** でモデル ID を切り替え可能とし、精度重視の場面では Sonnet 系へ即座に変更できるようにする。
- **要約対象範囲 & 長尺動画のトークン制御**:
  - 動画冒頭（`0:00`）から**現在の再生時刻（`currentTime`）まで**に該当する文字起こし（`transcript_until_t`）を JSON から抽出し、要約対象として送信する（未視聴区間のネタバレを含めない）。
  - **入力上限キャップ（12,000文字）と前後分割抽出**: 長尺動画（30〜90分等）でのコスト・遅延増大を防ぐため、入力文字数上限を **12,000文字**（約 6,000〜8,000 トークン）とする。12,000文字を超過した場合は、**「冒頭 2,000文字（全体の導入・目的） ＋ `[...中略...]` ＋ 現在時刻 $t$ から遡った直近 10,000文字」** にスライスして送信し、講義全体の前提と直近の文脈の両方を維持する。
- **プロンプト & 出力フォーマット**:
  - チャット型サイドパネルに収まる **約 250〜350文字の固定構造** で出力させる：
    1. **ここまでの要点**（3点・各40字以内の箇条書き）
    2. **直近のトピック補足**（1〜2文で今流れていた話題を解説）
- **API 呼び出し構成・認証検証（Next.js API Route）**:
  - API キー（`ANTHROPIC_API_KEY`）の保護（サーバー側環境変数のみに保持）および Cloud Run バックエンドを生体推論専用に保つため、フロントエンド側（Vercel）の **Next.js API Route（`POST /api/summarize`）** から Claude API を呼び出す。
  - **認証検証**: 正しいクライアントからの通信であることを保証するため、既存の `data_collect` と統一して `x-experiment-password` ヘッダを検証し、Firebase Auth 併用・本番環境では `Authorization: Bearer <ID_TOKEN>` も併せて検証する（FE → BE の WebSocket 接続も既存の Firebase ID トークン検証を必須とする）。
- **連打防止・レートリミット（UI ＋ サーバー二重ガード）**:
  - **フロントエンド制御**: API 通信中は要約ボタンを無効化し、要約取得後は **30秒のクールダウンタイマー** を表示して同一再生位置での連打を防止する。
  - **サーバー制御**: `uid`（または IP アドレス）単位のインメモリカウンタにより、**「最小リクエスト間隔 15秒」かつ「1セッションあたり最大 10回（1時間あたり最大 20回）」** に制限し、超過時は `429 Too Many Requests` を返却する。
- **結果表示**: 生成された要約テキストは、チャットパネル内のメッセージ（要約カード）として時系列に追加表示する。

### 3.3 リフレッシュ期間の提案 & 休憩画面（MediaPipe Decision Maker 連携）
- **判定主体**: Cloud Run バックエンド内に統合された **Decision Maker** モジュール（判定周期 `30秒`・開始猶予 `90秒`・主条件 `low_focus_ratio_threshold = 0.70`・採択閾値 `0.60`・クールダウン `300秒`。詳細は [`backend-inference.md`](./backend-inference.md) 5節参照）。
- **誤推定防止のための事前ユーザー確認（提案 UI）**:
  - `refresh_suggestion` を受信しても自動的に休憩へ移行したり動画視聴を強制停止したりせず、**誤推定を防ぐため必ずユーザーへ「リフレッシュ期間に入りますか？」の選択 UI（トースト／バナー等で「休憩する」「このまま続ける」）を提示**する。
- **リフレッシュ期間（休憩画面）の動作と表示内容**:
  - ユーザーが **「休憩する」を選択した場合のみ** リフレッシュ期間へ移行する：
    1. 講義動画の再生を一時停止し、既存の `pause` プロトコル（[`frontend-core.md`](./frontend-core.md)・[`websocket-api.md`](./websocket-api.md)）でカメラ停止・推論一時停止（リングバッファ・EMA・Welford 状態は保持）を行う。
    2. 休憩画面として **3分間（180秒）のカウントダウンタイマー表示と固定のリフレッシュ案内メッセージ** を表示する（リラックス用動画の再生等は行わず、タイマー＋固定メッセージのシンプル構成。途中で学習へ戻れる早期再開ボタンも備える）。
    3. 3分カウントダウン完了（または「学習に戻る」押下）時に `resume` を送信（`pause` 5分＝300秒タイムアウト以内）し、カメラ・推論および講義動画の再生を再開する。

### 3.4 動画再生終了後の集中度(%)グラフ・復習タイムスタンプ・一言メッセージ
動画が最後まで再生完了（`onEnded`）した時点で、視聴終了サマリー画面（`SessionSummaryView`）へ遷移し、以下の3要素を表示する。

1. **集中度推移グラフ（縦軸 `%`）**:
   - 横軸：アクティブ経過時間（`MM:SS`）、縦軸：**集中度 `0% 〜 100%`**（`concentration_score * 100`、2値判定閾値 `51.75%` の基準線を含む）。
   - **データソース**: フロントエンド側で検証ログ CSV エクスポート用に既にメモリ保持している `verificationLogs`（全 `prediction` 履歴）から直接算出・描画する（インライン SVG チャート。Cloud Run から時系列推移データを再送しない）。
2. **復習タイムスタンプ（復習ポイント一覧）**:
   - 終了メッセージ（後半息切れ／マイペース・散漫等）と連動し、フロントエンドの既存メモリ履歴（`verificationLogs`）から集中度閾値（`51.75%`）未満が連続した区間（および該当セクション名）を自動抽出して「復習タイムスタンプ一覧」として表示する。
3. **一言メッセージ（Decision Maker 判定）**:
   - 動画終了時にクライアントから WebSocket で終了通知（`finish_session`）を送信する。
   - Cloud Run 側の Decision Maker がセッション全体の統計量（`avg_score`, `focus_ratio`, `second_half_delta`, `refresh_count`, 回復状況）を評価し、**あらかじめ用意された5カテゴリの候補メッセージから最適な1つを選択**して `session_summary` メッセージで返却する（[`backend-inference.md`](./backend-inference.md) 5.2節参照）。
   - クライアントは返却された一言メッセージを集中度(%)グラフ・復習タイムスタンプ一覧と共にサマリー画面へ表示する。

---

## 4. アシスト画面 コンポーネント構成案 (`inference_system/frontend/`)

```text
inference_system/frontend/
├── public/
│   └── cnn.mp4                             # 静的配信用講義動画 (data_collect_eval/public/cnn.mp4 をコピー)
└── app/
    ├── types.ts                            # 共通型 + 講義文字起こし・4択クイズ JSON 型定義を追加
    ├── api/
    │   └── summarize/route.ts              # Claude API 呼び出し用 Next.js API Route
    ├── data/
    │   ├── cnn_transcript.json             # 時刻区切り・文字起こし用 JSON (LectureTranscriptData)
    │   └── cnn_quizzes.json                # 4択クイズ/解説用 JSON (LectureQuizData)
    └── components/
        └── assist/
            ├── AssistWorkspace.tsx         # アシスト画面メインレイアウト (動画 + チャット + カメラ小窓)
            ├── VideoLecturePlayer.tsx      # 講義動画プレイヤー (再生トリガーでキャリブレーション連動)
            ├── AssistChatPanel.tsx         # チャット型パネル (4択クイズ・解説 / Claude 要約結果)
            ├── RefreshSuggestionBanner.tsx # リフレッシュ提案通知バナー & 休憩タイマーモーダル
            └── SessionSummaryView.tsx      # 動画終了後の集中度(%) SVGグラフ & 一言メッセージ表示
```
