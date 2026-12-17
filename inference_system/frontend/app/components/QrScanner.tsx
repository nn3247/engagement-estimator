// ============================================================
// components/QrScanner.tsx
// html5-qrcode を用いた QR ログインスキャナ
// （読み取り後・アンマウント時の全 MediaStreamTrack 完全停止および StrictMode 競合対策済み）
// ============================================================

"use client";

import React, { useEffect, useRef, useState } from "react";
import { Html5Qrcode } from "html5-qrcode";

interface QrScannerProps {
  onScanSuccess: (decodedText: string) => void;
  onError?: (error: string) => void;
}

// モジュール全体で直前のカメラ解放完了を待機・全ストリームを追跡し、StrictMode 二重起動によるリークを防止する
let pendingReleaseChain: Promise<void> = Promise.resolve();
const activeQrStreams = new Set<MediaStream>();

function isVideoPlayAbortError(reason: unknown): boolean {
  if (!reason || typeof reason !== "object") return false;
  const err = reason as { name?: unknown; message?: unknown };
  const name = typeof err.name === "string" ? err.name : "";
  const message = typeof err.message === "string" ? err.message : "";
  return (
    name === "AbortError" &&
    message.toLowerCase().includes("play() request was interrupted")
  );
}

function stopVideoElementTracks(container: HTMLElement | null): void {
  if (!container) return;
  const videos = container.querySelectorAll("video");
  videos.forEach((v) => {
    const src = v.srcObject;
    if (src && "getTracks" in src) {
      const stream = src as MediaStream;
      activeQrStreams.add(stream);
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
    }
  });
}

function stopAllTrackedQrStreams(): void {
  activeQrStreams.forEach((stream) => {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // ignore
      }
    });
  });
  activeQrStreams.clear();
}

function collectContainerStreams(container: HTMLElement | null): void {
  if (!container) return;
  const videos = container.querySelectorAll("video");
  videos.forEach((v) => {
    const src = v.srcObject;
    if (src && "getTracks" in src) {
      activeQrStreams.add(src as MediaStream);
    }
  });
}

export default function QrScanner({ onScanSuccess, onError }: QrScannerProps) {
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(true);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onScanSuccessRef = useRef(onScanSuccess);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onScanSuccessRef.current = onScanSuccess;
  }, [onScanSuccess]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    let isCancelled = false;
    let releasePromise: Promise<void> | null = null;
    let localScanner: Html5Qrcode | null = null;
    let startPromise: Promise<null> | null = null;
    const containerEl = containerRef.current;

    // html5-qrcode 内部 (RenderedCameraImpl.setupSurface) が this.surface.play() の
    // Promise を catch せずに呼び出すため、アンマウント／切替時に発生する AbortError のみを安全に抑制する
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (isVideoPlayAbortError(event.reason)) {
        event.preventDefault();
      }
    };
    window.addEventListener("unhandledrejection", handleUnhandledRejection);

    const stopAndReleaseCamera = (scanner: Html5Qrcode | null): Promise<void> => {
      if (releasePromise) return releasePromise;

      const task = (async () => {
        try {
          if (startPromise) {
            try {
              await startPromise;
            } catch {
              // ignore startup error on cleanup
            }
          }

          // scanner.stop() が video 要素を DOM から外す前に全ストリームを回収する
          collectContainerStreams(containerEl);

          if (scanner && scanner.isScanning) {
            try {
              await scanner.stop();
            } catch (e: unknown) {
              const msg = e instanceof Error ? e.message : String(e);
              if (!msg.includes("removeChild") && !msg.includes("not running")) {
                console.warn("Scanner stop warning:", e);
              }
            }
          }

          stopVideoElementTracks(containerEl);
          stopAllTrackedQrStreams();

          if (scanner && containerEl && document.body.contains(containerEl)) {
            try {
              if (!scanner.isScanning) {
                scanner.clear();
              }
            } catch {
              // ignore clear error
            }
          }
        } catch (e) {
          console.warn("Camera release warning:", e);
        }
      })();

      releasePromise = task;
      pendingReleaseChain = pendingReleaseChain.then(() => task, () => task);
      return task;
    };

    const startScanner = async () => {
      setIsStarting(true);
      setCameraError(null);

      // 直前のアンマウントによるカメラ解放と StrictMode の同期アンマウント完了を待つ
      await pendingReleaseChain;
      await new Promise((r) => setTimeout(r, 80));
      if (!containerEl || isCancelled) return;

      try {
        const scanner = new Html5Qrcode("qr-reader");
        localScanner = scanner;

        const config = {
          fps: 10,
          qrbox: { width: 220, height: 220 },
        };

        const handleSuccess = async (decodedText: string) => {
          if (isCancelled) return;
          isCancelled = true;
          await stopAndReleaseCamera(localScanner);
          onScanSuccessRef.current(decodedText);
        };

        const handleError = () => {
          // frame without QR code is normal
        };

        try {
          const p = scanner.start(
            { facingMode: "user" },
            config,
            handleSuccess,
            handleError
          );
          startPromise = p;
          await p;
        } catch (primaryErr: unknown) {
          if (isCancelled) {
            await stopAndReleaseCamera(scanner);
            return;
          }
          if (
            primaryErr instanceof DOMException &&
            primaryErr.name === "AbortError"
          ) {
            await stopAndReleaseCamera(scanner);
            return;
          }
          const fallbackCameras = await Html5Qrcode.getCameras().catch(
            () => []
          );
          if (isCancelled) {
            await stopAndReleaseCamera(scanner);
            return;
          }
          if (!fallbackCameras || fallbackCameras.length === 0) {
            throw new Error("No cameras found");
          }
          const p = scanner.start(
            fallbackCameras[0].id,
            config,
            handleSuccess,
            handleError
          );
          startPromise = p;
          await p;
        }

        // 起動直後に作成された <video> の MediaStream を必ず追跡リストへ登録する
        collectContainerStreams(containerEl);

        if (isCancelled) {
          await stopAndReleaseCamera(scanner);
        } else {
          setIsStarting(false);
        }
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (!isCancelled) {
          setIsStarting(false);
          const msg =
            "カメラの起動に失敗しました。カメラの利用権限を許可するか、下のボタンからパスワード入力を行ってください。";
          setCameraError(msg);
          onErrorRef.current?.(msg);
          console.warn("Scanner start error:", err);
        }
      }
    };

    void startScanner();

    return () => {
      isCancelled = true;
      void stopAndReleaseCamera(localScanner).finally(() => {
        // 停止直後に非同期で届く html5-qrcode 内部の play() AbortError も吸収してから解除する
        setTimeout(() => {
          window.removeEventListener(
            "unhandledrejection",
            handleUnhandledRejection
          );
        }, 300);
      });
    };
  }, []);

  return (
    <div className="w-full flex flex-col items-center">
      <div
        id="qr-reader"
        ref={containerRef}
        className="w-full max-w-[320px] min-h-[260px] rounded-[8px] overflow-hidden bg-[#0F172A] relative"
      />
      {isStarting && !cameraError && (
        <p className="text-[#64748B] text-xs mt-3">カメラを起動しています...</p>
      )}
      {cameraError && (
        <p className="text-[#BE123C] text-xs mt-3 text-center">{cameraError}</p>
      )}
    </div>
  );
}
