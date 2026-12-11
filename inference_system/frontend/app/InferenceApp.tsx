// ============================================================
// InferenceApp.tsx
// 利用規約・プライバシーポリシー同意画面（縦並び・data_collect_eval 準拠）
// （裏側でバックエンド GET /health へ事前ウォームアップリクエスト送信）
// ============================================================

"use client";

import React, { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import MonitoringDashboard from "./components/MonitoringDashboard";
import { getBackendHttpUrl } from "./lib/backendUrls";

const mdComponents: Components = {
  h1: ({ children }) => (
    <h1 className="text-xl font-semibold mt-4 mb-2 text-[#0F172A]">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-base font-semibold mt-3 mb-1.5 text-[#0F172A]">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-sm font-semibold mt-2.5 mb-1 text-[#0F172A]">{children}</h3>
  ),
  p: ({ children }) => (
    <p className="text-sm leading-relaxed mb-2.5 text-[#475569]">{children}</p>
  ),
  li: ({ children }) => (
    <li className="text-sm ml-5 list-disc leading-relaxed mb-1 text-[#475569]">
      {children}
    </li>
  ),
};

interface InferenceAppProps {
  experimentPassword: string;
}

export default function InferenceApp({ experimentPassword }: InferenceAppProps) {
  const [agreed, setAgreed] = useState(false);
  const [termsChecked, setTermsChecked] = useState(false);
  const [privacyChecked, setPrivacyChecked] = useState(false);

  const [termsContent, setTermsContent] = useState("");
  const [privacyContent, setPrivacyContent] = useState("");

  // Cloud Run コールドスタート対策のサイレント事前ウォームアップ（UI表示なし）
  useEffect(() => {
    fetch(`${getBackendHttpUrl()}/health`, {
      method: "GET",
      cache: "no-store",
    }).catch(() => {
      // ウォームアップ失敗時はダッシュボード側の接続処理でリトライ
    });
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
        setTermsContent(c.terms ?? "利用規約を読み込めませんでした。");
        setPrivacyContent(c.privacy ?? "プライバシーポリシーを読み込めませんでした。");
      })
      .catch(() => {
        if (cancelled) return;
        setTermsContent("利用規約を読み込めませんでした。");
        setPrivacyContent("プライバシーポリシーを読み込めませんでした。");
      });

    return () => {
      cancelled = true;
    };
  }, [experimentPassword]);

  if (agreed) {
    return <MonitoringDashboard />;
  }

  return (
    <div className="h-dvh max-h-dvh overflow-hidden flex flex-col items-center bg-[#F8FAFC] text-[#0F172A] p-4">
      <div className="w-full max-w-3xl flex-1 min-h-0 flex flex-col gap-3">
        <div className="shrink-0 text-left">
          <h1 className="text-lg sm:text-xl font-bold text-[#0F172A] tracking-tight">
            利用規約・プライバシーポリシーの確認
          </h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            内容をご確認のうえ、両方へ同意してモニタリング画面へ進んでください。
          </p>
        </div>

        <div className="flex-1 min-h-0 flex flex-col gap-3">
          {/* 1. 利用規約 */}
          <div className="flex-1 min-h-0 bg-[#FFFFFF] border border-[#E2E8F0] rounded-[8px] p-3.5 flex flex-col gap-2">
            <h2 className="shrink-0 text-sm sm:text-base font-semibold text-[#0F172A]">
              利用規約
            </h2>
            <div className="flex-1 min-h-0 overflow-y-auto bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] px-4 py-3">
              <ReactMarkdown components={mdComponents}>
                {termsContent || "読み込み中..."}
              </ReactMarkdown>
            </div>
            <label className="shrink-0 flex items-center gap-2.5 cursor-pointer select-none min-h-[32px]">
              <input
                type="checkbox"
                checked={termsChecked}
                onChange={(e) => setTermsChecked(e.target.checked)}
                className="w-4 h-4 accent-[#2563EB] rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
              />
              <span className="text-xs sm:text-sm font-medium text-[#0F172A]">
                利用規約に同意する
              </span>
            </label>
          </div>

          {/* 2. プライバシーポリシー */}
          <div className="flex-1 min-h-0 bg-[#FFFFFF] border border-[#E2E8F0] rounded-[8px] p-3.5 flex flex-col gap-2">
            <h2 className="shrink-0 text-sm sm:text-base font-semibold text-[#0F172A]">
              プライバシーポリシー
            </h2>
            <div className="flex-1 min-h-0 overflow-y-auto bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] px-4 py-3">
              <ReactMarkdown components={mdComponents}>
                {privacyContent || "読み込み中..."}
              </ReactMarkdown>
            </div>
            <label className="shrink-0 flex items-center gap-2.5 cursor-pointer select-none min-h-[32px]">
              <input
                type="checkbox"
                checked={privacyChecked}
                onChange={(e) => setPrivacyChecked(e.target.checked)}
                className="w-4 h-4 accent-[#2563EB] rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
              />
              <span className="text-xs sm:text-sm font-medium text-[#0F172A]">
                プライバシーポリシーに同意する
              </span>
            </label>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setAgreed(true)}
          disabled={!termsChecked || !privacyChecked}
          className="shrink-0 w-full min-h-[44px] py-2.5 sm:py-3 rounded-[8px] font-medium text-sm sm:text-base bg-[#2563EB] hover:bg-[#1D4ED8] text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
        >
          同意して開始する
        </button>
      </div>
    </div>
  );
}
