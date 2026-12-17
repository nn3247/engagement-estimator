// ============================================================
// app/page.tsx
// 初期ログイン画面（QRコード読み取り / パスワード入力）
// ============================================================

"use client";

import { useCallback, useState } from "react";
import InferenceApp from "./InferenceApp";
import QrScanner from "./components/QrScanner";

export default function Page() {
  const [authMode, setAuthMode] = useState<"qr" | "password">("qr");
  const [password, setPassword] = useState("");
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [error, setError] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isScanStopped, setIsScanStopped] = useState(false);
  const [scannerKey, setScannerKey] = useState(0);

  const verifyCredential = useCallback(async (credential: string) => {
    setIsVerifying(true);
    setError("");

    try {
      const res = await fetch("/api/content?file=privacy", {
        method: "GET",
        headers: {
          "x-experiment-password": credential,
        },
      });

      if (res.ok) {
        setPassword(credential);
        setIsAuthenticated(true);
        setError("");
      } else if (res.status === 429) {
        setError(
          "短時間の試行回数が上限を超えました。しばらく待ってから再度お試しください。"
        );
      } else if (res.status === 400) {
        setError("入力形式が無効です（文字数が上限を超えています）。");
      } else {
        setError(
          "認証に失敗しました。正しいQRコードまたはパスワードを入力してください。"
        );
      }
    } catch {
      setError("通信エラーが発生しました。");
    } finally {
      setIsVerifying(false);
    }
  }, []);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setError("パスワードを入力してください。");
      return;
    }
    await verifyCredential(password.trim());
  };

  const handleQrScanSuccess = useCallback(
    async (decodedText: string) => {
      // QR読み取り完了後は即座にスキャナをアンマウントしてカメラを完全に切る
      setIsScanStopped(true);
      await verifyCredential(decodedText.trim());
    },
    [verifyCredential]
  );

  const handleQrError = useCallback((err: string) => {
    setError(err);
  }, []);

  if (isAuthenticated) {
    return <InferenceApp experimentPassword={password} />;
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center p-5 text-[#0F172A]">
      <div className="w-full max-w-md bg-[#FFFFFF] border border-[#E2E8F0] rounded-[8px] p-7 text-left">
        <h1 className="text-xl font-bold mb-2 text-[#0F172A] tracking-tight">
          参加者認証
        </h1>

        {authMode === "qr" ? (
          <div>
            <p className="text-[#64748B] text-xs sm:text-sm mb-5 leading-relaxed">
              参加用QRコードをカメラにかざしてください。読み取り完了後、カメラは自動で停止します。
            </p>

            {isVerifying ? (
              <div className="py-12 flex flex-col items-center gap-2">
                <div className="w-7 h-7 border-2 border-[#2563EB] border-t-transparent rounded-full animate-spin" />
                <p className="text-sm font-semibold text-[#0F172A] mt-1">認証中...</p>
                <p className="text-xs text-[#64748B]">
                  QRコードの情報を照合しています
                </p>
              </div>
            ) : isScanStopped ? (
              <div className="py-8 flex flex-col items-center gap-3">
                <p className="text-xs text-[#64748B]">
                  カメラを停止しました。再試行する場合は下のボタンを押してください。
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setError("");
                    setIsScanStopped(false);
                    setScannerKey((k) => k + 1);
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-[8px] border border-[#E2E8F0] bg-[#FFFFFF] hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-medium cursor-pointer transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
                >
                  もう一度読み取る
                </button>
              </div>
            ) : (
              <div>
                <QrScanner
                  key={scannerKey}
                  onScanSuccess={handleQrScanSuccess}
                  onError={handleQrError}
                />
                {error && (
                  <button
                    type="button"
                    onClick={() => {
                      setError("");
                      setScannerKey((k) => k + 1);
                    }}
                    className="mt-4 min-h-[44px] px-4 py-2 rounded-[8px] border border-[#E2E8F0] bg-[#FFFFFF] hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-medium cursor-pointer transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
                  >
                    もう一度読み取る
                  </button>
                )}
              </div>
            )}

            <div className="mt-6 pt-5 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setIsScanStopped(false);
                  setAuthMode("password");
                }}
                disabled={isVerifying}
                className="w-full min-h-[44px] py-2.5 rounded-[8px] border border-[#E2E8F0] hover:border-[#CBD5E1] bg-[#FFFFFF] hover:bg-[#F8FAFC] text-[#0F172A] text-sm font-medium disabled:opacity-50 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
              >
                パスワード入力でログイン
              </button>
            </div>
          </div>
        ) : (
          <div>
            <p className="text-[#64748B] text-xs sm:text-sm mb-5 leading-relaxed">
              許可された参加者用のパスワードを入力してください。
            </p>

            <form
              onSubmit={handlePasswordSubmit}
              className="flex flex-col gap-3"
            >
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="experiment-password"
                  className="text-xs font-semibold text-[#0F172A]"
                >
                  パスワード
                </label>
                <input
                  id="experiment-password"
                  type="password"
                  placeholder="パスワードを入力"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={isVerifying}
                  className="min-h-[44px] px-3.5 py-2.5 rounded-[8px] border border-[#CBD5E1] bg-[#FFFFFF] text-[#0F172A] placeholder:text-[#94A3B8] text-sm outline-none focus:border-[#2563EB] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB] transition"
                />
              </div>
              <button
                type="submit"
                disabled={isVerifying}
                className="min-h-[44px] py-2.5 rounded-[8px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-medium disabled:opacity-50 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
              >
                {isVerifying ? "認証中..." : "認証して次へ"}
              </button>
            </form>

            <div className="mt-6 pt-5 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setIsScanStopped(false);
                  setAuthMode("qr");
                }}
                disabled={isVerifying}
                className="w-full min-h-[44px] py-2.5 rounded-[8px] border border-[#E2E8F0] hover:border-[#CBD5E1] bg-[#FFFFFF] hover:bg-[#F8FAFC] text-[#0F172A] text-sm font-medium disabled:opacity-50 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
              >
                QRコード読み取りに戻る
              </button>
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-[8px] bg-[#FFF1F2] border border-[#FECDD3] px-3 py-2 text-[#BE123C] text-xs font-medium"
          >
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
