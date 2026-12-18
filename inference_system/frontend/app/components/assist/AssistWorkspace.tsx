// ============================================================
// components/assist/AssistWorkspace.tsx
// アシスト画面メインレイアウト（デスクトップ 2ペイン + 黒帯なし動画＆同幅グラフ + 右パネル開閉）
// ============================================================

"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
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
  latestPrediction: WsPredictionMessage | null;
  chartHistory: ChartPoint[];
  sessionId: string | null;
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
  errorMessage: string | null;
  onPrepareCamera: () => void;
  onStopCameraPreview: () => void;
  onStartSession: () => void;
  onPauseSession: () => void;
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
  latestPrediction,
  chartHistory,
  sessionId,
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
  const [isChartOpen, setIsChartOpen] = useState(true);
  const [seekRequest, setSeekRequest] = useState<{
    sec: number;
    nonce: number;
  } | null>(null);

  // 3分間リフレッシュ休憩状態
  const [isBreakActive, setIsBreakActive] = useState(false);
  const [breakTotalSec, setBreakTotalSec] = useState(DEFAULT_BREAK_SEC);
  const [breakRemainingSec, setBreakRemainingSec] = useState(DEFAULT_BREAK_SEC);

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
  const effectiveSidePanelOpen =
    isSidePanelOpen ||
    (Boolean(refreshSuggestion) &&
      sidePanelClosedAtNonce !== refreshSuggestionNonce) ||
    effectiveBreakActive;
  const showSummaryOverlay =
    phase === "finished" && !summaryDismissedForReview;
  const hasNoticeBanner = Boolean(cameraError || serverWarning || errorMessage);

  // 左カラムの利用可能サイズを監視し、デスクトップ1画面収容時に動画の左右黒帯がゼロ＆下のグラフと同幅になる最適幅を算出
  useEffect(() => {
    if (showSummaryOverlay) return;
    const el = leftColumnRef.current;
    if (!el) return;
    const update = () => {
      if (window.innerWidth < 1024) {
        setLeftColSize({ width: 0, height: 0 });
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setLeftColSize({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        });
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

  // 動画タイトルバー(~44px) + 集中度グラフパネル(開: ~204px / 閉: ~46px) + 隙間(8px) + 警告枠
  const nonVideoHeight =
    44 + (isChartOpen ? 204 : 46) + 8 + (hasNoticeBanner ? 42 : 0);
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
    setIsBreakActive(false);
    setBreakRemainingSec(DEFAULT_BREAK_SEC);
    onResumeSession();
  }, [onResumeSession]);

  // 3分間休憩カウントダウンタイマー（0秒で自動再開）
  useEffect(() => {
    if (!effectiveBreakActive) return;
    const timer = setInterval(() => {
      setBreakRemainingSec((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          queueMicrotask(() => {
            handleEndBreak();
          });
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [effectiveBreakActive, handleEndBreak]);

  const handleAcceptBreak = useCallback(() => {
    const breakSec =
      refreshSuggestion?.recommended_break_sec ?? DEFAULT_BREAK_SEC;
    setBreakTotalSec(breakSec);
    setBreakRemainingSec(breakSec);
    setIsBreakActive(true);
    onDismissRefreshSuggestion();
    onPauseSession();
  }, [onDismissRefreshSuggestion, onPauseSession, refreshSuggestion]);

  const handleCloseSidePanel = useCallback(() => {
    setIsSidePanelOpen(false);
    setSidePanelClosedAtNonce(refreshSuggestionNonce);
  }, [refreshSuggestionNonce]);

  const handleToggleSidePanel = useCallback(() => {
    if (effectiveSidePanelOpen) {
      setIsSidePanelOpen(false);
      setSidePanelClosedAtNonce(refreshSuggestionNonce);
    } else {
      setIsSidePanelOpen(true);
    }
  }, [effectiveSidePanelOpen, refreshSuggestionNonce]);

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

  if (showSummaryOverlay) {
    return (
      <div
        id="panel-assist"
        role="tabpanel"
        aria-labelledby="tab-assist"
        className="flex-1 min-h-0 flex flex-col"
      >
        <SessionSummaryView
          logs={getVerificationLogs()}
          summary={sessionSummary}
          isSummaryLoading={isSummaryLoading}
          onExportCsv={onExportCsv}
          onJumpToTimestamp={handleJumpFromSummary}
          onRestartLecture={handleRestartLecture}
        />
      </div>
    );
  }

  return (
    <div
      id="panel-assist"
      role="tabpanel"
      aria-labelledby="tab-assist"
      className="flex-1 min-h-0 w-full max-w-[1600px] mx-auto px-3 sm:px-5 py-3 flex flex-col gap-3 lg:overflow-hidden"
    >
      {/* メイン 2ペイン（左: 黒帯なし動画＋同幅集中度グラフ / 右: リフレッシュ提案・休憩タイマー・クイズ・要約パネル開閉可） */}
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

            {/* 動画と同じ横幅に揃う折りたたみ可能な集中度推移グラフ & スコア [%] */}
            <AssistConcentrationPanel
              data={chartHistory}
              latestPrediction={latestPrediction}
              isWaitingForScore={
                latestPrediction === null &&
                (hasLectureStarted ||
                  phase === "connecting" ||
                  phase === "calibrating")
              }
              isOpen={isChartOpen}
              onToggle={() => setIsChartOpen((open) => !open)}
            />

            {hasNoticeBanner && (
              <div
                role="status"
                aria-live="polite"
                className="shrink-0 rounded-[4px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-1.5 text-xs text-[#92400E] break-words"
              >
                {errorMessage || cameraError || serverWarning}
              </div>
            )}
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
  );
}
