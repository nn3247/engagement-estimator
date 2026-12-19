# インフラ・デプロイ・非機能要件仕様

本ドキュメントは、`inference_system` のホスティング分離方針、Google Cloud Run 構成・コンテナビルド、および性能・セキュリティ・可用性に関する非機能要件を定義する。

---

## 1. インフラ・デプロイ要件（ホスティング分離 & Google Cloud Run）

### 1.1 ホスティング分離と Cloud Run 1コンテナ構成
- **フロントエンド / バックエンドの分離**:
  - **フロントエンド（`inference_system/frontend`）**: Next.js / React / TypeScript / Tailwind CSS で構築し、**新規の Vercel プロジェクト**（既存の `data_collect` 用プロジェクト [../../.vercel/repo.json](../../.vercel/repo.json) とは分離し、Root Directory = `inference_system/frontend` を設定）にホスティングする（長時間の WebSocket 維持や重い Python 推論ライブラリがエッジ/サーバーレス関数の制約に合わないため分離）。外部 LLM API（Claude API）による動画要約呼び出しも Next.js API Route（`POST /api/summarize`）側に配置し、API キー（`ANTHROPIC_API_KEY`）およびモデル設定（`CLAUDE_MODEL_ID`、デフォルト `claude-haiku-4-5-20251001`）を Vercel 環境変数で管理する（`x-experiment-password` および Firebase ID トークン併用によるクライアント認証・レート制限を適用）。なお、本番の Firebase Auth（匿名認証・合言葉認証）は既存の `data_collect` 用 Firebase プロジェクトを共用する。
  - **バックエンド（`inference_system/backend`）**: **「① API通信・調整層（FastAPI）」「② 前処理・推論層（`preprocess`＋`learning`）」「③ Decision Maker 層」を 1 つの Docker コンテナに統合**しつつ、コンテナ内部ではサブパッケージ（`api/`・`inference/`・`decision/`）として役割を独立させ、読み取り専用 DTO・例外隔離・非同期ワーカー実行により互いに干渉しない構成で **Google Cloud Run** 上に稼働させる（外部 LLM 通信は Vercel 側へ分離し、軽量な生体推論・判定に専念させる。詳細は [`backend-inference.md`](./backend-inference.md) 参照）。
- **コンテナ・ランタイム構成**:
  - 既存のルート [`Dockerfile`](../../Dockerfile)（Python 3.13 + `uv` マルチステージビルド、非rootユーザー `appuser`、`$PORT=8080` リスニング）をベースに推論サーバー用へ拡張する。
  - Webフレームワーク：**FastAPI + Uvicorn**（WebSocketネイティブサポート、`asyncio` ベース）。
  - モデル推論（TS2Vec / 木モデル / SciPy）はCPUバウンド処理となるため、イベントループをブロックしないよう **`asyncio.to_thread` ＋ セッション単位の排他制御（処理中フラグ / `asyncio.Lock`）を優先・標準**として実行する（NumPy / SciPy / Scikit-learn / XGBoost / ONNX Runtime は C++ 演算時に GIL を解放するため、Cloud Run 2vCPU / 2〜4GiB 構成ではシリアライズ負荷やメモリ複製を招く `ProcessPoolExecutor` を原則使用しない）。

### 1.2 Cloud Run 固有制約と設計方針
| 項目 | 制約・課題 | 対策方針 |
| :--- | :--- | :--- |
| **WebSocket タイムアウト** | Cloud Run のリクエストタイムアウト上限（最大 60分 / 3600秒） | サービス設定でタイムアウトを 3600秒 に設定。切断時は自動再接続・自動再キャリブレーションを行わず、グラフ履歴・検証ログを保持して安全に終了する。 |
| **ステートフル性（バッファ）** | 推論用リングバッファをメモリに持つため、同一セッションは同一インスタンスへ接続し続ける必要がある | WebSocketはTCPコネクションが維持されるため通信中は同一インスタンスに固定される。再接続時の引き継ぎ不要とするか、Session Affinity を検討。 |
| **コールドスタート & コスト設計** | ONNX 化により起動は数秒以内だが、待機コストと応答速度のバランスが必要 | **2段階設定を採用**：①通常運用・評価フェーズは `min-instances=0`（待機コスト0円）とし、同意画面表示時の `GET /health` 事前ウォームアップで起動を完了させる。②本番デモ・被験者実験時のみ一時的に `min-instances=1` に引き上げる。 |
| **リソース割り当て** | ONNX Runtime + 複数モデル + 同時セッションバッファ | メモリ **2GiB 〜 4GiB**、CPU **2 vCPU** 以上を推奨。`--concurrency` は1インスタンスあたり10〜30接続程度に制限し、CPU競合による遅延を防ぐ。 |

### 1.3 コンテナ軽量化・ビルド手順（Artifact Registry 経由）
ローカル SSD 容量の節約、ビルド高速化、および Cloud Run での高速起動のため、以下の方針でコンテナを構築・デプロイする。

- **ビルド・デプロイ方式（Cloud Build ＋ Artifact Registry 経由）**:
  - 事前にローカル環境（既存 `.venv` の `uvicorn` + `npm run dev`）で実機結合確認を行った後、ローカルでの Docker ビルドを省略して **Google Cloud Build（`gcloud builds submit`）で `linux/amd64` イメージをビルドし、Artifact Registry 経由で Cloud Run へデプロイする方式**を採用する（`.gcloudignore` / `.dockerignore` で `learning/models/15s/production_p7a/` の固定モデルのみを含め、生データ・ノートブック等を除外する）。
  - `Dockerfile` の `COPY` 順序はキャッシュ効率を高めるため、変更頻度の低い順に以下の通り構成する：
    1. **依存ライブラリ**（`inference_system/backend/requirements.txt` のインストール層。`pyproject.toml` / `uv.lock` との混在を解消し、前処理モジュール `preprocess/` 用に必須の `pandas` を含む推論専用パッケージのみをインストール基準とする）
    2. **固定済みモデルファイル**（Visual TS2Vec `.onnx`, PLS, `base_visual_rf`, `base_vital_xgb`, `meta_logreg_4feat`, `model_manifest.json`）
    3. **推論アプリケーションコード**（FastAPI アプリ・リアルタイム前処理コード）
- **推論専用イメージの軽量化（PyTorch 除外・ONNX 採用）**:
  - 学習・可視化・画像処理用の重いライブラリ（`matplotlib`, `seaborn`, `opencv`, `mediapipe` 等）および生データ・ノートブックは `.dockerignore` と推論専用依存関係定義によりコンテナから除外する（前処理モジュール `preprocess/` がランタイムで参照する `pandas` 等の必須最小限の依存パッケージのみ保持する）。
  - **TS2Vec の ONNX 化採用**: 固定済み Visual TS2Vec モデルは事前に `ts2vec_model_visual_15s.onnx` へ変換・検証済みであり、これを同梱することでコンテナから PyTorch 自体を完全に除外し、`onnxruntime` のみを搭載してイメージサイズ削減・コールドスタート短縮・CPU 推論高速化を実現する。

---

## 2. 非機能要件

### 2.1 性能要件
- **推論周期（ストライド）**: 1.0秒ごとに最新ウィンドウの推論を実行して結果を返却する。
- **推論レイテンシ**: 1回の前処理＋モデル推論にかかるサーバー内処理時間を **500ms以内**（目標 200ms以内）に収める。
- **サンプリング維持**: クライアント側の MediaPipe 抽出・送信処理がブラウザの描画FPSを著しく低下させないこと（25fps維持）。

### 2.2 セキュリティ・プライバシー要件
- **生映像の非送信**: Webカメラの映像ストリーム・顔画像は一切サーバーへ送信・保存しない。
- **通信暗号化**: 本番環境では TLS 暗号化通信（`wss://`）を必須とする。
- **オリジン検証 / Firebase 匿名認証**: WebSocket ハンドシェイク時に `Origin` ヘッダ検証（許可されたフロントエンドドメインのみ）および `data_collect` と同様の **Firebase Auth 匿名認証による ID トークン検証（`firebase-admin`）** を必須とし、未認証クライアントからの不正接続・推論リソース悪用を防止する。
- **匿名性の確保**: `uid` のみでセッション識別を行い、個人情報との紐付けは行わない。
- **データ非永続化**: 推論サーバー上のリングバッファはセッション終了（切断）と同時にメモリから即時破棄し、個人を特定できる生体ログをディスクへ保存しない。

### 2.3 可用性・保守性
- **ヘルスチェック**: Cloud Run 向けに HTTP `GET /health` エンドポイントを実装し、モデルロード完了状態を返却する。
- **再現性**: 前処理および特徴量算出ロジックは既存の `preprocess/` および `learning/features/` と完全に一致させ、学習時と推論時の特徴量ズレ（Training-Serving Skew）を防止する。
