// ============================================================
// app/types.ts
// リアルタイム集中度推論システム共通型定義
// ============================================================

export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** 推論サーバーへ送信する rPPG 領域平均 RGB（通信削減仕様） */
export interface RppgRegionAverages {
  leftCheek: RGB;
  rightCheek: RGB;
  bothCheeks: RGB;
}

export interface RawLandmarkCoord {
  x: number;
  y: number;
  z: number;
}

export const FACE_MESH_LANDMARK_COUNT = 468;

/** 抜粋20特徴点ランドマーク座標 */
export interface LandmarkPoints {
  ear: {
    "lm[362]": RawLandmarkCoord;
    "lm[133]": RawLandmarkCoord;
    "lm[384]": RawLandmarkCoord;
    "lm[157]": RawLandmarkCoord;
    "lm[385]": RawLandmarkCoord;
    "lm[158]": RawLandmarkCoord;
    "lm[386]": RawLandmarkCoord;
    "lm[159]": RawLandmarkCoord;
    "lm[263]": RawLandmarkCoord;
    "lm[33]": RawLandmarkCoord;
    "lm[373]": RawLandmarkCoord;
    "lm[144]": RawLandmarkCoord;
    "lm[374]": RawLandmarkCoord;
    "lm[145]": RawLandmarkCoord;
    "lm[380]": RawLandmarkCoord;
    "lm[153]": RawLandmarkCoord;
  };
  headPose: {
    "lm[4]": RawLandmarkCoord;
    "lm[10]": RawLandmarkCoord;
  };
  gaze: {
    "lm[473]": RawLandmarkCoord;
    "lm[468]": RawLandmarkCoord;
  };
}

/** WebSocket frames 配列内の1フレーム（requirement.md 4.2 準拠） */
export interface InferenceFramePayload {
  time: number;
  client_epoch_ms: number;
  client_perf_ms: number;
  rppg: RppgRegionAverages | null;
  landmarks: LandmarkPoints | null;
  landmark_centroid: RawLandmarkCoord | null;
}

/** 前処理済み視覚特徴量スナップショット */
export interface VisualFeaturesSnapshot {
  ear_ratio: number | null;
  head_pitch_diff: number | null;
  head_yaw_diff: number | null;
  head_roll_diff: number | null;
  gaze_v_deg_diff: number | null;
  gaze_h_deg_diff: number | null;
}

/** Server -> Client WebSocket メッセージ */
export interface WsReadyMessage {
  type: "ready";
  session_id: string;
  uid: string;
  window_sec: number;
  warmup_sec: number;
  full_fusion_sec: number;
  stride_sec: number;
}

export interface WsStatusMessage {
  type: "status";
  status: string;
  total_paused_ms: number;
}

export interface WsWarmupMessage {
  type: "warmup";
  elapsed_sec: number;
  required_sec: number;
}

export interface DecisionMakerDiagnostics {
  refresh_score_pct: number;
  continue_score_pct: number;
  low_focus_ratio_pct: number;
  low_ear_ratio_pct: number;
  distracted_ratio_pct: number;
  warmup_grace_remaining_sec: number;
  cooldown_remaining_sec: number;
  selected_summary_category: SessionSummaryMessageId;
  summary_category_scores_pct: Record<SessionSummaryMessageId, number>;
}

export interface WsPredictionMessage {
  type: "prediction";
  time: number;
  inference_mode: "visual_only" | "full_fusion";
  concentration_score: number;
  is_concentrated: boolean;
  threshold: number;
  bpm: number | null;
  details: {
    visual_score: number;
    vital_score: number | null;
    valid_frame_ratio: number;
    snr_db?: number | null;
    raw_bpm?: number | null;
    features: VisualFeaturesSnapshot;
  };
  inference_ms: number;
  decision_diagnostics?: DecisionMakerDiagnostics | null;
}

export interface WsWarningMessage {
  type: "warning";
  code: string;
  message: string;
}

export interface WsErrorMessage {
  type: "error";
  code: string;
  message: string;
}

export interface WsPongMessage {
  type: "pong";
  timestamp_ms: number | null;
}

export interface WsRefreshSuggestionMessage {
  type: "refresh_suggestion";
  reason_code: string;
  reason_summary: string;
  dm_score: number;
  message: string;
  recommended_break_sec: number;
  cooldown_sec: number;
}

export type SessionSummaryMessageId =
  | "refresh_recovery"
  | "high_focus_sustained"
  | "second_half_rally"
  | "second_half_fatigue"
  | "paced_or_distracted";

export interface WsSessionSummaryStats {
  mean_concentration_pct: number;
  concentrated_ratio_pct: number;
  second_half_delta: number;
  refresh_count: number;
}

export interface WsSessionSummaryMessage {
  type: "session_summary";
  message_id: SessionSummaryMessageId;
  message: string;
  summary_stats: WsSessionSummaryStats;
}

export type ServerWsMessage =
  | WsReadyMessage
  | WsStatusMessage
  | WsWarmupMessage
  | WsPredictionMessage
  | WsWarningMessage
  | WsErrorMessage
  | WsPongMessage
  | WsRefreshSuggestionMessage
  | WsSessionSummaryMessage;

/** グラフ描画用の時系列1点 */
export interface ChartPoint {
  time: number;
  inference_mode: "visual_only" | "full_fusion";
  concentration_score: number;
  is_concentrated: boolean;
  threshold: number;
  visual_score: number;
  vital_score: number | null;
  bpm: number | null;
  valid_frame_ratio: number;
  ear_ratio: number | null;
  head_pitch_diff: number | null;
  head_yaw_diff: number | null;
  head_roll_diff: number | null;
  gaze_v_deg_diff: number | null;
  gaze_h_deg_diff: number | null;
  inference_ms: number;
}

/** 手動・再測定CSV エクスポート用ログ行（requirement.md 3.1.8 固定16カラム準拠、bpm列には非マスクの実測raw_bpmを出力） */
export interface VerificationLogRow extends ChartPoint {
  raw_bpm?: number | null;
}

export type SessionPhase =
  | "idle"
  | "camera_ready"
  | "connecting"
  | "calibrating"
  | "warmup"
  | "visual_only"
  | "full_fusion"
  | "paused"
  | "finished"
  | "error";

export type BackendWarmupState = "idle" | "warming" | "ready" | "error";

// ------------------------------------------------------------
// アシスト画面用 講義動画・文字起こし・4択クイズ JSON 型定義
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
