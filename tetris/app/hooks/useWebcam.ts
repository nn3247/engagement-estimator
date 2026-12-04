// ============================================================
// tetris/app/hooks/useWebcam.ts
// Webカメラのストリーム取得と管理
// ============================================================

"use client";

import { useRef, useState, useCallback } from "react";

interface UseWebcamResult {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  isRunning: boolean;
  startCamera: (onReady: () => void) => Promise<void>;
  stopCamera: () => void;
  error: string | null;
}

export function useWebcam(): UseWebcamResult {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startCamera = useCallback(async (onReady: () => void) => {
    if (!videoRef.current) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 },
        },
      });
      videoRef.current.srcObject = stream;
      setIsRunning(true);
      setError(null);

      videoRef.current.onloadedmetadata = async () => {
        if (videoRef.current) {
          try {
            await videoRef.current.play();
            onReady();
          } catch (playErr) {
            console.error("ビデオ再生失敗:", playErr);
          }
        }
      };
    } catch (err: any) {
      console.error("カメラ起動失敗:", err);
      setError("カメラの起動に失敗しました。カメラ権限を許可してください。");
    }
  }, []);

  const stopCamera = useCallback(() => {
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach((track) => track.stop());
      videoRef.current.srcObject = null;
      setIsRunning(false);
    }
  }, []);

  return { videoRef, isRunning, startCamera, stopCamera, error };
}
