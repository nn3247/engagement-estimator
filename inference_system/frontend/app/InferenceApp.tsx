// ============================================================
// InferenceApp.tsx
// Step 2: プライバシーポリシー同意・手順案内画面
//（画面表示時にバックエンド GET /health へ事前ウォームアップリクエスト送信）
// ============================================================

"use client";

import React, { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import MonitoringDashboard from "./components/MonitoringDashboard";
import { getBackendHttpUrl } from "./lib/backendUrls";

const mdComponents: Components = {
  h1: ({ children }) => <h1 className="text-lg font-bold mt-3 mb-2 text-[#f1f5f9]">{children}</h1>,
  h2: ({ children }) => <h2 className="text-sm font-bold mt-3 mb-1 text-[#f1f5f9]">{children}</h2>,
  h3: ({ children }) => <h3 className="text-xs font-bold mt-2 mb-1 text-[#cbd5e1]">{children}</h3>,
  p: ({ children }) => <p className="text-xs sm:text-sm leading-relaxed mb-2 text-[#cbd5e1]">{children}</p>,
  li: ({ children }) => <li className="text-xs sm:text-sm ml-4 list-disc text-[#cbd5e1]">{children}</li>,
};

interface InferenceAppProps {
  experimentPassword: string;
}

export default function InferenceApp({ experimentPassword }: InferenceAppProps) {
  const [agreed, setAgreed] = useState(false);
  const [privacyChecked, setPrivacyChecked] = useState(false);

  const [privacyContent, setPrivacyContent] = useState("");
  const [introContent, setIntroContent] = useState("");
  const [warmupStatus, setWarmupStatus] = useState<"warming" | "ready" | "error">("warming");

  useEffect(() => {
    let cancelled = false;
    fetch(`${getBackendHttpUrl()}/health`, { method: "GET", cache: "no-store" })
      .then((res) => {
        if (!cancelled) setWarmupStatus(res.ok ? "ready" : "error");
      })
      .catch(() => {
        if (!cancelled) setWarmupStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!experimentPassword) return;
    let cancelled = false;

    fetch("/api/content?file=all", {
      headers: {
        "x-experiment-password": experimentPassword,
      },
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { contents?: Record<string, string> }) => {
        if (cancelled) return;
        const c = d.contents ?? {};
        setPrivacyContent(c.privacy ?? "プライバシーポリシーを読み込めませんでした。");
        setIntroContent(c.introduction ?? "手順案内を読み込めませんでした。");
      })
      .catch(() => {
        if (cancelled) return;
        setPrivacyContent("プライバシーポリシーを読み込めませんでした。");
        setIntroContent("手順案内を読み込めませんでした。");
      });

    return () => {
      cancelled = true;
    };
  }, [experimentPassword]);

  if (agreed) {
    return <MonitoringDashboard />;
  }

  return (
    <div className="min-h-screen bg-[#0f172a] text-[#f1f5f9] flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="flex items-center gap-2 text-xs text-[#94a3b8] mb-5">
        <span className="px-2.5 py-1 rounded-full bg-[#12352f] text-[#6ee7b7] border border-[#16463d]">
          ✓ 1. 認証
        </span>
        <span className="text-[#475569]">→</span>
        <span className="px-2.5 py-1 rounded-full bg-[#123c49] text-[#22d3ee] border border-[#22d3ee]/40 font-semibold">
          2. ポリシー同意
        </span>
        <span className="text-[#475569]">→</span>
        <span className="px-2.5 py-1 rounded-full bg-[#1e293b] text-[#94a3b8] border border-[#334155]">
          3. 推論モニター
        </span>
      </div>

      <div className="w-full max-w-4xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#1e293b] border border-[#334155] rounded-[12px] p-4">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-[#f1f5f9] tracking-tight">
              プライバシーポリシーの確認と測定手順
            </h1>
            <p className="text-xs text-[#94a3b8] mt-0.5">
              カメラ映像は保存・送信されず、ブラウザ内で抽出した座標・領域RGBのみを使用します。
            </p>
          </div>
          <span
            className={`px-3 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 ${
              warmupStatus === "ready"
                ? "bg-[#12352f] text-[#6ee7b7] border-[#16463d]"
                : warmupStatus === "error"
                  ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                  : "bg-[#123c49] text-[#22d3ee] border-[#22d3ee]/40"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                warmupStatus === "ready"
                  ? "bg-[#6ee7b7]"
                  : warmupStatus === "error"
                    ? "bg-amber-400"
                    : "bg-[#22d3ee] animate-pulse"
              }`}
            />
            {warmupStatus === "ready"
              ? "サーバー起動済み (/health)"
              : warmupStatus === "error"
                ? "サーバー待機中"
                : "サーバー事前ウォームアップ中..."}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-[#1e293b] border border-[#334155] rounded-[12px] p-4 flex flex-col">
            <h2 className="text-sm font-bold mb-2 text-[#f1f5f9] flex items-center justify-between">
              <span>プライバシーポリシー</span>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-[#172234] text-[#6ee7b7] border border-[#334155]">
                同意必須
              </span>
            </h2>
            <div className="h-64 overflow-y-auto bg-[#172234] border border-[#334155] rounded-[8px] p-3">
              <ReactMarkdown components={mdComponents}>
                {privacyContent || "読み込み中..."}
              </ReactMarkdown>
            </div>
            <label className="flex items-center gap-2.5 mt-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={privacyChecked}
                onChange={(e) => setPrivacyChecked(e.target.checked)}
                className="w-4 h-4 accent-[#22d3ee] rounded"
              />
              <span className="text-xs sm:text-sm text-[#f1f5f9] font-medium">
                プライバシーポリシーに同意する
              </span>
            </label>
          </div>

          <div className="bg-[#1e293b] border border-[#334155] rounded-[12px] p-4 flex flex-col">
            <h2 className="text-sm font-bold mb-2 text-[#f1f5f9] flex items-center justify-between">
              <span>手順案内</span>
              <span className="text-[11px] font-normal text-[#94a3b8]">参考</span>
            </h2>
            <div className="h-64 overflow-y-auto bg-[#172234] border border-[#334155] rounded-[8px] p-3 flex-1">
              <ReactMarkdown components={mdComponents}>
                {introContent || "読み込み中..."}
              </ReactMarkdown>
            </div>
            <p className="text-[11px] text-[#94a3b8] mt-3 leading-relaxed">
              ※ 同意後、モニタリング画面下の「カメラ起動・測定開始」から計測を開始できます。
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setAgreed(true)}
          disabled={!privacyChecked}
          className="w-full py-3 rounded-[8px] font-bold text-sm sm:text-base bg-[#0284c7] hover:bg-[#0369a1] text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer shadow-lg"
        >
          同意してリアルタイム推論モニターへ進む
        </button>
      </div>
    </div>
  );
}
