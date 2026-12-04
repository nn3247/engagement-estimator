// ============================================================
// tetris/app/lib/download.ts
// 計測データをCSV（および補助JSON）ファイルとしてローカルにダウンロードするユーティリティ
// ============================================================

import type {
  CalibrationStats,
  CapturedFrame,
  LandmarkPoints,
  RppgMetrics,
  TetrisGameResult,
  TetrisMeasurementExport,
} from "../types";

const RPPG_KEYS: (keyof RppgMetrics)[] = [
  "lm330",
  "lm347",
  "lm348",
  "lm280",
  "lm266",
  "lm425",
  "lm101",
  "lm118",
  "lm119",
  "lm50",
  "lm36",
  "lm205",
  "leftCheek",
  "rightCheek",
  "bothCheeks",
];

const EAR_LANDMARK_IDS: { key: keyof LandmarkPoints["ear"]; id: string }[] = [
  { key: "lm[362]", id: "362" },
  { key: "lm[133]", id: "133" },
  { key: "lm[384]", id: "384" },
  { key: "lm[157]", id: "157" },
  { key: "lm[385]", id: "385" },
  { key: "lm[158]", id: "158" },
  { key: "lm[386]", id: "386" },
  { key: "lm[159]", id: "159" },
  { key: "lm[263]", id: "263" },
  { key: "lm[33]",  id: "33" },
  { key: "lm[373]", id: "373" },
  { key: "lm[144]", id: "144" },
  { key: "lm[374]", id: "374" },
  { key: "lm[145]", id: "145" },
  { key: "lm[380]", id: "380" },
  { key: "lm[153]", id: "153" },
];

const HEAD_POSE_LANDMARK_IDS: { key: keyof LandmarkPoints["headPose"]; id: string }[] = [
  { key: "lm[4]",  id: "4" },
  { key: "lm[10]", id: "10" },
];

const GAZE_LANDMARK_IDS: { key: keyof LandmarkPoints["gaze"]; id: string }[] = [
  { key: "lm[473]", id: "473" },
  { key: "lm[468]", id: "468" },
];

/** data_collect_eval (preprocess/data/raw/*.csv) と完全一致する112列ヘッダー */
export const MEASUREMENT_CSV_HEADERS: string[] = [
  "time",
  "clientEpochMs",
  "clientPerfMs",
  "label",
  ...RPPG_KEYS.flatMap((key) => [`rppg_${key}_r`, `rppg_${key}_g`, `rppg_${key}_b`]),
  ...EAR_LANDMARK_IDS.flatMap(({ id }) => [`lm_ear_${id}_x`, `lm_ear_${id}_y`, `lm_ear_${id}_z`]),
  ...HEAD_POSE_LANDMARK_IDS.flatMap(({ id }) => [
    `lm_headPose_${id}_x`,
    `lm_headPose_${id}_y`,
    `lm_headPose_${id}_z`,
  ]),
  ...GAZE_LANDMARK_IDS.flatMap(({ id }) => [`lm_gaze_${id}_x`, `lm_gaze_${id}_y`, `lm_gaze_${id}_z`]),
  "centroid_x",
  "centroid_y",
  "centroid_z",
];

/** ランダム英数字文字列生成 */
function generateRandomString(length: number): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let result = "";
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

/** ファイル名用タイムスタンプ生成 (YYYYMMDD_HHMMSS) */
function createTimestampSuffix(): string {
  const now = new Date();
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/** CSVセル値のシリアライズ */
function formatCsvValue(value: number | string | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "";
  }
  const str = String(value);
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** CapturedFrame を data_collect_eval 互換の112列CSV文字列に変換する */
export function buildMeasurementCsv(frames: CapturedFrame[]): string {
  const lines: string[] = [MEASUREMENT_CSV_HEADERS.join(",")];

  for (const frame of frames) {
    const rppg = frame.rppg;
    const lm = frame.landmarks;
    const centroid = frame.landmarkCentroid;

    const cells: Array<number | string | null | undefined> = [
      frame.time,
      frame.clientEpochMs,
      frame.clientPerfMs,
      frame.label,
    ];

    for (const key of RPPG_KEYS) {
      const rgb = rppg?.[key];
      cells.push(rgb?.r, rgb?.g, rgb?.b);
    }

    for (const { key } of EAR_LANDMARK_IDS) {
      const coord = lm?.ear?.[key];
      cells.push(coord?.x, coord?.y, coord?.z);
    }

    for (const { key } of HEAD_POSE_LANDMARK_IDS) {
      const coord = lm?.headPose?.[key];
      cells.push(coord?.x, coord?.y, coord?.z);
    }

    for (const { key } of GAZE_LANDMARK_IDS) {
      const coord = lm?.gaze?.[key];
      cells.push(coord?.x, coord?.y, coord?.z);
    }

    cells.push(centroid?.x, centroid?.y, centroid?.z);
    lines.push(cells.map(formatCsvValue).join(","));
  }

  return lines.join("\n") + "\n";
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 計測データをCSVファイルとしてローカルにダウンロードする
 */
export function downloadMeasurementCsv(
  frames: CapturedFrame[],
  fileName?: string
): string {
  const csvString = buildMeasurementCsv(frames);
  const blob = new Blob([csvString], { type: "text/csv;charset=utf-8" });
  const targetName =
    fileName ?? `tetris_${createTimestampSuffix()}_${generateRandomString(6)}.csv`;

  triggerBlobDownload(blob, targetName);
  return targetName;
}

/**
 * 計測データ（キャリブレーション・Tetris結果含む）をJSONファイルとしてダウンロードする
 */
export function downloadMeasurementJson(
  frames: CapturedFrame[],
  calibration?: CalibrationStats,
  tetrisResults: TetrisGameResult[] = []
): string {
  const clientCreatedAtMs = Date.now();
  const dateStr = new Date().toISOString();
  const durationSec = frames.length > 0 ? frames[frames.length - 1].time : 0;
  const latestResult = tetrisResults.length > 0 ? tetrisResults[tetrisResults.length - 1] : null;

  const exportData: TetrisMeasurementExport = {
    clientCreatedAtMs,
    timestamp: dateStr,
    task: "tetris",
    durationSec: parseFloat(durationSec.toFixed(3)),
    frameCount: frames.length,
    calibration,
    tetrisResult: latestResult,
    tetrisResults,
    data: frames,
  };

  const jsonString = JSON.stringify(exportData, null, 2);
  const blob = new Blob([jsonString], { type: "application/json" });
  const fileName = `tetris_${createTimestampSuffix()}_${generateRandomString(6)}.json`;

  triggerBlobDownload(blob, fileName);
  return fileName;
}
