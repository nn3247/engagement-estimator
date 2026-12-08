// ============================================================
// components/HeaderBar.tsx
// Figma 準拠ヘッダー: タイトル・接続ステータス・シグナル品質3カード・CSV出力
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
  latestBpm: number | null;
  inferenceMs: number | null;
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
    color: "bg-[#123c49] text-[#22d3ee] border-[#22d3ee]/30",
    dotColor: "bg-[#22d3ee]",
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
  latestBpm,
  inferenceMs,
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

  const overallQualitySummary = isCameraPaused
    ? "停止中（状態保持 / 再開可能）"
    : !isStreaming
      ? "計測開始を待機しています"
      : !isFaceDetected
        ? "顔未検出を検知しています"
        : phase === "full_fusion"
          ? "すべての信号が安定しています"
          : "初期信号を取得しています";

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

  const rppgStatusLabel = isCameraPaused
    ? "一時停止"
    : !isInferring
      ? "待機"
      : latestBpm !== null
        ? "良好"
        : "蓄積中";
  const rppgStatusColor = isCameraPaused
    ? "text-orange-300"
    : !isInferring
      ? "text-[#94a3b8]"
      : latestBpm !== null
        ? "text-[#6ee7b7]"
        : "text-amber-300";

  return (
    <header className="w-full bg-[#0f172a] border-b border-[#334155] shadow-[0_4px_4px_0_rgba(0,0,0,0.25)] px-6 py-2 sticky top-0 z-40">
      <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3">
        {/* Left: Brand Title & Connection Status Pill */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-[8px] bg-[#123c49] flex items-center justify-center shrink-0">
              <svg
                className="w-[22px] h-[22px] text-[#22d3ee]"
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
            <h1 className="text-[18px] font-bold tracking-tight text-[#f1f5f9] whitespace-nowrap">
              リアルタイム集中度モニタリング
            </h1>
          </div>

          <span
            className={`px-3 py-1 text-[12px] font-medium rounded-[14px] border inline-flex items-center gap-2 whitespace-nowrap ${badge.color}`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${badge.dotColor} ${
                badge.pulse ? "animate-pulse" : ""
              }`}
            />
            {badge.text}
          </span>
        </div>

        {/* Center: Signal Quality 3-card strip (Figma 18:2) */}
        <div className="hidden xl:flex flex-col gap-1">
          <div className="flex items-center gap-3 text-[12px]">
            <span className="font-medium text-[#cbd5e1]">シグナル品質</span>
            <span className="text-[#94a3b8]">{overallQualitySummary}</span>
          </div>
          <div className="flex items-center gap-2">
            {/* 1. Face tracking */}
            <div className="bg-[#172234] rounded-[8px] px-2.5 py-1 min-w-[146px]">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[#94a3b8]">顔トラッキング</span>
                <span className={`font-medium ${faceStatusColor}`}>
                  {faceStatusLabel}
                </span>
              </div>
              <div className="text-[10px] text-[#94a3b8] font-mono tabular-nums">
                {validFrameRatio !== null
                  ? `有効率 ${(validFrameRatio * 100).toFixed(0)}% / 468点`
                  : "ランドマーク 468点"}
              </div>
            </div>

            {/* 2. rPPG quality */}
            <div className="bg-[#172234] rounded-[8px] px-2.5 py-1 min-w-[146px]">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[#94a3b8]">rPPG 信号品質</span>
                <span className={`font-medium ${rppgStatusColor}`}>
                  {rppgStatusLabel}
                </span>
              </div>
              <div className="text-[10px] text-[#94a3b8] font-mono tabular-nums">
                {inferenceMs !== null
                  ? `推論遅延 ${inferenceMs.toFixed(1)} ms`
                  : "45s因果窓で有効化"}
              </div>
            </div>

            {/* 3. Elapsed active time */}
            <div className="bg-[#172234] rounded-[8px] px-2.5 py-1 min-w-[138px]">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[#94a3b8]">計測経過時間</span>
                <span className="font-medium font-mono tabular-nums text-[#f1f5f9]">
                  {formatElapsedMmSs(elapsedSec)}
                </span>
              </div>
              <div className="text-[10px] text-[#94a3b8] font-mono tabular-nums">
                {isCameraPaused
                  ? `切断まで ${formatElapsedMmSs(pauseRemainingSec)}`
                  : isStreaming
                    ? "セッション継続中"
                    : "待機中"}
              </div>
            </div>
          </div>
        </div>

        {/* Right: Backend API state & Manual CSV export button */}
        <div className="flex items-center gap-2.5">
          <span className="px-2.5 py-1 rounded-[7px] bg-[#172234] border border-[#334155] text-[11px] text-[#94a3b8] hidden sm:inline-flex items-center gap-1.5">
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
            className="h-[36px] px-3.5 rounded-[7px] text-[13px] font-medium bg-[#1e293b] hover:bg-[#334155] text-[#cbd5e1] border border-[#475569] disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer tabular-nums whitespace-nowrap"
            title="検証用推論ログをCSV形式で手動ダウンロードします"
          >
            検証ログ CSV ({logCount})
          </button>
        </div>
      </div>
    </header>
  );
}
