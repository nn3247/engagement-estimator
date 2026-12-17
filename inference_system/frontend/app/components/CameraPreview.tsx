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
    phase === "full_fusion";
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
    <div className="flex-[1.12] min-h-0 flex flex-col gap-1.5 text-[#0F172A]">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[13px] font-semibold text-[#0F172A]">
            カメラ映像
          </h2>
          {phase === "calibrating" && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 whitespace-nowrap">
              <span
                className="w-[6px] h-[6px] rounded-full bg-emerald-500 animate-pulse"
                aria-hidden="true"
              />
              <span>キャリブレーション中</span>
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                残り {Math.ceil(calibrationRemainingSec)}s
              </span>
            </span>
          )}
        </div>

        {/* Compact stage progress & latency */}
        <div className="flex items-center gap-2.5 text-[10px]">
          <div className="hidden sm:flex items-center gap-1.5">
            <span
              className={`font-medium ${
                stageStep === 1
                  ? "text-[#0F172A] font-semibold"
                  : stageStep > 1
                    ? "text-[#475569]"
                    : "text-[#94A3B8]"
              }`}
            >
              0〜15s
            </span>
            <span className="text-[#CBD5E1]">→</span>
            <span
              className={`font-medium ${
                stageStep === 2
                  ? "text-[#2563EB] font-semibold"
                  : stageStep > 2
                    ? "text-[#475569]"
                    : "text-[#94A3B8]"
              }`}
            >
              15〜45s Visual
            </span>
            <span className="text-[#CBD5E1]">→</span>
            <span
              className={`font-medium ${
                stageStep === 3
                  ? "text-[#047857] font-semibold"
                  : "text-[#94A3B8]"
              }`}
            >
              45s〜 Full
            </span>
          </div>
          <span className="font-mono tabular-nums text-[#64748B]">
            {latestPrediction
              ? `${latestPrediction.inference_ms.toFixed(1)} ms`
              : "--.- ms"}
          </span>
        </div>
      </div>

      {/* Preview frame + integrated bottom control bar */}
      <div className="flex-1 min-h-0 rounded-[8px] overflow-hidden border border-[#E2E8F0] bg-[#FFFFFF] flex flex-col">
        <div
          className={`relative flex-1 min-h-[170px] aspect-video lg:aspect-auto w-full overflow-hidden ${
            isRunning ? "bg-[#0F172A]" : "bg-[#F1F5F9]"
          }`}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            className="absolute inset-0 w-full h-full object-cover -scale-x-100"
          />
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

          {/* Top-left Minimal Telemetry HUD */}
          {(phase === "calibrating" || isStreaming) && !isCameraPaused && (
            <div className="absolute top-2.5 left-2.5 z-20 flex items-center gap-2.5 pointer-events-none bg-[#0F172A]/80 px-2.5 py-1 rounded-[6px]">
              <span className="text-[10px] font-mono tabular-nums text-white inline-flex items-center gap-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-[#E11D48] animate-pulse" />
                25 FPS
              </span>
              <span className="h-2.5 w-px bg-white/25" aria-hidden="true" />
              <span className="text-[10px] font-medium inline-flex items-center gap-1.5 text-white">
                <span
                  className={`w-[6px] h-[6px] rounded-full ${
                    isFaceDetected ? "bg-[#10B981]" : "bg-[#E11D48]"
                  }`}
                />
                {isFaceDetected ? "顔認識 OK" : "顔未検出"}
              </span>
            </div>
          )}

          {/* Idle / Error placeholder (light dashed frame) */}
          {!isRunning && !isPaused && (
            <div className="absolute inset-2 flex flex-col items-center justify-center rounded-[6px] bg-[#F1F5F9] border border-dashed border-[#CBD5E1] text-center px-4 py-3">
              <p className="text-sm font-semibold text-[#475569]">
                下の「カメラ起動・測定開始」を押してください
              </p>
              <p className="text-[11px] text-[#64748B] mt-1.5 max-w-[460px] leading-relaxed">
                映像そのものはサーバーへ送信されず、
                <br className="hidden sm:inline" />
                ブラウザ上で抽出したランドマーク座標と頬ROI平均RGBのみを送信します
              </p>
            </div>
          )}

          {/* Connecting overlay (right before 5s calibration) */}
          {phase === "connecting" && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2.5 bg-[#0F172A]/85 p-4 text-center">
              <div className="w-6 h-6 border-2 border-[#60A5FA] border-t-transparent rounded-full animate-spin" />
              <p className="text-sm font-semibold text-white">
                サーバーへ接続しています...
              </p>
              <p className="text-[11px] text-[#CBD5E1]">
                接続完了後、5秒間の正面キャリブレーションを開始します
              </p>
            </div>
          )}

          {/* Paused placeholder */}
          {isPaused && (
            <div className="absolute inset-2 flex flex-col items-center justify-center rounded-[6px] bg-[#F1F5F9] border border-dashed border-[#CBD5E1] text-center p-4 z-20">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 mb-1.5">
                <span className="w-[6px] h-[6px] rounded-full bg-slate-400" aria-hidden="true" />
                状態保持中
              </span>
              <p className="text-base font-semibold text-[#0F172A]">
                一時停止中
              </p>
              <p className="text-[11px] text-[#475569] mt-1.5 max-w-md leading-relaxed">
                リングバッファ・Welford標準化・EMA履歴は最大5分間保持されます（残り{" "}
                <span className="font-mono font-semibold tabular-nums text-[#0F172A]">
                  {formatElapsedMmSs(pauseRemainingSec)}
                </span>
                ）。下の「再開」で継続、または「カメラ起動・測定開始」で新規測定を開始できます。
              </p>
            </div>
          )}

          {/* Calibrating overlay */}
          {phase === "calibrating" && (
            <div className="absolute inset-0 z-30 pointer-events-none flex flex-col items-center justify-center gap-3 bg-[#0F172A]/65 p-4 text-center">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-200">
                <span className="w-[6px] h-[6px] rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
                キャリブレーション中
              </span>
              <p className="text-xl sm:text-2xl font-bold text-white">
                画面を見て目を開けてください
              </p>
              <div className="w-56 h-2 bg-white/25 rounded-[4px] overflow-hidden">
                <div
                  className="h-full bg-[#10B981] transition-all duration-100"
                  style={{ width: `${calibPct}%` }}
                />
              </div>
              <p className="text-lg font-mono font-bold tabular-nums text-white">
                {Math.ceil(calibrationRemainingSec)} 秒
              </p>
              {!isFaceDetected && (
                <div className="bg-[#FFF1F2] border border-[#FECDD3] text-[#BE123C] px-4 py-1.5 rounded-[6px] text-xs font-medium">
                  顔が認識できません。カメラの正面を見てください（検出後に計測を再開します）
                </div>
              )}
            </div>
          )}

          {/* Warmup progress overlay (0-15s) */}
          {phase === "warmup" && (
            <div className="absolute bottom-2.5 left-2.5 right-2.5 z-20 bg-[#FFFFFF]/95 border border-[#E2E8F0] rounded-[8px] px-3 py-2">
              <div className="flex items-center justify-between text-[11px] text-[#0F172A] mb-1">
                <span className="font-medium">
                  キャリブレーション完了 / 初期ウィンドウ蓄積中（15秒で暫定推論開始）
                </span>
                <span className="font-mono font-semibold tabular-nums text-[#2563EB]">
                  {warmupElapsedSec.toFixed(1)}s / {warmupRequiredSec.toFixed(0)}s
                </span>
              </div>
              <div className="w-full h-1.5 bg-[#E2E8F0] rounded-[4px] overflow-hidden">
                <div
                  className="h-full bg-[#2563EB] transition-all duration-150"
                  style={{ width: `${warmupPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Face not detected warning overlay */}
          {isStreaming && !isCameraPaused && !isFaceDetected && (
            <div className="absolute inset-0 z-30 pointer-events-none flex items-center justify-center bg-[#0F172A]/60">
              <div className="bg-[#FFFFFF] text-[#0F172A] px-5 py-3 rounded-[8px] text-center border border-[#FECDD3]">
                <p className="font-semibold text-sm text-[#BE123C]">
                  顔が検出されていません
                </p>
                <p className="text-xs mt-1 text-[#475569]">
                  カメラ正面に顔を向けてください（5秒超の未検出で平滑化履歴をリセット）
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Bottom control bar */}
        <div className="shrink-0 bg-[#FFFFFF] px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0]">
          <div className="flex flex-wrap items-center gap-2">
            {!isRunning && !isPaused && (
              <button
                type="button"
                onClick={handleStartClick}
                disabled={!isModelReady}
                className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[8px] text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer inline-flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
              >
                {isModelReady ? "カメラ起動・測定開始" : "MediaPipe準備中..."}
              </button>
            )}

            {isRunning && (
              <button
                type="button"
                onClick={onPauseStop}
                className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[8px] text-[12px] font-medium bg-[#FFF1F2] hover:bg-[#FFE4E6] text-[#BE123C] border border-[#FECDD3] transition cursor-pointer inline-flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E11D48]"
              >
                <span className="w-[8px] h-[8px] rounded-[2px] bg-[#E11D48] inline-block" />
                停止
              </button>
            )}

            {isPaused && (
              <>
                <button
                  type="button"
                  onClick={onResume}
                  className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[8px] text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition cursor-pointer inline-flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
                >
                  <span
                    className="w-0 h-0 border-y-[4px] border-y-transparent border-l-[6px] border-l-white inline-block"
                    aria-hidden="true"
                  />
                  再開
                </button>
                <button
                  type="button"
                  onClick={handleStartClick}
                  disabled={!isModelReady}
                  className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-3.5 rounded-[8px] text-[12px] font-medium bg-[#FFFFFF] hover:bg-[#F8FAFC] text-[#0F172A] border border-[#E2E8F0] hover:border-[#CBD5E1] disabled:opacity-40 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
                >
                  カメラ起動・測定開始
                </button>
              </>
            )}
          </div>

          <span className="text-[11px] font-mono tabular-nums text-slate-500">
            {isPaused
              ? `保持残り ${formatElapsedMmSs(pauseRemainingSec)}`
              : phase === "calibrating"
                ? `キャリブレーション中 ${Math.ceil(calibrationRemainingSec)}s`
                : isRunning
                  ? "WS 接続維持中"
                  : "待機中"}
          </span>
        </div>
      </div>

      {(cameraError || serverWarning || errorMessage) && (
        <div className="shrink-0 rounded-[8px] border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] text-[#92400E] break-words">
          {errorMessage || cameraError || serverWarning}
        </div>
      )}

      {/* Confirmation dialog before starting new measurement with unsaved logs */}
      {confirmRestartOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restart-confirm-title"
        >
          <div className="w-full max-w-md bg-[#FFFFFF] border border-[#E2E8F0] rounded-[8px] p-5 space-y-3 text-[#0F172A]">
            <h3
              id="restart-confirm-title"
              className="text-base font-semibold text-[#0F172A]"
            >
              前回データを自動保存して新規開始しますか？
            </h3>
            <p className="text-xs text-[#475569] leading-relaxed">
              未保存の検証ログが{" "}
              <span className="font-mono font-semibold tabular-nums text-[#0F172A]">
                {logCount}件
              </span>{" "}
              残っています。「自動保存して新規開始」を押すと、停止・一時停止区間を除外した
              CSV を自動ダウンロードした後、グラフ履歴と検証ログをリセットして新しい測定を開始します。
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmRestartOpen(false)}
                className="min-h-[44px] lg:min-h-[34px] lg:h-[34px] px-4 rounded-[8px] text-[12px] font-medium bg-[#FFFFFF] hover:bg-[#F8FAFC] text-[#0F172A] border border-[#E2E8F0] transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmRestartOpen(false);
                  onRestartWithAutoExport();
                }}
                className="min-h-[44px] lg:min-h-[34px] lg:h-[34px] px-4 rounded-[8px] text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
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
