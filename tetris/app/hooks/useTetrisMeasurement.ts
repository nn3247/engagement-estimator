// ============================================================
// tetris/app/hooks/useTetrisMeasurement.ts
// キャリブレーション・テトリス計測・データ蓄積・自動ダウンロードを統括するHook
// ============================================================

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FaceLandmarker, NormalizedLandmark } from "@mediapipe/tasks-vision";
import type {
  CapturedFrame,
  CalibrationStats,
  LandmarkPoints,
  MeasurementPhase,
  TetrisGameResult,
} from "../types";
import { extractLandmarks, extractLandmarkCentroid, averageLandmarks } from "../lib/landmarks";
import { extractRppgMetrics } from "../lib/rppg";
import { downloadMeasurementCsv, downloadMeasurementJson } from "../lib/download";

const CALIBRATION_DURATION = 5.0; // 5秒
const TARGET_FPS           = 25;
const FRAME_INTERVAL       = 1000 / TARGET_FPS; // 40ms (25fps)

interface UseTetrisMeasurementProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  faceLandmarkerRef: React.RefObject<FaceLandmarker | null>;
}

export function useTetrisMeasurement({
  videoRef,
  faceLandmarkerRef,
}: UseTetrisMeasurementProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // 状態管理
  const [phase, setPhase] = useState<MeasurementPhase>("idle");
  const [status, setStatus] = useState<string>("待機中");
  const [isFaceDetected, setIsFaceDetected] = useState(false);
  const [calibrationTime, setCalibrationTime] = useState(CALIBRATION_DURATION);
  const [playTime, setPlayTime] = useState(0);
  const [recordedFramesCount, setRecordedFramesCount] = useState(0);
  const [downloadedFileName, setDownloadedFileName] = useState<string | null>(null);
  const [tetrisResults, setTetrisResults] = useState<TetrisGameResult[]>([]);

  // 参照（レンダリングサイクル外で最新値を保持）
  const phaseRef = useRef<MeasurementPhase>("idle");
  const isFaceDetectedRef = useRef(false);
  const requestRef = useRef<number | null>(null);
  const lastFrameTime = useRef<number>(0);
  const lastVideoTime = useRef<number>(-1);
  const lastProcessedMs = useRef<number>(-1);

  const calibrationStart = useRef<number | null>(null);
  const calibrationLandmarkFrames = useRef<LandmarkPoints[]>([]);
  const calibrationStatsRef = useRef<CalibrationStats | null>(null);

  const playStart = useRef<number | null>(null);
  const capturedData = useRef<CapturedFrame[]>([]);
  const tetrisResultsRef = useRef<TetrisGameResult[]>([]);

  // クリーンアップ
  useEffect(() => {
    return () => {
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
    };
  }, []);

  /** フレームデータを収集する処理 */
  const collectFrame = useCallback(
    (
      ctx: CanvasRenderingContext2D | null,
      lm: NormalizedLandmark[] | null,
      elapsedSec: number,
      timestamp: number
    ) => {
      const rppg             = (ctx && lm) ? extractRppgMetrics(ctx, lm) : null;
      const landmarks        = lm ? extractLandmarks(lm) : null;
      const landmarkCentroid = lm ? extractLandmarkCentroid(lm) : null;

      capturedData.current.push({
        time: parseFloat(elapsedSec.toFixed(3)),
        clientEpochMs: Date.now(),
        clientPerfMs: timestamp,
        label: 3,
        rppg,
        landmarks,
        landmarkCentroid,
      });

      setRecordedFramesCount(capturedData.current.length);
    },
    []
  );

  /** Unity側から受信したテトリス結果を記録する */
  const recordTetrisResult = useCallback((result: TetrisGameResult) => {
    const nextResults = [...tetrisResultsRef.current, result];
    tetrisResultsRef.current = nextResults;
    setTetrisResults(nextResults);
    setStatus(
      `テトリス結果を受信しました (スコア: ${result.score}, ライン: ${result.linesCleared}, 理由: ${result.reason})`
    );
  }, []);

  /** 計測終了＆自動CSVダウンロード処理 */
  const finishMeasurement = useCallback(() => {
    if (phaseRef.current === "completed" || phaseRef.current === "idle") return;

    phaseRef.current = "completed";
    setPhase("completed");
    setStatus("計測完了！CSVデータをダウンロードしています...");

    if (capturedData.current.length === 0) {
      setStatus("記録されたフレームデータがありません");
      return;
    }

    try {
      const savedFileName = downloadMeasurementCsv(capturedData.current);
      setDownloadedFileName(savedFileName);
      setStatus(`保存完了: ${savedFileName} (${capturedData.current.length} フレーム)`);
    } catch (err) {
      console.error("ダウンロードエラー:", err);
      setStatus("ダウンロード失敗: コンソールを確認してください");
    }
  }, []);

  /** CSVを再ダウンロードする */
  const redownloadCsv = useCallback(() => {
    if (capturedData.current.length === 0) return;
    const savedFileName = downloadMeasurementCsv(
      capturedData.current,
      downloadedFileName ?? undefined
    );
    setDownloadedFileName(savedFileName);
    setStatus(`CSV再保存完了: ${savedFileName} (${capturedData.current.length} フレーム)`);
  }, [downloadedFileName]);

  /** メタデータ付きJSONをダウンロードする（必要な場合の補助出力） */
  const downloadMetadataJson = useCallback(() => {
    if (capturedData.current.length === 0 && tetrisResultsRef.current.length === 0) return;
    const savedJsonName = downloadMeasurementJson(
      capturedData.current,
      calibrationStatsRef.current ?? undefined,
      tetrisResultsRef.current
    );
    setStatus(`JSON保存完了: ${savedJsonName}`);
  }, []);

  /** キャリブレーション経過時間を更新し、完了時にテトリスフェーズへ遷移する */
  const advanceCalibration = useCallback((nowMs: number, frameTimestamp: number) => {
    if (phaseRef.current !== "calibrating" || calibrationStart.current === null) return;

    const elapsed = (nowMs - calibrationStart.current) / 1000;
    const remaining = Math.max(0, CALIBRATION_DURATION - elapsed);
    setCalibrationTime(remaining);

    if (elapsed < CALIBRATION_DURATION) return;

    const landmarkFrames = calibrationLandmarkFrames.current;
    const n = landmarkFrames.length;
    const meanLandmarks = averageLandmarks(landmarkFrames);

    if (n > 0 && meanLandmarks) {
      calibrationStatsRef.current = {
        durationSec: CALIBRATION_DURATION,
        frameCount: n,
        meanLandmarks,
      };
    }

    capturedData.current = [];
    calibrationLandmarkFrames.current = [];
    calibrationStart.current = null;
    playStart.current = frameTimestamp;

    phaseRef.current = "playing";
    setPhase("playing");
    setStatus("テトリス開始！計測中...");
  }, []);

  /** メイン予測・計測ループ */
  const predictLoop = useCallback(
    (timestamp: number) => {
      requestRef.current = requestAnimationFrame(predictLoop);

      // フレームレート制御（25fps）
      if (timestamp - lastFrameTime.current < FRAME_INTERVAL) return;
      lastFrameTime.current = timestamp;

      // 顔検出やカメラフレームの更新状態に関わらず、キャリブレーションタイマーを確実に進める
      advanceCalibration(performance.now(), timestamp);

      const video = videoRef.current;
      const canvas = canvasRef.current;
      const faceLandmarker = faceLandmarkerRef.current;

      if (!video || !canvas || !faceLandmarker) return;
      if (
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0 ||
        video.currentTime === lastVideoTime.current
      ) {
        return;
      }

      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
      if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;
      lastVideoTime.current = video.currentTime;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const currentMs = Math.floor(performance.now());
      if (currentMs <= lastProcessedMs.current) return;
      lastProcessedMs.current = currentMs;

      try {
        const results = faceLandmarker.detectForVideo(video, currentMs);
        const hasFace = results.faceLandmarks.length > 0;

        if (hasFace) {
          if (!isFaceDetectedRef.current) {
            isFaceDetectedRef.current = true;
            setIsFaceDetected(true);
          }
        } else {
          if (isFaceDetectedRef.current) {
            isFaceDetectedRef.current = false;
            setIsFaceDetected(false);
          }
        }

        const lm = hasFace ? results.faceLandmarks[0] : null;

        // 1. キャリブレーション中 (5秒間)
        if (phaseRef.current === "calibrating") {
          if (lm) {
            const extracted = extractLandmarks(lm);
            if (extracted) {
              calibrationLandmarkFrames.current.push(extracted);
            }
          }
        }

        // 2. テトリス計測中
        else if (phaseRef.current === "playing") {
          if (playStart.current !== null) {
            const elapsed = (timestamp - playStart.current) / 1000;
            setPlayTime(elapsed);

            // フレームデータ収集
            collectFrame(hasFace ? ctx : null, lm, elapsed, timestamp);
          }
        }
      } catch (err) {
        console.error("MediaPipe推論エラー:", err);
      }
    },
    [videoRef, faceLandmarkerRef, advanceCalibration, collectFrame]
  );

  /** 計測開始（キャリブレーション開始） */
  const startMeasurement = useCallback(() => {
    if (phaseRef.current !== "idle" && phaseRef.current !== "completed") return;

    capturedData.current = [];
    tetrisResultsRef.current = [];
    calibrationLandmarkFrames.current = [];
    calibrationStatsRef.current = null;
    calibrationStart.current = performance.now();
    playStart.current = null;

    setCalibrationTime(CALIBRATION_DURATION);
    setPlayTime(0);
    setRecordedFramesCount(0);
    setDownloadedFileName(null);
    setTetrisResults([]);

    phaseRef.current = "calibrating";
    setPhase("calibrating");
    setStatus("キャリブレーション中... 画面をまっすぐ見てください");

    if (!requestRef.current) {
      requestRef.current = requestAnimationFrame(predictLoop);
    }
  }, [predictLoop]);

  /** ループを開始（カメラ起動完了時に呼び出す） */
  const startLoop = useCallback(() => {
    if (!requestRef.current) {
      requestRef.current = requestAnimationFrame(predictLoop);
    }
  }, [predictLoop]);

  return {
    canvasRef,
    phase,
    status,
    isFaceDetected,
    calibrationTime,
    playTime,
    recordedFramesCount,
    downloadedFileName,
    calibrationStats: calibrationStatsRef.current,
    tetrisResults,
    recordTetrisResult,
    startMeasurement,
    finishMeasurement,
    redownloadCsv,
    downloadMetadataJson,
    startLoop,
  };
}
