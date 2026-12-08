// ============================================================
// lib/csvExport.ts
// 検証ログ CSV エクスポート（CSV 固定16カラム、手動ダウンロード＆再測定時自動保存用）
// ============================================================

import type { VerificationLogRow } from "../types";

export const VERIFICATION_CSV_COLUMNS = [
  "time",
  "inference_mode",
  "concentration_score",
  "is_concentrated",
  "threshold",
  "visual_score",
  "vital_score",
  "bpm",
  "valid_frame_ratio",
  "ear_ratio",
  "head_pitch_diff",
  "head_yaw_diff",
  "head_roll_diff",
  "gaze_v_deg_diff",
  "gaze_h_deg_diff",
  "inference_ms",
] as const satisfies readonly (keyof VerificationLogRow)[];

function formatCsvValue(val: unknown): string {
  if (val === null || val === undefined) {
    return "";
  }
  if (typeof val === "number" && !Number.isFinite(val)) {
    return "";
  }
  const str = String(val);
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildVerificationCsv(rows: readonly VerificationLogRow[]): string {
  const header = VERIFICATION_CSV_COLUMNS.join(",");
  const lines = rows.map((row) =>
    VERIFICATION_CSV_COLUMNS.map((col) =>
      formatCsvValue(
        col === "bpm" && row.raw_bpm !== undefined ? row.raw_bpm : row[col]
      )
    ).join(",")
  );
  return [header, ...lines].join("\n");
}

export function downloadVerificationCsv(
  rows: readonly VerificationLogRow[],
  filenamePrefix = "concentration_verification_log"
): void {
  if (rows.length === 0) return;
  const csvBody = buildVerificationCsv(rows);
  const bom = "\uFEFF";
  const blob = new Blob([bom + csvBody], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);

  const now = new Date();
  const ts = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${filenamePrefix}_${ts}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
