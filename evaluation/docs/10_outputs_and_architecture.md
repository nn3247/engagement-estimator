# 10. 出力構成・アーキテクチャ・受け入れ基準

## 1. サブパッケージ設計方針

既存の [`evaluation/importance/`](file:///home/shigure/pbl/evaluation/importance/main.py)（学習済みパラメータ単体解析）は**変更せずそのまま維持**し、評価データを用いた本解析は `evaluation/` 配下に新規サブパッケージ（例: `evaluation/eval_analysis/`）として分離実装することを想定する。

### 想定モジュール分割
```text
evaluation/
├── docs/                                # 本要件定義ドキュメント群 (00〜10)
├── data/                                # 評価データ格納先 (.gitignore **/data/ 対象)
│   ├── raw/                             # preprocess と同一 DB から取得した生データ
│   ├── features/                        # 特徴量 CSV (snr_db を含む)
│   ├── subject_metadata.csv             # experienced / subjectId / video_mode サイドカー
│   └── windowed_hrv/15s/                # 15s ウィンドウ化データ (X_visual.npy, metadata.csv 等)
├── importance/                          # 既存: モデル内蔵重要度のみ解析 (維持)
└── eval_analysis/                       # 新規想定: 評価データ前処理ラッパー & 内部解析
    ├── main.py                          # CLI エントリーポイント
    ├── config.py                        # パス・閾値・オプション・シード・CPUスレッド設定
    ├── preprocess_eval.py               # preprocess 非変更ラッパー (Normal限定, experienced/snr付与)
    ├── loader.py                        # 評価/学習データ読込 (mmap_mode="r")・バリデーション
    ├── survey_adapter.py                # 事後アンケート CSV/XLSX 読込 (B, D〜H のみ)・Track B 割当
    ├── survey_config.yaml               # D/F/G(4段階)・H(3段階) 尺度 & セクション 1〜5 秒数設定
    ├── standardizer.py                  # offline_z / welford_z の2方式計算
    ├── data_quality.py                  # NaN率・スパイク・HRV準備完了チェック
    ├── domain_shift.py                  # KS / Wasserstein / PSI / 標準化差分
    ├── pls_analyzer.py                  # pls_vis 3ベクトル展開・物理相関・符号反転
    ├── corr_analyzer.py                 # 相関マップ・Diff(Eval-Train)・VIF
    ├── gmm_analyzer.py                  # GMM 判別寄与比較・サブクラスタ・OOD尤度
    ├── ts2vec_analyzer.py               # .pt/.onnx 検証・射影・時間活性・IG/Saliency・Occlusion
    ├── downstream_analyzer.py           # Permutation Importance・SHAP (TreeSHAP/Meta厳密)・ドリフト・EMA・Meta ゲート
    ├── subject_analyzer.py              # 被験者別・experienced別・異常フラグ集約
    ├── survey_analyzer.py               # Track A×B クロス集計・4象限・タイムライン重畳
    ├── plotter.py                       # 共通 Matplotlib/Seaborn 可視化
    └── reporter.py                      # 総合および各領域 Markdown レポート生成
```

## 2. 出力ディレクトリ構成

成果物はすべて**静的ファイル（Markdown + 高解像度 PNG + 集計 CSV/JSON）**として保存する。デフォルト出力先は設定可能とし（例: `evaluation/outputs/eval_analysis/<run_id>/`）、Track A / Track B を明確に分離する。

```text
<output_dir>/
├── report.md                            # 全体エグゼクティブサマリー・各詳細へのリンク
├── run_manifest.json                    # 実行日時・入力パス・モデルハッシュ・引数・乱数シード
├── common/                              # ラベル非依存の共通解析
│   ├── data_quality/                    # 01章成果物
│   ├── domain_shift/                    # 02章成果物 (分布ズレ & offline vs welford 差分)
│   └── ts2vec_parity/                   # ts2vec_onnx_parity.json
├── track_a_video/                       # Track A (cnn=1 / relax=0) 独立解析結果
│   ├── pls/                             # 03章成果物
│   ├── correlations/                    # 04章成果物
│   ├── gmm/                             # 05章成果物
│   ├── ts2vec/                          # 06章成果物
│   ├── subjects/                        # 07章成果物 (全体/被験者別/experienced別)
│   └── downstream/                      # 08章成果物 (PI/ドリフト/EMA/Metaゲート)
├── track_b_survey/                      # Track B (事後アンケート申告) 独立解析結果
│   ├── pls/
│   ├── correlations/
│   ├── gmm/
│   ├── ts2vec/
│   ├── subjects/
│   └── downstream/
└── survey_comparison/                   # Track A × Track B 突合・4象限・タイムライン (09章)
```

> **画像・数値仕様**:
> - PNG は解像度 `150–200 dpi`、日本語ラベルの文字化け防止フォント設定を共通化する（利用可能フォントの自動検出 + フォールバック）。
> - CSV は UTF-8（Excel 互換が必要な場合は `utf-8-sig` をオプション対応）。

## 3. CLI インタフェース想定

| 引数 | 必須 | 説明 |
| :--- | :-: | :--- |
| `--eval-dir` | 任意 | 評価データディレクトリ（デフォルト: `evaluation/data/windowed_hrv/15s`） |
| `--train-dir` | 任意 | 基準学習データ（デフォルト: `learning/hr_only/data/windowed/15s`） |
| `--model-dir` | 任意 | 本番モデル格納先（デフォルト: `learning/models/15s/production_p7a`） |
| `--ts2vec-pt` | 任意 | Visual TS2Vec `.pt`（デフォルト: `learning/hr_only/models/ts2vec_model_visual_15s.pt`） |
| `--survey-file` | 任意 | 事後アンケート回答ファイル（ローカル CSV/XLSX、B・D〜H 列のみ使用。未指定時は Track A と共通解析のみ実行） |
| `--survey-config` | 任意 | D/F/G(4段階)・H(3段階) 尺度およびセクション 1〜5 秒数マッピング設定 YAML/JSON |
| `--output-dir` | 任意 | レポート出力先ディレクトリ |
| `--tracks` | 任意 | `both` / `a` / `b`（デフォルト: アンケート指定時は `both`、未指定時は `a`） |
| `--stages` | 任意 | 実行ステージ選択（例: `all`, `preprocess`, `quality`, `shift`, `pls`, `corr`, `gmm`, `ts2vec`, `downstream`, `survey`） |
| `--attr-samples` | 任意 | IG/Saliency/時間遮蔽の対象サンプル数上限（デフォルト: 層化抽出 `300`, `0` で全件） |
| `--shap-samples` | 任意 | TreeSHAP の対象サンプル数上限（デフォルト: `0` = 全件実行） |
| `--num-threads` | 任意 | ローカル CPU 実行時の PyTorch スレッド数制御 |
| `--seed` | 任意 | 乱数シード固定（デフォルト: `42`） |

## 4. 推奨実装フェーズと優先度

| フェーズ | 内容 | 対応文書 |
| :--- | :--- | :--- |
| **Phase 1: 基盤・品質・標準化** | データ読込・Normalフィルタ・バリデーション・品質チェック・`offline_z`/`welford_z` 実装・分布ズレ比較 | 01, 02 |
| **Phase 2: コア内部解析（ユーザー最優先3項目）** | `pls_vis` 3ベクトル展開・相関マップ & 差分相関・GMM 判別寄与比較 & OOD/サブクラスタ | 03, 04, 05 |
| **Phase 3: TS2Vec 帰属 & 層別・下流解析** | `.pt`/`.onnx` 等価検証・潜在投影・時間活性・IG/Saliency/Occlusion・被験者/`experienced` 別サマリー・PI・SHAP（TreeSHAP/Meta 厳密寄与）・ドリフト・EMA・Meta ゲート | 06, 07, 08 |
| **Phase 4: アンケート統合** | `survey_adapter.py` / `survey_config.yaml` 実装・Track B 全ステージ実行・A1/A0/Intro_ref/R_ref 比較・D〜H 相関・タイムライン重畳 | 09 |

## 5. 受け入れ基準（完了定義）

1. Normal モード（`label in {0, 1}`）のみが処理され、`label == 2` が存在した場合は除外ログが残ること。
2. `pls_bio` および Vital TS2Vec `.pt` が解析対象から除外されていること。
3. 同一入力に対し、`.pt` と `.onnx` の出力差が `max_abs_diff <= 1e-5` であることを確認・記録できること。
4. 全主要解析が **`offline_z` / `welford_z` の2方式**、**全体 / 被験者別 / `experienced` (0/1) の3層別**、**Track A / Track B の2系統**で欠損エラーなく完走すること（単一クラス被験者でも例外停止しないこと）。
5. すべての Markdown レポートの主要数値が、出力された CSV / JSON から再現・照合可能であること。
6. `run_manifest.json` に使用データパス・モデルファイル・シード・実行オプションが記録され、再実行で同一結果が得られること。

## 6. 未確定事項（Open Questions / `[TBD]`）

- [ ] 評価データに `experienced=0` / `experienced=1` の両方が十分数含まれているか（データ取得・前処理後に確認。極端に少ない場合の群間検定の扱い）
- [ ] `preprocess_eval.py` 実行時の Firebase 接続確認および評価用 Normal モード対象件数・被験者数の確定

> **確定済み事項**: 評価データ出力先（`evaluation/data/`）、`preprocess/` 非変更ラッパー方式（`experienced` サイドカー＋`snr_db_mean`/`snr_db_min` 付与）、アンケート全選択肢（D/F/G: 4段階、H: 3段階、E: 5セクション＋「どのセクションも集中できなかった」）、TS2Vec ローカル CPU 実行＆効率重視設計、SHAP（`shap` dev 依存追加・RF/XGB TreeSHAP + Meta 線形厳密寄与・デフォルト全件実行）。
