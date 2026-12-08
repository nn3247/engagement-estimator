// ============================================================
// app/page.tsx
// Step 1: 初期ログイン画面（QRコード読み取り / パスワード入力）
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
    <div className="min-h-screen flex flex-col items-center justify-center p-5">
      <div className="flex items-center gap-2 text-xs text-slate-400 mb-6">
        <span className="px-2.5 py-1 rounded-full bg-sky-500/20 text-sky-300 border border-sky-500/40 font-semibold">
          1. 認証
        </span>
        <span className="text-slate-600">→</span>
        <span className="px-2.5 py-1 rounded-full bg-slate-900 text-slate-500 border border-[#334155]">
          2. ポリシー同意
        </span>
        <span className="text-slate-600">→</span>
        <span className="px-2.5 py-1 rounded-full bg-slate-900 text-slate-500 border border-[#334155]">
          3. 推論モニター
        </span>
      </div>

      <div className="w-full max-w-md bg-[#1e293b] border border-[#334155] rounded-[12px] p-7 shadow-2xl text-center">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-slate-800/80 border border-slate-700/70 text-[11px] font-medium text-sky-300 mb-3">
          <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
          Concentration AI Monitor
        </div>
        <h1 className="text-xl font-bold mb-1.5 text-white tracking-tight">
          参加者認証
        </h1>

        {authMode === "qr" ? (
          <div>
            <p className="text-slate-400 text-xs sm:text-sm mb-5">
              参加用QRコードをカメラにかざしてください。認証完了後にカメラは自動解放されます。
            </p>

            {isVerifying ? (
              <div className="py-12 flex flex-col items-center gap-2">
                <div className="w-8 h-8 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
                <p className="text-sm font-bold text-sky-400 mt-1">認証中...</p>
                <p className="text-xs text-slate-400">
                  QRコードの情報を照合しています
                </p>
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
                    className="mt-4 px-4 py-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer transition"
                  >
                    もう一度読み取る
                  </button>
                )}
              </div>
            )}

            <div className="mt-6 pt-5 border-t border-slate-800/90">
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setAuthMode("password");
                }}
                disabled={isVerifying}
                className="w-full py-2.5 rounded-xl border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-white text-sm font-semibold disabled:opacity-50 transition cursor-pointer"
              >
                パスワード入力でログイン
              </button>
            </div>
          </div>
        ) : (
          <div>
            <p className="text-slate-400 text-xs sm:text-sm mb-5">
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
                className="px-3.5 py-2.5 rounded-xl border border-slate-700 bg-slate-950/90 text-white text-sm outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500/40 transition"
              />
              <button
                type="submit"
                disabled={isVerifying}
                className="py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold disabled:opacity-50 transition cursor-pointer shadow-lg shadow-sky-900/30"
              >
                {isVerifying ? "認証中..." : "認証して次へ"}
              </button>
            </form>

            <div className="mt-6 pt-5 border-t border-slate-800/90">
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setAuthMode("qr");
                }}
                disabled={isVerifying}
                className="w-full py-2.5 rounded-xl border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-white text-sm font-semibold disabled:opacity-50 transition cursor-pointer"
              >
                QRコード読み取りに戻る
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-rose-300 text-xs font-medium">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
