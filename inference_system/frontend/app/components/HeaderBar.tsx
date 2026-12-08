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

const PHASE_LABELS: Record<
  SessionPhase,
  { text: string; color: string; dotColor: string; pulse?: boolean }
> = {
  idle: {
    text: "待機中",
    color: "bg-[#172234] text-[#cbd5e1] border-[#334155]",
    dotColor: "bg-[#94a3b8]",
  },
  connecting: {
    text: "接続中",
    color: "bg-[#123c49] text-[#22d3ee] border-[#22d3ee]/30",
    dotColor: "bg-[#22d3ee]",
    pulse: true,
  },
  calibrating: {
    text: "キャリブレーション中",
    color: "bg-[#12352f] text-[#6ee7b7] border-[#34d399]/50",
    dotColor: "bg-[#34d399]",
    pulse: true,
  },
  warmup: {
    text: "ウォームアップ中",
    color: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    dotColor: "bg-amber-400",
    pulse: true,
  },
  visual_only: {
    text: "暫定推論中 (Visual)",
    color: "bg-[#12352f] text-[#6ee7b7] border-[#16463d]",
    dotColor: "bg-[#6ee7b7]",
    pulse: true,
  },
  full_fusion: {
    text: "推論中 / 接続済み",
    color: "bg-[#12352f] text-[#6ee7b7] border-[#16463d]",
    dotColor: "bg-[#6ee7b7]",
    pulse: true,
  },
  paused: {
    text: "停止中（再開可）",
    color: "bg-orange-500/15 text-orange-300 border-orange-500/30",
    dotColor: "bg-orange-400",
  },
  reconnecting: {
    text: "再接続中...",
    color: "bg-yellow-500/15 text-yellow-300 border-yellow-500/30",
    dotColor: "bg-yellow-400",
    pulse: true,
  },
  error: {
    text: "エラー",
    color: "bg-[#b83c4c]/20 text-[#fda4af] border-[#b83c4c]/50",
    dotColor: "bg-[#fda4af]",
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
  const faceStatusColor = isCameraPaused
    ? "text-orange-300"
    : !isStreaming
      ? "text-[#94a3b8]"
      : isFaceDetected
        ? "text-[#6ee7b7]"
        : "text-[#fda4af]";

  const hasValidSnr =
    latestSnrDb !== null &&
    Number.isFinite(latestSnrDb) &&
    latestSnrDb > -90.0;

  let rppgStatusLabel = "待機";
  let rppgStatusColor = "text-[#94a3b8]";
  if (isCameraPaused) {
    rppgStatusLabel = "一時停止";
    rppgStatusColor = "text-orange-300";
  } else if (isInferring) {
    if (!hasValidSnr) {
      rppgStatusLabel = "算出不可";
      rppgStatusColor = "text-[#94a3b8]";
    } else if (latestSnrDb >= 3.0) {
      rppgStatusLabel = "良好";
      rppgStatusColor = "text-[#6ee7b7]";
    } else if (latestSnrDb >= 0.0) {
      rppgStatusLabel = "注意";
      rppgStatusColor = "text-amber-300";
    } else {
      rppgStatusLabel = "不良";
      rppgStatusColor = "text-[#fda4af]";
    }
  }

  return (
    <header className="shrink-0 w-full bg-[#0f172a] border-b border-[#334155] shadow-[0_2px_4px_0_rgba(0,0,0,0.25)] px-4 py-1.5 z-40">
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2">
        {/* Left: Brand Title & Connection Status Pill */}
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-[7px] bg-[#123c49] flex items-center justify-center shrink-0">
              <svg
                className="w-[18px] h-[18px] text-[#22d3ee]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3 12h3.5l2.5-6 4 12 2.5-6H21"
                />
              </svg>
            </div>
            <h1 className="text-[15px] sm:text-[16px] font-bold tracking-tight text-[#f1f5f9] whitespace-nowrap">
              リアルタイム集中度モニタリング
            </h1>
          </div>

          <span
            className={`px-2.5 py-0.5 text-[11px] font-medium rounded-full border inline-flex items-center gap-1.5 whitespace-nowrap ${badge.color}`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${badge.dotColor} ${
                badge.pulse ? "animate-pulse" : ""
              }`}
            />
            {badge.text}
          </span>
        </div>

        {/* Center: Compact single-row Signal Quality pills */}
        <div className="hidden xl:flex items-center gap-2 text-[11px]">
          <div className="bg-[#172234] border border-[#334155]/70 rounded-[6px] px-2.5 py-1 flex items-center gap-2">
            <span className="text-[#94a3b8]">顔トラッキング</span>
            <span className={`font-semibold ${faceStatusColor}`}>
              {faceStatusLabel}
            </span>
            {validFrameRatio !== null && (
              <span className="text-[10px] text-[#94a3b8] font-mono tabular-nums">
                ({(validFrameRatio * 100).toFixed(0)}%)
              </span>
            )}
          </div>

          <div className="bg-[#172234] border border-[#334155]/70 rounded-[6px] px-2.5 py-1 flex items-center gap-2">
            <span className="text-[#94a3b8]">rPPG</span>
            <span className={`font-semibold ${rppgStatusColor}`}>
              {rppgStatusLabel}
            </span>
            {hasValidSnr && (
              <span className="text-[10px] text-[#94a3b8] font-mono tabular-nums">
                SNR {latestSnrDb.toFixed(1)} dB
              </span>
            )}
          </div>

          <div className="bg-[#172234] border border-[#334155]/70 rounded-[6px] px-2.5 py-1 flex items-center gap-2">
            <span className="text-[#94a3b8]">経過</span>
            <span className="font-semibold font-mono tabular-nums text-[#f1f5f9]">
              {formatElapsedMmSs(elapsedSec)}
            </span>
            {isCameraPaused && (
              <span className="text-[10px] text-orange-300 font-mono tabular-nums">
                (残り {formatElapsedMmSs(pauseRemainingSec)})
              </span>
            )}
          </div>
        </div>

        {/* Right: Backend API state & Manual CSV export button */}
        <div className="flex items-center gap-2">
          <span className="px-2 py-1 rounded-[6px] bg-[#172234] border border-[#334155] text-[10px] text-[#94a3b8] hidden sm:inline-flex items-center gap-1.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                backendWarmupState === "ready"
                  ? "bg-[#6ee7b7]"
                  : backendWarmupState === "warming"
                    ? "bg-[#22d3ee] animate-pulse"
                    : "bg-amber-400"
              }`}
            />
            API:{" "}
            {backendWarmupState === "ready"
              ? "Ready"
              : backendWarmupState === "warming"
                ? "Warming"
                : "Standby"}
          </span>

          <button
            type="button"
            onClick={onExportCsv}
            disabled={logCount === 0}
            className="h-[30px] px-3 rounded-[6px] text-[12px] font-medium bg-[#1e293b] hover:bg-[#334155] text-[#cbd5e1] border border-[#475569] disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer tabular-nums whitespace-nowrap"
            title="検証用推論ログをCSV形式で手動ダウンロードします"
          >
            検証ログ CSV ({logCount})
          </button>
        </div>
      </div>
    </header>
  );
}
