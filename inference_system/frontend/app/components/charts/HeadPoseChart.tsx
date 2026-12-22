// ============================================================
// components/charts/HeadPoseChart.tsx
// 右カラム3段目: 頭部回転角の時系列グラフ（Head Pitch / Yaw / Roll・deg単一Y軸・0°基準線・直近120秒）
// ============================================================

"use client";

import React, { useMemo, useRef, useState } from "react";
import type { ChartPoint } from "../../types";
import {
  MIN_REALTIME_SPAN_SEC,
  buildSegmentedLinePath,
  clampTooltipLeftPct,
  computeRealtimeTimeDomain,
  findNearestIndexForTime,
  formatElapsedMmSs,
  resolveNearestIndexByTime,
  splitByTimeGap,
  useContainerSize,
} from "./chartUtils";

interface HeadPoseChartProps {
  data: ChartPoint[];
  syncedHoverTime?: number | null;
  onHoverTimeChange?: (time: number | null) => void;
}

interface HeadSeriesConfig {
  key: keyof Pick<
    ChartPoint,
    "head_pitch_diff" | "head_yaw_diff" | "head_roll_diff"
  >;
  label: string;
  color: string;
}

const HEAD_SERIES: HeadSeriesConfig[] = [
  { key: "head_pitch_diff", label: "Head Pitch", color: "#2563EB" },
  { key: "head_yaw_diff", label: "Head Yaw", color: "#D97706" },
  { key: "head_roll_diff", label: "Head Roll", color: "#0F766E" },
];

const PAD = { top: 10, right: 14, bottom: 18, left: 34 };

export default function HeadPoseChart({
  data,
  syncedHoverTime = null,
  onHoverTimeChange,
}: HeadPoseChartProps) {
  const [hiddenKeys, setHiddenKeys] = useState<Record<string, boolean>>({});
  const [localHoverIdx, setLocalHoverIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useContainerSize(containerRef, {
    width: 540,
    height: 96,
  });

  const innerW = Math.max(10, width - PAD.left - PAD.right);
  const innerH = Math.max(10, height - PAD.top - PAD.bottom);

  const toggleSeries = (key: string) => {
    setHiddenKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const { yMin, yMax, xMin, xMax } = useMemo(() => {
    const vals: number[] = [];
    for (const pt of data) {
      for (const s of HEAD_SERIES) {
        if (hiddenKeys[s.key]) continue;
        const v = pt[s.key];
        if (typeof v === "number" && Number.isFinite(v)) {
          vals.push(v);
        }
      }
    }

    let minV = vals.length > 0 ? Math.min(...vals, 0) : -15;
    let maxV = vals.length > 0 ? Math.max(...vals, 0) : 15;
    if (maxV - minV < 10) {
      const mid = (minV + maxV) / 2;
      minV = mid - 6;
      maxV = mid + 6;
    } else {
      const pad = (maxV - minV) * 0.12;
      minV -= pad;
      maxV += pad;
    }

    const { xMin: t0, xMax: t1 } = computeRealtimeTimeDomain(
      data,
      MIN_REALTIME_SPAN_SEC
    );

    return {
      yMin: minV,
      yMax: maxV,
      xMin: t0,
      xMax: t1,
    };
  }, [data, hiddenKeys]);

  const toX = (t: number) =>
    PAD.left + ((t - xMin) / Math.max(1e-6, xMax - xMin)) * innerW;
  const toY = (v: number) =>
    PAD.top + (1 - (v - yMin) / Math.max(1e-6, yMax - yMin)) * innerH;

  const syncedIdx = useMemo(
    () =>
      localHoverIdx !== null
        ? localHoverIdx
        : findNearestIndexForTime(data, syncedHoverTime, 2.5),
    [data, localHoverIdx, syncedHoverTime]
  );

  const activeHoverIdx =
    syncedIdx !== null && data.length > 0
      ? Math.min(syncedIdx, data.length - 1)
      : null;
  const hoveredPoint = activeHoverIdx !== null ? data[activeHoverIdx] : null;
  const baselineY = PAD.top + innerH;

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const idx = resolveNearestIndexByTime(
      e,
      width,
      PAD.left,
      innerW,
      xMin,
      xMax,
      data
    );
    setLocalHoverIdx(idx);
    onHoverTimeChange?.(idx !== null && data[idx] ? data[idx].time : null);
  };

  const handleMouseLeave = () => {
    setLocalHoverIdx(null);
    onHoverTimeChange?.(null);
  };

  return (
    <div className="h-full min-h-0 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] px-3.5 py-2 flex flex-col gap-1 overflow-hidden text-[#18181B]">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[13px] font-semibold text-[#18181B]">
            頭部回転角
          </h3>
          <span className="text-[10px] text-[#57534E]">deg / 直近120秒</span>
        </div>

        {/* Flat legend: small colored dot + text only */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 justify-end">
          {HEAD_SERIES.map((s) => {
            const hidden = Boolean(hiddenKeys[s.key]);
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => toggleSeries(s.key)}
                className={`p-0 text-[10px] font-medium transition cursor-pointer inline-flex items-center gap-1.5 bg-transparent border-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] ${
                  hidden
                    ? "text-[#A8A29E] line-through opacity-50"
                    : "text-[#44403C] hover:text-[#18181B]"
                }`}
              >
                <span
                  className="inline-block w-[7px] h-[7px] rounded-full shrink-0"
                  style={{ backgroundColor: hidden ? "#D6D3CD" : s.color }}
                  aria-hidden="true"
                />
                {s.label}
              </button>
            );
          })}
        </div>
      </div>

      <div ref={containerRef} className="relative flex-1 min-h-[60px] w-full">
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${width} ${height}`}
          className="block select-none"
          onMouseMove={handleMouseMove}
          onMouseLeave={handleMouseLeave}
        >
          {[0, 0.5, 1].map((frac) => {
            const y = PAD.top + frac * innerH;
            const val = yMax - frac * (yMax - yMin);
            return (
              <g key={frac}>
                <line
                  x1={PAD.left}
                  y1={y}
                  x2={width - PAD.right}
                  y2={y}
                  stroke="#EFEDE7"
                />
                <text
                  x={PAD.left - 5}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-[#57534E] text-[9px] font-mono tabular-nums"
                >
                  {val.toFixed(0)}°
                </text>
              </g>
            );
          })}

          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const x = PAD.left + frac * innerW;
            const tVal = xMin + frac * (xMax - xMin);
            return (
              <g key={frac}>
                <line
                  x1={x}
                  y1={PAD.top}
                  x2={x}
                  y2={baselineY}
                  stroke="#EFEDE7"
                />
                <text
                  x={x}
                  y={height - 3}
                  textAnchor={
                    frac === 0 ? "start" : frac === 1 ? "end" : "middle"
                  }
                  className="fill-[#57534E] text-[9px] font-mono tabular-nums"
                >
                  {formatElapsedMmSs(tVal)}
                </text>
              </g>
            );
          })}

          {/* 0 deg baseline */}
          {yMin <= 0 && yMax >= 0 && (
            <line
              x1={PAD.left}
              y1={toY(0)}
              x2={width - PAD.right}
              y2={toY(0)}
              stroke="#A8A29E"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
          )}

          {HEAD_SERIES.map((s) => {
            if (hiddenKeys[s.key] || data.length === 0) return null;
            const valid = data
              .map((pt) => {
                const v = pt[s.key];
                if (typeof v !== "number" || !Number.isFinite(v)) return null;
                return { time: pt.time, value: v };
              })
              .filter((p): p is { time: number; value: number } => p !== null);

            if (valid.length === 0) return null;
            const segs = splitByTimeGap(valid);
            const pathD = buildSegmentedLinePath(segs, toX, (pt) =>
              toY(pt.value)
            );
            const isolated = segs
              .filter((seg) => seg.length === 1)
              .map((seg) => seg[0]);
            const latestPt = valid[valid.length - 1];

            return (
              <g key={s.key}>
                {pathD && (
                  <path
                    fill="none"
                    stroke={s.color}
                    strokeWidth={1.75}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    d={pathD}
                  />
                )}
                {isolated.map((pt) => (
                  <circle
                    key={pt.time}
                    cx={toX(pt.time)}
                    cy={toY(pt.value)}
                    r={2.2}
                    fill={s.color}
                  />
                ))}
                <circle
                  cx={toX(latestPt.time)}
                  cy={toY(latestPt.value)}
                  r={2.8}
                  fill={s.color}
                />
              </g>
            );
          })}

          {hoveredPoint && (
            <g>
              <line
                x1={toX(hoveredPoint.time)}
                y1={PAD.top}
                x2={toX(hoveredPoint.time)}
                y2={baselineY}
                stroke="#78716C"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              {HEAD_SERIES.filter((s) => !hiddenKeys[s.key]).map((s) => {
                const v = hoveredPoint[s.key];
                if (typeof v !== "number" || !Number.isFinite(v)) return null;
                return (
                  <circle
                    key={s.key}
                    cx={toX(hoveredPoint.time)}
                    cy={toY(v)}
                    r={3.2}
                    fill={s.color}
                    stroke="#FFFFFF"
                    strokeWidth={1.3}
                  />
                );
              })}
            </g>
          )}
        </svg>

        {localHoverIdx !== null && hoveredPoint && (
          <div
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] px-2 py-1 text-[9px] font-mono tabular-nums text-[#18181B] whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), width)}%`,
            }}
          >
            <div className="text-[#57534E] font-semibold mb-0.5">
              {formatElapsedMmSs(hoveredPoint.time)}
            </div>
            <div className="flex items-center gap-2.5 text-[#18181B]">
              {HEAD_SERIES.filter((s) => !hiddenKeys[s.key]).map((s) => {
                const v = hoveredPoint[s.key];
                return (
                  <span key={s.key} className="inline-flex items-center gap-1">
                    <span
                      className="inline-block w-[6px] h-[6px] rounded-full"
                      style={{ backgroundColor: s.color }}
                    />
                    {s.label}: {typeof v === "number" ? `${v.toFixed(1)}°` : "-"}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {data.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-[11px] text-[#57534E]">
              15秒ウォームアップ後に描画を開始します
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
