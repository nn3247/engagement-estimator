// ============================================================
// components/CameraPreview.tsx
// 開発者モード左カラム上段: 左半分 講義動画モニター / 右半分 カメラ映像 + 下部操作バー
// ============================================================

"use client";

import React, { useEffect, useRef, useState } from "react";
import type { SessionPhase, WsPredictionMessage } from "../types";
import WebcamMirrorVideo from "./WebcamMirrorVideo";
import { formatElapsedMmSs } from "./charts/chartUtils";

interface CameraPreviewProps {
  stream: MediaStream | null;
  lectureVideoEl: HTMLVideoElement | null;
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
  onPrepareCamera: () => void;
  onStopCameraPreview: () => void;
  onStartFresh: () => void;
  onRestartWithAutoExport: () => void;
  onPauseStop: () => void;
  onResume: () => void;
}

function formatShortMmSs(sec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function CameraPreview({
  stream,
  lectureVideoEl,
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
  onPrepareCamera,
  onStopCameraPreview,
  onStartFresh,
  onRestartWithAutoExport,
  onPauseStop,
  onResume,
}: CameraPreviewProps) {
  const [confirmRestartOpen, setConfirmRestartOpen] = useState(false);
  const [lectureMeta, setLectureMeta] = useState({
    hasFrame: false,
    isPlaying: false,
    timeText: "0:00 / 0:00",
  });
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const lectureCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // 左半分の講義動画モニターへ Assist の単一 <video> フレームを差分・間引き描画（音声重複・AbortError ゼロ、MediaPipe 競合抑制）
  useEffect(() => {
    let rafId = 0;
    let lastMetaAt = 0;
    let lastDrawAt = 0;
    let lastDrawnVideoTime = -1;
    let hasDrawnOnce = false;

    const tick = (now: number) => {
      const canvas = lectureCanvasRef.current;
      const video = lectureVideoEl;
      let hasFrame = hasDrawnOnce;

      if (
        canvas &&
        video &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.videoHeight > 0
      ) {
        const curTime = video.currentTime;
        const needsDraw =
          !hasDrawnOnce ||
          (curTime !== lastDrawnVideoTime && now - lastDrawAt >= 50);
        if (needsDraw) {
          const ctx = canvas.getContext("2d");
          if (ctx) {
            const cw = canvas.width;
            const ch = canvas.height;
            ctx.fillStyle = "#18181B";
            ctx.fillRect(0, 0, cw, ch);

            const vAspect = video.videoWidth / video.videoHeight;
            const cAspect = cw / ch;
            let drawW = cw;
            let drawH = ch;
            let drawX = 0;
            let drawY = 0;
            if (vAspect > cAspect) {
              drawH = cw / vAspect;
              drawY = (ch - drawH) / 2;
            } else {
              drawW = ch * vAspect;
              drawX = (cw - drawW) / 2;
            }
            ctx.drawImage(video, drawX, drawY, drawW, drawH);
            lastDrawnVideoTime = curTime;
            lastDrawAt = now;
            hasDrawnOnce = true;
            hasFrame = true;
          }
        }
      } else {
        hasFrame = false;
        hasDrawnOnce = false;
        lastDrawnVideoTime = -1;
      }

      if (now - lastMetaAt >= 250) {
        lastMetaAt = now;
        const isPlaying = Boolean(video && !video.paused && !video.ended);
        const cur =
          video && Number.isFinite(video.currentTime) ? video.currentTime : 0;
        const dur =
          video && Number.isFinite(video.duration) && video.duration > 0
            ? video.duration
            : 0;
        const timeText = `${formatShortMmSs(cur)} / ${formatShortMmSs(dur)}`;
        setLectureMeta((prev) =>
          prev.hasFrame === hasFrame &&
          prev.isPlaying === isPlaying &&
          prev.timeText === timeText
            ? prev
            : { hasFrame, isPlaying, timeText }
        );
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [lectureVideoEl]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (confirmRestartOpen && !dialog.open) {
      dialog.showModal();
    } else if (!confirmRestartOpen && dialog.open) {
      dialog.close();
    }
  }, [confirmRestartOpen]);

  const isCameraReady = phase === "camera_ready";
  const isRunning =
    phase === "connecting" ||
    phase === "calibrating" ||
    phase === "warmup" ||
    phase === "visual_only" ||
    phase === "full_fusion";
  const isPaused = phase === "paused";
  const isStreaming =
    phase === "warmup" || phase === "visual_only" || phase === "full_fusion";
  const showLiveVideo = (isCameraReady || isRunning) && !isCameraPaused;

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

  const handleStartMeasurementClick = () => {
    if (logCount > 0) {
      setConfirmRestartOpen(true);
      return;
    }
    onStartFresh();
  };

  return (
    <div className="shrink-0 flex flex-col gap-1.5 text-[#18181B]">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[13px] font-semibold text-[#18181B]">
            講義動画 / カメラ映像
          </h2>
          {phase === "calibrating" && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#18181B] whitespace-nowrap">
              <span
                className="w-[6px] h-[6px] rounded-full bg-[#0F766E] animate-pulse"
                aria-hidden="true"
              />
              <span>キャリブレーション</span>
              <span className="text-[11px] font-mono tabular-nums text-[#57534E]">
                残り {Math.ceil(calibrationRemainingSec)}s
              </span>
            </span>
          )}
        </div>

        {/* Compact stage progress & latency */}
        <div className="flex items-center gap-2.5 text-[11px]">
          <div className="hidden sm:flex items-center gap-1.5">
            <span
              className={
                stageStep === 1
                  ? "text-[#18181B] font-semibold"
                  : "text-[#57534E]"
              }
            >
              0〜15s
            </span>
            <span className="text-[#C7C3B9]" aria-hidden="true">/</span>
            <span
              className={
                stageStep === 2
                  ? "text-[#0F766E] font-semibold"
                  : "text-[#57534E]"
              }
            >
              15〜45s Visual
            </span>
            <span className="text-[#C7C3B9]" aria-hidden="true">/</span>
            <span
              className={
                stageStep === 3
                  ? "text-[#0F766E] font-semibold"
                  : "text-[#57534E]"
              }
            >
              45s〜 Full
            </span>
          </div>
          <span className="font-mono tabular-nums text-[#44403C]">
            {latestPrediction
              ? `${latestPrediction.inference_ms.toFixed(1)} ms`
              : "--.- ms"}
          </span>
        </div>
      </div>

      {/* Split Preview Frame (Left: Lecture Video / Right: Camera Feed) + Integrated Bottom Control Bar */}
      <div className="rounded-[4px] overflow-hidden border border-[#E4E2DC] bg-[#FFFFFF] flex flex-col">
        <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-[#E4E2DC]">
          {/* Left Half: Lecture Video Synchronized Monitor */}
          <div className="relative aspect-video w-full overflow-hidden bg-[#18181B]">
            <canvas
              ref={lectureCanvasRef}
              width={480}
              height={270}
              aria-label="講義動画再生モニター"
              className="block w-full h-full"
            />
            <div className="absolute top-2 left-2 z-20 flex items-center gap-2 pointer-events-none bg-[#18181B]/85 px-2 py-0.5 rounded-[3px]">
              <span className="text-[10px] font-medium text-white inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`w-[6px] h-[6px] rounded-full ${
                    lectureMeta.isPlaying ? "bg-[#2DD4BF]" : "bg-[#A8A29E]"
                  }`}
                />
                講義動画
              </span>
              <span className="h-2.5 w-px bg-white/25" aria-hidden="true" />
              <span className="text-[10px] font-mono tabular-nums text-white/90">
                {lectureMeta.timeText}
              </span>
            </div>
            {!lectureMeta.hasFrame && (
              <div className="absolute inset-0 flex flex-col items-center justify-center px-3 text-center">
                <span className="text-xs font-medium text-[#E4E2DC]">
                  {phase === "idle" || phase === "camera_ready"
                    ? "講義再生待機中"
                    : "講義動画を読み込み中..."}
                </span>
              </div>
            )}
          </div>

          {/* Right Half: Live Camera Feed & Calibration / Warmup Overlays */}
          <div
            className={`relative aspect-video w-full overflow-hidden ${
              showLiveVideo ? "bg-[#18181B]" : "bg-[#F7F6F2]"
            }`}
          >
            <WebcamMirrorVideo
              stream={showLiveVideo ? stream : null}
              className="absolute inset-0 w-full h-full object-cover -scale-x-100"
            />

            {/* Top-left Minimal Telemetry HUD */}
            {showLiveVideo && (
              <div className="absolute top-2 left-2 z-20 flex items-center gap-2 pointer-events-none bg-[#18181B]/85 px-2 py-0.5 rounded-[3px]">
                <span className="text-[10px] font-mono tabular-nums text-white inline-flex items-center gap-1.5">
                  <span
                    className={`w-[6px] h-[6px] rounded-full ${
                      isCameraReady
                        ? "bg-[#2DD4BF]"
                        : "bg-[#EF4444] animate-pulse"
                    }`}
                  />
                  {isCameraReady ? "待機中" : "25 FPS"}
                </span>
                <span className="h-2.5 w-px bg-white/25" aria-hidden="true" />
                <span className="text-[10px] font-medium inline-flex items-center gap-1.5 text-white">
                  <span
                    className={`w-[6px] h-[6px] rounded-full ${
                      isFaceDetected ? "bg-[#2DD4BF]" : "bg-[#EF4444]"
                    }`}
                  />
                  {isFaceDetected ? "顔認識 OK" : "顔未検出"}
                </span>
              </div>
            )}

            {/* CameraReady guidance bar */}
            {isCameraReady && (
              <div className="absolute bottom-2 left-2 right-2 z-20 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] px-2.5 py-1.5">
                <p className="text-[11px] font-medium text-[#18181B]">
                  顔位置を確認したら「測定開始」を押してください。
                </p>
              </div>
            )}

            {/* Idle / Finished / Error placeholder */}
            {!showLiveVideo && !isPaused && (
              <div className="absolute inset-2 flex flex-col items-center justify-center rounded-[3px] bg-[#F7F6F2] border border-dashed border-[#C7C3B9] text-center px-3 py-2">
                <p className="text-xs font-semibold text-[#18181B]">
                  「カメラ起動」から計測を準備できます
                </p>
                <p className="text-[11px] text-[#57534E] mt-1 leading-relaxed">
                  特徴量のみ送信し、生映像は保存されません。
                </p>
              </div>
            )}

            {/* Connecting overlay */}
            {phase === "connecting" && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-[#18181B]/85 p-3 text-center">
                <div className="w-5 h-5 border-2 border-[#2DD4BF] border-t-transparent rounded-full animate-spin" />
                <p className="text-xs font-semibold text-white">
                  サーバーへ接続しています...
                </p>
              </div>
            )}

            {/* Paused placeholder */}
            {isPaused && (
              <div className="absolute inset-2 flex flex-col items-center justify-center rounded-[3px] bg-[#F7F6F2] border border-dashed border-[#C7C3B9] text-center p-3 z-20">
                <p className="text-sm font-semibold text-[#18181B]">
                  一時停止中
                </p>
                <p className="text-[11px] text-[#44403C] mt-1 leading-relaxed">
                  状態保持 残り{" "}
                  <span className="font-mono font-semibold tabular-nums text-[#18181B]">
                    {formatElapsedMmSs(pauseRemainingSec)}
                  </span>
                </p>
              </div>
            )}

            {/* Calibrating overlay */}
            {phase === "calibrating" && (
              <div className="absolute inset-0 z-30 pointer-events-none flex flex-col items-center justify-center gap-2 bg-[#18181B]/75 p-3 text-center">
                <p className="font-display text-sm sm:text-base font-bold text-white">
                  画面を見て目を開けてください
                </p>
                <div className="w-40 h-1.5 bg-white/25 rounded-[2px] overflow-hidden">
                  <div
                    className="h-full bg-[#2DD4BF] transition-all duration-100"
                    style={{ width: `${calibPct}%` }}
                  />
                </div>
                <p className="text-sm font-mono font-bold tabular-nums text-white">
                  {Math.ceil(calibrationRemainingSec)} 秒
                </p>
                {!isFaceDetected && (
                  <div className="bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] px-2.5 py-1 rounded-[4px] text-[10px] font-medium">
                    顔が認識できません
                  </div>
                )}
              </div>
            )}

            {/* Warmup progress overlay (0-15s) */}
            {phase === "warmup" && (
              <div className="absolute bottom-2 left-2 right-2 z-20 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] px-2.5 py-1.5">
                <div className="flex items-center justify-between text-[10px] text-[#18181B] mb-1">
                  <span className="font-medium truncate">
                    初期蓄積中（15秒で開始）
                  </span>
                  <span className="font-mono font-semibold tabular-nums text-[#0F766E] shrink-0 ml-1">
                    {warmupElapsedSec.toFixed(1)}s / {warmupRequiredSec.toFixed(0)}s
                  </span>
                </div>
                <div className="w-full h-1.5 bg-[#EFEDE7] rounded-[2px] overflow-hidden">
                  <div
                    className="h-full bg-[#0F766E] transition-all duration-150"
                    style={{ width: `${warmupPct}%` }}
                  />
                </div>
              </div>
            )}

            {/* Face not detected warning overlay */}
            {isStreaming && !isCameraPaused && !isFaceDetected && (
              <div className="absolute inset-0 z-30 pointer-events-none flex items-center justify-center bg-[#18181B]/65 p-2">
                <div className="bg-[#FFFFFF] text-[#18181B] px-3 py-2 rounded-[4px] text-center border border-[#FECACA]">
                  <p className="font-semibold text-xs text-[#B91C1C]">
                    顔が検出されていません
                  </p>
                  <p className="text-[10px] mt-0.5 text-[#44403C]">
                    カメラ正面を見てください
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Bottom control bar: 1 primary action + quiet text link */}
        <div className="shrink-0 bg-[#FFFFFF] px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E4E2DC]">
          <div className="flex flex-wrap items-center gap-3">
            {!isCameraReady && !isRunning && !isPaused && (
              <button
                type="button"
                onClick={onPrepareCamera}
                disabled={!isModelReady}
                className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[4px] text-[12px] font-medium bg-[#0F766E] hover:bg-[#115E59] text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
              >
                {isModelReady ? "カメラ起動" : "MediaPipe準備中..."}
              </button>
            )}

            {isCameraReady && (
              <>
                <button
                  type="button"
                  onClick={handleStartMeasurementClick}
                  disabled={!isModelReady}
                  className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[4px] text-[12px] font-medium bg-[#0F766E] hover:bg-[#115E59] text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                >
                  測定開始
                </button>
                <button
                  type="button"
                  onClick={onStopCameraPreview}
                  className="min-h-[44px] lg:min-h-[30px] px-1 text-[12px] font-medium text-[#57534E] hover:text-[#18181B] underline underline-offset-4 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                >
                  カメラ停止
                </button>
              </>
            )}

            {isRunning && (
              <button
                type="button"
                onClick={onPauseStop}
                disabled={phase === "connecting"}
                className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[4px] text-[12px] font-medium bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#B91C1C] border border-[#FECACA] disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B91C1C]"
              >
                {phase === "connecting" ? "接続中..." : "停止"}
              </button>
            )}

            {isPaused && (
              <>
                <button
                  type="button"
                  onClick={onResume}
                  className="min-h-[44px] lg:min-h-[30px] lg:h-[30px] px-4 rounded-[4px] text-[12px] font-medium bg-[#0F766E] hover:bg-[#115E59] text-white transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                >
                  再開
                </button>
                <button
                  type="button"
                  onClick={handleStartMeasurementClick}
                  disabled={!isModelReady}
                  className="min-h-[44px] lg:min-h-[30px] px-1 text-[12px] font-medium text-[#57534E] hover:text-[#18181B] underline underline-offset-4 disabled:opacity-40 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                >
                  新規開始
                </button>
              </>
            )}
          </div>

          <span className="text-[11px] font-mono tabular-nums text-[#57534E]">
            {isPaused
              ? `保持残り ${formatElapsedMmSs(pauseRemainingSec)}`
              : phase === "calibrating"
                ? `キャリブレーション ${Math.ceil(calibrationRemainingSec)}s`
                : isCameraReady
                  ? "顔位置確認中"
                  : isRunning
                    ? "WS 接続中"
                    : "待機中"}
          </span>
        </div>
      </div>

      {(cameraError || serverWarning || errorMessage) && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 rounded-[4px] border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] text-[#92400E] break-words"
        >
          {errorMessage || cameraError || serverWarning}
        </div>
      )}

      {/* Native modal <dialog> for confirming new measurement with unsaved logs */}
      <dialog
        ref={dialogRef}
        aria-labelledby="restart-confirm-title"
        onClose={() => setConfirmRestartOpen(false)}
        className="m-auto w-[min(100%-2rem,28rem)] rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] p-6 text-[#18181B]"
      >
        <div className="space-y-3">
          <h2
            id="restart-confirm-title"
            className="font-display text-lg font-bold text-[#18181B]"
          >
            前回データを保存して新規開始しますか？
          </h2>
          <p className="text-xs text-[#44403C] leading-relaxed">
            未保存のログが{" "}
            <span className="font-mono font-semibold tabular-nums text-[#18181B]">
              {logCount}件
            </span>{" "}
            残っています。CSV をダウンロードしたあと履歴をリセットして開始します。
          </p>
          <div className="flex items-center justify-end gap-4 pt-2">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmRestartOpen(false)}
              className="min-h-[44px] lg:min-h-[34px] px-2 text-xs font-medium text-[#57534E] hover:text-[#18181B] underline underline-offset-4 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
            >
              キャンセル
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmRestartOpen(false);
                onRestartWithAutoExport();
              }}
              className="min-h-[44px] lg:min-h-[34px] lg:h-[34px] px-4 rounded-[4px] text-xs font-medium bg-[#0F766E] hover:bg-[#115E59] text-white transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
            >
              保存して新規開始
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
