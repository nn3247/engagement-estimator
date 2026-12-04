// ============================================================
// tetris/app/components/UnityPlayer.tsx
// Unity WebGL テトリス描画・制御コンポーネント（iframe 安定分離版）
// ============================================================

"use client";

import { useEffect, useRef } from "react";
import type { TetrisGameResult } from "../types";

interface UnityPlayerProps {
  isPlaying: boolean;
  onTetrisGameOver?: (result: TetrisGameResult) => void;
  onGameOverOrQuit?: () => void;
  onLoadStatusChange?: (isLoaded: boolean, progress: number) => void;
}

export function UnityPlayer({
  isPlaying,
  onTetrisGameOver,
  onGameOverOrQuit,
  onLoadStatusChange,
}: UnityPlayerProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const isPlayingRef = useRef(isPlaying);
  const onTetrisGameOverRef = useRef(onTetrisGameOver);
  const onGameOverOrQuitRef = useRef(onGameOverOrQuit);
  const onLoadStatusChangeRef = useRef(onLoadStatusChange);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
    onTetrisGameOverRef.current = onTetrisGameOver;
    onGameOverOrQuitRef.current = onGameOverOrQuit;
    onLoadStatusChangeRef.current = onLoadStatusChange;
  }, [isPlaying, onTetrisGameOver, onGameOverOrQuit, onLoadStatusChange]);

  // iframe からの postMessage イベントを受信
  useEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (!e.data || typeof e.data !== "object") return;

      if (e.data.type === "UNITY_PROGRESS") {
        onLoadStatusChangeRef.current?.(false, e.data.progress || 0);
      } else if (e.data.type === "UNITY_READY") {
        console.log("[UnityPlayer] Unityの準備が完了しました (iframe)");
        onLoadStatusChangeRef.current?.(true, 100);
        if (iframeRef.current && isPlayingRef.current) {
          iframeRef.current.focus();
        }
      } else if (e.data.type === "tetris:gameover") {
        const payload = e.data.payload;
        if (
          payload &&
          typeof payload === "object" &&
          typeof payload.score === "number" &&
          typeof payload.linesCleared === "number" &&
          typeof payload.playTime === "number" &&
          typeof payload.reason === "string"
        ) {
          const result: TetrisGameResult = {
            score: payload.score,
            linesCleared: payload.linesCleared,
            playTime: Math.round(payload.playTime * 100) / 100,
            reason: payload.reason,
          };
          console.log("[UnityPlayer] Tetris Result:", result);
          onTetrisGameOverRef.current?.(result);
        }
      } else if (e.data.type === "UNITY_QUIT") {
        console.log("[UnityPlayer] Unity終了(Quit)を受信しました");
        onGameOverOrQuitRef.current?.();
      }
    };

    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, []);

  // プレイ開始時に iframe へフォーカス
  useEffect(() => {
    if (isPlaying && iframeRef.current) {
      iframeRef.current.focus();
    }
  }, [isPlaying]);

  return (
    <div className="relative w-full h-full flex items-center justify-center bg-black rounded-2xl overflow-hidden shadow-2xl border border-gray-800">
      <iframe
        ref={iframeRef}
        src="/unity/index.html"
        title="Tetris Game"
        className="w-full h-full border-0 outline-none"
        allow="autoplay; fullscreen; focus-without-user-activation"
      />
    </div>
  );
}
