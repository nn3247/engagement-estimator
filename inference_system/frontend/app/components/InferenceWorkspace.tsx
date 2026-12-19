// ============================================================
// components/InferenceWorkspace.tsx
// 同意後メインシェル:
// - 共有フック（MediaPipe / Webcam / Firebase Auth / WS Session）を一元管理
// - 常駐キャプチャ用 <video> / <canvas> によりタブ切替でもセッション・カメラ完全維持
// - デフォルト画面「アシスト」と「開発者モード（ダッシュボード）」をタブ切替
// ============================================================

"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useFaceLandmarker } from "../hooks/useFaceLandmarker";
import { useFirebaseAuth } from "../hooks/useFirebaseAuth";
import { useInferenceSession } from "../hooks/useInferenceSession";
import { useWebcam } from "../hooks/useWebcam";
import { downloadVerificationCsv } from "../lib/csvExport";
import HeaderBar, { type DashboardDisplayMode } from "./HeaderBar";
import MonitoringDashboard from "./MonitoringDashboard";
import AssistWorkspace from "./assist/AssistWorkspace";

export default function InferenceWorkspace() {
  // アシスト画面完成につきデフォルト表示は「アシスト」
  const [displayMode, setDisplayMode] = useState<DashboardDisplayMode>("assist");
  const [summaryDismissedForReview, setSummaryDismissedForReview] =
    useState(false);
  const [lectureVideoEl, setLectureVideoEl] = useState<HTMLVideoElement | null>(
    null
  );
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const {
    faceLandmarkerRef,
    isReady: isModelReady,
    error: modelError,
  } = useFaceLandmarker();
  const {
    videoRef,
    stream: cameraStream,
    isRunning: isCameraRunning,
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
    serverWarningCode,
    errorMessage,
    sessionId,
    refreshSuggestion,
    refreshSuggestionNonce,
    disconnectNonce,
    sessionSummary,
    isSummaryLoading,
    warmupBackend,
    prepareCamera,
    stopCameraPreview,
    startSession,
    pauseSession,
    resumeSession,
    finishSession,
    disconnectSession,
    triggerRefreshSuggestion,
    dismissRefreshSuggestion,
    resetToReady,
  } = useInferenceSession({
    videoRef,
    canvasRef,
    faceLandmarkerRef,
    isModelReady,
    isCameraRunning,
    startCamera,
    stopCamera,
    getIdToken,
  });

  useEffect(() => {
    if (backendWarmupState === "idle") {
      void warmupBackend();
    }
  }, [backendWarmupState, warmupBackend]);

  const isActiveMeasuring =
    phase === "calibrating" ||
    phase === "warmup" ||
    phase === "visual_only" ||
    phase === "full_fusion";

  // ブラウザの別タブ・別ページへ遷移したときは計測停止と動画一時停止を同期する
  // （※アプリ内の「アシスト」↔「開発者モード」タブ切替では動画・計測を継続する）
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden && isActiveMeasuring) {
        pauseSession();
      }
    };
    const handlePageHide = () => {
      if (isActiveMeasuring) {
        pauseSession();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [isActiveMeasuring, pauseSession]);

  const handleRestartWithAutoExport = useCallback(() => {
    const logs = getVerificationLogs();
    if (logs.length > 0) {
      downloadVerificationCsv(logs);
    }
    void startSession();
  }, [getVerificationLogs, startSession]);

  const handleExportCsv = useCallback(() => {
    downloadVerificationCsv(getVerificationLogs());
  }, [getVerificationLogs]);

  const handleFinishLecture = useCallback(() => {
    setSummaryDismissedForReview(false);
    setDisplayMode("assist");
    finishSession();
  }, [finishSession]);

  const handleShowSummary = useCallback(() => {
    setSummaryDismissedForReview(false);
    setDisplayMode("assist");
  }, []);

  const handleTriggerRefreshSuggestion = useCallback(() => {
    setSummaryDismissedForReview(true);
    triggerRefreshSuggestion();
    setDisplayMode("assist");
  }, [triggerRefreshSuggestion]);

  const handlePrepareCamera = useCallback(() => {
    void prepareCamera();
  }, [prepareCamera]);

  const handleStartSession = useCallback(() => {
    void startSession();
  }, [startSession]);

  const handleResumeSession = useCallback(() => {
    void resumeSession();
  }, [resumeSession]);

  const handleDismissSummaryForReview = useCallback(() => {
    setSummaryDismissedForReview(true);
  }, []);

  const handleResetToReady = useCallback(() => {
    setSummaryDismissedForReview(false);
    resetToReady();
  }, [resetToReady]);

  const elapsedSec =
    latestPrediction?.time ?? (phase === "warmup" ? warmupElapsedSec : 0);
  const combinedCameraError = modelError ?? authError ?? cameraError;

  return (
    <div className="min-h-screen lg:h-dvh lg:max-h-dvh lg:overflow-hidden flex flex-col bg-[#F7F6F2] text-[#18181B] overflow-x-hidden">
      {/*
        MediaPipe 抽出用の常駐 <video> / <canvas>（ビューポート内に1px維持してスロットリング回避）。
        タブ切替時にアンマウントされないため、カメラ・WS・推論ループが一切途切れない。
      */}
      <video
        ref={videoRef}
        playsInline
        muted
        aria-hidden="true"
        tabIndex={-1}
        className="fixed bottom-0 right-0 w-px h-px opacity-[0.01] pointer-events-none"
      />
      <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

      <HeaderBar
        mode={displayMode}
        onModeChange={setDisplayMode}
        phase={phase}
        isCameraPaused={isCameraPaused}
        pauseRemainingSec={pauseRemainingSec}
        isFaceDetected={isFaceDetected}
        validFrameRatio={latestPrediction?.details.valid_frame_ratio ?? null}
        latestSnrDb={latestPrediction?.details.snr_db ?? null}
        backendWarmupState={backendWarmupState}
        logCount={logCount}
        elapsedSec={elapsedSec}
        isReviewingSummary={phase === "finished" && summaryDismissedForReview}
        onExportCsv={handleExportCsv}
        onFinishLecture={handleFinishLecture}
        onShowSummary={handleShowSummary}
        onDisconnectSession={disconnectSession}
        onTriggerRefreshSuggestion={handleTriggerRefreshSuggestion}
      />

      <main className="flex-1 min-h-0 flex flex-col lg:overflow-hidden">
        {/*
          アシスト画面は動画再生位置・チャット履歴・クイズ回答履歴を維持し、
          開発者モードでも講義動画デコードを継続して PiP ミラー表示できるよう
          display:none ではなく 1px 不可視領域に退避してマウント維持する。
        */}
        <div
          aria-hidden={displayMode !== "assist"}
          inert={displayMode !== "assist"}
          className={
            displayMode === "assist"
              ? "flex-1 min-h-0 flex flex-col lg:overflow-hidden"
              : "fixed bottom-0 right-0 w-px h-px opacity-0 pointer-events-none overflow-hidden"
          }
        >
          <AssistWorkspace
            cameraStream={cameraStream}
            phase={phase}
            elapsedSec={elapsedSec}
            isModelReady={isModelReady}
            isCameraPaused={isCameraPaused}
            pauseRemainingSec={pauseRemainingSec}
            isFaceDetected={isFaceDetected}
            calibrationRemainingSec={calibrationRemainingSec}
            backendWarmupState={backendWarmupState}
            latestPrediction={latestPrediction}
            chartHistory={chartHistory}
            sessionId={sessionId}
            logCount={logCount}
            getIdToken={getIdToken}
            getVerificationLogs={getVerificationLogs}
            refreshSuggestion={refreshSuggestion}
            refreshSuggestionNonce={refreshSuggestionNonce}
            disconnectNonce={disconnectNonce}
            sessionSummary={sessionSummary}
            isSummaryLoading={isSummaryLoading}
            summaryDismissedForReview={summaryDismissedForReview}
            onDismissSummaryForReview={handleDismissSummaryForReview}
            onLectureVideoElement={setLectureVideoEl}
            cameraError={combinedCameraError}
            serverWarning={serverWarning}
            serverWarningCode={serverWarningCode}
            errorMessage={errorMessage}
            onPrepareCamera={handlePrepareCamera}
            onStopCameraPreview={stopCameraPreview}
            onStartSession={handleStartSession}
            onPauseSession={pauseSession}
            onResumeSession={handleResumeSession}
            onFinishSession={handleFinishLecture}
            onDismissRefreshSuggestion={dismissRefreshSuggestion}
            onResetToReady={handleResetToReady}
            onExportCsv={handleExportCsv}
          />
        </div>

        {displayMode === "developer" && (
          <MonitoringDashboard
            stream={cameraStream}
            lectureVideoEl={lectureVideoEl}
            phase={phase}
            isModelReady={isModelReady}
            isCameraPaused={isCameraPaused}
            pauseRemainingSec={pauseRemainingSec}
            isFaceDetected={isFaceDetected}
            calibrationRemainingSec={calibrationRemainingSec}
            warmupElapsedSec={warmupElapsedSec}
            warmupRequiredSec={warmupRequiredSec}
            latestPrediction={latestPrediction}
            chartHistory={chartHistory}
            logCount={logCount}
            cameraError={combinedCameraError}
            serverWarning={serverWarning}
            errorMessage={errorMessage}
            onPrepareCamera={handlePrepareCamera}
            onStopCameraPreview={stopCameraPreview}
            onStartFresh={handleStartSession}
            onRestartWithAutoExport={handleRestartWithAutoExport}
            onPauseStop={pauseSession}
            onResume={handleResumeSession}
          />
        )}
      </main>
    </div>
  );
}
