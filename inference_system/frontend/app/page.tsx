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
    <div className="min-h-screen bg-[#0f172a] flex flex-col items-center justify-center p-5">
      <div className="w-full max-w-md bg-[#1e293b] border border-[#334155] rounded-[12px] p-7 shadow-2xl text-center">
        <h1 className="text-xl font-bold mb-2 text-[#f1f5f9] tracking-tight">
          参加者認証
        </h1>

        {authMode === "qr" ? (
          <div>
            <p className="text-[#94a3b8] text-xs sm:text-sm mb-5">
              参加用QRコードをカメラにかざしてください。読み取り完了後、カメラは自動で停止します。
            </p>

            {isVerifying ? (
              <div className="py-12 flex flex-col items-center gap-2">
                <div className="w-8 h-8 border-2 border-[#22d3ee] border-t-transparent rounded-full animate-spin" />
                <p className="text-sm font-bold text-[#22d3ee] mt-1">認証中...</p>
                <p className="text-xs text-[#94a3b8]">
                  QRコードの情報を照合しています
                </p>
              </div>
            ) : isScanStopped ? (
              <div className="py-8 flex flex-col items-center gap-3">
                <p className="text-xs text-[#94a3b8]">
                  カメラを停止しました。再試行する場合は下のボタンを押してください。
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setError("");
                    setIsScanStopped(false);
                    setScannerKey((k) => k + 1);
                  }}
                  className="px-4 py-2 rounded-[8px] border border-[#475569] bg-[#172234] hover:bg-[#334155] text-[#f1f5f9] text-xs font-medium cursor-pointer transition"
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
                    className="mt-4 px-4 py-2 rounded-[8px] border border-[#475569] bg-[#172234] hover:bg-[#334155] text-[#f1f5f9] text-xs font-medium cursor-pointer transition"
                  >
                    もう一度読み取る
                  </button>
                )}
              </div>
            )}

            <div className="mt-6 pt-5 border-t border-[#334155]">
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setIsScanStopped(false);
                  setAuthMode("password");
                }}
                disabled={isVerifying}
                className="w-full py-2.5 rounded-[8px] border border-[#475569] bg-[#172234] hover:bg-[#334155] text-[#f1f5f9] text-sm font-semibold disabled:opacity-50 transition cursor-pointer"
              >
                パスワード入力でログイン
              </button>
            </div>
          </div>
        ) : (
          <div>
            <p className="text-[#94a3b8] text-xs sm:text-sm mb-5">
              許可された参加者用の合言葉を入力してください。
            </p>

            <form
              onSubmit={handlePasswordSubmit}
              className="flex flex-col gap-3"
            >
              <input
                type="password"
                placeholder="パスワードを入力"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={isVerifying}
                className="px-3.5 py-2.5 rounded-[8px] border border-[#475569] bg-[#0f172a] text-[#f1f5f9] text-sm outline-none focus:border-[#22d3ee] focus:ring-1 focus:ring-[#22d3ee]/40 transition"
              />
              <button
                type="submit"
                disabled={isVerifying}
                className="py-2.5 rounded-[8px] bg-[#0284c7] hover:bg-[#0369a1] text-white text-sm font-bold disabled:opacity-50 transition cursor-pointer shadow-lg"
              >
                {isVerifying ? "認証中..." : "認証して次へ"}
              </button>
            </form>

            <div className="mt-6 pt-5 border-t border-[#334155]">
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setIsScanStopped(false);
                  setAuthMode("qr");
                }}
                disabled={isVerifying}
                className="w-full py-2.5 rounded-[8px] border border-[#475569] bg-[#172234] hover:bg-[#334155] text-[#f1f5f9] text-sm font-semibold disabled:opacity-50 transition cursor-pointer"
              >
                QRコード読み取りに戻る
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-[8px] bg-[#b83c4c]/15 border border-[#b83c4c]/40 px-3 py-2 text-[#fda4af] text-xs font-medium">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
