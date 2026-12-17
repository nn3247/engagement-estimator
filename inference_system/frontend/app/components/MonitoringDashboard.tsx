// ============================================================
// components/MonitoringDashboard.tsx
// PC向け1画面収容（スクロール不要）2カラム固定ダッシュボード
// 左カラム: カメラ映像（下部操作バー）+ 集中度スコア（閾値上集中ゾーン着色）+ 注意事項
// 右カラム: 縦4段均等 (EAR / 眼球回転角 / 頭部回転角 / 心拍数 BPM)
// ============================================================

"use client";

import React, { useCallback, useEffect, useRef } from "react";
import { useFaceLandmarker } from "../hooks/useFaceLandmarker";
import { useFirebaseAuth } from "../hooks/useFirebaseAuth";
import { useInferenceSession } from "../hooks/useInferenceSession";
import { useWebcam } from "../hooks/useWebcam";
import { downloadVerificationCsv } from "../lib/csvExport";
import CameraPreview from "./CameraPreview";
import HeaderBar from "./HeaderBar";
import ConcentrationChart from "./charts/ConcentrationChart";
import EarChart from "./charts/EarChart";
import GazeChart from "./charts/GazeChart";
import HeadPoseChart from "./charts/HeadPoseChart";
import HeartRateChart from "./charts/HeartRateChart";

export default function MonitoringDashboard() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const {
    faceLandmarkerRef,
    isReady: isModelReady,
    error: modelError,
  } = useFaceLandmarker();
  const {
    videoRef,
    startCamera,
    stopCamera,
    error: cameraError,
  } = useWebcam();
  const { getIdToken, authError } = useFirebaseAuth();

  const {
    phase,
    isCameraPaused,
    pauseRemainingSec,
    isFaceDetected,
    calibrationRemainingSec,
    warmupElapsedSec,
    warmupRequiredSec,
    backendWarmupState,
    latestPrediction,
    chartHistory,
    logCount,
    getVerificationLogs,
    serverWarning,
    errorMessage,
    warmupBackend,
    startSession,
    pauseSession,
    resumeSession,
  } = useInferenceSession({
    videoRef,
    canvasRef,
    faceLandmarkerRef,
    isModelReady,
    startCamera,
    stopCamera,
    getIdToken,
  });

  useEffect(() => {
    if (backendWarmupState === "idle") {
      warmupBackend();
    }
  }, [backendWarmupState, warmupBackend]);

  const handleRestartWithAutoExport = useCallback(() => {
    const logs = getVerificationLogs();
    if (logs.length > 0) {
      downloadVerificationCsv(logs);
    }
    void startSession();
  }, [getVerificationLogs, startSession]);

  const elapsedSec =
    latestPrediction?.time ?? (phase === "warmup" ? warmupElapsedSec : 0);

  return (
    <div className="min-h-screen lg:h-dvh lg:max-h-dvh lg:overflow-hidden flex flex-col bg-[#F8FAFC] text-[#0F172A] overflow-x-hidden">
      <HeaderBar
        phase={phase}
        isCameraPaused={isCameraPaused}
        pauseRemainingSec={pauseRemainingSec}
        isFaceDetected={isFaceDetected}
        validFrameRatio={latestPrediction?.details.valid_frame_ratio ?? null}
        latestSnrDb={latestPrediction?.details.snr_db ?? null}
        backendWarmupState={backendWarmupState}
        logCount={logCount}
        elapsedSec={elapsedSec}
        onExportCsv={() => downloadVerificationCsv(getVerificationLogs())}
      />

      <main className="flex-1 min-h-0 w-full max-w-[1600px] mx-auto px-3 sm:px-4 py-2.5 grid grid-cols-1 lg:grid-cols-12 gap-3 lg:overflow-hidden">
        {/* 左カラム (lg:col-span-6): カメラ映像＋操作バー / 集中度スコア / 注意事項 */}
        <section className="lg:col-span-6 lg:h-full lg:min-h-0 bg-[#FFFFFF] border border-[#E2E8F0] rounded-[8px] p-3 flex flex-col gap-2.5 overflow-hidden">
          <CameraPreview
            videoRef={videoRef}
            canvasRef={canvasRef}
            phase={phase}
            isModelReady={isModelReady}
            isCameraPaused={isCameraPaused}
            pauseRemainingSec={pauseRemainingSec}
            isFaceDetected={isFaceDetected}
            calibrationRemainingSec={calibrationRemainingSec}
            warmupElapsedSec={warmupElapsedSec}
            warmupRequiredSec={warmupRequiredSec}
            latestPrediction={latestPrediction}
            logCount={logCount}
            cameraError={modelError ?? authError ?? cameraError}
            serverWarning={serverWarning}
            errorMessage={errorMessage}
            onStartFresh={() => void startSession()}
            onRestartWithAutoExport={handleRestartWithAutoExport}
            onPauseStop={pauseSession}
            onResume={() => void resumeSession()}
          />

          <div className="flex-1 min-h-0 flex flex-col">
            <ConcentrationChart
              data={chartHistory}
              latestPrediction={latestPrediction}
            />
          </div>

          <div className="shrink-0 border-t border-[#E2E8F0] pt-1.5 text-[11px] leading-tight text-[#64748B] flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5">
            <span>映像は端末内で処理され、保存されません。</span>
            <span>集中度スコアは推定値であり、必ずしも正しいとは限りません。</span>
          </div>
        </section>

        {/* 右カラム (lg:col-span-6): 縦4段均等 (EAR / 眼球回転角 / 頭部回転角 / 心拍数 BPM) */}
        <section className="lg:col-span-6 lg:h-full lg:min-h-0 grid grid-cols-1 lg:grid-rows-4 gap-2 lg:overflow-hidden">
          <EarChart data={chartHistory} />
          <GazeChart data={chartHistory} />
          <HeadPoseChart data={chartHistory} />
          <HeartRateChart
            data={chartHistory}
            latestBpm={latestPrediction?.bpm ?? null}
          />
        </section>
      </main>
    </div>
  );
}
