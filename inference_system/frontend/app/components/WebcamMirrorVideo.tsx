// ============================================================
// components/WebcamMirrorVideo.tsx
// 共有 MediaStream を安全にプレビュー表示するためのミラー <video>
// （autoPlay 禁止・play() Promise 直列化・AbortError 吸収ルール厳守）
// ============================================================

"use client";

import React, { useEffect, useRef } from "react";

interface WebcamMirrorVideoProps {
  stream: MediaStream | null;
  className?: string;
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (err instanceof Error && err.name === "AbortError") return true;
  return false;
}

export default function WebcamMirrorVideo({
  stream,
  className = "absolute inset-0 w-full h-full object-cover -scale-x-100",
}: WebcamMirrorVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playPromiseRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let cancelled = false;

    const attach = async () => {
      if (playPromiseRef.current) {
        try {
          await playPromiseRef.current;
        } catch {
          // ignore previous AbortError
        }
      }
      if (cancelled) return;

      video.onloadedmetadata = null;

      if (!stream) {
        try {
          video.pause();
        } catch {
          // ignore pause error
        }
        video.srcObject = null;
        return;
      }

      const startPlay = async () => {
        video.onloadedmetadata = null;
        if (cancelled) return;
        try {
          if (video.paused) {
            const raw = video.play();
            const guarded = raw.catch((err: unknown) => {
              if (isAbortError(err)) return;
              throw err;
            });
            playPromiseRef.current = guarded;
            await guarded;
            if (playPromiseRef.current === guarded) {
              playPromiseRef.current = null;
            }
          }
        } catch (err: unknown) {
          playPromiseRef.current = null;
          if (!isAbortError(err)) {
            console.warn("[WebcamMirrorVideo] 再生エラー:", err);
          }
        }
      };

      video.onloadedmetadata = () => {
        void startPlay();
      };
      video.srcObject = stream;
      if (video.readyState >= 1) {
        void startPlay();
      }
    };

    void attach();

    return () => {
      cancelled = true;
      video.onloadedmetadata = null;
      const pending = playPromiseRef.current;
      playPromiseRef.current = null;
      if (pending) {
        void pending
          .catch(() => {})
          .finally(() => {
            try {
              video.pause();
            } catch {
              // ignore
            }
            video.srcObject = null;
          });
      } else {
        try {
          video.pause();
        } catch {
          // ignore
        }
        video.srcObject = null;
      }
    };
  }, [stream]);

  return <video ref={videoRef} playsInline muted className={className} />;
}
