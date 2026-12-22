// ============================================================
// components/DecisionMakerPanel.tsx
// 開発者モード左カラム下部: Decision Maker リアルタイム判定状況パネル
// - リフレッシュ提案判定（継続 % vs リフレッシュ提案 % + 根拠指標 + 猶予/クールダウン）
// - 終了時総評カテゴリ適合度（5カテゴリ % + 現時点の最有力カテゴリ強調）
// ============================================================

"use client";

import React from "react";
import type {
  DecisionMakerDiagnostics,
  SessionPhase,
  SessionSummaryMessageId,
} from "../types";

interface DecisionMakerPanelProps {
  diagnostics: DecisionMakerDiagnostics | null;
  phase: SessionPhase;
}

const SUMMARY_CATEGORIES: ReadonlyArray<{
  id: SessionSummaryMessageId;
  label: string;
}> = [
  { id: "refresh_recovery", label: "リフレッシュ回復" },
  { id: "high_focus_sustained", label: "高集中キープ" },
  { id: "second_half_rally", label: "後半追い上げ" },
  { id: "second_half_fatigue", label: "後半息切れ" },
  { id: "paced_or_distracted", label: "マイペース・散漫" },
];

function clampPct(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, val));
}

export default function DecisionMakerPanel({
  diagnostics,
  phase,
}: DecisionMakerPanelProps) {
  const statusLabel = (() => {
    if (!diagnostics) {
      if (phase === "warmup" || phase === "calibrating") {
        return "初期蓄積待機中";
      }
      return "待機中";
    }
    if (diagnostics.warmup_grace_remaining_sec > 0) {
      return `猶予 残り ${Math.ceil(diagnostics.warmup_grace_remaining_sec)}s`;
    }
    if (diagnostics.cooldown_remaining_sec > 0) {
      return `クールダウン ${Math.ceil(diagnostics.cooldown_remaining_sec)}s`;
    }
    if (diagnostics.refresh_score_pct >= 50) {
      return "提案閾値到達 (≥50%)";
    }
    return "監視中（提案閾値 50%）";
  })();

  const isRefreshTriggered =
    diagnostics !== null &&
    diagnostics.warmup_grace_remaining_sec <= 0 &&
    diagnostics.cooldown_remaining_sec <= 0 &&
    diagnostics.refresh_score_pct >= 50;

  return (
    <div className="shrink-0 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] px-3 py-2 flex flex-col gap-1.5 text-[#18181B]">
      {/* Header */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[#E4E2DC] pb-1">
        <div className="flex items-center gap-2">
          <h3 className="text-[12px] font-semibold text-[#18181B]">
            Decision Maker 判定結果
          </h3>
          <span className="text-[10px] text-[#57534E]">各選択肢の現在値</span>
        </div>
        <span
          className={`text-[10px] font-mono tabular-nums font-medium ${
            isRefreshTriggered ? "text-[#0F766E]" : "text-[#57534E]"
          }`}
        >
          {statusLabel}
        </span>
      </div>

      {!diagnostics ? (
        <div className="py-2 text-center px-2">
          <p className="text-[11px] text-[#57534E]">
            推論開始後にリフレッシュ判定（2択）および総評カテゴリ適合度（5択）を % 表示します
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start">
          {/* Left: Refresh 2-way decision */}
          <div className="sm:col-span-5 flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[10px] font-semibold text-[#44403C]">
              <span>リフレッシュ判定（2択）</span>
              <span className="font-mono font-normal text-[#57534E]">
                閾値 50%
              </span>
            </div>

            {/* Option 1: Continue */}
            <div className="space-y-0.5">
              <div className="flex items-center justify-between text-[11px]">
                <span
                  className={
                    diagnostics.refresh_score_pct < 50
                      ? "font-semibold text-[#18181B]"
                      : "text-[#57534E]"
                  }
                >
                  学習を継続
                </span>
                <span className="font-mono font-semibold tabular-nums text-[#18181B]">
                  {clampPct(diagnostics.continue_score_pct).toFixed(1)}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-[2px] bg-[#EFEDE7] overflow-hidden">
                <div
                  className="h-full bg-[#44403C] transition-all duration-300"
                  style={{
                    width: `${clampPct(diagnostics.continue_score_pct)}%`,
                  }}
                />
              </div>
            </div>

            {/* Option 2: Refresh suggestion */}
            <div className="space-y-0.5">
              <div className="flex items-center justify-between text-[11px]">
                <span
                  className={
                    diagnostics.refresh_score_pct >= 50
                      ? "font-semibold text-[#0F766E]"
                      : "text-[#44403C]"
                  }
                >
                  リフレッシュ提案
                </span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    diagnostics.refresh_score_pct >= 50
                      ? "text-[#0F766E]"
                      : "text-[#18181B]"
                  }`}
                >
                  {clampPct(diagnostics.refresh_score_pct).toFixed(1)}%
                </span>
              </div>
              <div className="relative h-1.5 w-full rounded-[2px] bg-[#EFEDE7] overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    diagnostics.refresh_score_pct >= 50
                      ? "bg-[#0F766E]"
                      : diagnostics.refresh_score_pct >= 35
                        ? "bg-[#B45309]"
                        : "bg-[#78716C]"
                  }`}
                  style={{
                    width: `${clampPct(diagnostics.refresh_score_pct)}%`,
                  }}
                />
                {/* 50% trigger threshold marker */}
                <span
                  aria-hidden="true"
                  className="absolute top-0 bottom-0 w-px bg-[#18181B]/45"
                  style={{ left: "50%" }}
                />
              </div>
            </div>

            {/* Evidence breakdown */}
            <div className="pt-1 border-t border-[#E4E2DC] grid grid-cols-3 gap-1 text-[10px] font-mono tabular-nums text-[#57534E]">
              <div className="rounded-[3px] bg-[#F7F6F2] px-1.5 py-0.5">
                <div className="text-[9px] font-sans text-[#57534E]">低集中</div>
                <div className="font-semibold text-[#18181B]">
                  {clampPct(diagnostics.low_focus_ratio_pct).toFixed(0)}%
                </div>
              </div>
              <div className="rounded-[3px] bg-[#F7F6F2] px-1.5 py-0.5">
                <div className="text-[9px] font-sans text-[#57534E]">低EAR</div>
                <div className="font-semibold text-[#18181B]">
                  {clampPct(diagnostics.low_ear_ratio_pct).toFixed(0)}%
                </div>
              </div>
              <div className="rounded-[3px] bg-[#F7F6F2] px-1.5 py-0.5">
                <div className="text-[9px] font-sans text-[#57534E]">
                  逸脱率
                </div>
                <div className="font-semibold text-[#18181B]">
                  {clampPct(diagnostics.distracted_ratio_pct).toFixed(0)}%
                </div>
              </div>
            </div>
          </div>

          {/* Right: 5 Summary Categories */}
          <div className="sm:col-span-7 flex flex-col gap-1 sm:border-l sm:border-[#E4E2DC] sm:pl-3">
            <div className="flex items-center justify-between text-[10px] font-semibold text-[#44403C] mb-0.5">
              <span>総評カテゴリ適合度（5択）</span>
              <span className="font-normal text-[#57534E]">最有力強調</span>
            </div>

            <div className="space-y-1">
              {SUMMARY_CATEGORIES.map(({ id, label }) => {
                const pct = clampPct(
                  diagnostics.summary_category_scores_pct[id] ?? 0
                );
                const isSelected = diagnostics.selected_summary_category === id;
                return (
                  <div
                    key={id}
                    className="grid grid-cols-[minmax(0,108px)_1fr_40px] items-center gap-2 text-[10px]"
                  >
                    <span
                      className={`truncate ${
                        isSelected
                          ? "font-semibold text-[#0F766E]"
                          : "text-[#44403C]"
                      }`}
                    >
                      {label}
                    </span>
                    <div className="h-1.5 w-full rounded-[2px] bg-[#EFEDE7] overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 ${
                          isSelected ? "bg-[#0F766E]" : "bg-[#A8A29E]"
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span
                      className={`text-right font-mono tabular-nums ${
                        isSelected
                          ? "font-semibold text-[#0F766E]"
                          : "text-[#57534E]"
                      }`}
                    >
                      {pct.toFixed(1)}%
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
