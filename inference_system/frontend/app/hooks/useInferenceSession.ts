// ============================================================
// hooks/useInferenceSession.ts
// 25fps MediaPipe抽出・5秒キャリブレーション・5フレームWS送信・pause/resume 管理 Hook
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
  WsRefreshSuggestionMessage,
  WsSessionSummaryMessage,
} from "../types";

const TARGET_FPS = 25;
const FRAME_INTERVAL_MS = 1000 / TARGET_FPS; // 40ms
const MICRO_BATCH_SIZE = 5; // 5フレーム / 0.2s ごとに送信
const CALIBRATION_DURATION_SEC = 5.0;
const PAUSE_TIMEOUT_SEC = 300; // 5分間無再開で自動切断
const HEARTBEAT_INTERVAL_MS = 20_000;
const CHART_HISTORY_MAX_POINTS = 120; // 直近120秒（1秒ストライド=120点）

export interface UseInferenceSessionOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  faceLandmarkerRef: React.RefObject<FaceLandmarker | null>;
  isModelReady: boolean;
  isCameraRunning: boolean;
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
  logCount: number;
  getVerificationLogs: () => readonly VerificationLogRow[];
  serverWarning: string | null;
  serverWarningCode: string | null;
  errorMessage: string | null;
  sessionId: string | null;
  refreshSuggestion: WsRefreshSuggestionMessage | null;
  refreshSuggestionNonce: number;
  disconnectNonce: number;
  sessionSummary: WsSessionSummaryMessage | null;
  isSummaryLoading: boolean;
  warmupBackend: () => Promise<void>;
  prepareCamera: () => Promise<boolean>;
  stopCameraPreview: () => void;
  startSession: () => Promise<void>;
  pauseSession: (reason?: "manual" | "refresh_break") => void;
  resumeSession: () => Promise<void>;
  finishSession: (activeDurationSec?: number) => void;
  disconnectSession: () => void;
  triggerRefreshSuggestion: () => void;
  dismissRefreshSuggestion: () => void;
  resetToReady: () => void;
}

export function useInferenceSession({
  videoRef,
  canvasRef,
  faceLandmarkerRef,
  isModelReady,
  isCameraRunning,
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
  const latestPredictionRef = useRef<WsPredictionMessage | null>(null);
  const [chartHistory, setChartHistory] = useState<ChartPoint[]>([]);
  const [logCount, setLogCount] = useState(0);
  const verificationLogsRef = useRef<VerificationLogRow[]>([]);
  const [serverWarning, setServerWarning] = useState<string | null>(null);
  const [serverWarningCode, setServerWarningCode] = useState<string | null>(
    null
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [refreshSuggestion, setRefreshSuggestion] =
    useState<WsRefreshSuggestionMessage | null>(null);
  const [refreshSuggestionNonce, setRefreshSuggestionNonce] = useState(0);
  const [disconnectNonce, setDisconnectNonce] = useState(0);
  const [sessionSummary, setSessionSummary] =
    useState<WsSessionSummaryMessage | null>(null);
  const [isSummaryLoading, setIsSummaryLoading] = useState(false);

  const isCameraRunningRef = useRef(isCameraRunning);
  useEffect(() => {
    isCameraRunningRef.current = isCameraRunning;
  }, [isCameraRunning]);

  const summaryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Mutable refs for 25fps rAF loop & WebSocket lifecycle
  const wsRef = useRef<WebSocket | null>(null);
  const wsEpochRef = useRef(0);
  const sessionActionEpochRef = useRef(0);
  const pauseDeadlineMsRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const phaseRef = useRef<SessionPhase>("idle");
  const isPausedRef = useRef(false);
  const intentionalCloseRef = useRef(false);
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
    if (summaryTimeoutRef.current !== null) {
      clearTimeout(summaryTimeoutRef.current);
      summaryTimeoutRef.current = null;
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
      if (
        isPausedRef.current ||
        phaseRef.current === "idle" ||
        phaseRef.current === "finished" ||
        phaseRef.current === "error"
      ) {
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

        // ── 0. カメラ待機状態 (CameraReady: 顔位置確認のみ、送信しない) ───
        if (phaseRef.current === "camera_ready") {
          return;
        }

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
    wsEpochRef.current += 1;
    intentionalCloseRef.current = true;
    clearTimers();
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      try {
        if (
          ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING
        ) {
          ws.close(1000, "Client closed session");
        }
      } catch {
        // ignore close error
      }
    }
  }, [clearTimers]);

  const buildLocalFallbackSummary = useCallback((): WsSessionSummaryMessage => {
    const logs = verificationLogsRef.current;
    if (logs.length === 0) {
      return {
        type: "session_summary",
        message_id: "paced_or_distracted",
        message:
          "長時間の視聴お疲れさまでした！記録された復習ポイントや文字起こしから気になる箇所を振り返ってみてくださいね。",
        summary_stats: {
          mean_concentration_pct: 0,
          concentrated_ratio_pct: 0,
          second_half_delta: 0,
          refresh_count: 0,
        },
      };
    }
    const scores = logs.map((r) => r.concentration_score);
    const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
    const focusedRatio =
      logs.filter((r) => r.is_concentrated).length / logs.length;
    const mid = Math.floor(scores.length / 2);
    const delta =
      mid > 0
        ? scores.slice(mid).reduce((a, b) => a + b, 0) / (scores.length - mid) -
          scores.slice(0, mid).reduce((a, b) => a + b, 0) / mid
        : 0;

    return {
      type: "session_summary",
      message_id:
        avg >= 0.65 && delta >= -0.05
          ? "high_focus_sustained"
          : delta >= 0.05
            ? "second_half_rally"
            : avg >= 0.52 && delta <= -0.08
              ? "second_half_fatigue"
              : "paced_or_distracted",
      message:
        avg >= 0.65 && delta >= -0.05
          ? "最後までバッチリ集中できていましたね！この調子なら内容もしっかり身についているはずです。お疲れさまでした！"
          : delta >= 0.05
            ? "後半にかけてグッと集中力が上がっていましたね！尻上がりにペースを掴めていて素晴らしいです！"
            : avg >= 0.52 && delta <= -0.08
              ? "前半はとても集中できていましたが、後半は少し疲れが出てきたみたいです。復習タイムスタンプから後半のポイントだけ軽く見直してみましょう！"
              : "長時間の視聴お疲れさまでした！少し気が散りやすいタイミングがあったみたいなので、記録された復習ポイントから気になる箇所だけチェックしてみてくださいね。",
      summary_stats: {
        mean_concentration_pct: Number((avg * 100).toFixed(1)),
        concentrated_ratio_pct: Number((focusedRatio * 100).toFixed(1)),
        second_half_delta: Number(delta.toFixed(4)),
        refresh_count: 0,
      },
    };
  }, []);

  const connectWebSocket = useCallback(async () => {
    const myEpoch = ++wsEpochRef.current;
    updatePhase("connecting");
    setErrorMessage(null);

    let token = "";
    try {
      token = await getIdToken(false);
    } catch (err) {
      if (wsEpochRef.current !== myEpoch) {
        return;
      }
      console.error("[WS] Firebase トークン取得失敗:", err);
      stopCamera();
      setErrorMessage("Firebase 認証トークンの取得に失敗しました");
      updatePhase("error");
      return;
    }

    if (wsEpochRef.current !== myEpoch) {
      return;
    }

    // M-2: JWT を URL クエリ (?token=...) に埋め込まず、接続直後の初回 auth フレームで送信する
    // （uvicorn / Cloud Run アクセスログへのトークン平文記録を防止）
    const url = getBackendWsUrl();

    const ws = new WebSocket(url);
    wsRef.current = ws;
    let hasHandledReady = false;

    ws.onopen = () => {
      if (wsRef.current !== ws || wsEpochRef.current !== myEpoch) {
        return;
      }
      if (token) {
        ws.send(JSON.stringify({ type: "auth", token }));
      }
      if (heartbeatTimerRef.current !== null) {
        clearInterval(heartbeatTimerRef.current);
      }
      heartbeatTimerRef.current = setInterval(() => {
        if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping", timestamp_ms: Date.now() }));
        }
      }, HEARTBEAT_INTERVAL_MS);
    };

    ws.onmessage = (evt) => {
      if (wsRef.current !== ws || wsEpochRef.current !== myEpoch) {
        return;
      }
      try {
        const msg = JSON.parse(String(evt.data)) as ServerWsMessage;
        const isFinished = phaseRef.current === "finished";
        if (msg.type === "ready") {
          if (isFinished || hasHandledReady || cachedCalibrationRef.current !== null) {
            return;
          }
          hasHandledReady = true;
          setSessionId(msg.session_id);
          setWarmupRequiredSec(msg.warmup_sec);

          calibFramesRef.current = [];
          calibActiveAccumMsRef.current = 0;
          calibLastTickMsRef.current = performance.now();
          setCalibrationRemainingSec(CALIBRATION_DURATION_SEC);
          updatePhase("calibrating");
          startCaptureLoop();
        } else if (msg.type === "status") {
          // status acks are handled silently (no unused state updates)
        } else if (msg.type === "warmup") {
          if (isFinished) {
            return;
          }
          setWarmupElapsedSec(msg.elapsed_sec);
          setWarmupRequiredSec(msg.required_sec);
          if (
            !isPausedRef.current &&
            phaseRef.current !== "visual_only" &&
            phaseRef.current !== "full_fusion"
          ) {
            updatePhase("warmup");
          }
        } else if (msg.type === "prediction") {
          if (!isFinished) {
            setServerWarning(null);
            setServerWarningCode(null);
            latestPredictionRef.current = msg;
            setLatestPrediction(msg);
            if (!isPausedRef.current) {
              updatePhase(msg.inference_mode);
            }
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
            if (prev.length > 0 && point.time <= prev[prev.length - 1].time) {
              return prev;
            }
            const next = [...prev, point];
            return next.length > CHART_HISTORY_MAX_POINTS
              ? next.slice(next.length - CHART_HISTORY_MAX_POINTS)
              : next;
          });
          const logRow: VerificationLogRow = {
            ...point,
            raw_bpm: msg.details.raw_bpm ?? msg.bpm,
          };
          // L-2: 毎秒の全件配列コピーを避け Ref へ O(1) 追記し、件数のみ state 更新する
          verificationLogsRef.current.push(logRow);
          setLogCount(verificationLogsRef.current.length);
        } else if (msg.type === "refresh_suggestion") {
          if (isFinished) {
            return;
          }
          setRefreshSuggestion(msg);
          setRefreshSuggestionNonce((n) => n + 1);
        } else if (msg.type === "session_summary") {
          if (summaryTimeoutRef.current !== null) {
            clearTimeout(summaryTimeoutRef.current);
            summaryTimeoutRef.current = null;
          }
          setSessionSummary(msg);
          setIsSummaryLoading(false);
          // サマリー受信完了後に WS を安全にクローズする
          intentionalCloseRef.current = true;
          try {
            if (ws.readyState === WebSocket.OPEN) {
              ws.close(1000, "Session finished");
            }
          } catch {
            // ignore
          }
        } else if (msg.type === "warning") {
          if (isFinished) {
            return;
          }
          setServerWarningCode(msg.code);
          setServerWarning(
            msg.code === "LOW_FACE_DETECTION_RATE"
              ? "顔検出率が低下しています"
              : msg.message
          );
        } else if (msg.type === "error") {
          if (isFinished) {
            return;
          }
          if (msg.code === "PAUSE_TIMEOUT") {
            setErrorMessage(null);
            setServerWarningCode("DISCONNECTED");
            setServerWarning(
              "接続が切断されました。再度カメラを起動して視聴を再開してください"
            );
          } else {
            setErrorMessage(`${msg.code}: ${msg.message}`);
          }
        }
      } catch (err) {
        console.warn("[WS] メッセージ解析失敗:", err);
      }
    };

    ws.onclose = (ev) => {
      // 古いソケットの遅延 close イベントは無視する（現行セッション破壊・再キャリブレーション防止）
      if (wsRef.current !== ws || wsEpochRef.current !== myEpoch) {
        return;
      }
      if (heartbeatTimerRef.current !== null) {
        clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = null;
      }
      wsRef.current = null;

      if (intentionalCloseRef.current) {
        return;
      }

      // 終了サマリー待機中に回線切断された場合はエラー遷移せずローカルサマリーで完了させる
      if (phaseRef.current === "finished") {
        clearTimers();
        setIsSummaryLoading(false);
        setSessionSummary((prev) => prev ?? buildLocalFallbackSummary());
        return;
      }

      clearTimers();
      stopCamera();
      isPausedRef.current = false;
      setIsCameraPaused(false);
      setPauseRemainingSec(PAUSE_TIMEOUT_SEC);
      setDisconnectNonce((n) => n + 1);

      // Pause Timeout (4008): 待機状態へ戻し、グラフ履歴・検証ログは保持する
      if (ev.code === 4008) {
        setErrorMessage(null);
        setServerWarningCode("DISCONNECTED");
        setServerWarning(
          "接続が切断されました。再度カメラを起動して視聴を再開してください"
        );
        updatePhase("idle");
        return;
      }

      // Auth / Origin (4001, 4003)
      if (ev.code === 4001 || ev.code === 4003) {
        setErrorMessage(
          `サーバー接続が拒否または終了されました (code=${ev.code})`
        );
        updatePhase("error");
        return;
      }

      // 予期せぬ切断時は自動再接続・自動再キャリブレーションを行わず終了する（履歴・検証ログは保持）
      setErrorMessage(
        "推論サーバーとの接続が切断されました（グラフ履歴・検証ログは保持されています）。再測定する場合は「カメラ起動・測定開始」を押してください。"
      );
      updatePhase("error");
    };

    ws.onerror = () => {
      if (wsRef.current !== ws || wsEpochRef.current !== myEpoch) {
        return;
      }
      // 切断処理は onclose で一元的に実行
    };
  }, [
    buildLocalFallbackSummary,
    clearTimers,
    getIdToken,
    startCaptureLoop,
    stopCamera,
    updatePhase,
  ]);

  const prepareCamera = useCallback(async (): Promise<boolean> => {
    if (!isModelReady) {
      setErrorMessage("MediaPipe モデルの初期化完了をお待ちください。");
      return false;
    }

    const myActionEpoch = ++sessionActionEpochRef.current;
    closeActiveWebSocket();
    pauseDeadlineMsRef.current = null;
    intentionalCloseRef.current = false;
    isPausedRef.current = false;
    setIsCameraPaused(false);
    setPauseRemainingSec(PAUSE_TIMEOUT_SEC);
    setServerWarning(null);
    setServerWarningCode(null);
    setErrorMessage(null);
    setRefreshSuggestion(null);
    setSessionSummary(null);
    setIsSummaryLoading(false);

    if (!isCameraRunningRef.current) {
      const camOk = await startCamera();
      if (myActionEpoch !== sessionActionEpochRef.current) {
        return false;
      }
      if (!camOk) {
        updatePhase("error");
        return false;
      }
    }

    if (myActionEpoch !== sessionActionEpochRef.current) {
      return false;
    }
    updatePhase("camera_ready");
    startCaptureLoop();
    return true;
  }, [
    closeActiveWebSocket,
    isModelReady,
    startCamera,
    startCaptureLoop,
    updatePhase,
  ]);

  const stopCameraPreview = useCallback(() => {
    if (phaseRef.current !== "camera_ready") return;
    sessionActionEpochRef.current += 1;
    pauseDeadlineMsRef.current = null;
    clearTimers();
    stopCamera();
    updatePhase("idle");
  }, [clearTimers, stopCamera, updatePhase]);

  const startSession = useCallback(async () => {
    if (!isModelReady) {
      setErrorMessage("MediaPipe モデルの初期化完了をお待ちください。");
      return;
    }

    const myActionEpoch = ++sessionActionEpochRef.current;
    const reuseRunningCamera =
      phaseRef.current === "camera_ready" && isCameraRunningRef.current;

    // 既存の接続（一時停止中の WS など）があれば安全に閉じてから新規開始する
    closeActiveWebSocket();
    pauseDeadlineMsRef.current = null;
    if (!reuseRunningCamera) {
      stopCamera();
    }

    intentionalCloseRef.current = false;
    isPausedRef.current = false;
    setIsCameraPaused(false);
    setPauseRemainingSec(PAUSE_TIMEOUT_SEC);
    setChartHistory([]);
    verificationLogsRef.current = [];
    setLogCount(0);
    latestPredictionRef.current = null;
    setLatestPrediction(null);
    setServerWarning(null);
    setServerWarningCode(null);
    setErrorMessage(null);
    setWarmupElapsedSec(0);
    setRefreshSuggestion(null);
    setSessionSummary(null);
    setIsSummaryLoading(false);
    sessionStartPerfMsRef.current = null;
    cachedCalibrationRef.current = null;
    calibFramesRef.current = [];
    calibActiveAccumMsRef.current = 0;
    calibLastTickMsRef.current = null;
    frameBatchRef.current = [];

    if (!reuseRunningCamera) {
      const camOk = await startCamera();
      if (myActionEpoch !== sessionActionEpochRef.current) {
        return;
      }
      if (!camOk) {
        updatePhase("error");
        return;
      }
    }

    if (myActionEpoch !== sessionActionEpochRef.current) {
      return;
    }
    await connectWebSocket();
  }, [
    closeActiveWebSocket,
    connectWebSocket,
    isModelReady,
    startCamera,
    stopCamera,
    updatePhase,
  ]);

  // 5分間一時停止カウントダウンを状態 updater 外で安全に実行（StrictMode 二重発火・heartbeatTimer リーク防止）
  const startPauseCountdown = useCallback(() => {
    if (pauseCountdownTimerRef.current !== null) {
      clearInterval(pauseCountdownTimerRef.current);
      pauseCountdownTimerRef.current = null;
    }
    if (pauseDeadlineMsRef.current === null) {
      pauseDeadlineMsRef.current = Date.now() + PAUSE_TIMEOUT_SEC * 1000;
    }

    const tick = () => {
      if (!isPausedRef.current || phaseRef.current !== "paused") {
        if (pauseCountdownTimerRef.current !== null) {
          clearInterval(pauseCountdownTimerRef.current);
          pauseCountdownTimerRef.current = null;
        }
        return;
      }
      const deadline = pauseDeadlineMsRef.current;
      const remaining =
        deadline !== null
          ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
          : 0;

      if (remaining <= 0) {
        // 5分間無再開時は全タイマー（heartbeat含む）と WS を確実に解放（ログは保持）
        sessionActionEpochRef.current += 1;
        pauseDeadlineMsRef.current = null;
        closeActiveWebSocket();
        isPausedRef.current = false;
        setIsCameraPaused(false);
        setPauseRemainingSec(0);
        setDisconnectNonce((n) => n + 1);
        setErrorMessage(null);
        setServerWarningCode("DISCONNECTED");
        setServerWarning(
          "接続が切断されました。再度カメラを起動して視聴を再開してください"
        );
        updatePhase("idle");
        return;
      }

      setPauseRemainingSec((prev) => (prev === remaining ? prev : remaining));
    };

    tick();
    pauseCountdownTimerRef.current = setInterval(tick, 500);
  }, [closeActiveWebSocket, updatePhase]);

  const pauseSession = useCallback(
    (reason: "manual" | "refresh_break" = "manual") => {
      if (
        phaseRef.current === "idle" ||
        phaseRef.current === "camera_ready" ||
        phaseRef.current === "connecting" ||
        phaseRef.current === "paused" ||
        phaseRef.current === "finished" ||
        phaseRef.current === "error" ||
        isPausedRef.current
      ) {
        return;
      }

      sessionActionEpochRef.current += 1;
      const ws = wsRef.current;
      flushBatch();
      isPausedRef.current = true;
      setIsCameraPaused(true);
      setRefreshSuggestion(null);
      updatePhase("paused");

      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      stopCamera();

      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "pause",
            timestamp_ms: Date.now(),
            reason,
          })
        );
      }

      pauseDeadlineMsRef.current = Date.now() + PAUSE_TIMEOUT_SEC * 1000;
      setPauseRemainingSec(PAUSE_TIMEOUT_SEC);
      startPauseCountdown();
    },
    [flushBatch, startPauseCountdown, stopCamera, updatePhase]
  );

  const resumeSession = useCallback(async () => {
    if (!isPausedRef.current && phaseRef.current !== "paused") {
      return;
    }

    const myActionEpoch = ++sessionActionEpochRef.current;

    // L-1: WebSocket 接続が生存 (OPEN) しているか事前検証し、切断済みなら安全にエラー終了する
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      pauseDeadlineMsRef.current = null;
      clearTimers();
      stopCamera();
      isPausedRef.current = false;
      setIsCameraPaused(false);
      setPauseRemainingSec(PAUSE_TIMEOUT_SEC);
      setDisconnectNonce((n) => n + 1);
      setErrorMessage(
        "推論サーバーとの接続が既に切断されているため再開できません（グラフ履歴・検証ログは保持されています）。「カメラ起動・測定開始」から新しく開始してください。"
      );
      updatePhase("error");
      return;
    }

    if (pauseCountdownTimerRef.current !== null) {
      clearInterval(pauseCountdownTimerRef.current);
      pauseCountdownTimerRef.current = null;
    }

    const camOk = await startCamera();
    if (myActionEpoch !== sessionActionEpochRef.current) {
      // カメラ待機中に別操作（新規開始・終了・タイムアウト切断等）が走った場合は結果を破棄
      return;
    }
    if (!camOk) {
      setErrorMessage("カメラの再起動に失敗しました。権限を確認してください。");
      // 一時停止のまま留まる場合は残り時間カウントダウンを再開してタイムアウト監視を維持する
      if (isPausedRef.current && phaseRef.current === "paused") {
        startPauseCountdown();
      }
      return;
    }

    // カメラ権限待機・起動中に WebSocket が切断された場合もガードする
    if (wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) {
      pauseDeadlineMsRef.current = null;
      clearTimers();
      stopCamera();
      isPausedRef.current = false;
      setIsCameraPaused(false);
      setPauseRemainingSec(PAUSE_TIMEOUT_SEC);
      setDisconnectNonce((n) => n + 1);
      setErrorMessage(
        "カメラ再起動中に推論サーバーとの接続が切断されました（グラフ履歴・検証ログは保持されています）。「カメラ起動・測定開始」から新しく開始してください。"
      );
      updatePhase("error");
      return;
    }

    pauseDeadlineMsRef.current = null;
    setErrorMessage(null);
    isPausedRef.current = false;
    setIsCameraPaused(false);
    setPauseRemainingSec(PAUSE_TIMEOUT_SEC);

    ws.send(JSON.stringify({ type: "resume", timestamp_ms: Date.now() }));

    if (cachedCalibrationRef.current) {
      updatePhase(
        latestPredictionRef.current
          ? latestPredictionRef.current.inference_mode
          : "warmup"
      );
    } else {
      calibLastTickMsRef.current = performance.now();
      updatePhase("calibrating");
    }
    startCaptureLoop();
  }, [
    clearTimers,
    startCamera,
    startCaptureLoop,
    startPauseCountdown,
    stopCamera,
    updatePhase,
  ]);

  const finishSession = useCallback(
    (activeDurationSec?: number) => {
      if (phaseRef.current === "finished") return;

      sessionActionEpochRef.current += 1;
      pauseDeadlineMsRef.current = null;
      flushBatch();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (pauseCountdownTimerRef.current !== null) {
        clearInterval(pauseCountdownTimerRef.current);
        pauseCountdownTimerRef.current = null;
      }
      stopCamera();
      isPausedRef.current = false;
      setIsCameraPaused(false);
      setRefreshSuggestion(null);
      updatePhase("finished");

      const ws = wsRef.current;
      const resolvedActiveSec =
        activeDurationSec ??
        verificationLogsRef.current[verificationLogsRef.current.length - 1]
          ?.time ??
        0;

      if (ws && ws.readyState === WebSocket.OPEN) {
        setIsSummaryLoading(true);
        try {
          ws.send(
            JSON.stringify({
              type: "finish_session",
              timestamp_ms: Date.now(),
              active_duration_sec: Number(resolvedActiveSec.toFixed(3)),
            })
          );
        } catch {
          setIsSummaryLoading(false);
          setSessionSummary(buildLocalFallbackSummary());
          closeActiveWebSocket();
          return;
        }

        if (summaryTimeoutRef.current !== null) {
          clearTimeout(summaryTimeoutRef.current);
        }
        summaryTimeoutRef.current = setTimeout(() => {
          summaryTimeoutRef.current = null;
          setIsSummaryLoading(false);
          setSessionSummary((prev) => prev ?? buildLocalFallbackSummary());
          closeActiveWebSocket();
        }, 4000);
      } else {
        // CONNECTING 中等の未確立ソケットを確実に破棄し、遅延 ready による finished 上書きを防ぐ
        closeActiveWebSocket();
        setIsSummaryLoading(false);
        setSessionSummary(buildLocalFallbackSummary());
      }
    },
    [
      buildLocalFallbackSummary,
      closeActiveWebSocket,
      flushBatch,
      stopCamera,
      updatePhase,
    ]
  );

  const disconnectSession = useCallback(() => {
    sessionActionEpochRef.current += 1;
    pauseDeadlineMsRef.current = null;
    closeActiveWebSocket();
    stopCamera();
    isPausedRef.current = false;
    setIsCameraPaused(false);
    setPauseRemainingSec(PAUSE_TIMEOUT_SEC);
    setRefreshSuggestion(null);
    setDisconnectNonce((n) => n + 1);
    setErrorMessage(null);
    setServerWarningCode("DISCONNECTED");
    setServerWarning(
      "接続が切断されました。再度カメラを起動して視聴を再開してください"
    );
    updatePhase("idle");
  }, [closeActiveWebSocket, stopCamera, updatePhase]);

  const triggerRefreshSuggestion = useCallback(() => {
    setRefreshSuggestion({
      type: "refresh_suggestion",
      reason_code: "MANUAL_TRIGGER",
      reason_summary: "Manually triggered refresh suggestion from developer mode.",
      dm_score: 0.72,
      message: "集中度が少し低下しています。3分間リフレッシュしませんか？",
      recommended_break_sec: 180,
      cooldown_sec: 300,
    });
    setRefreshSuggestionNonce((n) => n + 1);
  }, []);

  const dismissRefreshSuggestion = useCallback(() => {
    setRefreshSuggestion(null);
  }, []);

  const resetToReady = useCallback(() => {
    sessionActionEpochRef.current += 1;
    pauseDeadlineMsRef.current = null;
    closeActiveWebSocket();
    stopCamera();
    isPausedRef.current = false;
    setIsCameraPaused(false);
    setRefreshSuggestion(null);
    setSessionSummary(null);
    setIsSummaryLoading(false);
    setServerWarning(null);
    setServerWarningCode(null);
    setErrorMessage(null);
    updatePhase("idle");
  }, [closeActiveWebSocket, stopCamera, updatePhase]);

  const getVerificationLogs = useCallback(
    (): readonly VerificationLogRow[] => verificationLogsRef.current,
    []
  );

  useEffect(() => {
    return () => {
      wsEpochRef.current += 1;
      intentionalCloseRef.current = true;
      clearTimers();
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        try {
          ws.close(1000, "Component unmount");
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
  };
}
