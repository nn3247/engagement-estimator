// ============================================================
// components/assist/AssistChatPanel.tsx
// アシスト画面右ペイン: クイズ・要約パネル
// - セクション終了時刻 / 指定時刻での 4択クイズ自動出題 & 即時正誤・解説表示
// - Claude API リアルタイム要約ボタン（30秒クールダウン付き）& 要約カード表示
//   （※文字起こしは画面表示せず、要約リクエスト時に 0:00〜現在時刻分をサーバー側で参照）
// ============================================================

"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CNN_QUIZ_DATA, resolveQuizTriggerSec } from "../../data/cnnLecture";
import type {
  LectureQuizItem,
  QuizChoiceIndex,
  WsRefreshSuggestionMessage,
} from "../../types";
import { formatElapsedMmSs } from "../charts/chartUtils";

interface AssistChatPanelProps {
  currentTimeSec: number;
  maxReachedSec: number;
  hasLectureStarted: boolean;
  sessionId: string | null;
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
  connectionNotice: string | null;
  isFaceMissing: boolean;
  refreshSuggestion: WsRefreshSuggestionMessage | null;
  isBreakActive: boolean;
  breakRemainingSec: number;
  breakTotalSec: number;
  onAcceptBreak: () => void;
  onDismissSuggestion: () => void;
  onEndBreak: () => void;
  onClosePanel: () => void;
}

interface SummaryMessageItem {
  id: string;
  createdAtVideoSec: number;
  summary: string;
  model: string;
  truncated: boolean;
}

type TimelineItem =
  | {
      kind: "quiz";
      key: string;
      orderSec: number;
      quiz: LectureQuizItem;
    }
  | {
      kind: "summary";
      key: string;
      orderSec: number;
      item: SummaryMessageItem;
    };

const SUMMARY_COOLDOWN_SEC = 30;
const CHOICE_LABELS = ["A", "B", "C", "D"] as const;
const BREAK_TIPS = [
  "遠くを眺めて目の緊張をほぐしましょう",
  "ゆっくり深呼吸を 3〜5 回繰り返しましょう",
  "肩や首を軽く回して疲れをリセットしましょう",
] as const;

export default function AssistChatPanel({
  currentTimeSec,
  maxReachedSec,
  hasLectureStarted,
  sessionId,
  getIdToken,
  connectionNotice,
  isFaceMissing,
  refreshSuggestion,
  isBreakActive,
  breakRemainingSec,
  breakTotalSec,
  onAcceptBreak,
  onDismissSuggestion,
  onEndBreak,
  onClosePanel,
}: AssistChatPanelProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const autoScrollEnabledRef = useRef(true);

  const [quizAnswers, setQuizAnswers] = useState<
    Record<string, QuizChoiceIndex>
  >({});
  const [collapsedQuizzes, setCollapsedQuizzes] = useState<
    Record<string, boolean>
  >({});
  const [summaries, setSummaries] = useState<SummaryMessageItem[]>([]);
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [summarizeCooldownSec, setSummarizeCooldownSec] = useState(0);
  const [summarizeError, setSummarizeError] = useState<string | null>(null);

  // 到達済み時刻に応じた自動出題クイズ（純粋派生値）
  const shownQuizzes = useMemo(() => {
    if (!hasLectureStarted) return [];
    const effectiveMax = Math.max(currentTimeSec, maxReachedSec);
    const list: Array<{ quiz: LectureQuizItem; insertedAtSec: number }> = [];
    for (const quiz of CNN_QUIZ_DATA.quizzes) {
      const triggerSec = resolveQuizTriggerSec(quiz);
      if (effectiveMax >= triggerSec) {
        list.push({ quiz, insertedAtSec: triggerSec });
      }
    }
    return list;
  }, [currentTimeSec, hasLectureStarted, maxReachedSec]);

  // クールダウンタイマー（30秒）
  useEffect(() => {
    if (summarizeCooldownSec <= 0) return;
    const timer = setInterval(() => {
      setSummarizeCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [summarizeCooldownSec]);

  const handleSummarize = useCallback(async () => {
    if (isSummarizing || summarizeCooldownSec > 0) return;
    const targetSec = Math.max(currentTimeSec, maxReachedSec);
    if (!hasLectureStarted && targetSec <= 0) {
      setSummarizeError("講義動画を再生してから要約を実行してください。");
      return;
    }

    setIsSummarizing(true);
    setSummarizeError(null);

    try {
      let idToken = "";
      try {
        idToken = await getIdToken(false);
      } catch {
        // ローカル未設定環境ではヘッダなしフォールバックに任せる
      }

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }

      const res = await fetch("/api/summarize", {
        method: "POST",
        headers,
        body: JSON.stringify({
          currentTimeSec: targetSec,
          sessionId: sessionId ?? "local",
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        summary?: string;
        model?: string;
        truncated?: boolean;
        error?: string;
      };

      if (!res.ok || !data.summary) {
        setSummarizeError(
          data.error || `要約の取得に失敗しました (HTTP ${res.status})`
        );
        return;
      }

      setSummaries((prev) => [
        ...prev,
        {
          id: `sum-${Date.now()}`,
          createdAtVideoSec: targetSec,
          summary: data.summary!,
          model: data.model ?? "claude",
          truncated: Boolean(data.truncated),
        },
      ]);
      setSummarizeCooldownSec(SUMMARY_COOLDOWN_SEC);
      autoScrollEnabledRef.current = true;
    } catch {
      setSummarizeError(
        "要約APIとの通信に失敗しました。ネットワークをご確認ください。"
      );
    } finally {
      setIsSummarizing(false);
    }
  }, [
    currentTimeSec,
    getIdToken,
    hasLectureStarted,
    isSummarizing,
    maxReachedSec,
    sessionId,
    summarizeCooldownSec,
  ]);

  const timelineItems = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = [];

    for (const q of shownQuizzes) {
      items.push({
        kind: "quiz",
        key: `qz-${q.quiz.id}`,
        orderSec: q.insertedAtSec + 0.1,
        quiz: q.quiz,
      });
    }

    for (const s of summaries) {
      items.push({
        kind: "summary",
        key: s.id,
        orderSec: s.createdAtVideoSec + 0.2,
        item: s,
      });
    }

    items.sort((a, b) => a.orderSec - b.orderSec);
    return items;
  }, [shownQuizzes, summaries]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || !autoScrollEnabledRef.current) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [timelineItems.length]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight;
    autoScrollEnabledRef.current = distanceFromBottom < 72;
  };

  const answeredCount = Object.keys(quizAnswers).length;
  const correctCount = shownQuizzes.filter(
    (q) => quizAnswers[q.quiz.id] === q.quiz.correctIndex
  ).length;

  return (
    <aside
      aria-label="クイズと要約パネル"
      className="h-full min-h-0 flex flex-col rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] overflow-hidden"
    >
      {/* Header */}
      <div className="shrink-0 px-4 py-2 border-b border-[#E4E2DC] flex items-center justify-between gap-2 bg-[#FFFFFF]">
        <h2 className="font-display text-sm font-bold text-[#18181B]">
          クイズ・要約
        </h2>
        <div className="flex items-center gap-2.5">
          <span className="text-[11px] font-mono tabular-nums text-[#57534E]">
            正解 {correctCount}/{answeredCount}
          </span>
          <button
            type="button"
            onClick={onClosePanel}
            aria-label="クイズ・要約パネルを閉じる"
            aria-expanded={true}
            title="クイズ・要約パネルを閉じる"
            className="min-h-[36px] min-w-[36px] lg:min-h-[28px] lg:min-w-[28px] inline-flex items-center justify-center rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] hover:bg-[#F7F6F2] text-[#44403C] hover:text-[#18181B] transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              className="w-4 h-4"
              fill="none"
            >
              <rect
                x="2.5"
                y="3.5"
                width="15"
                height="13"
                rx="2.2"
                stroke="currentColor"
                strokeWidth="1.6"
              />
              <path
                d="M12.2 3.5H15.3C16.515 3.5 17.5 4.485 17.5 5.7V14.3C17.5 15.515 16.515 16.5 15.3 16.5H12.2V3.5Z"
                fill="currentColor"
              />
            </svg>
          </button>
        </div>
      </div>

      {/* Pinned top area: Connection / Face-missing alerts, Refresh suggestion & Break countdown timer */}
      {connectionNotice && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 border-b border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 space-y-0.5 text-[#18181B]"
        >
          <p className="text-xs font-semibold text-[#B91C1C]">
            接続状態のお知らせ
          </p>
          <p className="text-xs text-[#18181B] leading-relaxed break-words">
            {connectionNotice}
          </p>
        </div>
      )}

      {isFaceMissing && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 border-b border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 space-y-0.5 text-[#18181B]"
        >
          <p className="text-xs font-semibold text-[#92400E]">
            顔が検出されていません
          </p>
          <p className="text-xs text-[#44403C] leading-relaxed">
            カメラ正面に顔を向けてください。検出されると自動で消えます。
          </p>
        </div>
      )}

      {refreshSuggestion && !isBreakActive && (
        <div
          role="region"
          aria-label="リフレッシュ提案"
          aria-live="polite"
          className="shrink-0 border-b border-[#99F6E4] bg-[#F0FDFA] px-3.5 py-3 space-y-2.5 text-[#18181B]"
        >
          <div className="space-y-0.5">
            <p className="text-xs font-semibold text-[#115E59]">
              リフレッシュ期間に入りますか？
            </p>
            <p className="text-xs text-[#18181B] leading-relaxed">
              {refreshSuggestion.message}
            </p>
          </div>
          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onDismissSuggestion}
              className="min-h-[36px] lg:min-h-[30px] px-2 text-xs font-medium text-[#57534E] hover:text-[#18181B] underline underline-offset-4 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
            >
              このまま続ける
            </button>
            <button
              type="button"
              onClick={onAcceptBreak}
              className="min-h-[36px] lg:min-h-[30px] px-3.5 rounded-[4px] text-xs font-medium bg-[#0F766E] hover:bg-[#115E59] text-white transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
            >
              休憩する（
              {Math.max(
                1,
                Math.round(refreshSuggestion.recommended_break_sec / 60)
              )}
              分間）
            </button>
          </div>
        </div>
      )}

      {isBreakActive && (
        <div
          role="region"
          aria-label="リフレッシュ休憩タイマー"
          className="shrink-0 border-b border-[#99F6E4] bg-[#F0FDFA] px-3.5 py-3.5 space-y-2.5 text-[#18181B]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#115E59]">
              リフレッシュ休憩中
            </span>
            <span className="text-xl font-mono font-bold tabular-nums text-[#18181B]">
              {formatElapsedMmSs(breakRemainingSec)}
            </span>
          </div>
          <div
            className="w-full h-1.5 bg-[#CCFBF1] rounded-[2px] overflow-hidden"
            role="progressbar"
            aria-label="休憩の進捗"
            aria-valuemin={0}
            aria-valuemax={breakTotalSec}
            aria-valuenow={Math.max(0, breakTotalSec - breakRemainingSec)}
          >
            <div
              className="h-full bg-[#0F766E] transition-all duration-300"
              style={{
                width: `${
                  breakTotalSec > 0
                    ? Math.min(
                        100,
                        Math.max(
                          0,
                          ((breakTotalSec - breakRemainingSec) / breakTotalSec) *
                            100
                        )
                      )
                    : 0
                }%`,
              }}
            />
          </div>
          <ul className="space-y-1 text-[11px] text-[#44403C] list-disc pl-4 leading-snug">
            {BREAK_TIPS.map((tip) => (
              <li key={tip}>{tip}</li>
            ))}
          </ul>
          <div className="flex justify-end pt-0.5">
            <button
              type="button"
              onClick={onEndBreak}
              className="min-h-[36px] lg:min-h-[30px] px-4 rounded-[4px] text-xs font-medium bg-[#0F766E] hover:bg-[#115E59] text-white transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
            >
              学習に戻る
            </button>
          </div>
        </div>
      )}

      {/* Scrollable chat timeline (Quizzes & Summaries only) */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        aria-live="polite"
        className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-3 bg-[#F7F6F2]"
      >
        {timelineItems.length === 0 ? (
          <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center px-4 py-8 text-xs text-[#57534E] space-y-1.5">
            <p className="font-semibold text-[#18181B]">
              クイズと要約がここに表示されます
            </p>
            <p className="leading-relaxed max-w-xs">
              各セクションの区切りで 4択クイズが自動で出題されます。下のボタンから現在までの内容をいつでも要約できます。
            </p>
          </div>
        ) : (
          timelineItems.map((entry) => {
            if (entry.kind === "summary") {
              return (
                <article
                  key={entry.key}
                  className="rounded-[4px] border border-[#99F6E4] bg-[#F0FDFA] px-3.5 py-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[#115E59]">
                      要約（{formatElapsedMmSs(entry.item.createdAtVideoSec)}{" "}
                      まで）
                    </span>
                    {entry.item.truncated && (
                      <span className="text-[10px] text-[#57534E]">
                        長文省略適用
                      </span>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-[#18181B] whitespace-pre-line">
                    {entry.item.summary}
                  </p>
                </article>
              );
            }

            // 4-choice quiz card
            const { quiz } = entry;
            const selected = quizAnswers[quiz.id];
            const isAnswered = selected !== undefined;
            const isCorrect = selected === quiz.correctIndex;
            const isCollapsed = isAnswered && Boolean(collapsedQuizzes[quiz.id]);

            return (
              <article
                key={entry.key}
                className="rounded-[4px] border border-[#C7C3B9] bg-[#FFFFFF] p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[#0F766E]">
                    理解度チェック（4択）
                  </span>
                  {isAnswered && (
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[11px] font-semibold ${
                          isCorrect ? "text-[#0F766E]" : "text-[#B91C1C]"
                        }`}
                      >
                        {isCorrect ? "正解" : "不正解"}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedQuizzes((prev) => ({
                            ...prev,
                            [quiz.id]: !prev[quiz.id],
                          }))
                        }
                        aria-expanded={!isCollapsed}
                        aria-label={
                          isCollapsed
                            ? "理解度チェックを開く"
                            : "理解度チェックを閉じる"
                        }
                        className="min-h-[28px] px-2 rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] hover:bg-[#F7F6F2] text-[11px] font-medium text-[#44403C] hover:text-[#18181B] transition cursor-pointer inline-flex items-center gap-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                      >
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 16 16"
                          className={`w-3 h-3 transition-transform ${
                            isCollapsed ? "" : "rotate-180"
                          }`}
                          fill="none"
                        >
                          <path
                            d="M4 6l4 4 4-4"
                            stroke="currentColor"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </div>
                  )}
                </div>

                {isCollapsed ? (
                  <p className="text-xs text-[#44403C] truncate">
                    {quiz.question}
                  </p>
                ) : (
                  <>
                    <p className="text-xs font-semibold leading-relaxed text-[#18181B]">
                      {quiz.question}
                    </p>

                    <div className="space-y-1.5">
                      {quiz.choices.map((choiceText, idx) => {
                        const choiceIndex = idx as QuizChoiceIndex;
                        const isPicked = selected === choiceIndex;
                        const isRightAnswer = choiceIndex === quiz.correctIndex;

                        let stateStyle =
                          "border-[#E4E2DC] bg-[#FFFFFF] hover:bg-[#F7F6F2] text-[#18181B]";
                        if (isAnswered) {
                          if (isRightAnswer) {
                            stateStyle =
                              "border-[#0F766E] bg-[#F0FDFA] text-[#115E59] font-medium";
                          } else if (isPicked) {
                            stateStyle =
                              "border-[#B91C1C] bg-[#FEF2F2] text-[#991B1B]";
                          } else {
                            stateStyle =
                              "border-[#E4E2DC] bg-[#F7F6F2] text-[#57534E]";
                          }
                        }

                        return (
                          <button
                            key={choiceIndex}
                            type="button"
                            disabled={isAnswered}
                            onClick={() =>
                              setQuizAnswers((prev) => ({
                                ...prev,
                                [quiz.id]: choiceIndex,
                              }))
                            }
                            className={`w-full min-h-[40px] px-3 py-2 rounded-[4px] border text-left text-xs leading-snug transition flex items-start gap-2 cursor-pointer disabled:cursor-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] ${stateStyle}`}
                          >
                            <span className="font-mono font-semibold shrink-0">
                              {CHOICE_LABELS[choiceIndex]}.
                            </span>
                            <span className="flex-1">{choiceText}</span>
                          </button>
                        );
                      })}
                    </div>

                    {isAnswered && (
                      <div
                        className={`rounded-[4px] px-3 py-2 text-xs leading-relaxed border ${
                          isCorrect
                            ? "bg-[#F0FDFA] border-[#99F6E4] text-[#115E59]"
                            : "bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]"
                        }`}
                      >
                        <p className="font-semibold mb-0.5">
                          {isCorrect
                            ? "正解"
                            : `不正解（正解: ${CHOICE_LABELS[quiz.correctIndex]}）`}
                        </p>
                        <p className="text-[#18181B]">{quiz.explanation}</p>
                      </div>
                    )}
                  </>
                )}
              </article>
            );
          })
        )}
      </div>

      {/* Inline error feedback for summarize */}
      {summarizeError && (
        <div
          role="alert"
          className="shrink-0 px-3.5 py-2 bg-[#FEF2F2] border-t border-[#FECACA] text-[11px] text-[#B91C1C]"
        >
          {summarizeError}
        </div>
      )}

      {/* Panel footer: Summarize action only */}
      <div className="shrink-0 px-3.5 py-2.5 border-t border-[#E4E2DC] bg-[#FFFFFF] flex items-center">
        <button
          type="button"
          onClick={() => void handleSummarize()}
          disabled={
            isSummarizing || summarizeCooldownSec > 0 || !hasLectureStarted
          }
          className="w-full min-h-[44px] lg:min-h-[34px] lg:h-[34px] px-4 rounded-[4px] text-xs font-medium bg-[#0F766E] hover:bg-[#115E59] text-white disabled:opacity-45 disabled:cursor-not-allowed transition cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
        >
          {isSummarizing
            ? "要約を生成中..."
            : summarizeCooldownSec > 0
              ? `要約クールダウン (${summarizeCooldownSec}s)`
              : "現在までの内容を要約"}
        </button>
      </div>
    </aside>
  );
}
