// ============================================================
// components/HeaderBar.tsx
// コンパクトヘッダー（全PC画面サイズでの1画面収容対応・シグナル品質・CSV出力）
// ============================================================

"use client";

import React from "react";
import type { BackendWarmupState, SessionPhase } from "../types";
import { formatElapsedMmSs } from "./charts/chartUtils";

interface HeaderBarProps {
  phase: SessionPhase;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  validFrameRatio: number | null;
  latestSnrDb: number | null;
  backendWarmupState: BackendWarmupState;
  logCount: number;
  elapsedSec: number;
  onExportCsv: () => void;
}

type BadgeTone = "idle" | "active" | "warn" | "error";

const BADGE_TONE_CLASSES: Record<BadgeTone, string> = {
  idle: "bg-[#F1F5F9] text-[#475569]",
  active: "bg-[#ECFDF5] text-[#047857]",
  warn: "bg-[#FFFBEB] text-[#B45309]",
  error: "bg-[#FFF1F2] text-[#BE123C]",
};

const PHASE_LABELS: Record<
  SessionPhase,
  { text: string; tone: BadgeTone; dotColor: string; pulse?: boolean }
> = {
  idle: {
    text: "待機",
    tone: "idle",
    dotColor: "bg-[#94A3B8]",
  },
  connecting: {
    text: "接続中",
    tone: "active",
    dotColor: "bg-[#059669]",
    pulse: true,
  },
  calibrating: {
    text: "キャリブレーション中",
    tone: "active",
    dotColor: "bg-[#059669]",
    pulse: true,
  },
  warmup: {
    text: "ウォームアップ中",
    tone: "warn",
    dotColor: "bg-[#D97706]",
    pulse: true,
  },
  visual_only: {
    text: "暫定推論中 (Visual)",
    tone: "active",
    dotColor: "bg-[#059669]",
  },
  full_fusion: {
    text: "推論中 / 接続済み",
    tone: "active",
    dotColor: "bg-[#059669]",
  },
  paused: {
    text: "停止中（再開可）",
    tone: "warn",
    dotColor: "bg-[#D97706]",
  },
  error: {
    text: "エラー",
    tone: "error",
    dotColor: "bg-[#E11D48]",
  },
};

export default function HeaderBar({
  phase,
  isCameraPaused,
  pauseRemainingSec,
  isFaceDetected,
  validFrameRatio,
  latestSnrDb,
  backendWarmupState,
  logCount,
  elapsedSec,
  onExportCsv,
}: HeaderBarProps) {
  const badge = PHASE_LABELS[phase];
  const isStreaming =
    phase === "calibrating" ||
    phase === "warmup" ||
    phase === "visual_only" ||
    phase === "full_fusion";
  const isInferring = phase === "visual_only" || phase === "full_fusion";

  const faceStatusLabel = isCameraPaused
    ? "一時停止"
    : !isStreaming
      ? "待機"
      : isFaceDetected
        ? "安定"
        : "未検出";
  const faceTone: BadgeTone = isCameraPaused
    ? "warn"
    : !isStreaming
      ? "idle"
      : isFaceDetected
        ? "active"
        : "error";

  const hasValidSnr =
    latestSnrDb !== null &&
    Number.isFinite(latestSnrDb) &&
    latestSnrDb > -90.0;

  let rppgStatusLabel = "待機";
  let rppgTone: BadgeTone = "idle";
  if (isCameraPaused) {
    rppgStatusLabel = "一時停止";
    rppgTone = "warn";
  } else if (isInferring) {
    if (!hasValidSnr) {
      rppgStatusLabel = "算出不可";
      rppgTone = "idle";
    } else if (latestSnrDb >= 3.0) {
      rppgStatusLabel = "良好";
      rppgTone = "active";
    } else if (latestSnrDb >= 0.0) {
      rppgStatusLabel = "注意";
      rppgTone = "warn";
    } else {
      rppgStatusLabel = "不良";
      rppgTone = "error";
    }
  }

  const apiLabel =
    backendWarmupState === "ready"
      ? "稼働中"
      : backendWarmupState === "warming"
        ? "準備中"
        : "待機";
  const apiTone: BadgeTone =
    backendWarmupState === "ready"
      ? "active"
      : backendWarmupState === "warming"
        ? "warn"
        : "idle";

  return (
    <header className="shrink-0 w-full bg-[#FFFFFF] border-b border-[#E2E8F0] px-3 sm:px-4 py-2 z-40 text-[#0F172A]">
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2.5">
        {/* Left: Brand Title & Session Status Badge */}
        <div className="flex items-center gap-2.5">
          <h1 className="text-[14px] sm:text-[15px] font-bold tracking-tight text-[#0F172A] whitespace-nowrap">
            リアルタイム集中度モニタリング
          </h1>

          <span
            className={`px-2 py-0.5 rounded-[6px] text-[11px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${BADGE_TONE_CLASSES[badge.tone]}`}
          >
            <span
              className={`w-[6px] h-[6px] rounded-full ${badge.dotColor} ${
                badge.pulse ? "animate-pulse" : ""
              }`}
            />
            {badge.text}
          </span>
        </div>

        {/* Center: Unified Status Badges & Elapsed Time */}
        <div
          className="flex flex-wrap items-center gap-1.5 text-[11px]"
          aria-label="計測ステータス"
        >
          <span
            className={`hidden xl:inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] font-medium whitespace-nowrap ${BADGE_TONE_CLASSES[faceTone]}`}
          >
            <span>顔トラッキング: {faceStatusLabel}</span>
            {validFrameRatio !== null && (
              <span className="text-[10px] font-mono tabular-nums opacity-80">
                ({(validFrameRatio * 100).toFixed(0)}%)
              </span>
            )}
          </span>

          <span
            className={`hidden xl:inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] font-medium whitespace-nowrap ${BADGE_TONE_CLASSES[rppgTone]}`}
          >
            <span>rPPG: {rppgStatusLabel}</span>
            {hasValidSnr && (
              <span className="text-[10px] font-mono tabular-nums opacity-80">
                SNR {latestSnrDb.toFixed(1)} dB
              </span>
            )}
          </span>

          <span
            className={`hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] font-medium whitespace-nowrap ${BADGE_TONE_CLASSES[apiTone]}`}
          >
            API: {apiLabel}
          </span>

          <span className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[6px] bg-[#F1F5F9] text-[#475569] font-medium whitespace-nowrap">
            <span>経過</span>
            <span className="font-semibold font-mono tabular-nums text-[#0F172A]">
              {formatElapsedMmSs(elapsedSec)}
            </span>
            {isCameraPaused && (
              <span className="text-[10px] text-[#B45309] font-mono tabular-nums">
                (残り {formatElapsedMmSs(pauseRemainingSec)})
              </span>
            )}
          </span>
        </div>

        {/* Right: Manual CSV export button */}
        <div className="flex items-center">
          <button
            type="button"
            onClick={onExportCsv}
            disabled={logCount === 0}
            className="min-h-[44px] lg:min-h-[28px] lg:h-[28px] px-3 rounded-[8px] text-[11px] font-medium bg-[#FFFFFF] hover:bg-[#F8FAFC] text-[#0F172A] border border-[#E2E8F0] hover:border-[#CBD5E1] disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer font-mono tabular-nums whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
            title="検証用推論ログをCSV形式で手動ダウンロードします"
          >
            検証ログ CSV ({logCount})
          </button>
        </div>
      </div>
    </header>
  );
}
