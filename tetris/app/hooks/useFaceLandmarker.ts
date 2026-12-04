// ============================================================
// tetris/app/hooks/useFaceLandmarker.ts
// MediaPipe FaceLandmarker モデルのロードと初期化
// ============================================================

"use client";

import { useEffect, useRef, useState } from "react";
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";

interface UseFaceLandmarkerResult {
  faceLandmarkerRef: React.RefObject<FaceLandmarker | null>;
  isReady: boolean;
  error: string | null;
}

export function useFaceLandmarker(): UseFaceLandmarkerResult {
  const faceLandmarkerRef = useRef<FaceLandmarker | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initializingRef = useRef(false);

  useEffect(() => {
    if (initializingRef.current) return;
    initializingRef.current = true;

    async function initialize() {
      try {
        console.log("[MediaPipe] WASMリゾルバー読み込み開始...");
        const filesetResolver = await FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.34/wasm"
        );

        console.log("[MediaPipe] モデル読み込み開始...");
        const landmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: {
            modelAssetPath:
              "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
            delegate: "CPU",
          },
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: true,
          runningMode: "VIDEO",
          numFaces: 1,
        });

        console.log("[MediaPipe] 初期化完了！");
        faceLandmarkerRef.current = landmarker;
        setIsReady(true);
      } catch (err: any) {
        console.error("[MediaPipe] 初期化エラー:", err);
        setError("AIモデルの読み込みに失敗しました");
        initializingRef.current = false;
      }
    }

    initialize();
  }, []);

  return { faceLandmarkerRef, isReady, error };
}
