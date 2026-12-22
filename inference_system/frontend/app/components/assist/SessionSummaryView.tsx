// ============================================================
// components/assist/SessionSummaryView.tsx
// 講義動画終了後サマリー画面:
//  1. 集中度推移グラフ（縦軸 0%〜100%、既存メモリ履歴 verificationLogs から直接 SVG 描画）
//  2. 復習タイムスタンプ一覧（閾値 51.75% 未満の連続区間 + 該当セクション名）
//  3. Decision Maker による一言メッセージ（5カテゴリから選択）
// ============================================================

"use client";

import React, { useId, useMemo, useState } from "react";
import { findSectionAtTime } from "../../data/cnnLecture";
import type {
  SessionSummaryMessageId,
  VerificationLogRow,
  WsSessionSummaryMessage,
} from "../../types";
import {
  DEFAULT_CONCENTRATION_THRESHOLD,
  buildSegmentedAreaPath,
  buildSegmentedLinePath,
  clampTooltipLeftPct,
  formatElapsedMmSs,
  resolveNearestIndexByTime,
  splitByTimeGap,
} from "../charts/chartUtils";

interface SessionSummaryViewProps {
  logs: readonly VerificationLogRow[];
  summary: WsSessionSummaryMessage | null;
  isSummaryLoading: boolean;
  onJumpToTimestamp: (sec: number) => void;
  onRestartLecture: () => void;
}

interface ReviewSegment {
  startSec: number;
  endSec: number;
  durationSec: number;
  meanPct: number;
  sectionTitle: string;
}

const CATEGORY_LABELS: Record<SessionSummaryMessageId, string> = {
  refresh_recovery: "リフレッシュ回復",
  high_focus_sustained: "高集中キープ",
  second_half_rally: "後半追い上げ",
  second_half_fatigue: "後半息切れ",
  paced_or_distracted: "復習おすすめ",
};

function extractReviewSegments(
  logs: readonly VerificationLogRow[],
  thresholdPct: number
): ReviewSegment[] {
  if (logs.length === 0) return [];

  const rawRuns: Array<{ startIdx: number; endIdx: number }> = [];
  let runStart: number | null = null;

  for (let i = 0; i < logs.length; i++) {
    const pct = logs[i].concentration_score * 100;
    const isLow = pct < thresholdPct;
    if (isLow && runStart === null) {
      runStart = i;
    } else if (!isLow && runStart !== null) {
      rawRuns.push({ startIdx: runStart, endIdx: i - 1 });
      runStart = null;
    }
  }
  if (runStart !== null) {
    rawRuns.push({ startIdx: runStart, endIdx: logs.length - 1 });
  }

  const minRunLen = rawRuns.some((r) => r.endIdx - r.startIdx + 1 >= 3) ? 3 : 1;

  return rawRuns
    .filter((r) => r.endIdx - r.startIdx + 1 >= minRunLen)
    .map((r) => {
      const slice = logs.slice(r.startIdx, r.endIdx + 1);
      const startSec = slice[0].time;
      const endSec = slice[slice.length - 1].time;
      const meanPct =
        (slice.reduce((acc, row) => acc + row.concentration_score, 0) /
          slice.length) *
        100;
      const section = findSectionAtTime((startSec + endSec) / 2);
      return {
        startSec,
        endSec,
        durationSec: Math.max(1, Math.round(endSec - startSec + 1)),
        meanPct,
        sectionTitle: section ? section.title : "講義本編",
      };
    })
    .slice(0, 8);
}

export default function SessionSummaryView({
  logs,
  summary,
  isSummaryLoading,
  onJumpToTimestamp,
  onRestartLecture,
}: SessionSummaryViewProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const uid = useId().replace(/:/g, "");
  const aboveClipId = `summary-above-thresh-${uid}`;

  const thresholdPct =
    (logs[logs.length - 1]?.threshold ?? DEFAULT_CONCENTRATION_THRESHOLD) * 100;

  const reviewSegments = useMemo(
    () => extractReviewSegments(logs, thresholdPct),
    [logs, thresholdPct]
  );

  const localStats = useMemo(() => {
    if (logs.length === 0) {
      return { meanPct: 0, focusedPct: 0 };
    }
    const meanPct =
      (logs.reduce((acc, row) => acc + row.concentration_score, 0) /
        logs.length) *
      100;
    const focusedPct =
      (logs.filter((row) => row.concentration_score * 100 >= thresholdPct)
        .length /
        logs.length) *
      100;
    return {
      meanPct: Number(meanPct.toFixed(1)),
      focusedPct: Number(focusedPct.toFixed(1)),
    };
  }, [logs, thresholdPct]);

  const W = 720;
  const H = 220;
  const padL = 44;
  const padR = 16;
  const padT = 14;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const chartGeometry = useMemo(() => {
    if (logs.length === 0) return null;
    const minT = logs[0].time;
    const maxT = Math.max(minT + 1, logs[logs.length - 1].time);
    const spanT = maxT - minT;

    const mapX = (t: number) => padL + ((t - minT) / spanT) * plotW;
    const mapY = (pct: number) =>
      padT + (1 - Math.min(100, Math.max(0, pct)) / 100) * plotH;

    const points = logs.map((row) => ({
      x: mapX(row.time),
      y: mapY(row.concentration_score * 100),
      time: row.time,
      pct: row.concentration_score * 100,
    }));

    const segments = splitByTimeGap(points);
    const linePath = buildSegmentedLinePath(
      segments,
      (t) => mapX(t),
      (pt) => pt.y
    );
    const areaPath = buildSegmentedAreaPath(
      segments,
      (t) => mapX(t),
      (pt) => pt.y,
      padT + plotH
    );
    const isolatedPoints = segments
      .filter((seg) => seg.length === 1)
      .map((seg) => seg[0]);

    const reviewBands = reviewSegments.map((seg) => {
      const xStart = mapX(seg.startSec);
      const xEnd = mapX(seg.endSec);
      const bandW = Math.max(4, xEnd - xStart);
      return {
        x: Math.min(padL + plotW - bandW, xStart),
        width: bandW,
        startSec: seg.startSec,
      };
    });

    const threshY = mapY(thresholdPct);
    const xTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
      const t = minT + spanT * ratio;
      return { x: mapX(t), label: formatElapsedMmSs(t) };
    });

    return {
      minT,
      maxT,
      points,
      linePath,
      areaPath,
      isolatedPoints,
      reviewBands,
      threshY,
      xTicks,
    };
  }, [logs, padL, padT, plotH, plotW, reviewSegments, thresholdPct]);

  const hoveredPoint =
    hoveredIdx !== null && chartGeometry && chartGeometry.points[hoveredIdx]
      ? chartGeometry.points[hoveredIdx]
      : null;

  const hoveredSectionTitle = hoveredPoint
    ? (findSectionAtTime(hoveredPoint.time)?.title ?? "講義本編")
    : null;

  const handleChartMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!chartGeometry || chartGeometry.points.length === 0) return;
    const idx = resolveNearestIndexByTime(
      e,
      W,
      padL,
      plotW,
      chartGeometry.minT,
      chartGeometry.maxT,
      chartGeometry.points
    );
    setHoveredIdx(idx);
  };

  const handleChartClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!chartGeometry || chartGeometry.points.length === 0) return;
    const idx =
      hoveredIdx ??
      resolveNearestIndexByTime(
        e,
        W,
        padL,
        plotW,
        chartGeometry.minT,
        chartGeometry.maxT,
        chartGeometry.points
      );
    if (idx !== null && chartGeometry.points[idx]) {
      onJumpToTimestamp(chartGeometry.points[idx].time);
    }
  };

  const meanDisplay =
    summary?.summary_stats.mean_concentration_pct ?? localStats.meanPct;
  const focusedDisplay =
    summary?.summary_stats.concentrated_ratio_pct ?? localStats.focusedPct;
  const refreshCount = summary?.summary_stats.refresh_count ?? 0;

  return (
    <section
      aria-labelledby="session-summary-heading"
      className="flex-1 min-h-0 overflow-y-auto bg-[#F7F6F2] p-4 sm:p-6"
    >
      <div className="max-w-5xl mx-auto space-y-5">
        {/* Top bar: single display heading + primary return button */}
        <div className="flex flex-wrap items-end justify-between gap-3 pb-3 border-b border-[#E4E2DC]">
          <h2
            id="session-summary-heading"
            className="font-display text-xl sm:text-2xl font-bold text-[#18181B] tracking-tight"
          >
            視聴ふりかえり
          </h2>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={onRestartLecture}
              className="min-h-[44px] lg:min-h-[34px] lg:h-[34px] px-4 rounded-[4px] text-xs font-medium bg-[#0F766E] hover:bg-[#115E59] text-white transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
            >
              講義画面へ戻る
            </button>
          </div>
        </div>

        {/* 1. Decision Maker 一言メッセージ + 主要 KPI */}
        <div className="bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#57534E]">
              セッションフィードバック
            </span>
            {summary && (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-[3px] bg-[#F0FDFA] border border-[#99F6E4] text-[11px] font-semibold text-[#115E59]">
                {CATEGORY_LABELS[summary.message_id]}
              </span>
            )}
          </div>

          {isSummaryLoading && !summary ? (
            <div className="flex items-center gap-2.5 py-2 text-sm text-[#44403C]">
              <div className="w-4 h-4 border-2 border-[#0F766E] border-t-transparent rounded-full animate-spin" />
              <span>セッション傾向を集計しています...</span>
            </div>
          ) : (
            <p className="text-sm sm:text-base font-medium leading-relaxed text-[#18181B]">
              {summary?.message ??
                "視聴お疲れさまでした。下の集中度推移と復習ポイントから気になる箇所を振り返ってみましょう。"}
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="rounded-[4px] bg-[#F7F6F2] border border-[#E4E2DC] px-3.5 py-3">
              <p className="text-[11px] text-[#57534E]">平均集中度</p>
              <p className="text-2xl font-mono font-bold tabular-nums text-[#18181B] mt-0.5">
                {meanDisplay.toFixed(1)}%
              </p>
            </div>
            <div className="rounded-[4px] bg-[#F7F6F2] border border-[#E4E2DC] px-3.5 py-3">
              <p className="text-[11px] text-[#57534E]">
                集中維持割合（≥{thresholdPct.toFixed(1)}%）
              </p>
              <p className="text-2xl font-mono font-bold tabular-nums text-[#0F766E] mt-0.5">
                {focusedDisplay.toFixed(1)}%
              </p>
            </div>
            <div className="rounded-[4px] bg-[#F7F6F2] border border-[#E4E2DC] px-3.5 py-3">
              <p className="text-[11px] text-[#57534E]">リフレッシュ回数</p>
              <p className="text-2xl font-mono font-bold tabular-nums text-[#18181B] mt-0.5">
                {refreshCount} 回
              </p>
            </div>
          </div>
        </div>

        {/* 2. 集中度推移グラフ（縦軸 0%〜100%） */}
        <div className="bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] p-5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#18181B]">
              集中度推移（0% 〜 100%）
            </h3>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#57534E]">
              {reviewSegments.length > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-[2px] bg-[#FEE2E2] border border-[#FECACA]"
                    aria-hidden="true"
                  />
                  復習推奨区間
                </span>
              )}
              <span>破線: 判定閾値 {thresholdPct.toFixed(2)}%</span>
              {chartGeometry && (
                <span className="hidden sm:inline text-[#0F766E]">
                  クリックで該当箇所へ移動
                </span>
              )}
            </div>
          </div>

          {chartGeometry ? (
            <figure className="relative w-full">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                role="img"
                aria-label={`講義全体を通じた集中度推移グラフ。平均集中度は${meanDisplay.toFixed(1)}パーセントです。グラフをクリックするとその箇所から見直せます。`}
                onMouseMove={handleChartMouseMove}
                onMouseLeave={() => setHoveredIdx(null)}
                onClick={handleChartClick}
                className="w-full h-auto block cursor-pointer select-none"
              >
                <defs>
                  <clipPath id={aboveClipId}>
                    <rect
                      x={padL}
                      y={padT}
                      width={plotW}
                      height={Math.max(0, chartGeometry.threshY - padT)}
                    />
                  </clipPath>
                </defs>

                {/* 低集中（復習推奨）区間の背景ハイライト */}
                {chartGeometry.reviewBands.map((band, idx) => (
                  <rect
                    key={`${band.startSec}-${idx}`}
                    x={band.x}
                    y={padT}
                    width={band.width}
                    height={plotH}
                    fill="#FEE2E2"
                    fillOpacity={0.55}
                  />
                ))}

                {[0, 25, 50, 75, 100].map((pct) => {
                  const y = padT + (1 - pct / 100) * plotH;
                  return (
                    <g key={pct}>
                      {pct !== 50 && (
                        <line
                          x1={padL}
                          x2={padL + plotW}
                          y1={y}
                          y2={y}
                          stroke="#E4E2DC"
                          strokeWidth={1}
                        />
                      )}
                      <text
                        x={padL - 8}
                        y={y + 3.5}
                        textAnchor="end"
                        fill="#57534E"
                        fontSize={10}
                        fontFamily="ui-monospace, SFMono-Regular, monospace"
                      >
                        {pct}%
                      </text>
                    </g>
                  );
                })}

                {chartGeometry.areaPath && (
                  <path
                    d={chartGeometry.areaPath}
                    fill="#0F766E"
                    fillOpacity={0.12}
                    clipPath={`url(#${aboveClipId})`}
                  />
                )}

                <line
                  x1={padL}
                  x2={padL + plotW}
                  y1={chartGeometry.threshY}
                  y2={chartGeometry.threshY}
                  stroke="#0F766E"
                  strokeWidth={1.25}
                  strokeDasharray="4 4"
                />

                {chartGeometry.linePath && (
                  <path
                    d={chartGeometry.linePath}
                    fill="none"
                    stroke="#18181B"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}

                {chartGeometry.isolatedPoints.map((pt) => (
                  <circle
                    key={pt.time}
                    cx={pt.x}
                    cy={pt.y}
                    r={2.5}
                    fill="#18181B"
                  />
                ))}

                {hoveredPoint && (
                  <g>
                    <line
                      x1={hoveredPoint.x}
                      x2={hoveredPoint.x}
                      y1={padT}
                      y2={padT + plotH}
                      stroke="#78716C"
                      strokeWidth={1}
                      strokeDasharray="2 2"
                    />
                    <circle
                      cx={hoveredPoint.x}
                      cy={hoveredPoint.y}
                      r={4}
                      fill={
                        hoveredPoint.pct >= thresholdPct ? "#0F766E" : "#B91C1C"
                      }
                      stroke="#FFFFFF"
                      strokeWidth={1.75}
                    />
                  </g>
                )}

                {chartGeometry.xTicks.map((tick, idx) => (
                  <text
                    key={idx}
                    x={tick.x}
                    y={H - 8}
                    textAnchor={
                      idx === 0
                        ? "start"
                        : idx === chartGeometry.xTicks.length - 1
                          ? "end"
                          : "middle"
                    }
                    fill="#57534E"
                    fontSize={10}
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                  >
                    {tick.label}
                  </text>
                ))}
              </svg>

              {hoveredPoint && (
                <div
                  className="pointer-events-none absolute top-1.5 z-20 -translate-x-1/2 rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] px-2.5 py-1 text-[11px] text-[#18181B] shadow-sm whitespace-nowrap"
                  style={{
                    left: `${clampTooltipLeftPct(hoveredPoint.x, W)}%`,
                  }}
                >
                  <div className="flex items-center gap-2 font-mono tabular-nums">
                    <span className="text-[#57534E]">
                      {formatElapsedMmSs(hoveredPoint.time)}
                    </span>
                    <span
                      className={`font-semibold ${
                        hoveredPoint.pct >= thresholdPct
                          ? "text-[#0F766E]"
                          : "text-[#B91C1C]"
                      }`}
                    >
                      {hoveredPoint.pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="text-[10px] text-[#57534E] truncate max-w-[220px]">
                    {hoveredSectionTitle}（クリックで見直す）
                  </div>
                </div>
              )}
            </figure>
          ) : (
            <div className="rounded-[4px] border border-dashed border-[#C7C3B9] bg-[#F7F6F2] py-8 text-center text-xs text-[#57534E]">
              15秒以上のアクティブ視聴で推移グラフが表示されます。
            </div>
          )}
        </div>

        {/* 3. 復習タイムスタンプ一覧 */}
        <div className="bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] p-5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#18181B]">
              復習タイムスタンプ
            </h3>
            <span className="text-[11px] text-[#57534E]">
              {thresholdPct.toFixed(2)}% 未満の連続区間
            </span>
          </div>

          {reviewSegments.length > 0 ? (
            <ul className="divide-y divide-[#E4E2DC]">
              {reviewSegments.map((seg, idx) => (
                <li
                  key={`${seg.startSec}-${idx}`}
                  className="py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold tabular-nums text-[#115E59] bg-[#F0FDFA] border border-[#99F6E4] px-2 py-0.5 rounded-[3px]">
                        {formatElapsedMmSs(seg.startSec)} 〜{" "}
                        {formatElapsedMmSs(seg.endSec)}
                      </span>
                      <span className="text-xs font-medium text-[#18181B]">
                        {seg.sectionTitle}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#57534E]">
                      区間平均{" "}
                      <span className="font-mono font-semibold tabular-nums text-[#B91C1C]">
                        {seg.meanPct.toFixed(1)}%
                      </span>
                      （約 {seg.durationSec} 秒）
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onJumpToTimestamp(seg.startSec)}
                    className="min-h-[44px] lg:min-h-[30px] px-1 text-xs font-medium text-[#0F766E] hover:text-[#115E59] underline underline-offset-4 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E]"
                  >
                    この箇所から見直す
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-[#57534E] py-2">
              {logs.length > 0
                ? "集中度が大きく低下した連続区間は検出されませんでした。"
                : "計測データがないため復習タイムスタンプはありません。"}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
