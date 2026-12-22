// ============================================================
// components/assist/AssistConcentrationPanel.tsx
// アシスト画面 動画下部: 折りたたみ可能なリアルタイム集中度推移グラフ & スコア [%]
// ============================================================

"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChartPoint, WsPredictionMessage } from "../../types";
import {
  DEFAULT_CONCENTRATION_THRESHOLD,
  MIN_REALTIME_SPAN_SEC,
  buildSegmentedAreaPath,
  buildSegmentedLinePath,
  computeRealtimeTimeDomain,
  formatElapsedMmSs,
  resolveNearestIndexByTime,
  splitByTimeGap,
} from "../charts/chartUtils";

interface AssistConcentrationPanelProps {
  data: ChartPoint[];
  latestPrediction: WsPredictionMessage | null;
  isWaitingForScore: boolean;
  faceRateWarning?: string | null;
  isOpen: boolean;
  onToggle: () => void;
}

const TREND_HALF_WINDOW_SEC = 5.0;
const TREND_DEADBAND_PCT = 3.0;

type ConcentrationTrend = "up" | "down" | "flat";

/**
 * 直近5秒平均 vs その前の5秒平均（計10秒窓）からトレンドを判定する。
 * 10秒分の履歴が揃うまでは null（非表示）を返す。
 */
function computeConcentrationTrend(
  data: readonly ChartPoint[]
): ConcentrationTrend | null {
  if (data.length < 2) return null;
  const latestTime = data[data.length - 1].time;
  const oldestTime = data[0].time;
  // 1秒ストライドで10点目 (例: t=15..24 -> span 9.0s) で前後5秒窓が揃う
  if (latestTime - oldestTime < TREND_HALF_WINDOW_SEC * 2 - 1.0 - 1e-6) {
    return null;
  }

  const midCutoff = latestTime - TREND_HALF_WINDOW_SEC;
  const startCutoff = latestTime - TREND_HALF_WINDOW_SEC * 2;

  let recentSum = 0;
  let recentCount = 0;
  let prevSum = 0;
  let prevCount = 0;

  for (let i = data.length - 1; i >= 0; i--) {
    const pt = data[i];
    if (pt.time <= startCutoff - 1e-6) break;
    if (pt.time > midCutoff + 1e-6) {
      recentSum += pt.concentration_score * 100;
      recentCount += 1;
    } else {
      prevSum += pt.concentration_score * 100;
      prevCount += 1;
    }
  }

  if (recentCount === 0 || prevCount === 0) return null;

  const deltaPct = recentSum / recentCount - prevSum / prevCount;
  if (deltaPct >= TREND_DEADBAND_PCT) return "up";
  if (deltaPct <= -TREND_DEADBAND_PCT) return "down";
  return "flat";
}

export default function AssistConcentrationPanel({
  data,
  latestPrediction,
  isWaitingForScore,
  faceRateWarning = null,
  isOpen,
  onToggle,
}: AssistConcentrationPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 640, height: 150 });
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const uid = useId().replace(/:/g, "");
  const aboveClipId = `assist-conc-above-${uid}`;

  useEffect(() => {
    if (!isOpen) return;
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      // M-7: 1x1px 退避領域を無視し、同値時は再描画をスキップ
      if (rect.width >= 100 && rect.height >= 50) {
        const nextW = Math.round(rect.width);
        const nextH = Math.round(rect.height);
        setSize((prev) =>
          prev.width === nextW && prev.height === nextH
            ? prev
            : { width: nextW, height: nextH }
        );
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isOpen]);

  const latestPct = latestPrediction
    ? latestPrediction.concentration_score * 100
    : null;
  const thresholdPct =
    (latestPrediction?.threshold ??
      data[data.length - 1]?.threshold ??
      DEFAULT_CONCENTRATION_THRESHOLD) * 100;
  const trend = useMemo(() => computeConcentrationTrend(data), [data]);

  const padL = 40;
  const padR = 14;
  const padT = 10;
  const padB = 22;
  const plotW = Math.max(40, size.width - padL - padR);
  const plotH = Math.max(40, size.height - padT - padB);

  const geometry = useMemo(() => {
    if (data.length === 0) return null;
    const { xMin, xMax } = computeRealtimeTimeDomain(
      data,
      MIN_REALTIME_SPAN_SEC
    );
    const spanT = Math.max(1e-6, xMax - xMin);

    const mapX = (t: number) => padL + ((t - xMin) / spanT) * plotW;
    const mapY = (pct: number) =>
      padT + (1 - Math.min(100, Math.max(0, pct)) / 100) * plotH;

    const points = data.map((d) => ({
      x: mapX(d.time),
      y: mapY(d.concentration_score * 100),
      time: d.time,
      pct: d.concentration_score * 100,
      isConcentrated: d.is_concentrated,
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

    const threshY = mapY(thresholdPct);
    const xTicks = [0, 0.5, 1].map((r) => {
      const t = xMin + spanT * r;
      return { x: mapX(t), label: formatElapsedMmSs(t) };
    });

    return {
      xMin,
      xMax,
      points,
      linePath,
      areaPath,
      isolatedPoints,
      threshY,
      xTicks,
    };
  }, [data, padL, padT, plotH, plotW, thresholdPct]);

  const hoveredPoint =
    hoveredIdx !== null && geometry && geometry.points[hoveredIdx]
      ? geometry.points[hoveredIdx]
      : null;

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!geometry || geometry.points.length === 0) return;
    const idx = resolveNearestIndexByTime(
      e,
      size.width,
      padL,
      plotW,
      geometry.xMin,
      geometry.xMax,
      geometry.points
    );
    setHoveredIdx(idx);
  };

  return (
    <section
      aria-label="集中度推移グラフ"
      className="shrink-0 rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] overflow-hidden"
    >
      {/* Header bar (always visible even when collapsed) */}
      <div className="px-3.5 py-2 flex items-center justify-between gap-3 bg-[#FFFFFF]">
        <div className="flex flex-wrap items-baseline gap-3">
          <h3 className="font-display text-xs sm:text-[13px] font-bold text-[#18181B]">
            集中度推移
          </h3>
          <div className="inline-flex items-baseline gap-1.5">
            <span className="text-base sm:text-lg font-mono font-bold tabular-nums leading-none text-[#18181B]">
              {latestPct !== null ? `${latestPct.toFixed(1)}%` : "--.-%"}
            </span>
            {latestPct !== null && trend !== null && (
              <span
                role="img"
                aria-label={
                  trend === "up"
                    ? "集中度が上昇傾向"
                    : trend === "down"
                      ? "集中度が下降傾向"
                      : "集中度は横ばい"
                }
                title={
                  trend === "up"
                    ? "直近5秒平均が前5秒平均より +3.0%pt 以上上昇"
                    : trend === "down"
                      ? "直近5秒平均が前5秒平均より -3.0%pt 以上下降"
                      : "直近5秒平均と前5秒平均の差が ±3.0%pt 未満（横ばい）"
                }
                className={`text-xs leading-none select-none ${
                  trend === "up"
                    ? "text-[#15803D]"
                    : trend === "down"
                      ? "text-[#B91C1C]"
                      : "text-[#18181B]"
                }`}
              >
                {trend === "up" ? "▲" : trend === "down" ? "▼" : "▶"}
              </span>
            )}
          </div>
          {isOpen && (
            <span className="hidden sm:inline text-[10px] text-[#57534E]">
              直近120秒 / 閾値 {thresholdPct.toFixed(1)}%
            </span>
          )}
          <span className="text-[11px] text-[#57534E]">
            ※スコアは推定値です
          </span>
          {!isOpen && faceRateWarning && (
            <span
              role="status"
              aria-live="polite"
              className="text-[11px] font-semibold text-[#92400E]"
            >
              {faceRateWarning}
            </span>
          )}
        </div>

        {/* Bottom-panel collapse/expand toggle button */}
        <button
          type="button"
          onClick={onToggle}
          aria-label={isOpen ? "集中度グラフを閉じる" : "集中度グラフを開く"}
          aria-expanded={isOpen}
          title={isOpen ? "集中度グラフを閉じる" : "集中度グラフを開く"}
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
            {isOpen ? (
              <path
                d="M2.5 11.8H17.5V14.3C17.5 15.515 16.515 16.5 15.3 16.5H4.7C3.485 16.5 2.5 15.515 2.5 14.3V11.8Z"
                fill="currentColor"
              />
            ) : (
              <line
                x1="2.5"
                y1="11.8"
                x2="17.5"
                y2="11.8"
                stroke="currentColor"
                strokeWidth="1.6"
              />
            )}
          </svg>
        </button>
      </div>

      {/* Collapsible Chart Area */}
      {isOpen && (
        <div
          ref={containerRef}
          className="relative h-[145px] lg:h-[160px] w-full border-t border-[#E4E2DC] bg-[#FFFFFF]"
        >
          {geometry ? (
            <>
              <svg
                width={size.width}
                height={size.height}
                role="img"
                aria-label="リアルタイム集中度推移グラフ（0%から100%）"
                onMouseMove={handleMouseMove}
                onMouseLeave={() => setHoveredIdx(null)}
                className="block w-full h-full"
              >
                <defs>
                  <clipPath id={aboveClipId}>
                    <rect
                      x={padL}
                      y={padT}
                      width={plotW}
                      height={Math.max(0, geometry.threshY - padT)}
                    />
                  </clipPath>
                </defs>

                {[0, 50, 100].map((pct) => {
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
                        x={padL - 6}
                        y={y + 3}
                        textAnchor="end"
                        fill="#57534E"
                        fontSize={9}
                        fontFamily="ui-monospace, SFMono-Regular, monospace"
                      >
                        {pct}%
                      </text>
                    </g>
                  );
                })}

                {geometry.areaPath && (
                  <path
                    d={geometry.areaPath}
                    fill="#0F766E"
                    fillOpacity={0.14}
                    clipPath={`url(#${aboveClipId})`}
                  />
                )}

                <line
                  x1={padL}
                  x2={padL + plotW}
                  y1={geometry.threshY}
                  y2={geometry.threshY}
                  stroke="#0F766E"
                  strokeWidth={1.1}
                  strokeDasharray="3 3"
                />

                {geometry.linePath && (
                  <path
                    d={geometry.linePath}
                    fill="none"
                    stroke="#18181B"
                    strokeWidth={1.8}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}

                {geometry.isolatedPoints.map((pt) => (
                  <circle
                    key={pt.time}
                    cx={pt.x}
                    cy={pt.y}
                    r={2.2}
                    fill="#18181B"
                  />
                ))}

                {geometry.points.length > 0 && (() => {
                  const latestPt = geometry.points[geometry.points.length - 1];
                  return (
                    <circle
                      cx={latestPt.x}
                      cy={latestPt.y}
                      r={3}
                      fill={latestPt.isConcentrated ? "#0F766E" : "#18181B"}
                    />
                  );
                })()}

                {hoveredPoint && (
                  <>
                    <line
                      x1={hoveredPoint.x}
                      x2={hoveredPoint.x}
                      y1={padT}
                      y2={padT + plotH}
                      stroke="#C7C3B9"
                      strokeWidth={1}
                    />
                    <circle
                      cx={hoveredPoint.x}
                      cy={hoveredPoint.y}
                      r={3.5}
                      fill={hoveredPoint.isConcentrated ? "#0F766E" : "#18181B"}
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />
                  </>
                )}

                {geometry.xTicks.map((tick, idx) => (
                  <text
                    key={idx}
                    x={tick.x}
                    y={size.height - 6}
                    textAnchor={
                      idx === 0
                        ? "start"
                        : idx === geometry.xTicks.length - 1
                          ? "end"
                          : "middle"
                    }
                    fill="#57534E"
                    fontSize={9}
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                  >
                    {tick.label}
                  </text>
                ))}
              </svg>

              {hoveredPoint && (
                <div
                  className="pointer-events-none absolute top-1.5 z-20 -translate-x-1/2 rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] px-2 py-0.5 text-[10px] font-mono tabular-nums text-[#18181B] whitespace-nowrap"
                  style={{
                    left: `${Math.min(Math.max(hoveredPoint.x, 56), size.width - 56)}px`,
                  }}
                >
                  <span className="text-[#57534E] mr-2">
                    {formatElapsedMmSs(hoveredPoint.time)}
                  </span>
                  <span className="font-semibold">
                    {hoveredPoint.pct.toFixed(1)}%
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="h-full flex items-center justify-center text-xs text-[#57534E] px-4 text-center">
              {isWaitingForScore
                ? "スコア表示までしばらくかかります"
                : "計測を開始すると集中度推移（%）が表示されます"}
            </div>
          )}

          {/* グラフ上に重ねる顔検出率低下警告レイヤー（図形なし・薄い黄色レイヤー） */}
          {faceRateWarning && (
            <div
              role="status"
              aria-live="polite"
              className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-[#FEF9C3]/80 px-4 text-center"
            >
              <span className="text-xs font-semibold text-[#92400E]">
                {faceRateWarning}
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
