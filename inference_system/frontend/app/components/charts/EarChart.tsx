// ============================================================
// components/charts/EarChart.tsx
// 右カラム1段目: EAR (ear_ratio) 時系列グラフ（単一Y軸・1.0基準線・直近120秒）
// ============================================================

"use client";

import React, { useMemo, useState } from "react";
import type { ChartPoint } from "../../types";
import {
  clampTooltipLeftPct,
  formatElapsedMmSs,
  resolveHoverIndex,
} from "./chartUtils";

interface EarChartProps {
  data: ChartPoint[];
}

const WIDTH = 540;
const HEIGHT = 148;
const PAD = { top: 12, right: 16, bottom: 22, left: 38 };
const INNER_W = WIDTH - PAD.left - PAD.right;
const INNER_H = HEIGHT - PAD.top - PAD.bottom;

export default function EarChart({ data }: EarChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const { yMin, yMax, xMin, xMax, validPoints } = useMemo(() => {
    const pts = data.filter(
      (d): d is ChartPoint & { ear_ratio: number } =>
        typeof d.ear_ratio === "number" && Number.isFinite(d.ear_ratio)
    );
    const vals = pts.map((p) => p.ear_ratio);

    const minV = vals.length > 0 ? Math.min(...vals, 0.0) : 0.0;
    let maxV = vals.length > 0 ? Math.max(...vals, 1.0) : 1.0;
    if (maxV - minV < 0.3) {
      maxV = Math.max(1.0, minV + 0.5);
    } else if (maxV > 1.0) {
      maxV = maxV + (maxV - minV) * 0.08;
    }

    const t0 = data.length > 0 ? data[0].time : 0;
    const t1 =
      data.length > 1 ? data[data.length - 1].time : Math.max(t0 + 120, 120);

    return {
      yMin: minV,
      yMax: maxV,
      xMin: t0,
      xMax: t1,
      validPoints: pts,
    };
  }, [data]);

  const toX = (t: number) =>
    PAD.left + ((t - xMin) / Math.max(1e-6, xMax - xMin)) * INNER_W;
  const toY = (v: number) =>
    PAD.top + (1 - (v - yMin) / Math.max(1e-6, yMax - yMin)) * INNER_H;

  const polyCoords = validPoints.map((d) => ({
    x: toX(d.time),
    y: toY(d.ear_ratio),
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
  const displayPoint = hoveredPoint ?? data[data.length - 1] ?? null;
  const latestEar =
    displayPoint && typeof displayPoint.ear_ratio === "number"
      ? displayPoint.ear_ratio
      : null;

  return (
    <div className="bg-[#1e293b] border border-[#334155] rounded-[12px] p-4 flex flex-col gap-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-bold text-[#f1f5f9]">EAR</h3>
          <p className="text-[11px] text-[#94a3b8] mt-0.5">
            特徴量の推移 / 直近120秒
          </p>
        </div>

        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-[10px] text-[#cbd5e1]">
            <span className="inline-block w-3 h-[2px] bg-[#22d3ee]" />
            EAR
          </span>
          <span className="text-sm font-semibold font-mono tabular-nums text-[#22d3ee]">
            {latestEar !== null ? latestEar.toFixed(3) : "-.---"}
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
            <linearGradient id="earFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#22d3ee" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {[0, 0.5, 1].map((frac) => {
            const y = PAD.top + frac * INNER_H;
            const val = yMax - frac * (yMax - yMin);
            return (
              <g key={frac}>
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
                  {val.toFixed(1)}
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

          {/* 1.0 calibration baseline */}
          {yMin <= 1.0 && yMax >= 1.0 && (
            <line
              x1={PAD.left}
              y1={toY(1.0)}
              x2={WIDTH - PAD.right}
              y2={toY(1.0)}
              stroke="#64748b"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
          )}

          {areaPoints && <polygon fill="url(#earFill)" points={areaPoints} />}

          {validPoints.length > 1 && (
            <polyline
              fill="none"
              stroke="#22d3ee"
              strokeWidth={2}
              strokeLinejoin="round"
              points={polyPoints}
            />
          )}

          {validPoints.length > 0 && (
            <circle
              cx={toX(validPoints[validPoints.length - 1].time)}
              cy={toY(validPoints[validPoints.length - 1].ear_ratio)}
              r={3.2}
              fill="#22d3ee"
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
              {typeof hoveredPoint.ear_ratio === "number" && (
                <circle
                  cx={toX(hoveredPoint.time)}
                  cy={toY(hoveredPoint.ear_ratio)}
                  r={4}
                  fill="#22d3ee"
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
            <span className="text-[#22d3ee] font-semibold">
              EAR:{" "}
              {typeof hoveredPoint.ear_ratio === "number"
                ? hoveredPoint.ear_ratio.toFixed(3)
                : "---"}
            </span>
          </div>
        )}

        {validPoints.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-xs text-[#94a3b8]">
              15秒ウォームアップ後に描画を開始します
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
