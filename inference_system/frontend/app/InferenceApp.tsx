// ============================================================
// InferenceApp.tsx
// 利用規約・プライバシーポリシー同意画面（縦並び・data_collect_eval 準拠）
// （裏側でバックエンド GET /health へ事前ウォームアップリクエスト送信）
// ============================================================

"use client";

import React, { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import InferenceWorkspace from "./components/InferenceWorkspace";
import { getBackendHttpUrl } from "./lib/backendUrls";

const mdComponents: Components = {
  h1: ({ children }) => (
    <h1 className="font-display text-lg font-bold mt-4 mb-2 text-[#18181B]">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-sm font-semibold mt-3 mb-1.5 text-[#18181B]">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-sm font-semibold mt-2.5 mb-1 text-[#18181B]">
      {children}
    </h3>
  ),
  p: ({ children }) => (
    <p className="text-sm leading-relaxed mb-2.5 text-[#44403C]">{children}</p>
  ),
  li: ({ children }) => (
    <li className="text-sm ml-5 list-disc leading-relaxed mb-1 text-[#44403C]">
      {children}
    </li>
  ),
};

export default function InferenceApp() {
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
      // ウォームアップ失敗時はワークスペース側の接続処理でリトライ
    });
  }, []);

  useEffect(() => {
    let cancelled = false;

    fetch("/api/content?file=all", { cache: "no-store" })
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
  }, []);

  if (agreed) {
    return <InferenceWorkspace />;
  }

  return (
    <div className="h-dvh max-h-dvh overflow-hidden flex flex-col bg-[#F7F6F2] text-[#18181B]">
      <header className="shrink-0 w-full bg-[#FFFFFF] border-b border-[#E4E2DC] px-3 sm:px-5 py-2.5">
        <div className="max-w-[1600px] mx-auto flex items-center justify-start">
          <span className="font-display text-[16px] sm:text-[17px] font-bold tracking-tight text-[#18181B] whitespace-nowrap">
            Study Tuner
          </span>
        </div>
      </header>

      <main className="flex-1 min-h-0 overflow-hidden flex flex-col items-center p-4 sm:p-5">
        <div className="w-full max-w-3xl flex-1 min-h-0 flex flex-col gap-3.5">
          <div className="shrink-0 text-center">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-[#18181B] tracking-tight">
              利用規約・プライバシーポリシーの確認
            </h1>
          </div>

        <div className="flex-1 min-h-0 flex flex-col gap-3">
          {/* 1. 利用規約 */}
          <section className="flex-1 min-h-0 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] p-4 flex flex-col gap-2">
            <h2 className="shrink-0 text-sm font-semibold text-[#18181B]">
              利用規約
            </h2>
            <div className="flex-1 min-h-0 overflow-y-auto bg-[#F7F6F2] border border-[#E4E2DC] rounded-[4px] px-4 py-3">
              <ReactMarkdown components={mdComponents}>
                {termsContent || "読み込み中..."}
              </ReactMarkdown>
            </div>
            <label
              htmlFor="agree-terms"
              className="shrink-0 flex items-center gap-2.5 cursor-pointer select-none min-h-[36px]"
            >
              <input
                id="agree-terms"
                type="checkbox"
                checked={termsChecked}
                onChange={(e) => setTermsChecked(e.target.checked)}
                className="w-4 h-4 accent-[#0F766E] rounded-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
              />
              <span className="text-xs sm:text-sm font-medium text-[#18181B]">
                利用規約に同意する
              </span>
            </label>
          </section>

          {/* 2. プライバシーポリシー */}
          <section className="flex-1 min-h-0 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] p-4 flex flex-col gap-2">
            <h2 className="shrink-0 text-sm font-semibold text-[#18181B]">
              プライバシーポリシー
            </h2>
            <div className="flex-1 min-h-0 overflow-y-auto bg-[#F7F6F2] border border-[#E4E2DC] rounded-[4px] px-4 py-3">
              <ReactMarkdown components={mdComponents}>
                {privacyContent || "読み込み中..."}
              </ReactMarkdown>
            </div>
            <label
              htmlFor="agree-privacy"
              className="shrink-0 flex items-center gap-2.5 cursor-pointer select-none min-h-[36px]"
            >
              <input
                id="agree-privacy"
                type="checkbox"
                checked={privacyChecked}
                onChange={(e) => setPrivacyChecked(e.target.checked)}
                className="w-4 h-4 accent-[#0F766E] rounded-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
              />
              <span className="text-xs sm:text-sm font-medium text-[#18181B]">
                プライバシーポリシーに同意する
              </span>
            </label>
          </section>
        </div>

        <button
          type="button"
          onClick={() => setAgreed(true)}
          disabled={!termsChecked || !privacyChecked}
          className="shrink-0 w-full min-h-[44px] py-2.5 sm:py-3 rounded-[4px] font-medium text-sm sm:text-base bg-[#0F766E] hover:bg-[#115E59] text-white disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
        >
          同意して開始する
        </button>
        </div>
      </main>
    </div>
  );
}
