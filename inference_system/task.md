# リアルタイム集中度推論システム タスク・検討事項 (`inference_system/task.md`)

本ドキュメントは、[`requirement.md`](./requirement.md) および [`design.md`](./design.md) に基づく実装前の決定事項（Open Questions）と実装タスクを管理する。

---

## 1. 設計フェーズに向けた確認・決定事項（Open Questions）

以下の設計事項はすべて確定済み。

1. **【決定済み】採用ウィンドウサイズと採用モデルの確定**:
   - `15s` 窓（50Hz で `T=750`）＋ HRV 45秒因果窓、`production_p7a`（Visual専用 TS2Vec + PLS + `base_visual_rf`, `base_vital_xgb`, 2段階因果 EMA `alpha=0.5`, `meta_logreg_4feat`, 閾値 `0.5175`）を採用。
   - 段階的ウォームアップ：0〜15秒は `warmup`、15〜45秒は `base_visual_rf` のスコア返却（`visual_only`）、45秒以降は `meta_logreg_4feat` のフル推論（`full_fusion`）。
2. **【決定済み】TS2Vec モデルの ONNX 変換有無**:
   - **ONNX 変換を実施する**。コンテナには PyTorch を含めず `onnxruntime` のみを搭載し、イメージ軽量化・コールドスタート短縮・CPU推論高速化を図る。
3. **【決定済み】推論時の標準化（Subject-wise Z-score）方式の確定**:
   - 初期 `15s` 区間で $(\mu_0, \sigma_0)$ を初期化し、以降は Welford アルゴリズム等でセッション全体の累積平均・標準偏差をオンライン更新する（`max(std, 1e-6)` ガード付き）。
4. **【決定済み】WebSocket フレーム送信方式**:
   - 個別12点 RGB は送らず領域平均のみを送信し、5フレーム（0.2秒ごと）をまとめた `frames` 配列でのマイクロバッチ送信を採用する。
5. **【決定済み】Cloud Run のインスタンス・コスト設計（2段階設定）**:
   - **通常運用・評価フェーズ**: `min-instances=0`（スケールトゥゼロ）とし待機コストを 0 円に抑える。コールドスタート対策として、フロントエンドが利用規約同意画面を表示したタイミングでバックエンドの `GET /health` へ事前ウォームアップリクエストを送信し、規約同意および5秒キャリブレーションの間にコンテナ起動を完了させる（Visual TS2Vec の ONNX 化により起動時間を数秒以内に短縮）。
   - **本番デモ・被験者実験の実施時間帯**: デプロイ設定で一時的に `min-instances=1` に引き上げて即時応答を保証し、終了後に `0` へ戻す運用とする。
6. **【決定済み】カメラ OFF → 再 ON 時のセッション・バッファ扱い**:
   - カメラオフで推論を止めた際、**WebSocket 接続を維持したまま一時停止（`pause`）** とし、再 ON 時に再開（`resume`）する。ただし **5分間（300秒）経過しても再開されない場合は、サーバー側（またはクライアント側）で接続を切断**してリソースを解放する。
7. **【決定済み】詳細グラフ1（EAR・眼球回転角・頭部回転角）のスケール表現**:
   - **左右2軸**で描画する（例：左軸に角度 `deg`、右軸に `ear_ratio`）。
8. **【決定済み】カメラ一時停止（`pause`）後の再 ON（`resume`）時のバッファ・EMA 扱い**:
   - 最大5分間の一時停止後に再開した際、**バッファおよび EMA 状態（`p_vis_ema`, `p_vit_ema`, `p_meta_ema`）・Welford 統計量はリセットせず保持したまま再開**する（5分経過で切断された場合のみ破棄）。
9. **【決定済み】検証ログ出力（CSV / JSON）の発火タイミング**:
   - **自動ダウンロードは行わず、UI上の手動ボタン（「検証ログ出力ボタン」）のみ**でダウンロードを実行する。
10. **【決定済み】`pause` → `resume` 時の時間ギャップ（不連続区間）の扱い**:
    - **一時停止区間は除外し、アクティブフレームのみを対象として直近 `15s` / `45s` 分を取り出す**。サーバー側で `pause` 〜 `resume` 間の累積一時停止時間（`total_paused_ms`）を管理し、受信フレームのタイムスタンプから一時停止時間を差し引いた「アクティブ経過時間（`active_time`）」上で 50Hz PCHIP リサンプリングおよびウィンドウ切り出しを行う。
11. **【決定済み】検証ログ出力の形式・カラム詳細**:
    - 出力形式は **CSV で固定** する（JSON 出力は実装しない）。
    - 出力カラムは `prediction` メッセージの全主要項目（`time`, `inference_mode`, `concentration_score`, `is_concentrated`, `threshold`, `visual_score`, `vital_score`, `bpm`, `valid_frame_ratio`, `ear_ratio`, `head_pitch_diff`, `head_yaw_diff`, `head_roll_diff`, `gaze_v_deg_diff`, `gaze_h_deg_diff`, `inference_ms`）とする。

---

## 2. 実装タスク

### Phase 1: 本番推論用モデル・仕様の確定（再学習なし）
- [x] 採用するウィンドウサイズ（`15s` ＋ 45秒 HRV 因果窓）と段階的ウォームアップ挙動（15〜45s `visual_only` / 45s+ `full_fusion`）を決定する。
- [x] 既存のパラメータ固定済みモデル群（`production_p7a`: Visual TS2Vec + PLS + `base_visual_rf`, `base_vital_xgb`, `meta_logreg_4feat`, 閾値 `0.5175`）を特定する。
- [x] 推論時の特徴量標準化（初期 `15s` + Welford アルゴリズムによる累積オンライン更新）およびマイクロバッチ送信（5フレーム/0.2s）を確定する。
- [x] TS2Vec の `.onnx` 変換実施・カメラ一時停止（5分タイムアウト切断）・グラフ1左右2軸・Cloud Run 2段階スケーリング方針を確定する。
- [x] `pause` → `resume` 時のリングバッファ・EMA 非リセット方針、**一時停止区間除外（アクティブフレーム切り出し）**、および手動ログ出力（自動ダウンロードなし）を確定する。
- [x] 検証ログの出力形式を **CSV 固定**（`prediction` 全主要項目カラム）として確定する。
- [ ] Visual TS2Vec（`ts2vec_model_visual_15s.pt`）を `.onnx` 形式へ変換し、PyTorch 版との出力一致を検証する。

### Phase 2: リアルタイム前処理・推論エンジンの実装（`inference_system/backend`）
- [ ] `preprocess/` の処理（欠損補間、50Hz PCHIP リサンプリング、EAR/HeadPose/Gaze、POS法、BPM算出、45秒因果窓 HRV 3指標）を、ファイル I/O なしのインメモリ配列処理として切り出す（一時停止区間を除外したアクティブ経過時間軸でのリサンプリング・窓切り出し対応）。
- [ ] 既存のバッチ前処理と出力特徴量が一致することをテストで確認する。
- [ ] `onnxruntime` を用いた Visual TS2Vec 推論、Welford オンライン標準化、2段階因果 EMA（`alpha=0.5`）、顔未検出5秒超での EMA リセット（明示的 `pause` 時は非リセット）、段階的推論（`visual_only` / `full_fusion`）を含む推論クラスを実装する。

### Phase 3: WebSocket サーバー & 認証の実装（FastAPI）
- [ ] 推論専用の軽量依存関係（`fastapi`, `uvicorn[standard]`, `websockets`, `onnxruntime` 等、PyTorch 除外）を整理する。
- [ ] `/ws/infer`（WebSocket）と `/health`（ヘルスチェック）を実装し、`lifespan` モデルロード、`firebase-admin` による IDトークン検証、5フレームマイクロバッチ受信・タイムスタンプ昇順ソート、接続スコープ別リングバッファ（50〜60秒分）管理、`Pydantic` バリデーション、`asyncio.to_thread` 実行を組み込む。
- [ ] カメラ OFF 時の `pause` / 再 ON 時の `resume` 制御（バッファ・EMA・Welford 統計量保持、`paused_at` / `total_paused_ms` による累積一時停止時間管理）、および 5分間（300秒）無再開時の自動 WebSocket 切断タイムアウト処理を実装する。

### Phase 4: フロントエンドの構築（`inference_system/frontend`）
- [ ] `data_collect` をベースに、QRコード読み取り（`html5-qrcode`）・パスワード認証画面および `/api/content` 検証 API Route を実装する（QR用カメラと MediaPipe 用カメラの競合回避・完全解放に注意）。
- [ ] 利用規約・プライバシーポリシー表示・同意取得フロー（`terms.md`, `privacy.md`）を実装し、**同意画面表示タイミングでバックエンド `GET /health` へ事前ウォームアップリクエストを送信**する。
- [ ] Firebase Auth 匿名認証・MediaPipe 抽出・5秒キャリブレーション・5フレームマイクロバッチ WebSocket 送受信・集中度スコア/BPM/視覚特徴量（**詳細グラフ1は左右2軸描画**）のリアルタイム表示 UI を実装する。
- [ ] カメラ ON/OFF 切り替えボタン（WebSocket 維持での `pause` / `resume` 制御、5分経過時切断対応）および検証モード（推論ログ一時保持・手動ボタンのみによる **CSV 固定** ローカルエクスポート、切断後も履歴保持）を実装する。

### Phase 5: コンテナ軽量化・ローカル結合テスト & デプロイ
- [ ] 推論専用 `Dockerfile`（依存 → 固定モデル → アプリコードの `COPY` 順、重い学習・可視化ライブラリおよび PyTorch 除外、`onnxruntime` 搭載）と `.dockerignore` を整備する。
- [ ] ローカル（`--platform linux/amd64`）でコンテナをビルドし、フロントエンドとの End-to-End 接続・推論レイテンシ（500ms 以内）を確認する。
- [ ] Artifact Registry へイメージをプッシュし、Google Cloud Run へデプロイする（通常 `min-instances=0` / デモ・実験時のみ `1`、タイムアウト `3600s`、メモリ `2〜4GiB`、CPU `2 vCPU` 以上、Firebase サービスアカウント環境変数設定）。
- [ ] フロントエンドを Vercel へデプロイし、本番環境での疎通確認を行う。
