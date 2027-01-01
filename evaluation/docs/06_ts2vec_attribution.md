# 06. TS2Vec（Visual）潜在空間・時間活性・チャネル帰属解析要件

## 1. 目的と対象モデル

- **解析対象（PyTorch 版）**: [`learning/hr_only/models/ts2vec_model_visual_15s.pt`](file:///home/shigure/pbl/learning/hr_only/models/ts2vec_model_visual_15s.pt)
  - 入力: `(B, 750, 6)`（`ear_ratio`, `head_pitch_diff`, `head_yaw_diff`, `head_roll_diff`, `gaze_v_deg_diff`, `gaze_h_deg_diff`）
  - 出力: 32次元潜在埋め込み（Max Pooling 前は `(B, 32, 750)`）
- **整合検証対象（ONNX 版）**: [`learning/models/15s/production_p7a/ts2vec_model_visual_15s.onnx`](file:///home/shigure/pbl/learning/models/15s/production_p7a/ts2vec_model_visual_15s.onnx)
- ※Vital 用 TS2Vec（`ts2vec_model_vital_15s.pt`）は `production_p7a` 本番構成で未使用のため**対象外**とする。

TS2Vec は CNN ベース（`TSEncoder`）で重み単体の解釈が難しいため、評価データを通して**①潜在空間構造、②Max Pooling 前の時間方向活性、③入力 6ch の勾配帰属、④チャネル遮蔽（Occlusion）**の4角度から中身を解明する。

## 2. 事前検証（PyTorch `.pt` vs ONNX `.onnx` 出力一致）

帰属解析に進む前に、評価データの代表サンプル（および全件または抽出サブセット）で `.pt` ラッパー（[`TS2VecOnnxWrapper`](file:///home/shigure/pbl/others/convert_ts2vec_to_onnx.py#L54-L86) 相当）と `.onnx` の出力差を検証する。
- 最大絶対誤差 `max_abs_diff`・平均絶対誤差 `mean_abs_diff`（目標: `<= 1e-5`）
- `NaN` / `Inf` が発生していないこと

## 3. 必須解析項目

### 3.1 潜在空間（32次元）構造可視化
- 評価データ（および学習データ重畳）の 32d 埋め込み（`emb_vis` 生値および標準化後）を **PCA / t-SNE / UMAP** で 2次元射影（UMAP が未インストールの場合は任意依存とし、PCA・t-SNE を必須とする）。
- 以下の色分けビューを出力する:
  - **Track A ラベル**（`cnn=1` / `relax=0`）
  - **Track B ラベル**（アンケート集中申告）
  - **被験者 (`subjectId`)**（個人差による分離度の確認）
  - **`experienced` (`0` / `1`)**
  - **セッション経過時間（前半 / 後半）**
- 併せて **被験者クラスター指標 vs タスククラスター指標**（例: Silhouette score）を算出し、「TS2Vec 空間がタスクより被験者個人差を強く表現していないか」を定量化する。

### 3.2 時間方向の特徴マップ解析（Max Pooling 前 `(B, 32, T)`）
PyTorch 版 `TSEncoder` から `amax(dim=-1)` 直前の `(B, 32, 750)` を取得し、以下を解析する。
- **時間活性曲線**: 各潜在次元（および `vis_pls_1..3` の上位寄与次元）の 15秒ウィンドウ内時間活性プロファイル
- **`argmax` 発生位置分布**: 最大値がウィンドウの端（0秒 / 15秒境界）に偏っていないか、欠損（NaN ゼロマスク）直後のアーティファクトに反応していないかの診断
- **代表ウィンドウ事例**: Track A/B で高確信度・誤分類・`vis_pls_1` 高/低それぞれの代表例について、6ch 入力波形と活性強度を時間軸で上下に並べて可視化

### 3.3 勾配ベース入力チャネル帰属（Integrated Gradients / Saliency）
`ts2vec_model_visual_15s.pt` に対し、**スカラーターゲット**として以下の両方を設定して勾配帰属を算出する。
- **`vis_pls_1`, `vis_pls_2`, `vis_pls_3`**（TS2Vec → 固定 `offline_z` / 被験者統計 → `pls_vis` の合成微分可能なパス。標準化は定数アフィン変換として固定）
- **主要 TS2Vec 潜在次元**（`pls_vis` の `x_rotations_` 絶対値上位次元）

必須手法:
- **Vanilla Saliency（入力勾配絶対値 $|\partial y / \partial x|$）**: 高速な全体スキャン（全サンプルまたは層化抽出サブセット）
- **Integrated Gradients（IG）**: ベースライン入力（ゼロ入力、または被験者平均波形）からの積分ステップ（デフォルト `n_steps=32`〜`50`）
- **集計**: チャネル別（6ch）寄与率（全体・Track A/B 別・`experienced` 別・被験者別）および時間軸サリエンシー分布
- **NaN 安全処理**: `NaN` 箇所はマスクした上でゼロ置換し、勾配の `NaN` 伝播を防ぐ

### 3.4 チャネル遮蔽解析（Channel Occlusion）
6チャネルそれぞれを個別に以下で置換したときの出力変化量を計測する。
- 置換方式: **チャネルを 0（平均値相当）でマスク**（補助として時間方向シャッフルも任意対応）
- 評価ターゲット変化量:
  - `emb_vis`（32d）の L2 変化量・コサイン距離変化
  - `vis_pls_1`, `vis_pls_2`, `vis_pls_3` の平均絶対変化量 $|\Delta \text{pls}_k|$
  - `p_vis`（Visual Base Model）の予測変化量 $|\Delta p_{\text{vis}}|$ および Track A/B ROC-AUC 低下量 $\Delta \text{AUC}$
- **時間区間遮蔽（Sliding Temporal Occlusion）**: 15秒ウィンドウを 3秒 × 5区間などに区切って遮蔽し、どの時間位置の変化が `vis_pls_1..3` に最も効くかを検証する。

## 4. 実行環境・効率重視の設計要件（ローカル CPU）

本解析（TS2Vec 推論・特徴マップ抽出・勾配帰属・遮蔽解析）は **ローカル CPU 環境（14 コア / RAM 7.5 GB / GPU なし）** で実行する。対象モデル（[`ts2vec_model_visual_15s.pt`](file:///home/shigure/pbl/learning/hr_only/models/ts2vec_model_visual_15s.pt)）は約 138 KB の軽量 1D CNN であるため、以下の効率化要件を必須とする。

1. **計算グラフの徹底制御**:
   - 埋め込み抽出・ONNX 等価確認・時間活性マップ抽出・Occlusion は必ず `model.eval()` かつ `torch.inference_mode()` 下で実行する。
   - 勾配が必要な処理（Vanilla Saliency / IG）のみ局所的に `requires_grad_(True)` を有効化し、処理完了後は即座に NumPy 配列へ切り離してメモリを解放する。
2. **中間結果のキャッシュ・再利用（重複推論の禁止）**:
   - `emb_vis`（32d）および前段の標準化結果は **1 回だけ計算**し、PLS・相関マップ・GMM・下流モデル・TS2Vec 潜在空間可視化で共通再利用する。
   - ステージ再実行時のために任意のインメモリ／一時キャッシュ（`.npy` 等）を利用できる構成とする。
3. **省メモリ I/O とチャンク・バッチ処理**:
   - `X_visual.npy` / `X_windows.npy` および学習基準データは **`np.load(..., mmap_mode="r")`** で読み込み、必要バッチのみ `float32` で切り出す（RAM 7.5 GB 上限を圧迫しない）。
   - 時間活性マップ `(B, 32, 750)` を全件メモリ保持せず、チャンクごとに `argmax` 位置・統計量・代表例のみを集約して解放する。
4. **CPU 並列度・バッチサイズ最適化**:
   - `torch.set_num_threads()` を適切に制御し、スレッド競合による速度低下を防ぐ（デフォルトは物理コア数を基準に設定可能にする）。
   - Channel Occlusion（6ch 全件）は `(B, 750, 6)` をミニバッチ化して高速実行する。
   - 計算負荷の高い **IG / Saliency / Temporal Occlusion のデフォルトは層化抽出サブセット（被験者×ラベル均等、`--attr-samples 300`, IG `n_steps=32`）** とし、CLI オプション（`--attr-samples 0` 等）で全件実行にも対応する。
5. **計算条件・実行時間ログ**:
   - 各サブ処理の実行時間（秒）・対象サンプル数・バッチサイズ・スレッド数・乱数シード・デバイス（`cpu`）をログおよび `run_manifest.json` に記録する。

## 5. 必須成果物

- `ts2vec_onnx_parity.json`（`.pt` vs `.onnx` 誤差統計）
- `ts2vec_latent_silhouette.csv`（ラベル別 vs 被験者別 Silhouette score）
- `ts2vec_latent_projection.png`（PCA / t-SNE［任意で UMAP］による多面色分け）
- `ts2vec_temporal_activation.png`（`argmax` 分布・代表ウィンドウ波形×活性マップ）
- `ts2vec_ig_saliency_channel.csv` / `.png`（6ch 寄与率、Track A/B・`experienced`・被験者別）
- `ts2vec_occlusion_channel.csv` / `.png`（6ch 遮蔽による `emb_vis` / `vis_pls_1..3` / `p_vis` / AUC 変化）
- `ts2vec_temporal_occlusion.png`（3秒区間ごとの遮蔽影響度）
