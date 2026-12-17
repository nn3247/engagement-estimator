// ============================================================
// components/HeaderBar.tsx
// 計器風ミニマルヘッダー（ヘアライン統合メトリクスバー・開発者/アシストモード対応）
// ============================================================

"use client";

import React from "react";
import type { BackendWarmupState, SessionPhase } from "../types";
import { formatElapsedMmSs } from "./charts/chartUtils";

export type DashboardDisplayMode = "developer" | "assist";

interface HeaderBarProps {
  mode?: DashboardDisplayMode;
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

const PHASE_INDICATOR: Record<
  SessionPhase,
  { text: string; dotClass: string; textClass: string; pulse?: boolean }
> = {
  idle: {
    text: "待機中",
    dotClass: "bg-slate-400",
    textClass: "text-slate-700",
  },
  connecting: {
    text: "接続中",
    dotClass: "bg-emerald-500",
    textClass: "text-slate-700",
    pulse: true,
  },
  calibrating: {
    text: "キャリブレーション中",
    dotClass: "bg-emerald-500",
    textClass: "text-slate-700",
    pulse: true,
  },
  warmup: {
    text: "準備中",
    dotClass: "bg-emerald-500",
    textClass: "text-slate-700",
    pulse: true,
  },
  visual_only: {
    text: "計測中",
    dotClass: "bg-emerald-500",
    textClass: "text-slate-700",
  },
  full_fusion: {
    text: "計測中",
    dotClass: "bg-emerald-500",
    textClass: "text-slate-700",
  },
  paused: {
    text: "一時停止中",
    dotClass: "bg-slate-400",
    textClass: "text-slate-700",
  },
  error: {
    text: "エラー",
    dotClass: "bg-rose-500",
    textClass: "text-rose-600",
  },
};

export default function HeaderBar({
  mode = "developer",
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
  const indicator = PHASE_INDICATOR[phase];
  const isStreaming =
    phase === "calibrating" ||
    phase === "warmup" ||
    phase === "visual_only" ||
    phase === "full_fusion";
  const isInferring = phase === "visual_only" || phase === "full_fusion";

  // API ステータス
  const isApiDisconnected = phase === "error" || backendWarmupState === "error";
  const apiValue = isApiDisconnected
    ? "切断"
    : backendWarmupState === "ready" || isStreaming
      ? "接続済"
      : backendWarmupState === "warming"
        ? "準備中"
        : "待機";
  const apiValueClass = isApiDisconnected
    ? "text-rose-600"
    : backendWarmupState === "ready" || isStreaming
      ? "text-slate-700"
      : "text-slate-500";

  // 顔検出ステータス
  const isFaceMissing = isStreaming && !isCameraPaused && !isFaceDetected;
  const faceValue = isCameraPaused
    ? "停止"
    : !isStreaming
      ? "待機"
      : isFaceDetected
        ? validFrameRatio !== null
          ? `${(validFrameRatio * 100).toFixed(0)}%`
          : "安定"
        : "未検出";
  const faceValueClass = isFaceMissing
    ? "text-rose-600"
    : isStreaming && isFaceDetected
      ? "text-slate-700"
      : "text-slate-500";

  // rPPG SNR ステータス
  const hasValidSnr =
    latestSnrDb !== null &&
    Number.isFinite(latestSnrDb) &&
    latestSnrDb > -90.0;
  const isSnrLow = isInferring && hasValidSnr && latestSnrDb < 3.0;
  const snrValue =
    isInferring && hasValidSnr ? `${latestSnrDb.toFixed(1)} dB` : "--.- dB";
  const snrValueClass = isSnrLow
    ? "text-amber-600"
    : isInferring && hasValidSnr
      ? "text-slate-700"
      : "text-slate-400";

  // 学習アシストモード用の集約ヘルス状態
  const assistWarning =
    phase === "error" || backendWarmupState === "error"
      ? "サーバー接続エラー"
      : isFaceMissing
        ? "顔が検出されていません"
        : null;

  return (
    <header className="shrink-0 w-full bg-[#FFFFFF] border-b border-slate-200 px-3 sm:px-4 py-2 z-40 text-slate-900">
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2.5">
        {/* Left: Brand Title & Minimal Dot Status */}
        <div className="flex items-center gap-3">
          <h1 className="text-[14px] sm:text-[15px] font-bold tracking-tight text-slate-900 whitespace-nowrap">
            リアルタイム集中度モニタリング
          </h1>

          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span
              className={`w-[6px] h-[6px] rounded-full ${indicator.dotClass} ${
                indicator.pulse ? "animate-pulse" : ""
              }`}
              aria-hidden="true"
            />
            <span className={`text-xs font-medium ${indicator.textClass}`}>
              {indicator.text}
            </span>
          </span>
        </div>

        {/* Center: Unified Hairline Metrics Bar (Developer) or Single Health Status (Assist) */}
        {mode === "assist" ? (
          <div
            className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap"
            aria-label="システム状態"
          >
            <span
              className={`w-[6px] h-[6px] rounded-full ${
                assistWarning ? "bg-amber-500" : "bg-emerald-500"
              }`}
              aria-hidden="true"
            />
            <span
              className={assistWarning ? "text-amber-700" : "text-slate-700"}
            >
              {assistWarning ?? "システム正常"}
            </span>
          </div>
        ) : (
          <div
            className="hidden sm:inline-flex items-center border border-slate-200 rounded-md bg-white divide-x divide-slate-200"
            aria-label="計測ステータス"
          >
            <div className="px-2.5 py-1 inline-flex items-baseline gap-1.5 whitespace-nowrap">
              <span className="text-[11px] text-slate-400">API</span>
              <span
                className={`text-xs font-medium tabular-nums ${apiValueClass}`}
              >
                {apiValue}
              </span>
            </div>

            <div className="hidden xl:inline-flex px-2.5 py-1 items-baseline gap-1.5 whitespace-nowrap">
              <span className="text-[11px] text-slate-400">顔検出</span>
              <span
                className={`text-xs font-medium tabular-nums ${faceValueClass}`}
              >
                {faceValue}
              </span>
            </div>

            <div className="hidden md:inline-flex px-2.5 py-1 items-baseline gap-1.5 whitespace-nowrap">
              <span className="text-[11px] text-slate-400">SNR</span>
              <span
                className={`text-xs font-medium font-mono tabular-nums ${snrValueClass}`}
              >
                {snrValue}
              </span>
            </div>

            <div className="px-2.5 py-1 inline-flex items-baseline gap-1.5 whitespace-nowrap">
              <span className="text-[11px] text-slate-400">経過</span>
              <span className="text-xs font-medium font-mono tabular-nums text-slate-700">
                {formatElapsedMmSs(elapsedSec)}
              </span>
              {isCameraPaused && (
                <span className="text-[11px] font-mono tabular-nums text-amber-600 ml-1">
                  残り {formatElapsedMmSs(pauseRemainingSec)}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Right: Manual CSV export button */}
        <div className="flex items-center">
          <button
            type="button"
            onClick={onExportCsv}
            disabled={logCount === 0}
            className="min-h-[44px] lg:min-h-[28px] lg:h-[28px] px-3 rounded-md text-xs font-medium bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 hover:border-slate-300 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
            title="検証用推論ログをCSV形式で手動ダウンロードします"
          >
            <span>検証ログ CSV</span>
            <span className="text-[11px] font-mono tabular-nums text-slate-400">
              {logCount}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}
