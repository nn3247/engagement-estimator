// ============================================================
// tetris/app/types.ts
// テトリス実験・生体計測で使用する共通型定義
// ============================================================

/** RGB値 */
export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** rPPG用RGB計測データ（頬12点 + 左右・全体の平均） */
export interface RppgMetrics {
  // 左頬（LEFT_CHEEK_IDXS）
  lm330: RGB;
  lm347: RGB;
  lm348: RGB;
  lm280: RGB;
  lm266: RGB;
  lm425: RGB;

  // 右頬（RIGHT_CHEEK_IDXS）
  lm101: RGB;
  lm118: RGB;
  lm119: RGB;
  lm50: RGB;
  lm36: RGB;
  lm205: RGB;

  // 平均RGB
  leftCheek:  RGB;  // 左頬6点の平均
  rightCheek: RGB;  // 右頬6点の平均
  bothCheeks: RGB;  // 全12点の平均
}

/** MediaPipeランドマーク1点（生座標・小数点第5位まで丸め） */
export interface RawLandmarkCoord {
  x: number;
  y: number;
  z: number;
}

/** MediaPipe顔メッシュのランドマーク数（虹彩除く） */
export const FACE_MESH_LANDMARK_COUNT = 468;

/** JSON送信用ランドマーク座標（抜粋20特徴点） */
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
    "lm[33]":  RawLandmarkCoord;
    "lm[373]": RawLandmarkCoord;
    "lm[144]": RawLandmarkCoord;
    "lm[374]": RawLandmarkCoord;
    "lm[145]": RawLandmarkCoord;
    "lm[380]": RawLandmarkCoord;
    "lm[153]": RawLandmarkCoord;
  };
  headPose: {
    "lm[4]":  RawLandmarkCoord;
    "lm[10]": RawLandmarkCoord;
  };
  gaze: {
    "lm[473]": RawLandmarkCoord;
    "lm[468]": RawLandmarkCoord;
  };
}

/** キャリブレーション統計 */
export interface CalibrationStats {
  durationSec:   number;
  frameCount:    number;
  /** 抜粋20特徴点それぞれのキャリブレーション期間平均座標 */
  meanLandmarks: LandmarkPoints;
}

/** 計測データの1フレーム分 */
export interface CapturedFrame {
  time: number;
  clientEpochMs: number;
  clientPerfMs: number;
  /** タスクラベル（3: テトリスプレイ中） */
  label: 3;
  rppg: RppgMetrics | null;
  landmarks: LandmarkPoints | null;
  landmarkCentroid: RawLandmarkCoord | null;
}

/** Unity テトリスから受信する1プレイ分の結果データ (AGENT.md 仕様準拠) */
export interface TetrisGameResult {
  score: number;
  linesCleared: number;
  playTime: number;
  reason: string;
}

/** ダウンロード用JSONファイルの構造 */
export interface TetrisMeasurementExport {
  clientCreatedAtMs: number;
  timestamp: string;
  task: "tetris";
  durationSec: number;
  frameCount: number;
  calibration?: CalibrationStats;
  tetrisResult: TetrisGameResult | null;
  tetrisResults: TetrisGameResult[];
  data: CapturedFrame[];
}

/** 状態フェーズ */
export type MeasurementPhase = "idle" | "calibrating" | "playing" | "completed";
