// ============================================================
// hooks/useWebcam.ts
// Webカメラの起動・停止・再起動を安全に管理する Hook
// （play() Promise 直列化・srcObject 競合防止・AbortError 対策済み）
// ============================================================

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface UseWebcamResult {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  stream: MediaStream | null;
  isRunning: boolean;
  startCamera: (onReady?: () => void) => Promise<boolean>;
  stopCamera: () => void;
  error: string | null;
}

function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  stream.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      // ignore track stop error
    }
  });
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") {
    return true;
  }
  if (err instanceof Error && err.name === "AbortError") {
    return true;
  }
  return false;
}

export function useWebcam(): UseWebcamResult {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const playPromiseRef = useRef<Promise<void> | null>(null);
  const pendingFinishRef = useRef<((ok: boolean) => void) | null>(null);
  const isMountedRef = useRef(true);
  const requestEpochRef = useRef(0);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    requestEpochRef.current += 1;
    // onloadedmetadata 待機中の Promise があれば即座に false で解決させ永久ハングを防ぐ
    if (pendingFinishRef.current) {
      const resolvePending = pendingFinishRef.current;
      pendingFinishRef.current = null;
      resolvePending(false);
    }
    const video = videoRef.current;

    // 先に MediaStreamTrack を停止してカメラ LED・ハードウェアを即時解放する
    stopMediaStream(streamRef.current);
    streamRef.current = null;

    if (video) {
      video.onloadedmetadata = null;
      video.onerror = null;
      const pendingPlay = playPromiseRef.current;
      playPromiseRef.current = null;
      if (pendingPlay) {
        // play() が完了する前に同期 pause() や srcObject=null（new load request）を呼ぶと
        // AbortError が発生するため、pendingPlay の解決・拒否を待ってから安全に後始末する
        void pendingPlay
          .catch(() => {
            // ignore AbortError during teardown
          })
          .finally(() => {
            if (videoRef.current === video && !streamRef.current) {
              try {
                video.pause();
              } catch {
                // ignore pause error
              }
              video.srcObject = null;
            }
          });
      } else {
        try {
          video.pause();
        } catch {
          // ignore pause error
        }
        video.srcObject = null;
      }
    }

    if (isMountedRef.current) {
      setStream(null);
      setIsRunning(false);
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const video = videoRef.current;
    return () => {
      isMountedRef.current = false;
      requestEpochRef.current += 1;
      if (pendingFinishRef.current) {
        const resolvePending = pendingFinishRef.current;
        pendingFinishRef.current = null;
        resolvePending(false);
      }
      if (video) {
        video.onloadedmetadata = null;
        video.onerror = null;
      }
      stopMediaStream(streamRef.current);
      streamRef.current = null;
    };
  }, []);

  const startCamera = useCallback(
    async (onReady?: () => void): Promise<boolean> => {
      const video = videoRef.current;
      if (!video) return false;

      const myEpoch = ++requestEpochRef.current;
      if (pendingFinishRef.current) {
        const resolvePending = pendingFinishRef.current;
        pendingFinishRef.current = null;
        resolvePending(false);
      }

      // 直前の play() が進行中のまま srcObject を書き換えると
      // "AbortError: The play() request was interrupted by a new load request" が発生するため待機する
      if (playPromiseRef.current) {
        try {
          await playPromiseRef.current;
        } catch {
          // ignore previous AbortError
        }
      }

      if (!isMountedRef.current || myEpoch !== requestEpochRef.current) {
        return false;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: "user",
              width: { ideal: 640 },
              height: { ideal: 480 },
            },
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ video: true });
        }

        if (
          !isMountedRef.current ||
          !videoRef.current ||
          myEpoch !== requestEpochRef.current
        ) {
          stopMediaStream(stream);
          return false;
        }

        if (streamRef.current) {
          stopMediaStream(streamRef.current);
        }

        streamRef.current = stream;
        const targetVideo = videoRef.current;
        targetVideo.onloadedmetadata = null;
        targetVideo.onerror = null;

        const releaseOwnedStream = () => {
          stopMediaStream(stream);
          if (streamRef.current === stream) {
            streamRef.current = null;
            if (videoRef.current === targetVideo) {
              try {
                targetVideo.pause();
              } catch {
                // ignore pause error
              }
              targetVideo.srcObject = null;
            }
          }
          if (isMountedRef.current && myEpoch === requestEpochRef.current) {
            setStream(null);
            setIsRunning(false);
          }
        };

        return await new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            if (pendingFinishRef.current === finish) {
              pendingFinishRef.current = null;
            }
            targetVideo.onloadedmetadata = null;
            targetVideo.onerror = null;
            resolve(ok);
          };
          pendingFinishRef.current = finish;

          const handleLoadedMetadata = async () => {
            // 二重発火を防ぐため発火直後に解除する
            targetVideo.onloadedmetadata = null;

            if (
              !isMountedRef.current ||
              !videoRef.current ||
              myEpoch !== requestEpochRef.current
            ) {
              releaseOwnedStream();
              finish(false);
              return;
            }

            try {
              if (videoRef.current.paused) {
                const rawPlay = videoRef.current.play();
                // 戻り値 Promise には即座に catch ハンドラを繋ぎ unhandledRejection を防ぐ
                const guardedPlay = rawPlay.catch((playErr: unknown) => {
                  if (isAbortError(playErr)) {
                    return;
                  }
                  throw playErr;
                });
                playPromiseRef.current = guardedPlay;
                await guardedPlay;
                if (playPromiseRef.current === guardedPlay) {
                  playPromiseRef.current = null;
                }
              }

              if (!isMountedRef.current || myEpoch !== requestEpochRef.current) {
                releaseOwnedStream();
                finish(false);
                return;
              }
              setError(null);
              setStream(stream);
              setIsRunning(true);
              onReady?.();
              finish(true);
            } catch (playErr: unknown) {
              playPromiseRef.current = null;
              releaseOwnedStream();
              if (isAbortError(playErr)) {
                finish(false);
                return;
              }
              console.error("ビデオ再生失敗:", playErr);
              if (isMountedRef.current) {
                setError("カメラ映像の再生に失敗しました");
              }
              finish(false);
            }
          };

          targetVideo.onloadedmetadata = () => {
            void handleLoadedMetadata();
          };
          targetVideo.onerror = () => {
            releaseOwnedStream();
            if (isMountedRef.current && myEpoch === requestEpochRef.current) {
              setError("カメラ映像の読み込みに失敗しました");
            }
            finish(false);
          };
          targetVideo.srcObject = stream;
          // すでにメタデータが読み込まれている環境向けのフォールバック
          if (targetVideo.readyState >= 1) {
            void handleLoadedMetadata();
          }
        });
      } catch (err) {
        if (!isMountedRef.current || myEpoch !== requestEpochRef.current) {
          return false;
        }
        console.error("カメラ起動失敗:", err);
        setError(
          "カメラ起動失敗 (権限または他アプリでの使用状況を確認してください)"
        );
        setStream(null);
        setIsRunning(false);
        return false;
      }
    },
    []
  );

  return { videoRef, stream, isRunning, startCamera, stopCamera, error };
}
