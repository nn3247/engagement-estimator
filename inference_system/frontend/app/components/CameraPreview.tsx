// ============================================================
// components/CameraPreview.tsx
// 左カラム上段: ビューポート適応カメラ映像・data_collect_eval準拠キャリブレーション表示・操作バー
// ============================================================

"use client";

import React, { useState } from "react";
import type { SessionPhase, WsPredictionMessage } from "../types";
import { formatElapsedMmSs } from "./charts/chartUtils";

interface CameraPreviewProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  phase: SessionPhase;
  isModelReady: boolean;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  calibrationRemainingSec: number;
  warmupElapsedSec: number;
  warmupRequiredSec: number;
  latestPrediction: WsPredictionMessage | null;
  logCount: number;
  cameraError: string | null;
  serverWarning: string | null;
  errorMessage: string | null;
  onStartFresh: () => void;
  onRestartWithAutoExport: () => void;
  onPauseStop: () => void;
  onResume: () => void;
}

export default function CameraPreview({
  videoRef,
  canvasRef,
  phase,
  isModelReady,
  isCameraPaused,
  pauseRemainingSec,
  isFaceDetected,
  calibrationRemainingSec,
  warmupElapsedSec,
  warmupRequiredSec,
  latestPrediction,
  logCount,
  cameraError,
  serverWarning,
  errorMessage,
  onStartFresh,
  onRestartWithAutoExport,
  onPauseStop,
  onResume,
}: CameraPreviewProps) {
  const [confirmRestartOpen, setConfirmRestartOpen] = useState(false);

  const isRunning =
    phase === "connecting" ||
    phase === "calibrating" ||
    phase === "warmup" ||
    phase === "visual_only" ||
    phase === "full_fusion" ||
    phase === "reconnecting";
  const isPaused = phase === "paused";
  const isStreaming =
    phase === "warmup" || phase === "visual_only" || phase === "full_fusion";
  const warmupPct = Math.min(
    100,
    Math.max(0, (warmupElapsedSec / Math.max(1, warmupRequiredSec)) * 100)
  );
  const calibPct = Math.min(
    100,
    Math.max(0, ((5 - calibrationRemainingSec) / 5) * 100)
  );

  const stageStep =
    phase === "full_fusion"
      ? 3
      : phase === "visual_only"
        ? 2
        : phase === "warmup" || phase === "calibrating"
          ? 1
          : 0;

  const handleStartClick = () => {
    if (logCount > 0) {
      setConfirmRestartOpen(true);
      return;
    }
    onStartFresh();
  };

  return (
    <div className="flex-[1.12] min-h-0 flex flex-col gap-1.5">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[13px] font-bold text-[#f1f5f9]">
            カメラ映像（リアルタイム計測）
          </h2>
          {phase === "calibrating" && (
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 text-[10px] font-bold animate-pulse">
              キャリブレーション中（残り {Math.ceil(calibrationRemainingSec)} 秒）
            </span>
          )}
        </div>

        {/* Compact stage progress & latency */}
        <div className="flex items-center gap-2 text-[10px]">
          <div className="hidden sm:flex items-center gap-1">
            <span
              className={`px-1.5 py-0.5 rounded font-medium ${
                stageStep === 1
                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                  : stageStep > 1
                    ? "text-[#cbd5e1]"
                    : "text-[#64748b]"
              }`}
            >
              0〜15s
            </span>
            <span className="text-[#475569]">→</span>
            <span
              className={`px-1.5 py-0.5 rounded font-medium ${
                stageStep === 2
                  ? "bg-[#123c49] text-[#22d3ee] border border-[#22d3ee]/40"
                  : stageStep > 2
                    ? "text-[#cbd5e1]"
                    : "text-[#64748b]"
              }`}
            >
              15〜45s Visual
            </span>
            <span className="text-[#475569]">→</span>
            <span
              className={`px-1.5 py-0.5 rounded font-medium ${
                stageStep === 3
                  ? "bg-[#12352f] text-[#6ee7b7] border border-[#16463d]"
                  : "text-[#64748b]"
              }`}
            >
              45s〜 Full
            </span>
          </div>
          <span className="font-mono tabular-nums text-[#94a3b8]">
            {latestPrediction
              ? `${latestPrediction.inference_ms.toFixed(1)} ms`
              : "--.- ms"}
          </span>
        </div>
      </div>

      {/* Preview frame + integrated bottom control bar */}
      <div className="flex-1 min-h-0 rounded-[8px] overflow-hidden border border-[#334155] bg-[#0f172a] flex flex-col">
        <div className="relative flex-1 min-h-[170px] aspect-video lg:aspect-auto w-full bg-black overflow-hidden">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="absolute inset-0 w-full h-full object-cover -scale-x-100"
          />
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

          {/* Top-left Telemetry HUD */}
          {(phase === "calibrating" || isStreaming) && !isCameraPaused && (
            <div className="absolute top-2.5 left-2.5 z-20 flex items-center gap-1.5 pointer-events-none">
              <span className="px-2 py-0.5 rounded-[5px] bg-[#0f172a]/90 border border-[#334155] text-[10px] font-mono text-[#f1f5f9] inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                25 FPS
              </span>
              <span
                className={`px-2 py-0.5 rounded-[5px] bg-[#0f172a]/90 border text-[10px] font-medium inline-flex items-center gap-1.5 ${
                  isFaceDetected
                    ? "border-[#16463d] text-[#6ee7b7]"
                    : "border-[#b83c4c] text-[#fda4af]"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    isFaceDetected ? "bg-[#6ee7b7]" : "bg-[#fda4af]"
                  }`}
                />
                {isFaceDetected ? "顔認識 OK" : "顔未検出"}
              </span>
            </div>
          )}

          {/* Idle / Error placeholder */}
          {!isRunning && !isPaused && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0f172a]/90 text-center p-4">
              <div className="w-9 h-9 rounded-[8px] bg-[#123c49] border border-[#22d3ee]/30 flex items-center justify-center text-[#22d3ee] mb-2">
                <svg
                  className="w-5 h-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={1.7}
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M15.75 10.5l4.72-4.72a.75.75 0 011.28.53v11.38a.75.75 0 01-1.28.53l-4.72-4.72M4.5 18.75h9a2.25 2.25 0 002.25-2.25v-9a2.25 2.25 0 00-2.25-2.25h-9A2.25 2.25 0 002.25 7.5v9a2.25 2.25 0 002.25 2.25z"
                  />
                </svg>
              </div>
              <p className="text-sm font-semibold text-[#f1f5f9]">
                下の「カメラ起動・測定開始」を押してください
              </p>
              <p className="text-[10px] xl:text-[11px] text-[#94a3b8] mt-1 whitespace-nowrap">
                映像そのものはサーバーへ送信されず、ブラウザ上で抽出したランドマーク座標と頬ROI平均RGBのみを送信します
              </p>
            </div>
          )}

          {/* Connecting overlay (right before 5s calibration) */}
          {phase === "connecting" && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2.5 bg-black/60 backdrop-blur-[2px] p-4 text-center">
              <div className="w-7 h-7 border-2 border-[#22d3ee] border-t-transparent rounded-full animate-spin" />
              <p className="text-sm font-bold text-white">
                サーバーへ接続しています...
              </p>
              <p className="text-[11px] text-[#cbd5e1]">
                接続完了後、5秒間の正面キャリブレーションを開始します
              </p>
            </div>
          )}

          {/* Paused placeholder */}
          {isPaused && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0f172a]/95 text-center p-4 z-20">
              <span className="px-2.5 py-0.5 rounded-full bg-orange-500/15 border border-orange-500/30 text-orange-300 text-[11px] font-semibold mb-2">
                STOPPED / 状態保持中
              </span>
              <p className="text-base font-bold text-[#f1f5f9]">
                停止中（カメラOFF）
              </p>
              <p className="text-[11px] text-[#94a3b8] mt-1.5 max-w-md leading-relaxed">
                リングバッファ・Welford標準化・EMA履歴は最大5分間保持されます（残り{" "}
                {formatElapsedMmSs(pauseRemainingSec)}）。下の「再開」で継続、または「カメラ起動・測定開始」で新規測定を開始できます。
              </p>
            </div>
          )}

          {/* Calibrating overlay (data_collect_eval 準拠の明確な正面キャリブレーション表示) */}
          {phase === "calibrating" && (
            <div className="absolute inset-0 z-30 pointer-events-none flex flex-col items-center justify-center gap-3 bg-black/50 backdrop-blur-[1px] p-4 text-center">
              <span className="px-3 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 text-xs font-bold tracking-wide">
                キャリブレーション中
              </span>
              <p className="text-xl sm:text-2xl font-bold text-white drop-shadow">
                画面を見て目を開けてください
              </p>
              <div className="w-56 h-3 bg-slate-700/90 rounded-full overflow-hidden border border-slate-500/60">
                <div
                  className="h-full bg-emerald-400 rounded-full transition-all duration-100"
                  style={{ width: `${calibPct}%` }}
                />
              </div>
              <p className="text-lg font-mono font-bold tabular-nums text-emerald-300 drop-shadow">
                {Math.ceil(calibrationRemainingSec)} 秒
              </p>
              {!isFaceDetected && (
                <div className="bg-red-600/90 text-white px-4 py-1.5 rounded-lg text-xs font-bold animate-pulse shadow-lg">
                  ⚠️ 顔が認識できません。カメラの正面を見てください（検出後に計測を再開します）
                </div>
              )}
            </div>
          )}

          {/* Warmup progress overlay (0-15s) */}
          {phase === "warmup" && (
            <div className="absolute bottom-2.5 left-2.5 right-2.5 z-20 bg-[#0f172a]/90 border border-[#334155] rounded-[8px] px-3 py-2">
              <div className="flex items-center justify-between text-[11px] text-[#f1f5f9] mb-1">
                <span className="font-medium">
                  キャリブレーション完了 / 初期ウィンドウ蓄積中（15秒で暫定推論開始）
                </span>
                <span className="font-mono tabular-nums text-[#22d3ee]">
                  {warmupElapsedSec.toFixed(1)}s / {warmupRequiredSec.toFixed(0)}s
                </span>
              </div>
              <div className="w-full h-1.5 bg-[#334155] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#22d3ee] transition-all duration-150"
                  style={{ width: `${warmupPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Face not detected warning overlay (streaming phases; calibration shows inline warning above) */}
          {isStreaming && !isCameraPaused && !isFaceDetected && (
            <div className="absolute inset-0 z-30 pointer-events-none flex items-center justify-center bg-red-950/35 backdrop-blur-[1px]">
              <div className="bg-red-600/95 text-white px-5 py-3 rounded-xl text-center shadow-2xl border border-red-400/50 animate-pulse">
                <p className="font-bold text-base">⚠️ 顔が検出されていません</p>
                <p className="text-xs mt-1 text-red-100">
                  カメラ正面に顔を向けてください（5秒超の未検出で平滑化履歴をリセット）
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Bottom control bar */}
        <div className="shrink-0 bg-[#172234] px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#334155]/70">
          <div className="flex flex-wrap items-center gap-2">
            {!isRunning && !isPaused && (
              <button
                type="button"
                onClick={handleStartClick}
                disabled={!isModelReady}
                className="h-[32px] px-3.5 rounded-[6px] text-[12px] font-semibold bg-[#0284c7] hover:bg-[#0369a1] text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer inline-flex items-center gap-1.5"
              >
                {isModelReady ? "カメラ起動・測定開始" : "MediaPipe準備中..."}
              </button>
            )}

            {isRunning && (
              <button
                type="button"
                onClick={onPauseStop}
                className="h-[32px] px-3.5 rounded-[6px] text-[12px] font-semibold bg-[#b83c4c] hover:bg-[#a13241] text-white transition cursor-pointer inline-flex items-center gap-1.5"
              >
                <span className="w-[9px] h-[9px] rounded-[2px] bg-white inline-block" />
                停止
              </button>
            )}

            {isPaused && (
              <>
                <button
                  type="button"
                  onClick={onResume}
                  className="h-[32px] px-3.5 rounded-[6px] text-[12px] font-semibold bg-[#16463d] hover:bg-[#1b5a4e] text-[#6ee7b7] border border-[#6ee7b7]/30 transition cursor-pointer inline-flex items-center gap-1.5"
                >
                  <span
                    className="w-0 h-0 border-y-[4px] border-y-transparent border-l-[7px] border-l-[#6ee7b7] inline-block"
                    aria-hidden="true"
                  />
                  再開
                </button>
                <button
                  type="button"
                  onClick={handleStartClick}
                  disabled={!isModelReady}
                  className="h-[32px] px-3.5 rounded-[6px] text-[12px] font-semibold bg-[#1e293b] hover:bg-[#334155] text-[#cbd5e1] border border-[#475569] disabled:opacity-40 transition cursor-pointer"
                >
                  カメラ起動・測定開始
                </button>
              </>
            )}
          </div>

          <span className="text-[10px] font-mono tabular-nums text-[#94a3b8]">
            {isPaused
              ? `保持残り ${formatElapsedMmSs(pauseRemainingSec)}`
              : phase === "calibrating"
                ? `キャリブレーション中 (${Math.ceil(calibrationRemainingSec)}s)`
                : isRunning
                  ? "WS 接続維持中"
                  : "待機中"}
          </span>
        </div>
      </div>

      {(cameraError || serverWarning || errorMessage) && (
        <div className="shrink-0 rounded-[6px] border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-200 truncate">
          {errorMessage || cameraError || serverWarning}
        </div>
      )}

      {/* Confirmation dialog before starting new measurement with unsaved logs */}
      {confirmRestartOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restart-confirm-title"
        >
          <div className="w-full max-w-md bg-[#1e293b] border border-[#475569] rounded-[12px] p-5 shadow-2xl space-y-3">
            <h3
              id="restart-confirm-title"
              className="text-base font-bold text-[#f1f5f9]"
            >
              前回データを自動保存して新規開始しますか？
            </h3>
            <p className="text-xs text-[#cbd5e1] leading-relaxed">
              未保存の検証ログが{" "}
              <span className="font-mono font-semibold text-[#6ee7b7]">
                {logCount}件
              </span>{" "}
              残っています。「自動保存して新規開始」を押すと、停止・一時停止区間を除外した
              CSV を自動ダウンロードした後、グラフ履歴と検証ログをリセットして新しい測定を開始します。
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmRestartOpen(false)}
                className="h-[36px] px-4 rounded-[7px] text-[13px] font-medium bg-[#172234] hover:bg-[#334155] text-[#cbd5e1] border border-[#475569] transition cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmRestartOpen(false);
                  onRestartWithAutoExport();
                }}
                className="h-[36px] px-4 rounded-[7px] text-[13px] font-medium bg-[#0284c7] hover:bg-[#0369a1] text-white transition cursor-pointer"
              >
                自動保存して新規開始
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
