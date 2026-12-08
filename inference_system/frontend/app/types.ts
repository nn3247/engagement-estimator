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

export type ServerWsMessage =
  | WsReadyMessage
  | WsStatusMessage
  | WsWarmupMessage
  | WsPredictionMessage
  | WsWarningMessage
  | WsErrorMessage
  | WsPongMessage;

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
  | "connecting"
  | "calibrating"
  | "warmup"
  | "visual_only"
  | "full_fusion"
  | "paused"
  | "reconnecting"
  | "error";

export type BackendWarmupState = "idle" | "warming" | "ready" | "error";
