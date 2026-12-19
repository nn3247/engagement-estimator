// ============================================================
// components/assist/VideoLecturePlayer.tsx
// アシスト画面左ペイン: 講義動画プレイヤー (/cnn.mp4) + カメラ小窓 HUD
// + YouTube 風ホバー表示コントロールバー（動画クリックで再生/一時停止・音量調節対応）
// （<video> autoPlay 禁止・play() Promise 直列化・AbortError 吸収ルール厳守）
// ============================================================

"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { CNN_TRANSCRIPT_DATA } from "../../data/cnnLecture";
import type { SessionPhase } from "../../types";
import WebcamMirrorVideo from "../WebcamMirrorVideo";
import { formatElapsedMmSs } from "../charts/chartUtils";

interface VideoLecturePlayerProps {
  cameraStream: MediaStream | null;
  phase: SessionPhase;
  elapsedSec: number;
  isModelReady: boolean;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  calibrationRemainingSec: number;
  isBreakActive: boolean;
  isSidePanelOpen: boolean;
  videoAspect: number;
  seekRequest: { sec: number; nonce: number } | null;
  disconnectNonce: number;
  onVideoAspectChange: (aspect: number) => void;
  onLectureVideoElement?: (el: HTMLVideoElement | null) => void;
  onPrepareCamera: () => void;
  onStopCameraPreview: () => void;
  onStartWithCalibration: () => void;
  onPauseSession: () => void;
  onResumeSession: () => void;
  onToggleSidePanel: () => void;
  onTimeUpdateSec: (sec: number) => void;
  onVideoEnded: () => void;
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (err instanceof Error && err.name === "AbortError") return true;
  return false;
}

/** 0:01 / 4:59 形式（M:SS）で時刻をフォーマット */
function formatShortMmSs(sec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function VideoLecturePlayer({
  cameraStream,
  phase,
  elapsedSec,
  isModelReady,
  isCameraPaused,
  pauseRemainingSec,
  isFaceDetected,
  calibrationRemainingSec,
  isBreakActive,
  isSidePanelOpen,
  videoAspect,
  seekRequest,
  disconnectNonce,
  onVideoAspectChange,
  onLectureVideoElement,
  onPrepareCamera,
  onStopCameraPreview,
  onStartWithCalibration,
  onPauseSession,
  onResumeSession,
  onToggleSidePanel,
  onTimeUpdateSec,
  onVideoEnded,
}: VideoLecturePlayerProps) {
  const lectureVideoRef = useRef<HTMLVideoElement | null>(null);
  const videoStageRef = useRef<HTMLDivElement | null>(null);
  const miniCamRef = useRef<HTMLDivElement | null>(null);
  const miniCamDragRef = useRef<{ offsetX: number; offsetY: number } | null>(
    null
  );
  const lecturePlayPromiseRef = useRef<Promise<void> | null>(null);
  const pendingSeekSecRef = useRef<number | null>(null);
  const prevPhaseRef = useRef<SessionPhase>(phase);
  const prevBreakRef = useRef<boolean>(isBreakActive);
  const lastHandledDisconnectRef = useRef<number>(disconnectNonce);
  const lastHandledSeekNonceRef = useRef<number | null>(null);
  const hasStartedLectureRef = useRef(false);
  const lastNonZeroVolumeRef = useRef(1);
  const hideControlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(CNN_TRANSCRIPT_DATA.durationSec);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isPointerActive, setIsPointerActive] = useState(false);
  const [isControlsFocused, setIsControlsFocused] = useState(false);
  const [seekHover, setSeekHover] = useState<{
    sec: number;
    pct: number;
  } | null>(null);
  const [isSeekFocused, setIsSeekFocused] = useState(false);
  const [isMiniCameraVisible, setIsMiniCameraVisible] = useState(true);
  const [miniCamPos, setMiniCamPos] = useState<{ x: number; y: number } | null>(
    null
  );
  const [isDraggingMiniCam, setIsDraggingMiniCam] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const setLectureVideoNode = useCallback(
    (node: HTMLVideoElement | null) => {
      lectureVideoRef.current = node;
      onLectureVideoElement?.(node);
    },
    [onLectureVideoElement]
  );

  // ステージのリサイズ時にドラッグ移動済みカメラ小窓が枠外にはみ出さないようクランプ
  useEffect(() => {
    const stage = videoStageRef.current;
    if (!stage) return;
    const clampPos = () => {
      const cam = miniCamRef.current;
      if (!cam) return;
      const stageRect = stage.getBoundingClientRect();
      // M-7: 開発者モード切替時の 1x1px 退避状態ではドラッグ済み座標を潰さない
      if (stageRect.width < 100 || stageRect.height < 100) return;
      const camRect = cam.getBoundingClientRect();
      const maxX = Math.max(0, stageRect.width - camRect.width);
      const maxY = Math.max(0, stageRect.height - camRect.height);
      setMiniCamPos((prev) => {
        if (!prev) return null;
        const nx = Math.min(maxX, Math.max(0, prev.x));
        const ny = Math.min(maxY, Math.max(0, prev.y));
        if (nx === prev.x && ny === prev.y) return prev;
        return { x: nx, y: ny };
      });
    };
    const ro = new ResizeObserver(clampPos);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  // Fullscreen API 状態同期および Esc キー解除のハンドリング
  useEffect(() => {
    const syncFullscreen = () => {
      const stage = videoStageRef.current;
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
      };
      const activeEl = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
      setIsFullscreen(Boolean(stage && activeEl === stage));
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      const activeEl = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
      if (activeEl && activeEl === videoStageRef.current) {
        if (typeof doc.exitFullscreen === "function") {
          void doc.exitFullscreen().catch(() => {});
        } else if (typeof doc.webkitExitFullscreen === "function") {
          void doc.webkitExitFullscreen();
        }
      }
    };

    document.addEventListener("fullscreenchange", syncFullscreen);
    document.addEventListener("webkitfullscreenchange", syncFullscreen);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreen);
      document.removeEventListener("webkitfullscreenchange", syncFullscreen);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const handleToggleFullscreen = useCallback(async () => {
    const stage = videoStageRef.current as
      | (HTMLDivElement & {
          webkitRequestFullscreen?: () => Promise<void> | void;
        })
      | null;
    if (!stage) return;

    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const activeEl = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;

    try {
      if (activeEl === stage) {
        if (typeof doc.exitFullscreen === "function") {
          await doc.exitFullscreen();
        } else if (typeof doc.webkitExitFullscreen === "function") {
          await doc.webkitExitFullscreen();
        }
      } else {
        if (typeof stage.requestFullscreen === "function") {
          await stage.requestFullscreen();
        } else if (typeof stage.webkitRequestFullscreen === "function") {
          await stage.webkitRequestFullscreen();
        }
      }
    } catch (err) {
      console.warn("[VideoLecturePlayer] Fullscreen 切替エラー:", err);
    }
  }, []);

  const clearHideTimer = useCallback(() => {
    if (hideControlsTimerRef.current !== null) {
      clearTimeout(hideControlsTimerRef.current);
      hideControlsTimerRef.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(() => {
    clearHideTimer();
    hideControlsTimerRef.current = setTimeout(() => {
      hideControlsTimerRef.current = null;
      setIsPointerActive(false);
    }, 2200);
  }, [clearHideTimer]);

  useEffect(() => {
    return () => {
      clearHideTimer();
    };
  }, [clearHideTimer]);

  const safePlayLecture = useCallback(async () => {
    const video = lectureVideoRef.current;
    if (!video) return;
    if (lecturePlayPromiseRef.current) {
      try {
        await lecturePlayPromiseRef.current;
      } catch {
        // ignore previous AbortError
      }
    }
    if (!video.paused) return;
    try {
      const raw = video.play();
      const guarded = raw.catch((err: unknown) => {
        if (isAbortError(err)) return;
        throw err;
      });
      lecturePlayPromiseRef.current = guarded;
      await guarded;
      if (lecturePlayPromiseRef.current === guarded) {
        lecturePlayPromiseRef.current = null;
      }
    } catch (err: unknown) {
      lecturePlayPromiseRef.current = null;
      if (!isAbortError(err)) {
        console.warn("[VideoLecturePlayer] 再生エラー:", err);
      }
    }
  }, []);

  const safePauseLecture = useCallback(async () => {
    const video = lectureVideoRef.current;
    if (!video) return;
    if (lecturePlayPromiseRef.current) {
      try {
        await lecturePlayPromiseRef.current;
      } catch {
        // ignore previous AbortError
      }
    }
    if (!video.paused) {
      try {
        video.pause();
      } catch {
        // ignore pause error
      }
    }
  }, []);

  // 接続切断・タイムアウト時は動画を停止し、再生位置を冒頭 (0:00) へ巻き戻す
  useEffect(() => {
    if (disconnectNonce === lastHandledDisconnectRef.current) return;
    lastHandledDisconnectRef.current = disconnectNonce;
    hasStartedLectureRef.current = false;
    void safePauseLecture();
    const video = lectureVideoRef.current;
    if (video && video.readyState >= 1) {
      video.currentTime = 0;
      pendingSeekSecRef.current = null;
    } else {
      pendingSeekSecRef.current = 0;
    }
  }, [disconnectNonce, safePauseLecture]);

  // キャリブレーション完了 (calibrating -> warmup) で講義動画を冒頭から自動再生開始
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = phase;

    if (prev === "calibrating" && phase === "warmup") {
      hasStartedLectureRef.current = true;
      const video = lectureVideoRef.current;
      if (video && video.readyState >= 1 && video.currentTime > 0) {
        video.currentTime = 0;
      }
      void safePlayLecture();
    } else if (phase === "paused" || phase === "finished" || phase === "error") {
      void safePauseLecture();
    } else if (
      prev === "paused" &&
      (phase === "warmup" || phase === "visual_only" || phase === "full_fusion") &&
      hasStartedLectureRef.current &&
      !isBreakActive
    ) {
      void safePlayLecture();
    }
  }, [isBreakActive, phase, safePauseLecture, safePlayLecture]);

  // リフレッシュ休憩開始時に動画を確実に一時停止
  // （休憩終了後の再生再開は resumeSession のカメラ再起動＆WS再開完了に伴う phase 遷移 useEffect へ一本化）
  useEffect(() => {
    const wasBreak = prevBreakRef.current;
    prevBreakRef.current = isBreakActive;
    if (!wasBreak && isBreakActive) {
      void safePauseLecture();
    }
  }, [isBreakActive, safePauseLecture]);

  // ブラウザの別タブ・別ページへ切り替わったときは動画を確実に一時停止
  // （※アプリ内の「アシスト」↔「開発者モード」タブ切替では止めない）
  useEffect(() => {
    const handleHidden = () => {
      if (document.hidden) {
        void safePauseLecture();
      }
    };
    const handlePageHide = () => {
      void safePauseLecture();
    };
    document.addEventListener("visibilitychange", handleHidden);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      document.removeEventListener("visibilitychange", handleHidden);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [safePauseLecture]);

  // 外部からのシーク要求（復習タイムスタンプクリック等・各 nonce を 1 回のみ消費）
  useEffect(() => {
    if (!seekRequest || seekRequest.nonce === lastHandledSeekNonceRef.current) {
      return;
    }
    lastHandledSeekNonceRef.current = seekRequest.nonce;
    const video = lectureVideoRef.current;
    const clamped = Math.max(
      0,
      Math.min(duration || CNN_TRANSCRIPT_DATA.durationSec, seekRequest.sec)
    );
    if (!video || video.readyState < 1) {
      pendingSeekSecRef.current = clamped;
      return;
    }
    video.currentTime = clamped;
    pendingSeekSecRef.current = null;
    onTimeUpdateSec(clamped);
  }, [duration, onTimeUpdateSec, seekRequest]);

  const isInferring =
    phase === "warmup" || phase === "visual_only" || phase === "full_fusion";
  const isReviewMode = phase === "finished";
  const canControlPlayback = isInferring || isReviewMode;
  const isCalibratingOrConnecting =
    phase === "connecting" || phase === "calibrating";
  const showMiniCamera =
    (phase === "camera_ready" ||
      phase === "connecting" ||
      phase === "calibrating" ||
      isInferring) &&
    !isCameraPaused;

  // YouTube 同様: 再生中はカーソルが動画に乗っている／フォーカス時のみバー表示、停止・待機時は表示
  const showControlsBar =
    !isPlaying || isPointerActive || isControlsFocused || phase === "camera_ready";

  const calibPct = Math.min(
    100,
    Math.max(0, ((5 - calibrationRemainingSec) / 5) * 100)
  );
  const progressPct =
    duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
  const effectiveVolume = isMuted ? 0 : volume;
  const volumePct = Math.round(effectiveVolume * 100);

  const handlePrimaryPlayClick = () => {
    if (phase === "idle" || phase === "error") {
      onPrepareCamera();
      return;
    }
    if (phase === "camera_ready") {
      onStartWithCalibration();
      return;
    }
    if (phase === "paused" && !isBreakActive) {
      onResumeSession();
      return;
    }
    if (isInferring) {
      if (isPlaying) {
        onPauseSession();
        void safePauseLecture();
      } else {
        hasStartedLectureRef.current = true;
        void safePlayLecture();
      }
      return;
    }
    if (isReviewMode) {
      if (isPlaying) {
        void safePauseLecture();
      } else {
        hasStartedLectureRef.current = true;
        void safePlayLecture();
      }
    }
  };

  const canClickVideoStage =
    !isCalibratingOrConnecting &&
    !isBreakActive &&
    phase !== "idle" &&
    phase !== "error" &&
    phase !== "camera_ready";

  const handleVideoStageClick = () => {
    if (!canClickVideoStage) return;
    handlePrimaryPlayClick();
  };

  const handleSeekChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextSec = Number(e.target.value);
    const video = lectureVideoRef.current;
    if (!video || !Number.isFinite(nextSec)) return;
    video.currentTime = nextSec;
    setCurrentTime(nextSec);
    onTimeUpdateSec(nextSec);
  };

  const handleSeekBarMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const total = duration > 0 ? duration : CNN_TRANSCRIPT_DATA.durationSec;
    setSeekHover({
      sec: ratio * total,
      pct: ratio * 100,
    });
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVol = Math.min(1, Math.max(0, Number(e.target.value)));
    const video = lectureVideoRef.current;
    setVolume(nextVol);
    if (nextVol > 0) {
      lastNonZeroVolumeRef.current = nextVol;
      setIsMuted(false);
    } else {
      setIsMuted(true);
    }
    if (video) {
      video.volume = nextVol;
      video.muted = nextVol === 0;
    }
  };

  const handleToggleMute = () => {
    const video = lectureVideoRef.current;
    if (isMuted || volume === 0) {
      const restored =
        lastNonZeroVolumeRef.current > 0 ? lastNonZeroVolumeRef.current : 0.7;
      setVolume(restored);
      setIsMuted(false);
      if (video) {
        video.volume = restored;
        video.muted = false;
      }
    } else {
      lastNonZeroVolumeRef.current = volume;
      setIsMuted(true);
      if (video) {
        video.muted = true;
      }
    }
  };

  const handleMiniCamPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.stopPropagation();
    const stage = videoStageRef.current;
    const cam = miniCamRef.current;
    if (!stage || !cam) return;
    const stageRect = stage.getBoundingClientRect();
    const camRect = cam.getBoundingClientRect();
    miniCamDragRef.current = {
      offsetX: e.clientX - camRect.left,
      offsetY: e.clientY - camRect.top,
    };
    setMiniCamPos({
      x: Math.max(0, Math.min(stageRect.width - camRect.width, camRect.left - stageRect.left)),
      y: Math.max(0, Math.min(stageRect.height - camRect.height, camRect.top - stageRect.top)),
    });
    setIsDraggingMiniCam(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture is unsupported
    }
  };

  const handleMiniCamPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = miniCamDragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const stage = videoStageRef.current;
    const cam = miniCamRef.current;
    if (!stage || !cam) return;
    const stageRect = stage.getBoundingClientRect();
    const camRect = cam.getBoundingClientRect();
    const maxX = Math.max(0, stageRect.width - camRect.width);
    const maxY = Math.max(0, stageRect.height - camRect.height);
    const x = Math.min(maxX, Math.max(0, e.clientX - stageRect.left - drag.offsetX));
    const y = Math.min(maxY, Math.max(0, e.clientY - stageRect.top - drag.offsetY));
    setMiniCamPos({ x, y });
  };

  const handleMiniCamPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!miniCamDragRef.current) return;
    e.stopPropagation();
    miniCamDragRef.current = null;
    setIsDraggingMiniCam(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
  };

  return (
    <div className="w-full flex flex-col rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] overflow-hidden">
      {/* Lecture title bar + privacy notice + elapsed measurement time */}
      <div className="shrink-0 px-3.5 py-2 border-b border-[#E4E2DC] flex items-center justify-between gap-2 bg-[#FFFFFF]">
        <div className="min-w-0 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h2 className="font-display text-sm sm:text-[15px] font-bold text-[#18181B] truncate">
            {CNN_TRANSCRIPT_DATA.title}
          </h2>
          <span className="text-[11px] text-[#57534E] whitespace-nowrap">
            ※映像は端末内でのみ処理されます
          </span>
        </div>
        <div className="flex items-center gap-2.5 text-[11px] text-[#57534E] shrink-0">
          {(phase === "calibrating" ||
            isInferring ||
            isCameraPaused ||
            phase === "finished") && (
            <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
              <span>計測</span>
              <span className="font-mono font-semibold tabular-nums text-[#18181B]">
                {formatElapsedMmSs(elapsedSec)}
              </span>
            </span>
          )}
          {showMiniCamera && !isMiniCameraVisible && (
            <button
              type="button"
              onClick={() => setIsMiniCameraVisible(true)}
              className="min-h-[36px] lg:min-h-[28px] px-2.5 rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] hover:bg-[#F7F6F2] text-[11px] font-sans font-medium text-[#44403C] hover:text-[#18181B] transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
            >
              カメラ表示
            </button>
          )}
          {!isSidePanelOpen && (
            <button
              type="button"
              onClick={onToggleSidePanel}
              aria-label="クイズ・要約パネルを開く"
              aria-expanded={false}
              title="クイズ・要約パネルを開く"
              className="min-h-[36px] min-w-[36px] lg:min-h-[28px] lg:min-w-[28px] inline-flex items-center justify-center rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] hover:bg-[#F7F6F2] text-[#44403C] hover:text-[#18181B] transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                className="w-4 h-4"
                fill="none"
              >
                <rect
                  x="2.5"
                  y="3.5"
                  width="15"
                  height="13"
                  rx="2.2"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
                <line
                  x1="12.2"
                  y1="3.5"
                  x2="12.2"
                  y2="16.5"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Main video stage: exact video aspect ratio (zero pillarbox) + hover YouTube controls + Fullscreen API */}
      <div
        ref={videoStageRef}
        style={isFullscreen ? undefined : { aspectRatio: String(videoAspect) }}
        onMouseEnter={() => {
          setIsPointerActive(true);
          if (isPlaying) scheduleHideControls();
        }}
        onMouseMove={() => {
          setIsPointerActive(true);
          if (isPlaying) scheduleHideControls();
        }}
        onMouseLeave={() => {
          clearHideTimer();
          setIsPointerActive(false);
        }}
        onClick={handleVideoStageClick}
        className={`relative w-full bg-[#18181B] overflow-hidden ${
          isFullscreen ? "h-full" : ""
        } ${canClickVideoStage ? "cursor-pointer" : ""}`}
      >
        <video
          ref={setLectureVideoNode}
          src={CNN_TRANSCRIPT_DATA.videoSrc}
          playsInline
          preload="metadata"
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (Number.isFinite(v.duration) && v.duration > 0) {
              setDuration(v.duration);
            }
            if (v.videoWidth > 0 && v.videoHeight > 0) {
              onVideoAspectChange(v.videoWidth / v.videoHeight);
            }
            v.volume = volume;
            v.muted = isMuted;
            if (pendingSeekSecRef.current !== null) {
              const target = Math.max(
                0,
                Math.min(
                  Number.isFinite(v.duration) && v.duration > 0
                    ? v.duration
                    : CNN_TRANSCRIPT_DATA.durationSec,
                  pendingSeekSecRef.current
                )
              );
              v.currentTime = target;
              setCurrentTime(target);
              onTimeUpdateSec(target);
              pendingSeekSecRef.current = null;
            }
          }}
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime;
            setCurrentTime(t);
            onTimeUpdateSec(t);
          }}
          onPlay={() => {
            setIsPlaying(true);
            scheduleHideControls();
          }}
          onPause={() => {
            setIsPlaying(false);
            clearHideTimer();
          }}
          onEnded={() => {
            setIsPlaying(false);
            clearHideTimer();
            onVideoEnded();
          }}
          className="absolute inset-0 w-full h-full object-contain bg-[#18181B]"
        />

        {/* Overlay 1: Camera not yet started (idle / error) */}
        {(phase === "idle" || phase === "error") && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-[#18181B]/85 p-6 text-center"
          >
            <p className="font-display text-lg sm:text-xl font-bold text-white">
              カメラを起動して視聴を準備
            </p>
            <p className="text-xs text-[#E4E2DC] max-w-sm leading-relaxed">
              顔位置を確認したあと、左下の再生ボタンから 5秒キャリブレーション後に講義を開始します。
            </p>
            <button
              type="button"
              onClick={onPrepareCamera}
              disabled={!isModelReady}
              className="min-h-[44px] px-6 py-2.5 rounded-[4px] text-sm font-medium bg-[#0F766E] hover:bg-[#115E59] text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2DD4BF]"
            >
              {isModelReady ? "カメラを起動する" : "MediaPipe 準備中..."}
            </button>
          </div>
        )}

        {/* Overlay 2: CameraReady -> Start only via play button to prevent accidental playback */}
        {phase === "camera_ready" && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-[#18181B]/65 p-6 text-center">
            <p className="font-display text-base sm:text-lg font-bold text-white">
              右下の小窓で顔位置を確認し、下の再生ボタンから開始してください
            </p>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onStopCameraPreview();
              }}
              className="min-h-[44px] px-5 py-2 rounded-[4px] text-sm font-medium bg-[#FFFFFF]/15 hover:bg-[#FFFFFF]/25 text-white border border-white/30 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2DD4BF]"
            >
              カメラを停止する
            </button>
          </div>
        )}

        {/* Overlay 3: Connecting */}
        {phase === "connecting" && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2.5 bg-[#18181B]/85 p-4 text-center"
          >
            <div className="w-6 h-6 border-2 border-[#2DD4BF] border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-semibold text-white">
              推論サーバーへ接続しています...
            </p>
          </div>
        )}

        {/* Overlay 4: 5s Calibration */}
        {phase === "calibrating" && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#18181B]/80 p-5 text-center"
          >
            <p className="font-display text-xl sm:text-2xl font-bold text-white">
              画面を見て目を開けてください
            </p>
            <div className="w-60 h-1.5 bg-white/25 rounded-[2px] overflow-hidden">
              <div
                className="h-full bg-[#2DD4BF] transition-all duration-100"
                style={{ width: `${calibPct}%` }}
              />
            </div>
            <p className="text-lg font-mono font-bold tabular-nums text-white">
              残り {Math.ceil(calibrationRemainingSec)} 秒
            </p>
            {!isFaceDetected && (
              <div className="bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] px-4 py-1.5 rounded-[4px] text-xs font-medium">
                顔が認識できません。カメラ正面を見てください
              </div>
            )}
          </div>
        )}

        {/* Overlay 5: Paused (click stage or play button to resume) */}
        {phase === "paused" && !isBreakActive && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-[#18181B]/70 p-4 text-center">
            <p className="font-display text-lg sm:text-xl font-bold text-white">
              一時停止中
            </p>
            <p className="text-xs sm:text-sm font-mono tabular-nums text-[#E4E2DC]">
              「残り{formatShortMmSs(pauseRemainingSec)}」で接続が切れます
            </p>
          </div>
        )}

        {/* Mini Camera Preview HUD (closable via × & draggable anywhere inside video stage) */}
        {showMiniCamera && isMiniCameraVisible && (
          <div
            ref={miniCamRef}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={handleMiniCamPointerDown}
            onPointerMove={handleMiniCamPointerMove}
            onPointerUp={handleMiniCamPointerUp}
            onPointerCancel={handleMiniCamPointerUp}
            title="ドラッグして動画内の任意の位置へ移動できます"
            style={
              miniCamPos
                ? {
                    left: `${miniCamPos.x}px`,
                    top: `${miniCamPos.y}px`,
                    touchAction: "none",
                  }
                : { touchAction: "none" }
            }
            className={`absolute z-20 w-32 sm:w-40 aspect-video rounded-[4px] overflow-hidden border border-white/30 bg-[#18181B] select-none ${
              isDraggingMiniCam
                ? "cursor-grabbing ring-2 ring-[#2DD4BF]/80"
                : "cursor-grab"
            } ${
              miniCamPos
                ? ""
                : `right-3 transition-all duration-200 ${
                    showControlsBar ? "bottom-[72px]" : "bottom-3"
                  }`
            }`}
          >
            <WebcamMirrorVideo
              stream={cameraStream}
              className="w-full h-full object-cover -scale-x-100 pointer-events-none"
            />
            <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-[3px] bg-[#18181B]/85 text-[10px] font-medium text-white inline-flex items-center gap-1 pointer-events-none">
              <span
                className={`w-[5px] h-[5px] rounded-full ${
                  isFaceDetected ? "bg-[#2DD4BF]" : "bg-[#EF4444]"
                }`}
                aria-hidden="true"
              />
              <span>{isFaceDetected ? "顔認識 OK" : "顔未検出"}</span>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsMiniCameraVisible(false);
              }}
              aria-label="カメラプレビューを非表示にする"
              title="カメラプレビューを非表示（計測は継続）"
              className="absolute top-1 right-1 z-10 w-6 h-6 rounded-[3px] bg-[#18181B]/80 hover:bg-[#18181B] text-white/90 hover:text-white inline-flex items-center justify-center transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2DD4BF]"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                className="w-3.5 h-3.5"
                fill="none"
              >
                <path
                  d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
        )}

        {/* YouTube-style Hover Overlay Controls Bar */}
        <div
          onClick={(e) => e.stopPropagation()}
          onFocus={() => setIsControlsFocused(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsControlsFocused(false);
            }
          }}
          className={`absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/85 via-black/50 to-transparent px-3 pt-6 pb-2.5 flex flex-col gap-2 text-white select-none transition-opacity duration-200 ${
            showControlsBar
              ? "opacity-100 pointer-events-auto"
              : "opacity-0 pointer-events-none"
          }`}
        >
          {/* Progress / Seek Bar with YouTube-style hover timestamp tooltip */}
          <div
            onMouseMove={handleSeekBarMouseMove}
            onMouseLeave={() => setSeekHover(null)}
            className="relative h-3.5 flex items-center group"
          >
            {(seekHover || isSeekFocused) && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute bottom-full mb-2 -translate-x-1/2 rounded-[4px] bg-[#18181B]/95 border border-white/20 px-2 py-0.5 text-[11px] font-mono font-semibold tabular-nums text-white shadow-sm whitespace-nowrap"
                style={{
                  left: `clamp(24px, ${(seekHover ? seekHover.pct : progressPct).toFixed(2)}%, calc(100% - 24px))`,
                }}
              >
                {formatShortMmSs(seekHover ? seekHover.sec : currentTime)}
              </div>
            )}
            <div
              className={`w-full h-1 group-hover:h-1.5 transition-all rounded-full bg-white/30 overflow-hidden ${
                isSeekFocused
                  ? "outline-2 outline-offset-2 outline-[#2DD4BF]"
                  : ""
              }`}
            >
              <div
                className="h-full bg-[#2DD4BF] rounded-full"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-[#2DD4BF] transition-opacity ${
                isSeekFocused
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100"
              }`}
              style={{ left: `${progressPct}%` }}
            />
            <input
              type="range"
              aria-label="講義動画の再生位置"
              aria-valuetext={`${formatShortMmSs(currentTime)} / ${formatShortMmSs(duration)}`}
              min={0}
              max={Math.max(1, Math.floor(duration))}
              step={1}
              value={Math.min(Math.floor(duration), Math.floor(currentTime))}
              onChange={handleSeekChange}
              onFocus={() => setIsSeekFocused(true)}
              onBlur={() => setIsSeekFocused(false)}
              disabled={!canControlPlayback}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
            />
          </div>

          {/* Controls Row: Play/Pause Circle + Speaker & Volume Slider + Time Pill */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Play / Pause circular icon button */}
            <button
              type="button"
              onClick={handlePrimaryPlayClick}
              disabled={isCalibratingOrConnecting || isBreakActive || !isModelReady}
              aria-label={isPlaying ? "一時停止" : "再生"}
              title={isPlaying ? "一時停止" : "再生"}
              className="w-10 h-10 lg:w-9 lg:h-9 rounded-full bg-black/55 hover:bg-black/75 text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer inline-flex items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2DD4BF]"
            >
              {isPlaying ? (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="w-5 h-5"
                  fill="currentColor"
                >
                  <rect x="6" y="5" width="4" height="14" rx="1" />
                  <rect x="14" y="5" width="4" height="14" rx="1" />
                </svg>
              ) : (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="w-5 h-5 translate-x-[1px]"
                  fill="currentColor"
                >
                  <path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11.02-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z" />
                </svg>
              )}
            </button>

            {/* Speaker icon button + Volume slider */}
            <div className="inline-flex items-center gap-1.5 rounded-full bg-black/55 px-1.5 pr-3 h-10 lg:h-9">
              <button
                type="button"
                onClick={handleToggleMute}
                aria-label={effectiveVolume === 0 ? "ミュート解除" : "ミュート"}
                title={effectiveVolume === 0 ? "ミュート解除" : "ミュート"}
                className="w-8 h-8 rounded-full hover:bg-white/15 text-white transition cursor-pointer inline-flex items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2DD4BF]"
              >
                {effectiveVolume === 0 ? (
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className="w-5 h-5"
                    fill="currentColor"
                  >
                    <path d="M11 5 6 9H3a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h3l5 4a1 1 0 0 0 1.6-.8V5.8A1 1 0 0 0 11 5Z" />
                    <path
                      d="m16.5 9.5 5 5m0-5-5 5"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  </svg>
                ) : effectiveVolume <= 0.5 ? (
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className="w-5 h-5"
                    fill="currentColor"
                  >
                    <path d="M11 5 6 9H3a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h3l5 4a1 1 0 0 0 1.6-.8V5.8A1 1 0 0 0 11 5Z" />
                    <path
                      d="M15.5 8.8a4.5 4.5 0 0 1 0 6.4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  </svg>
                ) : (
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className="w-5 h-5"
                    fill="currentColor"
                  >
                    <path d="M11 5 6 9H3a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h3l5 4a1 1 0 0 0 1.6-.8V5.8A1 1 0 0 0 11 5Z" />
                    <path
                      d="M15.5 8.8a4.5 4.5 0 0 1 0 6.4M18.3 6a8.5 8.5 0 0 1 0 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  </svg>
                )}
              </button>

              <div className="relative w-20 h-5 flex items-center">
                <input
                  type="range"
                  aria-label="音量"
                  aria-valuetext={`${volumePct}%`}
                  min={0}
                  max={1}
                  step={0.01}
                  value={effectiveVolume}
                  onChange={handleVolumeChange}
                  className="peer absolute inset-0 z-10 w-full h-full opacity-0 cursor-pointer"
                />
                <div className="w-full h-1 rounded-full bg-white/30 overflow-hidden peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[#2DD4BF]">
                  <div
                    className="h-full bg-white rounded-full"
                    style={{ width: `${volumePct}%` }}
                  />
                </div>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-white peer-focus-visible:ring-2 peer-focus-visible:ring-[#2DD4BF]"
                  style={{ left: `${volumePct}%` }}
                />
              </div>
            </div>

            {/* Time pill (0:01 / 7:15) */}
            <div className="h-10 lg:h-9 px-3.5 rounded-full bg-black/55 inline-flex items-center text-xs font-mono font-semibold tabular-nums text-white">
              <span>{formatShortMmSs(currentTime)}</span>
              <span className="mx-1.5 text-white/60">/</span>
              <span className="text-white/85">{formatShortMmSs(duration)}</span>
            </div>

            {/* Fullscreen toggle button (far right) */}
            <button
              type="button"
              onClick={() => void handleToggleFullscreen()}
              aria-label={isFullscreen ? "最大化を解除" : "最大化"}
              aria-pressed={isFullscreen}
              title={isFullscreen ? "最大化を解除 (Esc)" : "最大化"}
              className="ml-auto w-10 h-10 lg:w-9 lg:h-9 rounded-full bg-black/55 hover:bg-black/75 text-white transition cursor-pointer inline-flex items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2DD4BF]"
            >
              {isFullscreen ? (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M9 4v5H4" />
                  <path d="M20 9h-5V4" />
                  <path d="M15 20v-5h5" />
                  <path d="M4 15h5v5" />
                </svg>
              ) : (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M4 9V4h5" />
                  <path d="M15 4h5v5" />
                  <path d="M20 15v5h-5" />
                  <path d="M9 20H4v-5" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
