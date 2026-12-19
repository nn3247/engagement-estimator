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

function clearIfStillDetached(
  video: HTMLVideoElement,
  epochRef: React.RefObject<number>,
  streamRef: React.RefObject<MediaStream | null>,
  playRef: React.RefObject<Promise<void> | null>,
  cleanupEpoch: number,
  pending: Promise<void> | null
): void {
  if (epochRef.current === cleanupEpoch && streamRef.current === null) {
    if (pending && playRef.current === pending) {
      playRef.current = null;
    }
    try {
      video.pause();
    } catch {
      // ignore
    }
    video.srcObject = null;
  }
}

export default function WebcamMirrorVideo({
  stream,
  className = "absolute inset-0 w-full h-full object-cover -scale-x-100",
}: WebcamMirrorVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playPromiseRef = useRef<Promise<void> | null>(null);
  const attachEpochRef = useRef(0);
  const activeStreamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const myEpoch = ++attachEpochRef.current;
    activeStreamRef.current = stream;
    let cancelled = false;

    const attach = async () => {
      // 前回ストリームの play() 完了を確実に待機し直列化を維持する
      if (playPromiseRef.current) {
        try {
          await playPromiseRef.current;
        } catch {
          // ignore previous AbortError
        }
      }
      if (cancelled || attachEpochRef.current !== myEpoch) return;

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
        if (cancelled || attachEpochRef.current !== myEpoch) return;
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
          if (attachEpochRef.current === myEpoch) {
            playPromiseRef.current = null;
          }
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
      activeStreamRef.current = null;
      const cleanupEpoch = myEpoch;
      const pending = playPromiseRef.current;
      const tryClearDetached = () =>
        clearIfStillDetached(
          video,
          attachEpochRef,
          activeStreamRef,
          playPromiseRef,
          cleanupEpoch,
          pending
        );
      // playPromiseRef.current は消さず、次 effect の await による直列化を維持する
      if (pending) {
        void pending.catch(() => {}).finally(tryClearDetached);
      } else {
        tryClearDetached();
      }
    };
  }, [stream]);

  return <video ref={videoRef} playsInline muted className={className} />;
}
