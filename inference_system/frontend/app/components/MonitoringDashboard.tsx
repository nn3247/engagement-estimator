// ============================================================
// components/MonitoringDashboard.tsx
// PC向け2カラム固定ダッシュボード (Figma デザイン + design.md/requirement.md 機能準拠)
// 左カラム: カメラ画面（下部操作バー）+ 集中度スコア時系列グラフ + 注意事項
// 右カラム: 1. EAR / 2. 眼球回転角・頭部回転角 / 3. 心拍数 (BPM)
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
import HeadGazeChart from "./charts/HeadGazeChart";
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
    verificationLogs,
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
    if (verificationLogs.length > 0) {
      downloadVerificationCsv(verificationLogs);
    }
    void startSession();
  }, [startSession, verificationLogs]);

  const elapsedSec =
    latestPrediction?.time ?? (phase === "warmup" ? warmupElapsedSec : 0);

  return (
    <div className="min-h-screen flex flex-col bg-[#0f172a] text-[#f1f5f9]">
      <HeaderBar
        phase={phase}
        isCameraPaused={isCameraPaused}
        pauseRemainingSec={pauseRemainingSec}
        isFaceDetected={isFaceDetected}
        validFrameRatio={latestPrediction?.details.valid_frame_ratio ?? null}
        latestBpm={latestPrediction?.bpm ?? null}
        inferenceMs={latestPrediction?.inference_ms ?? null}
        backendWarmupState={backendWarmupState}
        logCount={verificationLogs.length}
        elapsedSec={elapsedSec}
        onExportCsv={() => downloadVerificationCsv(verificationLogs)}
      />

      <main className="flex-1 w-full max-w-[1440px] mx-auto p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* 左カラム (lg:col-span-6): カメラ映像＋操作バー / 集中度スコア / 注意事項 */}
        <section className="lg:col-span-6 bg-[#1e293b] border border-[#334155] rounded-[12px] p-5 flex flex-col gap-4">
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
            logCount={verificationLogs.length}
            cameraError={modelError ?? authError ?? cameraError}
            serverWarning={serverWarning}
            errorMessage={errorMessage}
            onStartFresh={() => void startSession()}
            onRestartWithAutoExport={handleRestartWithAutoExport}
            onPauseStop={pauseSession}
            onResume={() => void resumeSession()}
          />

          <ConcentrationChart
            data={chartHistory}
            latestPrediction={latestPrediction}
          />

          {/* Bottom divider & disclaimer matching Figma 5:105 / 18:42 */}
          <div className="border-t border-[#334155] pt-3 text-[12px] leading-[18px] text-[#94a3b8]">
            <p>映像は端末内で処理され、保存されません。</p>
            <p>集中度スコアは推定値であり、必ずしも正しいとは限りません。</p>
          </div>
        </section>

        {/* 右カラム (lg:col-span-6): 縦3段 (EAR / 眼球回転角・頭部回転角 / 心拍数 BPM) */}
        <section className="lg:col-span-6 flex flex-col gap-4">
          <EarChart data={chartHistory} />
          <HeadGazeChart data={chartHistory} />
          <HeartRateChart
            data={chartHistory}
            latestBpm={latestPrediction?.bpm ?? null}
          />
        </section>
      </main>
    </div>
  );
}
