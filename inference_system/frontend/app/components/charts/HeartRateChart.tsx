// ============================================================
// components/charts/HeartRateChart.tsx
// 右カラム3段目: 心拍数 (BPM) 時系列チャート（45-150 BPM・直近120秒）
// ============================================================

"use client";

import React, { useState } from "react";
import type { ChartPoint } from "../../types";
import {
  clampTooltipLeftPct,
  formatElapsedMmSs,
  resolveHoverIndex,
} from "./chartUtils";

interface HeartRateChartProps {
  data: ChartPoint[];
  latestBpm: number | null;
}

const WIDTH = 540;
const HEIGHT = 148;
const PAD = { top: 12, right: 16, bottom: 22, left: 38 };
const INNER_W = WIDTH - PAD.left - PAD.right;
const INNER_H = HEIGHT - PAD.top - PAD.bottom;
const Y_MIN = 45;
const Y_MAX = 150;
const Y_TICKS = [45, 80, 115, 150];

export default function HeartRateChart({
  data,
  latestBpm,
}: HeartRateChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const xMin = data.length > 0 ? data[0].time : 0;
  const xMax =
    data.length > 1 ? data[data.length - 1].time : Math.max(xMin + 120, 120);

  const toX = (t: number) =>
    PAD.left + ((t - xMin) / Math.max(1e-6, xMax - xMin)) * INNER_W;
  const toY = (bpm: number) => {
    const clamped = Math.max(Y_MIN, Math.min(Y_MAX, bpm));
    return PAD.top + (1 - (clamped - Y_MIN) / (Y_MAX - Y_MIN)) * INNER_H;
  };

  const validPoints = data.filter(
    (d): d is ChartPoint & { bpm: number } =>
      typeof d.bpm === "number" && Number.isFinite(d.bpm)
  );
  const polyCoords = validPoints.map((d) => ({
    x: toX(d.time),
    y: toY(d.bpm),
  }));
  const polyPoints = polyCoords
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");

  const baselineY = PAD.top + INNER_H;
  const areaPoints =
    polyCoords.length > 1
      ? `${polyCoords[0].x.toFixed(1)},${baselineY} ${polyPoints} ${polyCoords[polyCoords.length - 1].x.toFixed(1)},${baselineY}`
      : "";

  const activeHoverIdx =
    hoverIdx !== null && data.length > 0
      ? Math.min(hoverIdx, data.length - 1)
      : null;
  const hoveredPoint = activeHoverIdx !== null ? data[activeHoverIdx] : null;
  const shownBpm =
    hoveredPoint && typeof hoveredPoint.bpm === "number"
      ? hoveredPoint.bpm
      : latestBpm;

  return (
    <div className="bg-[#1e293b] border border-[#334155] rounded-[12px] p-4 flex flex-col gap-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-bold text-[#f1f5f9]">心拍数</h3>
          <p className="text-[11px] text-[#94a3b8] mt-0.5">
            rPPG 推定値 / 直近120秒
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <svg
            className="w-5 h-5 text-[#fda4af]"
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
          <span className="text-[26px] leading-none font-semibold font-mono tabular-nums text-[#fda4af]">
            {shownBpm !== null ? shownBpm.toFixed(1) : "--.-"}
          </span>
          <span className="text-[11px] font-medium text-[#fda4af] ml-0.5 self-end pb-0.5">
            BPM
          </span>
        </div>
      </div>

      <div className="relative w-full">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="w-full h-auto block select-none"
          onMouseMove={(e) =>
            setHoverIdx(
              resolveHoverIndex(e, WIDTH, PAD.left, INNER_W, data.length)
            )
          }
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id="bpmFill" x1="0" y1="0" x2="0" y2="1">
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
                  x2={WIDTH - PAD.right}
                  y2={y}
                  stroke="#334155"
                  strokeOpacity={0.65}
                />
                <text
                  x={PAD.left - 6}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-[#94a3b8] text-[10px] font-mono"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const x = PAD.left + frac * INNER_W;
            const tVal = xMin + frac * (xMax - xMin);
            return (
              <g key={frac}>
                <line
                  x1={x}
                  y1={PAD.top}
                  x2={x}
                  y2={baselineY}
                  stroke="#334155"
                  strokeOpacity={0.35}
                />
                <text
                  x={x}
                  y={HEIGHT - 4}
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

          {areaPoints && <polygon fill="url(#bpmFill)" points={areaPoints} />}

          {validPoints.length > 1 && (
            <polyline
              fill="none"
              stroke="#fb7185"
              strokeWidth={2}
              strokeLinejoin="round"
              points={polyPoints}
            />
          )}

          {validPoints.length > 0 && (
            <circle
              cx={toX(validPoints[validPoints.length - 1].time)}
              cy={toY(validPoints[validPoints.length - 1].bpm)}
              r={3.5}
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
                  r={4}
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
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[8px] border border-[#475569] bg-[#0f172a]/95 px-2.5 py-1 text-[11px] font-mono tabular-nums text-[#f1f5f9] shadow-xl whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), WIDTH)}%`,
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

        {validPoints.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-xs text-[#94a3b8]">rPPG 信号蓄積中...</span>
          </div>
        )}
      </div>
    </div>
  );
}
