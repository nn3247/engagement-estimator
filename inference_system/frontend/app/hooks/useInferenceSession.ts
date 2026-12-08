// ============================================================
// hooks/useInferenceSession.ts
// 25fps MediaPipe抽出・5秒キャリブレーション・5フレームWS送信・pause/resume・自動再接続管理 Hook
// ============================================================

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FaceLandmarker } from "@mediapipe/tasks-vision";
import { getBackendHttpUrl, getBackendWsUrl } from "../lib/backendUrls";
import {
  averageLandmarks,
  extractLandmarkCentroid,
  extractLandmarks,
} from "../lib/landmarks";
import { extractRppgRegionAverages } from "../lib/rppg";
import type {
  BackendWarmupState,
  ChartPoint,
  InferenceFramePayload,
  LandmarkPoints,
  ServerWsMessage,
  SessionPhase,
  VerificationLogRow,
  WsPredictionMessage,
} from "../types";

const TARGET_FPS = 25;
const FRAME_INTERVAL_MS = 1000 / TARGET_FPS; // 40ms
const MICRO_BATCH_SIZE = 5; // 5フレーム / 0.2s ごとに送信
const CALIBRATION_DURATION_SEC = 5.0;
const PAUSE_TIMEOUT_SEC = 300; // 5分間無再開で自動切断
const HEARTBEAT_INTERVAL_MS = 20_000;
const CHART_HISTORY_MAX_POINTS = 120; // 直近120秒（1秒ストライド=120点）
const MAX_RECONNECT_ATTEMPTS = 5;

export interface UseInferenceSessionOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  faceLandmarkerRef: React.RefObject<FaceLandmarker | null>;
  isModelReady: boolean;
  startCamera: (onReady?: () => void) => Promise<boolean>;
  stopCamera: () => void;
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
}

export interface UseInferenceSessionResult {
  phase: SessionPhase;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  calibrationRemainingSec: number;
  warmupElapsedSec: number;
  warmupRequiredSec: number;
  backendWarmupState: BackendWarmupState;
  latestPrediction: WsPredictionMessage | null;
  chartHistory: ChartPoint[];
  verificationLogs: VerificationLogRow[];
  serverWarning: string | null;
  errorMessage: string | null;
  sessionId: string | null;
  uid: string | null;
  totalPausedMs: number;
  warmupBackend: () => Promise<void>;
  startSession: () => Promise<void>;
  pauseSession: () => void;
  resumeSession: () => Promise<void>;
}

export function useInferenceSession({
  videoRef,
  canvasRef,
  faceLandmarkerRef,
  isModelReady,
  startCamera,
  stopCamera,
  getIdToken,
}: UseInferenceSessionOptions): UseInferenceSessionResult {
  const [phase, setPhase] = useState<SessionPhase>("idle");
  const [isCameraPaused, setIsCameraPaused] = useState(false);
  const [pauseRemainingSec, setPauseRemainingSec] = useState(PAUSE_TIMEOUT_SEC);
  const [isFaceDetected, setIsFaceDetected] = useState(true);
  const [calibrationRemainingSec, setCalibrationRemainingSec] = useState(
    CALIBRATION_DURATION_SEC
  );
  const [warmupElapsedSec, setWarmupElapsedSec] = useState(0);
  const [warmupRequiredSec, setWarmupRequiredSec] = useState(15);
  const [backendWarmupState, setBackendWarmupState] =
    useState<BackendWarmupState>("idle");
  const [latestPrediction, setLatestPrediction] =
    useState<WsPredictionMessage | null>(null);
  const [chartHistory, setChartHistory] = useState<ChartPoint[]>([]);
  const [verificationLogs, setVerificationLogs] = useState<
    VerificationLogRow[]
  >([]);
  const [serverWarning, setServerWarning] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [uid, setUid] = useState<string | null>(null);
  const [totalPausedMs, setTotalPausedMs] = useState(0);

  // Mutable refs for 25fps rAF loop & WebSocket lifecycle
  const wsRef = useRef<WebSocket | null>(null);
  const rafRef = useRef<number | null>(null);
  const phaseRef = useRef<SessionPhase>("idle");
  const isPausedRef = useRef(false);
  const intentionalCloseRef = useRef(false);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pauseCountdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(
    null
  );

  // Sampling & MediaPipe loop timing
  const lastSampleTimeRef = useRef(0);
  const lastVideoTimeRef = useRef(-1);
  const lastDetectMsRef = useRef(-1);
  const sessionStartPerfMsRef = useRef<number | null>(null);
  const isFaceDetectedRef = useRef(true);

  // Calibration accumulators
  const calibFramesRef = useRef<LandmarkPoints[]>([]);
  const calibActiveAccumMsRef = useRef(0);
  const calibLastTickMsRef = useRef<number | null>(null);
  const cachedCalibrationRef = useRef<{
    meanLandmarks: LandmarkPoints;
    frameCount: number;
  } | null>(null);

  // Micro-batch frame buffer (5 frames / 0.2s)
  const frameBatchRef = useRef<InferenceFramePayload[]>([]);

  const updatePhase = useCallback((next: SessionPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (heartbeatTimerRef.current !== null) {
      clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (pauseCountdownTimerRef.current !== null) {
      clearInterval(pauseCountdownTimerRef.current);
      pauseCountdownTimerRef.current = null;
    }
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const flushBatch = useCallback(() => {
    const ws = wsRef.current;
    if (
      !ws ||
      ws.readyState !== WebSocket.OPEN ||
      frameBatchRef.current.length === 0
    ) {
      return;
    }
    const batch = frameBatchRef.current.splice(0, frameBatchRef.current.length);
    ws.send(
      JSON.stringify({
        type: "frames",
        frames: batch,
      })
    );
  }, []);

  const warmupBackend = useCallback(async () => {
    setBackendWarmupState("warming");
    try {
      const res = await fetch(`${getBackendHttpUrl()}/health`, {
        method: "GET",
        cache: "no-store",
      });
      if (res.ok) {
        setBackendWarmupState("ready");
      } else {
        setBackendWarmupState("error");
      }
    } catch {
      setBackendWarmupState("error");
    }
  }, []);

  const captureLoopRef = useRef<((timestamp: number) => void) | null>(null);

  const captureStep = useCallback(
    (timestamp: number) => {
      if (isPausedRef.current || phaseRef.current === "idle") {
        return;
      }
      if (captureLoopRef.current) {
        rafRef.current = requestAnimationFrame(captureLoopRef.current);
      }

      if (timestamp - lastSampleTimeRef.current < FRAME_INTERVAL_MS) {
        return;
      }
      const prevSampleTs = lastSampleTimeRef.current;
      lastSampleTimeRef.current = timestamp;

      const video = videoRef.current;
      const canvas = canvasRef.current;
      const landmarker = faceLandmarkerRef.current;
      if (!video || !canvas || !landmarker) return;
      if (
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0 ||
        video.currentTime === lastVideoTimeRef.current
      ) {
        return;
      }

      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
      if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;

      lastVideoTimeRef.current = video.currentTime;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const detectMs = Math.floor(performance.now());
      if (detectMs <= lastDetectMsRef.current) return;
      lastDetectMsRef.current = detectMs;

      try {
        const result = landmarker.detectForVideo(video, detectMs);
        const hasFace = Boolean(result.faceLandmarks?.length);

        if (hasFace !== isFaceDetectedRef.current) {
          isFaceDetectedRef.current = hasFace;
          setIsFaceDetected(hasFace);
        }

        const lm = hasFace ? result.faceLandmarks[0] : null;

        // ── 1. 5秒間の正面注視キャリブレーション中 ───────────────────
        if (phaseRef.current === "calibrating") {
          const nowMs = performance.now();
          if (hasFace && lm) {
            const extracted = extractLandmarks(lm);
            if (extracted) {
              calibFramesRef.current.push(extracted);
            }
            if (calibLastTickMsRef.current !== null) {
              calibActiveAccumMsRef.current += Math.min(
                250,
                nowMs - calibLastTickMsRef.current
              );
            }
            calibLastTickMsRef.current = nowMs;
          } else {
            // 顔未検出時は計測延長（タイマーを進めない）
            calibLastTickMsRef.current = nowMs;
          }

          const elapsedSec = calibActiveAccumMsRef.current / 1000;
          const remaining = Math.max(0, CALIBRATION_DURATION_SEC - elapsedSec);
          setCalibrationRemainingSec(remaining);

          if (
            elapsedSec >= CALIBRATION_DURATION_SEC &&
            calibFramesRef.current.length >= 10
          ) {
            const meanLandmarks = averageLandmarks(calibFramesRef.current);
            const count = calibFramesRef.current.length;
            calibFramesRef.current = [];
            calibActiveAccumMsRef.current = 0;
            calibLastTickMsRef.current = null;

            if (meanLandmarks && wsRef.current?.readyState === WebSocket.OPEN) {
              cachedCalibrationRef.current = {
                meanLandmarks,
                frameCount: count,
              };
              wsRef.current.send(
                JSON.stringify({
                  type: "calibration",
                  timestamp_ms: Date.now(),
                  duration_sec: CALIBRATION_DURATION_SEC,
                  frame_count: count,
                  mean_landmarks: meanLandmarks,
                })
              );
              sessionStartPerfMsRef.current = performance.now();
              frameBatchRef.current = [];
              updatePhase("warmup");
            }
          }
          return;
        }

        // ── 2. リアルタイム推論フレーム収集（5フレーム毎WS送信） ────────
        if (
          phaseRef.current === "warmup" ||
          phaseRef.current === "visual_only" ||
          phaseRef.current === "full_fusion"
        ) {
          const nowPerf = performance.now();
          if (sessionStartPerfMsRef.current === null) {
            sessionStartPerfMsRef.current = nowPerf;
          }
          const relTimeSec = Number(
            ((nowPerf - sessionStartPerfMsRef.current) / 1000).toFixed(3)
          );

          const landmarks = lm ? extractLandmarks(lm) : null;
          const centroid = lm ? extractLandmarkCentroid(lm) : null;
          const rppg = ctx && lm ? extractRppgRegionAverages(ctx, lm) : null;

          frameBatchRef.current.push({
            time: relTimeSec,
            client_epoch_ms: Date.now(),
            client_perf_ms: Number(nowPerf.toFixed(2)),
            rppg,
            landmarks,
            landmark_centroid: centroid,
          });

          if (
            frameBatchRef.current.length >= MICRO_BATCH_SIZE ||
            (prevSampleTs > 0 && timestamp - prevSampleTs > 250)
          ) {
            flushBatch();
          }
        }
      } catch (err) {
        console.warn("[MediaPipe] 検出ループエラー:", err);
      }
    },
    [
      canvasRef,
      faceLandmarkerRef,
      flushBatch,
      updatePhase,
      videoRef,
    ]
  );

  useEffect(() => {
    captureLoopRef.current = captureStep;
  }, [captureStep]);

  const startCaptureLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }
    lastSampleTimeRef.current = 0;
    lastVideoTimeRef.current = -1;
    if (captureLoopRef.current) {
      rafRef.current = requestAnimationFrame(captureLoopRef.current);
    }
  }, []);

  const closeActiveWebSocket = useCallback(() => {
    intentionalCloseRef.current = true;
    clearTimers();
    if (wsRef.current) {
      try {
        if (
          wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING
        ) {
          wsRef.current.close(1000, "Client closed session");
        }
      } catch {
        // ignore close error
      }
      wsRef.current = null;
    }
  }, [clearTimers]);

  const connectWebSocketRef = useRef<
    ((isReconnect: boolean) => Promise<void>) | null
  >(null);

  const connectWebSocket = useCallback(
    async (isReconnect: boolean) => {
      updatePhase(isReconnect ? "reconnecting" : "connecting");
      setErrorMessage(null);

      let token = "";
      try {
        token = await getIdToken(isReconnect);
      } catch (err) {
        console.error("[WS] Firebase トークン取得失敗:", err);
        setErrorMessage("Firebase 認証トークンの取得に失敗しました");
        updatePhase("error");
        return;
      }

      const baseWs = getBackendWsUrl();
      const url = token
        ? `${baseWs}?token=${encodeURIComponent(token)}`
        : baseWs;

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttemptsRef.current = 0;
        if (heartbeatTimerRef.current !== null) {
          clearInterval(heartbeatTimerRef.current);
        }
        heartbeatTimerRef.current = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping", timestamp_ms: Date.now() }));
          }
        }, HEARTBEAT_INTERVAL_MS);
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as ServerWsMessage;
          if (msg.type === "ready") {
            setSessionId(msg.session_id);
            setUid(msg.uid);
            setWarmupRequiredSec(msg.warmup_sec);

            if (isReconnect && cachedCalibrationRef.current) {
              // 再接続時はキャッシュ済みキャリブレーションを再送して即時復旧
              ws.send(
                JSON.stringify({
                  type: "calibration",
                  timestamp_ms: Date.now(),
                  duration_sec: CALIBRATION_DURATION_SEC,
                  frame_count: cachedCalibrationRef.current.frameCount,
                  mean_landmarks: cachedCalibrationRef.current.meanLandmarks,
                })
              );
              updatePhase(isPausedRef.current ? "paused" : "warmup");
            } else {
              calibFramesRef.current = [];
              calibActiveAccumMsRef.current = 0;
              calibLastTickMsRef.current = performance.now();
              setCalibrationRemainingSec(CALIBRATION_DURATION_SEC);
              updatePhase("calibrating");
              startCaptureLoop();
            }
          } else if (msg.type === "status") {
            setTotalPausedMs(msg.total_paused_ms);
          } else if (msg.type === "warmup") {
            setWarmupElapsedSec(msg.elapsed_sec);
            setWarmupRequiredSec(msg.required_sec);
            if (!isPausedRef.current) {
              updatePhase("warmup");
            }
          } else if (msg.type === "prediction") {
            setServerWarning(null);
            setLatestPrediction(msg);
            if (!isPausedRef.current) {
              updatePhase(msg.inference_mode);
            }
            const point: ChartPoint = {
              time: msg.time,
              inference_mode: msg.inference_mode,
              concentration_score: msg.concentration_score,
              is_concentrated: msg.is_concentrated,
              threshold: msg.threshold,
              visual_score: msg.details.visual_score,
              vital_score: msg.details.vital_score,
              bpm: msg.bpm,
              valid_frame_ratio: msg.details.valid_frame_ratio,
              ear_ratio: msg.details.features.ear_ratio,
              head_pitch_diff: msg.details.features.head_pitch_diff,
              head_yaw_diff: msg.details.features.head_yaw_diff,
              head_roll_diff: msg.details.features.head_roll_diff,
              gaze_v_deg_diff: msg.details.features.gaze_v_deg_diff,
              gaze_h_deg_diff: msg.details.features.gaze_h_deg_diff,
              inference_ms: msg.inference_ms,
            };
            setChartHistory((prev) => {
              const next = [...prev, point];
              return next.length > CHART_HISTORY_MAX_POINTS
                ? next.slice(next.length - CHART_HISTORY_MAX_POINTS)
                : next;
            });
            const logRow: VerificationLogRow = {
              ...point,
              raw_bpm: msg.details.raw_bpm ?? msg.bpm,
            };
            setVerificationLogs((prev) => [...prev, logRow]);
          } else if (msg.type === "warning") {
            setServerWarning(msg.message);
          } else if (msg.type === "error") {
            setErrorMessage(`${msg.code}: ${msg.message}`);
          }
        } catch (err) {
          console.warn("[WS] メッセージ解析失敗:", err);
        }
      };

      ws.onclose = (ev) => {
        if (heartbeatTimerRef.current !== null) {
          clearInterval(heartbeatTimerRef.current);
          heartbeatTimerRef.current = null;
        }
        wsRef.current = null;

        if (intentionalCloseRef.current) {
          return;
        }

        // Pause Timeout (4008): 待機状態へ戻し、検証ログは保持する
        if (ev.code === 4008) {
          clearTimers();
          stopCamera();
          isPausedRef.current = false;
          setIsCameraPaused(false);
          setPauseRemainingSec(PAUSE_TIMEOUT_SEC);
          setServerWarning(
            "一時停止が5分間続いたためサーバー接続を終了しました（検証ログは引き続きダウンロード可能です）。"
          );
          updatePhase("idle");
          return;
        }

        // Auth / Origin (4001, 4003) は自動再接続しない
        if (ev.code === 4001 || ev.code === 4003) {
          clearTimers();
          stopCamera();
          isPausedRef.current = false;
          setIsCameraPaused(false);
          setErrorMessage(`サーバー接続が拒否または終了されました (code=${ev.code})`);
          updatePhase("error");
          return;
        }

        // 一時的なネットワーク断に対する指数バックオフ再接続
        if (reconnectAttemptsRef.current < MAX_RECONNECT_ATTEMPTS) {
          const attempt = reconnectAttemptsRef.current + 1;
          reconnectAttemptsRef.current = attempt;
          const backoffMs = Math.min(16_000, 1000 * 2 ** (attempt - 1));
          updatePhase("reconnecting");
          reconnectTimerRef.current = setTimeout(() => {
            if (!intentionalCloseRef.current && connectWebSocketRef.current) {
              connectWebSocketRef.current(true);
            }
          }, backoffMs);
        } else {
          stopCamera();
          setErrorMessage(
            "推論サーバーとの接続が切れ、再接続上限に達しました。"
          );
          updatePhase("error");
        }
      };

      ws.onerror = () => {
        // onclose で再接続またはエラーハンドリングを実行
      };
    },
    [clearTimers, getIdToken, startCaptureLoop, stopCamera, updatePhase]
  );

  useEffect(() => {
    connectWebSocketRef.current = connectWebSocket;
  }, [connectWebSocket]);

  const startSession = useCallback(async () => {
    if (!isModelReady) {
      setErrorMessage("MediaPipe モデルの初期化完了をお待ちください。");
      return;
    }

    // 既存の接続（一時停止中の WS など）があれば安全に閉じてから新規開始する
    closeActiveWebSocket();
    stopCamera();

    intentionalCloseRef.current = false;
    reconnectAttemptsRef.current = 0;
    isPausedRef.current = false;
    setIsCameraPaused(false);
    setPauseRemainingSec(PAUSE_TIMEOUT_SEC);
    setTotalPausedMs(0);
    setChartHistory([]);
    setVerificationLogs([]);
    setLatestPrediction(null);
    setServerWarning(null);
    setErrorMessage(null);
    setWarmupElapsedSec(0);
    sessionStartPerfMsRef.current = null;
    cachedCalibrationRef.current = null;
    calibFramesRef.current = [];
    calibActiveAccumMsRef.current = 0;
    calibLastTickMsRef.current = null;
    frameBatchRef.current = [];

    const camOk = await startCamera();
    if (!camOk) {
      updatePhase("error");
      return;
    }

    await connectWebSocket(false);
  }, [
    closeActiveWebSocket,
    connectWebSocket,
    isModelReady,
    startCamera,
    stopCamera,
    updatePhase,
  ]);

  const pauseSession = useCallback(() => {
    if (
      phaseRef.current === "idle" ||
      phaseRef.current === "connecting" ||
      phaseRef.current === "paused" ||
      phaseRef.current === "error" ||
      isPausedRef.current
    ) {
      return;
    }

    const ws = wsRef.current;
    flushBatch();
    isPausedRef.current = true;
    setIsCameraPaused(true);
    updatePhase("paused");

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    stopCamera();

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "pause", timestamp_ms: Date.now() }));
    }

    setPauseRemainingSec(PAUSE_TIMEOUT_SEC);
    if (pauseCountdownTimerRef.current !== null) {
      clearInterval(pauseCountdownTimerRef.current);
    }
    pauseCountdownTimerRef.current = setInterval(() => {
      setPauseRemainingSec((prev) => {
        if (prev <= 1) {
          if (pauseCountdownTimerRef.current !== null) {
            clearInterval(pauseCountdownTimerRef.current);
            pauseCountdownTimerRef.current = null;
          }
          // 5分間無再開時はクライアント側からも切断してリソース解放（ログは保持）
          intentionalCloseRef.current = true;
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.close(1000, "Client 5-minute pause timeout");
          }
          wsRef.current = null;
          isPausedRef.current = false;
          setIsCameraPaused(false);
          setServerWarning(
            "停止から5分経過したため推論接続を終了しました（検証ログは保持されています）。"
          );
          updatePhase("idle");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, [flushBatch, stopCamera, updatePhase]);

  const resumeSession = useCallback(async () => {
    if (!isPausedRef.current && phaseRef.current !== "paused") {
      return;
    }

    if (pauseCountdownTimerRef.current !== null) {
      clearInterval(pauseCountdownTimerRef.current);
      pauseCountdownTimerRef.current = null;
    }

    const camOk = await startCamera();
    if (!camOk) {
      setErrorMessage("カメラの再起動に失敗しました。権限を確認してください。");
      return;
    }

    setErrorMessage(null);
    isPausedRef.current = false;
    setIsCameraPaused(false);
    setPauseRemainingSec(PAUSE_TIMEOUT_SEC);

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "resume", timestamp_ms: Date.now() }));
    }

    if (cachedCalibrationRef.current) {
      updatePhase(latestPrediction ? latestPrediction.inference_mode : "warmup");
    } else {
      calibLastTickMsRef.current = performance.now();
      updatePhase("calibrating");
    }
    startCaptureLoop();
  }, [latestPrediction, startCamera, startCaptureLoop, updatePhase]);

  useEffect(() => {
    return () => {
      intentionalCloseRef.current = true;
      clearTimers();
      if (wsRef.current) {
        try {
          wsRef.current.close(1000, "Component unmount");
        } catch {
          // ignore
        }
      }
      stopCamera();
    };
  }, [clearTimers, stopCamera]);

  return {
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
    sessionId,
    uid,
    totalPausedMs,
    warmupBackend,
    startSession,
    pauseSession,
    resumeSession,
  };
}
