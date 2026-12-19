// ============================================================
// components/assist/AssistWorkspace.tsx
// アシスト画面メインレイアウト（デスクトップ 2ペイン + 黒帯なし動画＆同幅グラフ + 右パネル開閉）
// ============================================================

"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BackendWarmupState,
  ChartPoint,
  SessionPhase,
  VerificationLogRow,
  WsPredictionMessage,
  WsRefreshSuggestionMessage,
  WsSessionSummaryMessage,
} from "../../types";
import AssistChatPanel from "./AssistChatPanel";
import AssistConcentrationPanel from "./AssistConcentrationPanel";
import SessionSummaryView from "./SessionSummaryView";
import VideoLecturePlayer from "./VideoLecturePlayer";

export interface AssistWorkspaceProps {
  cameraStream: MediaStream | null;
  phase: SessionPhase;
  elapsedSec: number;
  isModelReady: boolean;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  calibrationRemainingSec: number;
  backendWarmupState: BackendWarmupState;
  latestPrediction: WsPredictionMessage | null;
  chartHistory: ChartPoint[];
  sessionId: string | null;
  logCount: number;
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
  getVerificationLogs: () => readonly VerificationLogRow[];
  refreshSuggestion: WsRefreshSuggestionMessage | null;
  refreshSuggestionNonce: number;
  disconnectNonce: number;
  sessionSummary: WsSessionSummaryMessage | null;
  isSummaryLoading: boolean;
  summaryDismissedForReview: boolean;
  onDismissSummaryForReview: () => void;
  onLectureVideoElement?: (el: HTMLVideoElement | null) => void;
  cameraError: string | null;
  serverWarning: string | null;
  serverWarningCode: string | null;
  errorMessage: string | null;
  onPrepareCamera: () => void;
  onStopCameraPreview: () => void;
  onStartSession: () => void;
  onPauseSession: (reason?: "manual" | "refresh_break") => void;
  onResumeSession: () => void;
  onFinishSession: () => void;
  onDismissRefreshSuggestion: () => void;
  onResetToReady: () => void;
  onExportCsv: () => void;
}

const DEFAULT_BREAK_SEC = 180;
const DEFAULT_VIDEO_ASPECT = 16 / 9;

export default function AssistWorkspace({
  cameraStream,
  phase,
  elapsedSec,
  isModelReady,
  isCameraPaused,
  pauseRemainingSec,
  isFaceDetected,
  calibrationRemainingSec,
  backendWarmupState,
  latestPrediction,
  chartHistory,
  sessionId,
  logCount,
  getIdToken,
  getVerificationLogs,
  refreshSuggestion,
  refreshSuggestionNonce,
  disconnectNonce,
  sessionSummary,
  isSummaryLoading,
  summaryDismissedForReview,
  onDismissSummaryForReview,
  onLectureVideoElement,
  cameraError,
  serverWarning,
  serverWarningCode,
  errorMessage,
  onPrepareCamera,
  onStopCameraPreview,
  onStartSession,
  onPauseSession,
  onResumeSession,
  onFinishSession,
  onDismissRefreshSuggestion,
  onResetToReady,
  onExportCsv,
}: AssistWorkspaceProps) {
  const leftColumnRef = useRef<HTMLDivElement | null>(null);
  const [leftColSize, setLeftColSize] = useState({ width: 0, height: 0 });
  const [videoAspect, setVideoAspect] = useState(DEFAULT_VIDEO_ASPECT);

  const [currentVideoSec, setCurrentVideoSec] = useState(0);
  const [maxReachedState, setMaxReachedState] = useState({ epoch: 0, sec: 0 });
  const [sessionGeneration, setSessionGeneration] = useState(0);
  const [isSidePanelOpen, setIsSidePanelOpen] = useState(true);
  const [sidePanelClosedAtNonce, setSidePanelClosedAtNonce] = useState(-1);
  const [sidePanelClosedAtDisconnectNonce, setSidePanelClosedAtDisconnectNonce] =
    useState(-1);
  const [isChartOpen, setIsChartOpen] = useState(true);
  const [seekRequest, setSeekRequest] = useState<{
    sec: number;
    nonce: number;
  } | null>(null);

  // 3分間リフレッシュ休憩状態
  const [isBreakActive, setIsBreakActive] = useState(false);
  const [breakTotalSec, setBreakTotalSec] = useState(DEFAULT_BREAK_SEC);
  const [breakRemainingSec, setBreakRemainingSec] = useState(DEFAULT_BREAK_SEC);
  const breakEndAtMsRef = useRef<number | null>(null);

  const maxReachedVideoSec =
    maxReachedState.epoch === disconnectNonce ? maxReachedState.sec : 0;
  const hasLectureStarted =
    phase === "warmup" ||
    phase === "visual_only" ||
    phase === "full_fusion" ||
    phase === "paused" ||
    phase === "finished" ||
    maxReachedVideoSec > 0;
  const effectiveBreakActive =
    isBreakActive &&
    phase !== "finished" &&
    phase !== "idle" &&
    phase !== "error";
  const isCameraActive =
    phase === "camera_ready" ||
    phase === "calibrating" ||
    phase === "warmup" ||
    phase === "visual_only" ||
    phase === "full_fusion";
  const isFaceMissing = isCameraActive && !isCameraPaused && !isFaceDetected;
  const faceRateWarning =
    serverWarningCode === "LOW_FACE_DETECTION_RATE"
      ? (serverWarning ?? "顔検出率が低下しています")
      : null;
  const connectionNotice =
    errorMessage ||
    cameraError ||
    (serverWarningCode !== "LOW_FACE_DETECTION_RATE" ? serverWarning : null) ||
    (backendWarmupState === "error" ? "サーバー接続エラー" : null);
  const effectiveSidePanelOpen =
    isSidePanelOpen ||
    (Boolean(refreshSuggestion) &&
      sidePanelClosedAtNonce !== refreshSuggestionNonce) ||
    (Boolean(connectionNotice) &&
      disconnectNonce > 0 &&
      sidePanelClosedAtDisconnectNonce !== disconnectNonce) ||
    effectiveBreakActive;
  const showSummaryOverlay =
    phase === "finished" && !summaryDismissedForReview;

  // M-6: logCount 連動のスナップショット配列で最終追記時も SessionSummaryView の useMemo を確実に更新
  const summaryLogs = useMemo(() => {
    void logCount;
    return [...getVerificationLogs()];
  }, [getVerificationLogs, logCount]);

  // 左カラムの利用可能サイズを監視し、デスクトップ1画面収容時に動画の左右黒帯がゼロ＆下のグラフと同幅になる最適幅を算出
  useEffect(() => {
    if (showSummaryOverlay) return;
    const el = leftColumnRef.current;
    if (!el) return;
    const update = () => {
      if (window.innerWidth < 1024) {
        setLeftColSize((prev) =>
          prev.width === 0 && prev.height === 0 ? prev : { width: 0, height: 0 }
        );
        return;
      }
      const rect = el.getBoundingClientRect();
      // M-7: 開発者モード切替時の 1x1px 退避領域によるサイズ破壊を無視
      if (rect.width >= 100 && rect.height >= 100) {
        const nextW = Math.floor(rect.width);
        const nextH = Math.floor(rect.height);
        setLeftColSize((prev) =>
          prev.width === nextW && prev.height === nextH
            ? prev
            : { width: nextW, height: nextH }
        );
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [showSummaryOverlay, effectiveSidePanelOpen]);

  // 動画タイトルバー(~44px) + 集中度グラフパネル(開: ~204px / 閉: ~46px) + 隙間(8px)
  const nonVideoHeight = 44 + (isChartOpen ? 204 : 46) + 8;
  const fittedColumnWidth =
    leftColSize.width > 0 && leftColSize.height > 0
      ? Math.max(
          320,
          Math.min(
            leftColSize.width,
            Math.floor(Math.max(200, leftColSize.height - nonVideoHeight) * videoAspect)
          )
        )
      : undefined;

  const handleVideoTimeUpdate = useCallback(
    (sec: number) => {
      setCurrentVideoSec(sec);
      setMaxReachedState((prev) => {
        const prevSec = prev.epoch === disconnectNonce ? prev.sec : 0;
        if (prev.epoch === disconnectNonce && sec <= prevSec) return prev;
        return { epoch: disconnectNonce, sec: Math.max(prevSec, sec) };
      });
    },
    [disconnectNonce]
  );

  const handleEndBreak = useCallback(() => {
    breakEndAtMsRef.current = null;
    setIsBreakActive(false);
    setBreakRemainingSec(DEFAULT_BREAK_SEC);
    onResumeSession();
  }, [onResumeSession]);

  const handleEndBreakRef = useRef(handleEndBreak);
  useEffect(() => {
    handleEndBreakRef.current = handleEndBreak;
  }, [handleEndBreak]);

  // 3分間休憩カウントダウンタイマー（親の1秒毎再レンダリングで破棄されないよう壁時計ベース＋Ref経由で実行）
  useEffect(() => {
    if (!effectiveBreakActive) return;
    const timer = setInterval(() => {
      const endAt = breakEndAtMsRef.current;
      const remaining =
        endAt !== null
          ? Math.max(0, Math.ceil((endAt - Date.now()) / 1000))
          : 0;
      if (remaining <= 0) {
        clearInterval(timer);
        setBreakRemainingSec(0);
        handleEndBreakRef.current();
        return;
      }
      setBreakRemainingSec(remaining);
    }, 500);
    return () => clearInterval(timer);
  }, [effectiveBreakActive]);

  const handleAcceptBreak = useCallback(() => {
    const breakSec =
      refreshSuggestion?.recommended_break_sec ?? DEFAULT_BREAK_SEC;
    setBreakTotalSec(breakSec);
    setBreakRemainingSec(breakSec);
    breakEndAtMsRef.current = Date.now() + breakSec * 1000;
    setIsBreakActive(true);
    onDismissRefreshSuggestion();
    onPauseSession("refresh_break");
  }, [onDismissRefreshSuggestion, onPauseSession, refreshSuggestion]);

  const handleCloseSidePanel = useCallback(() => {
    setIsSidePanelOpen(false);
    setSidePanelClosedAtNonce(refreshSuggestionNonce);
    setSidePanelClosedAtDisconnectNonce(disconnectNonce);
  }, [disconnectNonce, refreshSuggestionNonce]);

  const handleToggleSidePanel = useCallback(() => {
    if (effectiveSidePanelOpen) {
      setIsSidePanelOpen(false);
      setSidePanelClosedAtNonce(refreshSuggestionNonce);
      setSidePanelClosedAtDisconnectNonce(disconnectNonce);
    } else {
      setIsSidePanelOpen(true);
    }
  }, [disconnectNonce, effectiveSidePanelOpen, refreshSuggestionNonce]);

  const handleSeekToSec = useCallback((sec: number) => {
    setSeekRequest((prev) => ({ sec, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  const handleJumpFromSummary = useCallback(
    (sec: number) => {
      onDismissSummaryForReview();
      handleSeekToSec(sec);
    },
    [handleSeekToSec, onDismissSummaryForReview]
  );

  const handleRestartLecture = useCallback(() => {
    setIsBreakActive(false);
    setCurrentVideoSec(0);
    setMaxReachedState({ epoch: disconnectNonce, sec: 0 });
    setSessionGeneration((g) => g + 1);
    handleSeekToSec(0);
    onResetToReady();
  }, [disconnectNonce, handleSeekToSec, onResetToReady]);

  const handleFinishLecture = useCallback(() => {
    setIsBreakActive(false);
    onFinishSession();
  }, [onFinishSession]);

  return (
    <div
      id="panel-assist"
      role="tabpanel"
      aria-labelledby="tab-assist"
      className="flex-1 min-h-0 w-full flex flex-col lg:overflow-hidden"
    >
      {/* M-6: サマリー表示時も下の動画・クイズ/要約パネルをアンマウントせず履歴・音量・小窓位置を保持 */}
      {showSummaryOverlay && (
        <div className="flex-1 min-h-0 flex flex-col">
          <SessionSummaryView
            logs={summaryLogs}
            summary={sessionSummary}
            isSummaryLoading={isSummaryLoading}
            onExportCsv={onExportCsv}
            onJumpToTimestamp={handleJumpFromSummary}
            onRestartLecture={handleRestartLecture}
          />
        </div>
      )}

      {/* メイン 2ペイン（左: 黒帯なし動画＋同幅集中度グラフ / 右: リフレッシュ提案・休憩タイマー・クイズ・要約パネル開閉可） */}
      <div
        aria-hidden={showSummaryOverlay}
        inert={showSummaryOverlay}
        className={
          showSummaryOverlay
            ? "hidden"
            : "flex-1 min-h-0 w-full max-w-[1600px] mx-auto px-3 sm:px-5 py-3 flex flex-col gap-3 lg:overflow-hidden"
        }
      >
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3.5 lg:overflow-hidden">
          <div
            ref={leftColumnRef}
            className="flex-1 min-w-0 lg:h-full lg:min-h-0 flex flex-col items-center justify-start"
          >
            <div
              style={
                fittedColumnWidth
                  ? { width: `${fittedColumnWidth}px`, maxWidth: "100%" }
                  : undefined
              }
              className="w-full flex flex-col gap-2"
            >
              <VideoLecturePlayer
                cameraStream={cameraStream}
                phase={phase}
                elapsedSec={elapsedSec}
                isModelReady={isModelReady}
                isCameraPaused={isCameraPaused}
                pauseRemainingSec={pauseRemainingSec}
                isFaceDetected={isFaceDetected}
                calibrationRemainingSec={calibrationRemainingSec}
                isBreakActive={effectiveBreakActive}
                isSidePanelOpen={effectiveSidePanelOpen}
                videoAspect={videoAspect}
                seekRequest={seekRequest}
                disconnectNonce={disconnectNonce}
                onVideoAspectChange={setVideoAspect}
                onLectureVideoElement={onLectureVideoElement}
                onPrepareCamera={onPrepareCamera}
                onStopCameraPreview={onStopCameraPreview}
                onStartWithCalibration={onStartSession}
                onPauseSession={onPauseSession}
                onResumeSession={onResumeSession}
                onToggleSidePanel={handleToggleSidePanel}
                onTimeUpdateSec={handleVideoTimeUpdate}
                onVideoEnded={handleFinishLecture}
              />

              {/* 動画と同じ横幅に揃う折りたたみ可能な集中度推移グラフ & スコア [%]（顔検出率低下はグラフ上レイヤー表示） */}
              <AssistConcentrationPanel
                data={chartHistory}
                latestPrediction={latestPrediction}
                isWaitingForScore={
                  latestPrediction === null &&
                  (hasLectureStarted ||
                    phase === "connecting" ||
                    phase === "calibrating")
                }
                faceRateWarning={faceRateWarning}
                isOpen={isChartOpen}
                onToggle={() => setIsChartOpen((open) => !open)}
              />
            </div>
          </div>

          <div
            className={
              effectiveSidePanelOpen
                ? "w-full lg:w-[360px] xl:w-[400px] shrink-0 lg:h-full lg:min-h-0 min-h-[380px]"
                : "hidden"
            }
          >
            <AssistChatPanel
              key={`${sessionGeneration}-${disconnectNonce}`}
              currentTimeSec={currentVideoSec}
              maxReachedSec={maxReachedVideoSec}
              hasLectureStarted={hasLectureStarted}
              sessionId={sessionId}
              getIdToken={getIdToken}
              connectionNotice={connectionNotice}
              isFaceMissing={isFaceMissing}
              refreshSuggestion={refreshSuggestion}
              isBreakActive={effectiveBreakActive}
              breakRemainingSec={breakRemainingSec}
              breakTotalSec={breakTotalSec}
              onAcceptBreak={handleAcceptBreak}
              onDismissSuggestion={onDismissRefreshSuggestion}
              onEndBreak={handleEndBreak}
              onClosePanel={handleCloseSidePanel}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
