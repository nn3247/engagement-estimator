# 09. 事後アンケート「集中した箇所」調査要件（Track B）

## 1. 目的

`data_collect_eval` の計測終了後に Google フォームで取得した事後アンケートでは、**講義動画視聴時の全体集中度・集中できたセクション（1〜5）・難易度・理解度・事前知識**が回答されている。本分析の目的は以下の3点である。

1. **Track B（主観集中セクション）の独立評価軸化**: 動画ラベル（Track A: `cnn=1 / relax=0`）とは独立に、`cnn.mp4` のセクション 1〜5 に対する選択／非選択を正解軸として PLS・GMM・TS2Vec・下流モデルの内部状態を再評価する。
2. **Track A × Track B の乖離解析**: `cnn.mp4` 内の「集中できたと選択されたセクション（A1）」と「選択されなかったセクション（A0）」の内部表現差を比較し、`relax.mp4`（Track A 負例リファレンス）との距離感を確認する。
3. **被験者レベルの主観評価（D, F, G, H）との関連調査**: 全体集中度・難易度・理解度・事前知識が、PLS/GMM/予測スコアおよび Track A×B 乖離とどう関係するかを記述統計中心に確認する。

## 2. 入力データ仕様（確定）

- **読み込み方式**: ローカルにエクスポート済みの CSV / XLSX ファイルを `--survey-file` で読み込む（XLSX の場合、対象シート名は `フォームの回答 1`）。
- **使用カラム**: **B 列および D〜H 列のみ**を使用する。**A 列・C 列・I 列以降は読み込み直後に破棄し、解析・出力には一切含めない。**
- **ヘッダ正規化**: 前後の空白・改行（例: `被験者ID\n`）を除去した上で列マッピングする。

| 列 | ヘッダ名 | 内部列名 | 型・内容 |
| :-: | :--- | :--- | :--- |
| **B** | `被験者ID` | `subjectId` | 10桁英数字。計測データの `subjectId` との結合キー |
| **D** | `講義動画視聴時の集中度について教えてください。` | `overall_focus` | 4段階リッカート尺度（1〜4点） |
| **E** | `講義動画中に最も集中できたと感じたセクションを教えてください。（複数選択可）` | `focused_sections` | カンマ区切り複数選択（セクション 1〜5＋該当なし選択肢） |
| **F** | `講義動画の難易度について教えてください。` | `difficulty` | 4段階リッカート尺度（1〜4点） |
| **G** | `講義動画の内容は理解できましたか` | `comprehension` | 4段階リッカート尺度（1〜4点） |
| **H** | `講義動画の内容について知っていましたか` | `prior_knowledge` | **3段階**リッカート尺度（1〜3点） |

> **セキュリティ・プライバシー配慮**: 出力レポートや CSV には使用対象列（B, D〜H）から派生した情報のみを出力し、不要列は保持しない。

## 3. 尺度マッピング（D, F, G, H・確定）

公開アンケートフォームで確認した全選択肢に基づき、外出し設定ファイル（`survey_config.yaml`）に定義する。

### 3.1 確定マッピング
| 内部列名 | 尺度 | 選択肢テキスト ➔ スコア |
| :--- | :-: | :--- |
| **`overall_focus` (D)** | 4段階 | `とても集中できた`: `4` / `どちらかと言えば集中できた`: `3` / `どちらかと言えば集中できなかった`: `2` / `全く集中できなかった`: `1` |
| **`difficulty` (F)** | 4段階 | `とても難しかった`: `4` / `どちらかと言えば難しかった`: `3` / `どちらかと言えば簡単だった`: `2` / `とても簡単だった`: `1` |
| **`comprehension` (G)** | 4段階 | `完全に理解できた`: `4` / `少し理解できた`: `3` / `あまり理解できなかった`: `2` / `全く理解できなかった`: `1` |
| **`prior_knowledge` (H)** | **3段階** | `知っていた`: `3` / `少し知っていた`: `2` / `知らなかった`: `1` |

- **未定義テキストの扱い**: 設定ファイルに未登録の回答文字列が出現した場合は例外停止せず、**警告ログを出力して `*_score = NaN` としつつ `*_raw`（原値文字列）を保持**する。

## 4. セクション 1〜5 と動画時刻（秒）のマッピング

基準ソース: [`inference_system/frontend/app/data/cnn_transcript.json`](file:///home/shigure/pbl/inference_system/frontend/app/data/cnn_transcript.json)（`durationSec: 435`）

| アンケート選択肢（カラム E） | JSON `sectionId` | JSON `title` | 開始秒 | 終了秒 | 秒数 | Track B 扱い |
| :--- | :--- | :--- | ---: | ---: | ---: | :--- |
| *(選択肢なし)* | `sec-00` | イントロダクション・アジェンダ | 0 | 75 | 75s | **対象外 (`NaN`)** |
| `1. 画像認識への導入` | `sec-01` | セクション1：画像認識への導入 〜エンジニアリング上の課題を理解する〜 | 75 | 111 | 36s | 選択=`1` / 非選択=`0` |
| `2. CNNのコア概念` | `sec-02` | セクション2：CNNのコア概念 〜最適化による効率化〜 | 112 | 170 | 58s | 選択=`1` / 非選択=`0` |
| `3. メカニズムの深堀り` | `sec-03` | セクション3：メカニズムの深掘り 〜レイヤーごとの処理〜 | 171 | 296 | 125s | 選択=`1` / 非選択=`0` |
| `4. 実社会での応用例` | `sec-04` | セクション4：実世界での応用例 〜アルゴリズムから産業へ〜 | 297 | 361 | 64s | 選択=`1` / 非選択=`0` |
| `5. まとめ` | `sec-05` | セクション5：まとめ 〜3つの重要なポイント〜 | 361 | 431 | 70s | 選択=`1` / 非選択=`0` |
| `どのセクションも集中できなかった` | *(全セクション)* | — | — | — | — | **`sec-01`〜`sec-05` をすべて `0`（非選択）に設定** |
| *(末尾アウトロ)* | — | — | 431 | 435 | 4s | **対象外 (`NaN`)**（`preprocess` でも末尾 4s はトリム） |

### 4.1 実装上の正規化・境界ルール
1. **表記揺れ吸収**: アンケート選択肢は `深堀り` / `実社会での応用例`、JSON は `深掘り` / `実世界での応用例` であるため、**先頭番号（`1.`〜`5.`）をキーに `sec-01`〜`sec-05` へ正規化**し、設定ファイルでマッピングを明示保持する。
2. **「どのセクションも集中できなかった」の矛盾チェック**: 当該選択肢単独なら `sec-01..05` をすべて `0` とする。**もし `1.`〜`5.` と同時選択されていた場合は矛盾回答として警告ログを出力し、`survey_conflict_flag=True` を記録した上で「該当なし」を優先して全 `0`（または設定で切替可）とする。**
2. **1秒ギャップの扱い**: JSON 上で `sec-01`→`sec-02`（111–112s）、`sec-02`→`sec-03`（170–171s）、`sec-03`→`sec-04`（296–297s）に 1 秒の隙間があるため、ウィンドウ紐付け時は `[startSec, next_startSec)` の連続区間（`sec-01`: `[75, 112)`, `sec-02`: `[112, 171)`, `sec-03`: `[171, 297)`, `sec-04`: `[297, 361)`, `sec-05`: `[361, 431]`）として扱う（設定ファイルで変更可）。
3. **`preprocess` のトリミング規約との整合**: [`window_generator.py`](file:///home/shigure/pbl/preprocess/windowing/window_generator.py) / [`trim_margins.py`](file:///home/shigure/pbl/preprocess/windowing/trim_margins.py) により、`label=1` (`cnn.mp4`) は**冒頭 15s・末尾 4s**、`label=0` (`relax.mp4`) は**冒頭 15s** が除外される。したがって `sec-00` 冒頭と `431–435s` は元々ウィンドウ外となる。

## 5. Track B（`y_survey`）のウィンドウ割り当てルール

[`preprocess/windowing/window_generator.py`](file:///home/shigure/pbl/preprocess/windowing/window_generator.py#L345-L360) と同じ **0.5 多数決ルール** を適用する。

- **対象範囲**: `cnn.mp4` (`label == 1`) のうち **`sec-01`〜`sec-05` に属するフレームを含むウィンドウのみ**を Track B 評価対象とする。**`sec-00`（0–75s）および `relax.mp4`（`label == 0`）は `y_survey = NaN`（Track B 対象外）**とする。
- **フレーム単位マッピング**: 各時刻 $t$ が被験者の選択セクションに含まれれば `1.0`、非選択セクション（`sec-01..05` 内）なら `0.0`、範囲外（`sec-00`, `431s+`, `relax.mp4`）なら `NaN` とする。
- **ウィンドウ集計（`preprocess` 準拠）**:
  - `survey_overlap_ratio`: ウィンドウ内で有効範囲（`sec-01..05`）に属するフレーム割合（`0.0〜1.0`）
  - `y_survey_mean`: 有効フレーム上の選択ラベル平均（`survey_overlap_ratio == 0` の場合は `NaN`）
  - `y_survey`: `y_survey_mean >= 0.5` なら `1`、未満なら `0`（有効フレームなしは `NaN`）
  - `survey_section_ids`: ウィンドウに重なるセクション ID 一覧（例: `sec-02`, `sec-02|sec-03`）
- **アダプタ出力列**: `subjectId`, `start_time`, `end_time`, `y_survey_mean`, `y_survey`, `survey_overlap_ratio`, `survey_section_ids`, `overall_focus_raw/score`, `difficulty_raw/score`, `comprehension_raw/score`, `prior_knowledge_raw/score`

> **感度確認**: 境界跨ぎウィンドウ（`survey_overlap_ratio < 1.0` または `0 < y_survey_mean < 1`）を除外した「純粋セクションウィンドウのみ」の指標も補助比較表として出力する。

## 6. 必須解析項目

### 6.1 アンケート回答の基礎統計・突合レポート
- 計測データとアンケート回答の**結合率**（一致件数・計測のみ・アンケートのみ）
- セクション 1〜5 ごとの**選択人数・選択率ヒートマップ**（被験者 × `sec-01..05`）
- `experienced=0` vs `experienced=1` での D/F/G/H 分布とセクション選択傾向の比較

### 6.2 Track A × Track B クロス集計と乖離比較
`relax.mp4` は Track B で対象外（`NaN`）のため、`cnn.mp4` 内の **A1 vs A0** を主比較とし、`sec-00`（イントロ）と `relax.mp4` をリファレンス枠として並置する。

| 群 | `y_video` (Track A) | `y_survey` (Track B) / 区分 | 解釈 |
| :--- | :-: | :--- | :--- |
| **A1** | `1` (cnn) | `1` (選択セクション) | 最も集中できたと申告された講義区間 |
| **A0** | `1` (cnn) | `0` (非選択セクション) | 非選択の講義区間（相対的な低集中／通常聴講区間） |
| **Intro_ref** | `1` (cnn) | `NaN` (`sec-00`: 0–75s) | イントロ参考枠 |
| **R_ref** | `0` (relax) | `NaN` (`relax.mp4`) | Track A 負例リファレンス |

上記4群それぞれについて、以下を比較・可視化する。
- `vis_pls_1..3` の分布（**A1 vs A0 で差が出るか**が最重要チェックポイント）
- `gmm_visual` / `gmm_vital` の事後確率（`y_soft_vis`, `y_soft_vital`）、対数尤度、`gmm_1` サブクラスタ帰属比率
- Visual 物理統計量（`ear_ratio`, `head_movement_var`, `gaze_movement_var`）および HRV 指標（`hrv_rmssd`, `hrv_sdnn`, `bpm_base_mean`）
- TS2Vec 潜在表現の分布および 6ch 帰属比率
- 下流モデル予測値（`p_vis_ema`, `p_vital_ema`, `p_meta_2feat_ema`, `p_meta_4feat_ema`）、SHAP 寄与プロファイル（`A1` vs `A0` 乖離の代表 Waterfall を含む）、および閾値 `0.5175` での判定率
- Track A（`cnn` vs `relax`）と Track B（`A1` vs `A0`）での評価指標差（ROC-AUC, Cohen's $d$, Balanced Acc）

### 6.3 D・F・G・H（全体集中度・難易度・理解度・事前知識）とモデル内部状態の関連
被験者単位で以下を記述統計・散布図・相関表（Spearman $\rho$ / Pearson $r$）として出力する。
- D (`overall_focus_score`) × モデル平均予測値（`p_vis_ema`, `p_vital_ema`, `p_meta_4feat_ema` の `cnn.mp4` 平均および `cnn - relax` 差）、`vis_pls_1..3` の Cohen's $d$、Track A AUC
- F (`difficulty_score`) / G (`comprehension_score`) / H (`prior_knowledge_score`) × 予測値・PLS/GMM 尤度・Track A×B 乖離（`A1 - A0` 差）
- **少数被験者への配慮**: アンケート回答数が少ない段階（例: $N=5$ 程度）では検定の検出力が低いため、**個別ドットプロット・表・効果量（記述統計）を主**とし、p 値は参考値に留める旨をレポートに明記する。

### 6.4 動画時間軸タイムライン重畳可視化
- `cnn.mp4` 時間軸（`0–435s`、セクション境界縦線・ラベル付き）に沿って、以下を上下段に揃えて描画する。
  - 上段: 全被験者のセクション選択率（`sec-01..05` ステップ表示）
  - 中段: `vis_pls_1..3` 平均＋IQR 帯
  - 下段: `p_vis_ema` / `p_vital_ema` / `p_meta_4feat_ema` 平均＋IQR 帯
- 被験者個別のタイムライン図も出力し、本人が選択したセクション区間を背景ハイライトする。

## 7. 必須成果物

- `survey_join_summary.csv`（結合状況・未結合 `subjectId` 一覧）
- `survey_section_selection_heatmap.png`（被験者 × セクション 1〜5 選択状況）
- `survey_likert_vs_model.csv` / `.png`（D・F・G・H × 被験者別モデル指標の相関・ドットプロット）
- `track_a_vs_b_crosstab.csv`（A1 / A0 / Intro_ref / R_ref の件数・比率・全モデル内部統計量比較）
- `track_a_vs_b_internal_comparison.png`（4群での PLS / GMM / 物理量 / 予測値比較）
- `track_a_vs_b_metrics_delta.csv`（Track A vs Track B 評価指標差分表）
- `timeline_survey_vs_model.png`（動画時間軸上のセクション選択率 vs PLS / 予測スコア重畳、全体 & 被験者別）
- `survey_analysis_report.md`（主観集中箇所・D〜H 指標とモデル挙動の考察レポート）
