// ============================================================
// components/QrScanner.tsx
// html5-qrcode を用いた QR ログインスキャナ
// （React StrictMode の二重マウントおよび play() AbortError 対策済み）
// ============================================================

"use client";

import React, { useEffect, useRef, useState } from "react";
import { Html5Qrcode } from "html5-qrcode";

interface QrScannerProps {
  onScanSuccess: (decodedText: string) => void;
  onError?: (error: string) => void;
}

export default function QrScanner({ onScanSuccess, onError }: QrScannerProps) {
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(true);
  const scannerRef = useRef<Html5Qrcode | null>(null);

  useEffect(() => {
    let isCancelled = false;
    let isStopping = false;
    let localScanner: Html5Qrcode | null = null;
    let startPromise: Promise<null> | null = null;

    const stopAndReleaseCamera = async (scanner: Html5Qrcode | null) => {
      if (!scanner || isStopping) return;
      isStopping = true;

      try {
        if (startPromise) {
          try {
            await startPromise;
          } catch {
            // ignore startup error on cleanup
          }
        }

        if (scanner.isScanning) {
          try {
            await scanner.stop();
          } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            if (!msg.includes("removeChild") && !msg.includes("not running")) {
              console.warn("Scanner stop warning:", e);
            }
          }
        }

        const container = document.getElementById("qr-reader");
        if (container) {
          const videoElements = container.getElementsByTagName("video");
          for (let i = 0; i < videoElements.length; i++) {
            const v = videoElements[i];
            try {
              v.pause();
            } catch {
              // ignore pause error
            }
            if (v.srcObject && "getTracks" in (v.srcObject as MediaStream)) {
              (v.srcObject as MediaStream).getTracks().forEach((track) => {
                try {
                  track.stop();
                } catch {
                  // ignore
                }
              });
              v.srcObject = null;
            }
          }

          if (document.body.contains(container) && !scanner.isScanning) {
            try {
              scanner.clear();
            } catch {
              // ignore clear error
            }
          }
        }
      } catch (e) {
        console.warn("Camera release warning:", e);
      } finally {
        isStopping = false;
      }
    };

    const startScanner = async () => {
      setIsStarting(true);
      setCameraError(null);

      // StrictMode による同期アンマウント時は起動自体をスキップし AbortError を防ぐ
      await new Promise((r) => setTimeout(r, 60));
      const container = document.getElementById("qr-reader");
      if (!container || isCancelled) return;

      try {
        const scanner = new Html5Qrcode("qr-reader");
        localScanner = scanner;
        scannerRef.current = scanner;

        const config = {
          fps: 10,
          qrbox: { width: 220, height: 220 },
        };

        const handleSuccess = async (decodedText: string) => {
          if (isCancelled) return;
          isCancelled = true;
          await stopAndReleaseCamera(localScanner);
          onScanSuccess(decodedText);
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
          onError?.(msg);
          console.warn("Scanner start error:", err);
        }
      }
    };

    void startScanner();

    return () => {
      isCancelled = true;
      if (localScanner) {
        void stopAndReleaseCamera(localScanner);
        scannerRef.current = null;
      }
    };
  }, [onScanSuccess, onError]);

  return (
    <div className="w-full flex flex-col items-center">
      <div
        id="qr-reader"
        className="w-full max-w-[320px] min-h-[260px] rounded-lg overflow-hidden bg-black relative"
      />
      {isStarting && !cameraError && (
        <p className="text-slate-400 text-xs mt-3">カメラを起動しています...</p>
      )}
      {cameraError && (
        <p className="text-rose-400 text-xs mt-3 text-center">{cameraError}</p>
      )}
    </div>
  );
}
