# 04. 特徴量相関マップ解析要件

## 1. 目的

TS2Vec 埋め込み・PLS 成分・Visual 物理統計量・Vital 指標の間の関係構造を可視化し、
1. 潜在表現（`emb_vis`, `vis_pls_1..3`）の物理的意味付け、
2. モデル入力特徴量間の**多重共線性**の確認、
3. **学習データと評価データの関係構造の変化（相関崩壊・符号反転）**の検出

を行う。

## 2. 必須出力する相関マップ種別

すべての相関マップは原則として **Pearson $r$ と Spearman $\rho$ の両方**を計算可能とし、標準プロットは Pearson $r$（必要に応じて非線形・外れ値耐性確認として Spearman $\rho$ を併記）とする。

| # | 相関マップ | 行 × 列 | 主な確認ポイント |
| :-: | :--- | :--- | :--- |
| 1 | **TS2Vec 32d ↔ Visual 物理統計量 16d** | `32 × 16` | 各潜在次元が瞬目・頭部姿勢・視線角のどれに対応するか |
| 2 | **PLS 3d ↔ Visual 物理統計量 16d** | `3 × 16` | `vis_pls_1..3` の物理的意味（[`03_pls_analysis.md`](file:///home/shigure/pbl/evaluation/docs/03_pls_analysis.md) と連携） |
| 3 | **Visual Base 入力 19d 内部相関** | `19 × 19` | `vis_pls_1..3` と 16d 統計量間の冗長性・多重共線性（VIF も補助算出） |
| 4 | **Vital Base / GMM 入力 7d 内部相関** | `7 × 7` | HRV 標準化値 4d と絶対乖離度 `|z|` 3d の相関構造 |
| 5 | **Visual ↔ Vital モダリティ間相関** | `19 × 7` | 視覚系特徴と生体系特徴が独立か、共変しているか |
| 6 | **特徴量 ↔ 正解ラベル・モデル出力** | `26 × 6` | 全26特徴量 × (`y_video`, `y_survey`, `p_vis`, `p_vital`, `p_meta_2feat`, `p_meta_4feat`) |

## 3. 学習データ vs 評価データの差分相関マップ（必須）

上記 #1〜#5 の各相関行列について、以下を算出・可視化する。
$$\Delta \text{Corr} = \text{Corr}_{\text{eval}} - \text{Corr}_{\text{train}}$$

- **差分ヒートマップ**（発散カラーマップ: `-1.0`〜`+1.0`、`0` 中心）
- **絶対差ランキング表**: $|\Delta r|$ が大きい特徴量ペア Top-20（符号が反転したペアに警告フラグを付与）
- **行列類似度サマリー**: Train 相関行列と Eval 相関行列の上三角ベクトル同士の Pearson 相関 / Frobenius ノルム差（全体・`experienced=0`・`experienced=1`）

## 4. 層別・条件別の比較

- **Track A / Track B 別**: 集中区間のみ（`y=1`）と非集中区間のみ（`y=0`）の相関構造（タスク条件付き相関）
- **標準化モード別**: `offline_z` と `welford_z` での相関行列差（差分が大きいペアを抽出）
- **被験者別・`experienced` 別**:
  - `experienced=0` vs `experienced=1` の相関マップ差分
  - 各 `subjectId` における主要相関（例: `vis_pls_1..3` ↔ 物理統計量 16d）のばらつき（被験者別相関の標準偏差・符号反転件数）

## 5. 多重共線性・クラスタリング表示

- Visual 19d および Vital 7d について、階層的クラスタリング並び替え（Clustered Heatmap）オプションを提供する。
- 多重共線性指標として **VIF（Variance Inflation Factor）** を算出し、高い冗長性を持つ特徴量ペア（$|r| \ge 0.8$）を一覧化する。

## 6. 必須成果物

- `corr_ts2vec_vs_vis_stats.png` / `.csv`（`32 × 16`、Train / Eval / Diff）
- `corr_pls_vs_vis_stats.png` / `.csv`（`3 × 16`、Train / Eval / Diff）
- `corr_visual_19d.png` / `.csv`（`19 × 19`、Train / Eval / Diff）
- `corr_vital_7d.png` / `.csv`（`7 × 7`、Train / Eval / Diff）
- `corr_cross_modality.png` / `.csv`（`19 × 7`、Train / Eval / Diff）
- `corr_with_targets_and_preds.png` / `.csv`（Track A / Track B それぞれ）
- `corr_diff_top_pairs.csv`（$|\Delta r|$ 上位・符号反転ペア一覧）
- `collinearity_vif.csv`（Visual 19d / Vital 7d の VIF 一覧）
