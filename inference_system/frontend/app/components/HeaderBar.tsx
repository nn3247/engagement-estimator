// ============================================================
// components/HeaderBar.tsx
// ミニマルヘッダー（アシスト / 開発者モード統合タブ + 計器メトリクスバー）
// ============================================================

"use client";

import React, { useRef } from "react";
import type { BackendWarmupState, SessionPhase } from "../types";
import { formatElapsedMmSs } from "./charts/chartUtils";

export type DashboardDisplayMode = "assist" | "developer";

interface HeaderBarProps {
  mode: DashboardDisplayMode;
  onModeChange: (nextMode: DashboardDisplayMode) => void;
  phase: SessionPhase;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  validFrameRatio: number | null;
  latestSnrDb: number | null;
  backendWarmupState: BackendWarmupState;
  logCount: number;
  elapsedSec: number;
  isReviewingSummary: boolean;
  onExportCsv: () => void;
  onFinishLecture: () => void;
  onShowSummary: () => void;
  onDisconnectSession: () => void;
  onTriggerRefreshSuggestion: () => void;
}

const PHASE_INDICATOR: Record<
  SessionPhase,
  { text: string; dotClass: string; textClass: string; pulse?: boolean }
> = {
  idle: {
    text: "待機中",
    dotClass: "bg-[#78716C]",
    textClass: "text-[#44403C]",
  },
  camera_ready: {
    text: "カメラ待機",
    dotClass: "bg-[#0F766E]",
    textClass: "text-[#18181B]",
  },
  connecting: {
    text: "接続中",
    dotClass: "bg-[#0F766E]",
    textClass: "text-[#18181B]",
    pulse: true,
  },
  calibrating: {
    text: "キャリブレーション",
    dotClass: "bg-[#0F766E]",
    textClass: "text-[#18181B]",
    pulse: true,
  },
  warmup: {
    text: "準備中",
    dotClass: "bg-[#0F766E]",
    textClass: "text-[#18181B]",
    pulse: true,
  },
  visual_only: {
    text: "計測中",
    dotClass: "bg-[#0F766E]",
    textClass: "text-[#18181B]",
  },
  full_fusion: {
    text: "計測中",
    dotClass: "bg-[#0F766E]",
    textClass: "text-[#18181B]",
  },
  paused: {
    text: "一時停止",
    dotClass: "bg-[#78716C]",
    textClass: "text-[#44403C]",
  },
  finished: {
    text: "視聴完了",
    dotClass: "bg-[#18181B]",
    textClass: "text-[#18181B]",
  },
  error: {
    text: "エラー",
    dotClass: "bg-[#B91C1C]",
    textClass: "text-[#B91C1C]",
  },
};

export default function HeaderBar({
  mode,
  onModeChange,
  phase,
  isCameraPaused,
  pauseRemainingSec,
  isFaceDetected,
  validFrameRatio,
  latestSnrDb,
  backendWarmupState,
  logCount,
  elapsedSec,
  isReviewingSummary,
  onExportCsv,
  onFinishLecture,
  onShowSummary,
  onDisconnectSession,
  onTriggerRefreshSuggestion,
}: HeaderBarProps) {
  const assistTabRef = useRef<HTMLButtonElement | null>(null);
  const devTabRef = useRef<HTMLButtonElement | null>(null);

  const indicator = PHASE_INDICATOR[phase];
  const isStreaming =
    phase === "calibrating" ||
    phase === "warmup" ||
    phase === "visual_only" ||
    phase === "full_fusion";
  const isInferring = phase === "visual_only" || phase === "full_fusion";
  const isCameraActive = phase === "camera_ready" || isStreaming;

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
    ? "text-[#B91C1C]"
    : backendWarmupState === "ready" || isStreaming
      ? "text-[#18181B]"
      : "text-[#57534E]";

  // 顔検出ステータス
  const isFaceMissing = isCameraActive && !isCameraPaused && !isFaceDetected;
  const faceValue = isCameraPaused
    ? "停止"
    : !isCameraActive
      ? "待機"
      : isFaceDetected
        ? validFrameRatio !== null && isInferring
          ? `${(validFrameRatio * 100).toFixed(0)}%`
          : "安定"
        : "未検出";
  const faceValueClass = isFaceMissing
    ? "text-[#B91C1C]"
    : isCameraActive && isFaceDetected
      ? "text-[#18181B]"
      : "text-[#57534E]";

  // rPPG SNR ステータス
  const hasValidSnr =
    latestSnrDb !== null &&
    Number.isFinite(latestSnrDb) &&
    latestSnrDb > -90.0;
  const isSnrLow = isInferring && hasValidSnr && latestSnrDb < 3.0;
  const snrValue =
    isInferring && hasValidSnr ? `${latestSnrDb.toFixed(1)} dB` : "--.- dB";
  const snrValueClass = isSnrLow
    ? "text-[#92400E]"
    : isInferring && hasValidSnr
      ? "text-[#18181B]"
      : "text-[#57534E]";

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const next: DashboardDisplayMode =
        mode === "assist" ? "developer" : "assist";
      onModeChange(next);
      if (next === "assist") {
        assistTabRef.current?.focus();
      } else {
        devTabRef.current?.focus();
      }
    }
  };

  return (
    <header className="shrink-0 w-full bg-[#FFFFFF] border-b border-[#E4E2DC] px-3 sm:px-5 py-2 z-40 text-[#18181B]">
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-3">
        {/* Left: Brand Title, Mode Tabs & Real State Indicator */}
        <div className="flex flex-wrap items-center gap-3.5">
          <h1 className="font-display text-[16px] sm:text-[17px] font-bold tracking-tight text-[#18181B] whitespace-nowrap">
            Study Tuner
          </h1>

          {/* Mode Tabs (WAI-ARIA tablist) */}
          <nav aria-label="表示モード">
            <div
              role="tablist"
              aria-label="画面モード"
              className="inline-flex items-center rounded-[4px] border border-[#E4E2DC] bg-[#EFEDE7] p-0.5"
            >
              <button
                ref={assistTabRef}
                id="tab-assist"
                type="button"
                role="tab"
                aria-selected={mode === "assist"}
                aria-controls="panel-assist"
                tabIndex={mode === "assist" ? 0 : -1}
                onClick={() => onModeChange("assist")}
                onKeyDown={handleTabKeyDown}
                className={`min-h-[36px] lg:min-h-[26px] lg:h-[26px] px-3 rounded-[3px] text-xs font-medium transition cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] ${
                  mode === "assist"
                    ? "bg-[#FFFFFF] text-[#18181B] font-semibold border border-[#E4E2DC]"
                    : "text-[#57534E] hover:text-[#18181B] border border-transparent"
                }`}
              >
                アシストモード
              </button>
              <button
                ref={devTabRef}
                id="tab-developer"
                type="button"
                role="tab"
                aria-selected={mode === "developer"}
                aria-controls="panel-developer"
                tabIndex={mode === "developer" ? 0 : -1}
                onClick={() => onModeChange("developer")}
                onKeyDown={handleTabKeyDown}
                className={`min-h-[36px] lg:min-h-[26px] lg:h-[26px] px-3 rounded-[3px] text-xs font-medium transition cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] ${
                  mode === "developer"
                    ? "bg-[#FFFFFF] text-[#18181B] font-semibold border border-[#E4E2DC]"
                    : "text-[#57534E] hover:text-[#18181B] border border-transparent"
                }`}
              >
                開発者モード
              </button>
            </div>
          </nav>

          {mode === "developer" && (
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
          )}
        </div>

        {/* Center: Hairline Metrics Bar (Developer only; Assist alerts moved into right side panel) */}
        {mode === "developer" && (
          <div
            className="hidden sm:inline-flex items-center border border-[#E4E2DC] rounded-[4px] bg-[#FFFFFF] divide-x divide-[#E4E2DC]"
            aria-label="計測ステータス"
          >
            <div className="px-2.5 py-1 inline-flex items-baseline gap-1.5 whitespace-nowrap">
              <span className="text-[11px] text-[#57534E]">API</span>
              <span
                className={`text-xs font-medium tabular-nums ${apiValueClass}`}
              >
                {apiValue}
              </span>
            </div>

            <div className="hidden xl:inline-flex px-2.5 py-1 items-baseline gap-1.5 whitespace-nowrap">
              <span className="text-[11px] text-[#57534E]">顔検出</span>
              <span
                className={`text-xs font-medium tabular-nums ${faceValueClass}`}
              >
                {faceValue}
              </span>
            </div>

            <div className="hidden md:inline-flex px-2.5 py-1 items-baseline gap-1.5 whitespace-nowrap">
              <span className="text-[11px] text-[#57534E]">SNR</span>
              <span
                className={`text-xs font-medium font-mono tabular-nums ${snrValueClass}`}
              >
                {snrValue}
              </span>
            </div>

            <div className="px-2.5 py-1 inline-flex items-baseline gap-1.5 whitespace-nowrap">
              <span className="text-[11px] text-[#57534E]">経過</span>
              <span className="text-xs font-medium font-mono tabular-nums text-[#18181B]">
                {formatElapsedMmSs(elapsedSec)}
              </span>
              {isCameraPaused && (
                <span className="text-[11px] font-mono tabular-nums text-[#92400E] ml-1">
                  残り {formatElapsedMmSs(pauseRemainingSec)}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Right: Finish lecture button (both modes) + CSV export button (Developer) */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={isReviewingSummary ? onShowSummary : onFinishLecture}
            disabled={
              !isReviewingSummary &&
              phase !== "connecting" &&
              phase !== "calibrating" &&
              phase !== "warmup" &&
              phase !== "visual_only" &&
              phase !== "full_fusion" &&
              phase !== "paused"
            }
            className="min-h-[44px] lg:min-h-[28px] lg:h-[28px] px-3.5 rounded-[4px] text-xs font-medium bg-[#0F766E] hover:bg-[#115E59] text-white border border-[#0F766E] disabled:bg-[#FFFFFF] disabled:text-[#57534E] disabled:border-[#C7C3B9] disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer inline-flex items-center whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
          >
            {isReviewingSummary ? "終了サマリーを表示" : "視聴を終了する"}
          </button>

          {mode === "developer" && (
            <>
              <button
                type="button"
                onClick={onTriggerRefreshSuggestion}
                className="min-h-[44px] lg:min-h-[28px] lg:h-[28px] px-3 rounded-[4px] text-xs font-medium bg-[#F0FDFA] hover:bg-[#CCFBF1] text-[#115E59] border border-[#99F6E4] transition cursor-pointer inline-flex items-center whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
              >
                リラックス提案
              </button>
              <button
                type="button"
                onClick={onExportCsv}
                disabled={logCount === 0}
                className="min-h-[44px] lg:min-h-[28px] lg:h-[28px] px-3 rounded-[4px] text-xs font-medium bg-[#FFFFFF] hover:bg-[#F7F6F2] text-[#18181B] border border-[#C7C3B9] disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
              >
                <span>検証ログ CSV</span>
                <span className="text-[11px] font-mono tabular-nums text-[#57534E]">
                  {logCount}
                </span>
              </button>
              <button
                type="button"
                onClick={onDisconnectSession}
                disabled={
                  phase !== "connecting" &&
                  phase !== "calibrating" &&
                  phase !== "warmup" &&
                  phase !== "visual_only" &&
                  phase !== "full_fusion" &&
                  phase !== "paused"
                }
                className="min-h-[44px] lg:min-h-[28px] lg:h-[28px] px-3 rounded-[4px] text-xs font-medium bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#B91C1C] border border-[#FECACA] disabled:bg-[#FFFFFF] disabled:text-[#57534E] disabled:border-[#C7C3B9] disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer inline-flex items-center whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B91C1C]"
              >
                接続切断
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
