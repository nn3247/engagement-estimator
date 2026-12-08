// ============================================================
// components/charts/HeartRateChart.tsx
// 右カラム3段目: 心拍数 (BPM) 時系列チャート（45-150 BPM・直近120秒）
// ============================================================

"use client";

import React, { useId, useRef, useState } from "react";
import type { ChartPoint } from "../../types";
import {
  clampTooltipLeftPct,
  formatElapsedMmSs,
  resolveHoverIndex,
  useContainerSize,
} from "./chartUtils";

interface HeartRateChartProps {
  data: ChartPoint[];
  latestBpm: number | null;
}

const PAD = { top: 10, right: 14, bottom: 18, left: 34 };
const Y_MIN = 45;
const Y_MAX = 150;
const Y_TICKS = [45, 80, 115, 150];

export default function HeartRateChart({
  data,
  latestBpm,
}: HeartRateChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useContainerSize(containerRef, {
    width: 540,
    height: 120,
  });
  const uid = useId().replace(/:/g, "");

  const innerW = Math.max(10, width - PAD.left - PAD.right);
  const innerH = Math.max(10, height - PAD.top - PAD.bottom);

  const xMin = data.length > 0 ? data[0].time : 0;
  const xMax =
    data.length > 1 ? data[data.length - 1].time : Math.max(xMin + 120, 120);

  const toX = (t: number) =>
    PAD.left + ((t - xMin) / Math.max(1e-6, xMax - xMin)) * innerW;
  const toY = (bpm: number) => {
    const clamped = Math.max(Y_MIN, Math.min(Y_MAX, bpm));
    return PAD.top + (1 - (clamped - Y_MIN) / (Y_MAX - Y_MIN)) * innerH;
  };

  type BpmSegment = Array<ChartPoint & { bpm: number }>;
  const segments: BpmSegment[] = [];
  let currentSeg: BpmSegment = [];
  for (const pt of data) {
    if (typeof pt.bpm === "number" && Number.isFinite(pt.bpm)) {
      currentSeg.push(pt as ChartPoint & { bpm: number });
    } else if (currentSeg.length > 0) {
      segments.push(currentSeg);
      currentSeg = [];
    }
  }
  if (currentSeg.length > 0) {
    segments.push(currentSeg);
  }

  const baselineY = PAD.top + innerH;
  const hasAnyValid = segments.length > 0;
  const lastValidPoint = hasAnyValid
    ? segments[segments.length - 1][segments[segments.length - 1].length - 1]
    : null;
  const latestIsValid =
    data.length > 0 &&
    typeof data[data.length - 1].bpm === "number" &&
    Number.isFinite(data[data.length - 1].bpm);

  const activeHoverIdx =
    hoverIdx !== null && data.length > 0
      ? Math.min(hoverIdx, data.length - 1)
      : null;
  const hoveredPoint = activeHoverIdx !== null ? data[activeHoverIdx] : null;
  const shownBpm = hoveredPoint ? hoveredPoint.bpm : latestBpm;

  const fillId = `bpm-fill-${uid}`;

  return (
    <div className="h-full min-h-0 bg-[#1e293b] border border-[#334155] rounded-[12px] px-3.5 py-2.5 flex flex-col gap-1 overflow-hidden">
      <div className="shrink-0 flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[13px] font-bold text-[#f1f5f9]">心拍数</h3>
          <span className="text-[10px] text-[#94a3b8]">
            rPPG 推定値 / 直近120秒
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <svg
            className="w-4 h-4 text-[#fda4af]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12z"
            />
          </svg>
          <span className="text-[20px] leading-none font-semibold font-mono tabular-nums text-[#fda4af]">
            {shownBpm !== null ? shownBpm.toFixed(1) : "--.-"}
          </span>
          <span className="text-[10px] font-medium text-[#fda4af] self-end">
            BPM
          </span>
        </div>
      </div>

      <div ref={containerRef} className="relative flex-1 min-h-[82px] w-full">
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${width} ${height}`}
          className="block select-none"
          onMouseMove={(e) =>
            setHoverIdx(
              resolveHoverIndex(e, width, PAD.left, innerW, data.length)
            )
          }
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#fb7185" stopOpacity="0.24" />
              <stop offset="100%" stopColor="#fb7185" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {Y_TICKS.map((tick) => {
            const y = toY(tick);
            return (
              <g key={tick}>
                <line
                  x1={PAD.left}
                  y1={y}
                  x2={width - PAD.right}
                  y2={y}
                  stroke="#334155"
                  strokeOpacity={0.65}
                />
                <text
                  x={PAD.left - 5}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-[#94a3b8] text-[9px] font-mono"
                >
                  {tick}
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
                  stroke="#334155"
                  strokeOpacity={0.3}
                />
                <text
                  x={x}
                  y={height - 3}
                  textAnchor={
                    frac === 0 ? "start" : frac === 1 ? "end" : "middle"
                  }
                  className="fill-[#94a3b8] text-[9px] font-mono"
                >
                  {formatElapsedMmSs(tVal)}
                </text>
              </g>
            );
          })}

          {segments.map((seg, idx) => {
            const coords = seg.map((d) => ({
              x: toX(d.time),
              y: toY(d.bpm),
            }));
            const pts = coords
              .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
              .join(" ");
            const segArea =
              coords.length > 1
                ? `${coords[0].x.toFixed(1)},${baselineY} ${pts} ${coords[coords.length - 1].x.toFixed(1)},${baselineY}`
                : "";
            return (
              <g key={idx}>
                {segArea && <polygon fill={`url(#${fillId})`} points={segArea} />}
                {coords.length > 1 ? (
                  <polyline
                    fill="none"
                    stroke="#fb7185"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    points={pts}
                  />
                ) : (
                  <circle cx={coords[0].x} cy={coords[0].y} r={2.5} fill="#fb7185" />
                )}
              </g>
            );
          })}

          {latestIsValid && lastValidPoint && (
            <circle
              cx={toX(lastValidPoint.time)}
              cy={toY(lastValidPoint.bpm)}
              r={3.2}
              fill="#fb7185"
            />
          )}

          {hoveredPoint && (
            <g>
              <line
                x1={toX(hoveredPoint.time)}
                y1={PAD.top}
                x2={toX(hoveredPoint.time)}
                y2={baselineY}
                stroke="#cbd5e1"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              {typeof hoveredPoint.bpm === "number" && (
                <circle
                  cx={toX(hoveredPoint.time)}
                  cy={toY(hoveredPoint.bpm)}
                  r={3.8}
                  fill="#fda4af"
                  stroke="#0f172a"
                  strokeWidth={1.5}
                />
              )}
            </g>
          )}
        </svg>

        {hoveredPoint && (
          <div
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[6px] border border-[#475569] bg-[#0f172a]/95 px-2 py-0.5 text-[10px] font-mono tabular-nums text-[#f1f5f9] shadow-xl whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), width)}%`,
            }}
          >
            <span className="text-[#94a3b8] mr-2">
              {formatElapsedMmSs(hoveredPoint.time)}
            </span>
            <span className="text-[#fda4af] font-semibold">
              {typeof hoveredPoint.bpm === "number"
                ? `${hoveredPoint.bpm.toFixed(1)} BPM`
                : "BPM 算出待機中"}
            </span>
          </div>
        )}

        {!hasAnyValid && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-[11px] text-[#94a3b8]">
              {data.length > 0 ? "rPPG 信号不良 / 計測待機中..." : "rPPG 信号蓄積中..."}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
