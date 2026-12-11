// ============================================================
// components/charts/EarChart.tsx
// 右カラム1段目: EAR (ear_ratio) 時系列グラフ（単一Y軸・1.0基準線・直近120秒）
// ============================================================

"use client";

import React, { useMemo, useRef, useState } from "react";
import type { ChartPoint } from "../../types";
import {
  clampTooltipLeftPct,
  formatElapsedMmSs,
  resolveHoverIndex,
  useContainerSize,
} from "./chartUtils";

interface EarChartProps {
  data: ChartPoint[];
}

const PAD = { top: 10, right: 14, bottom: 18, left: 34 };

export default function EarChart({ data }: EarChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useContainerSize(containerRef, {
    width: 540,
    height: 120,
  });

  const innerW = Math.max(10, width - PAD.left - PAD.right);
  const innerH = Math.max(10, height - PAD.top - PAD.bottom);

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
    PAD.left + ((t - xMin) / Math.max(1e-6, xMax - xMin)) * innerW;
  const toY = (v: number) =>
    PAD.top + (1 - (v - yMin) / Math.max(1e-6, yMax - yMin)) * innerH;

  const polyCoords = validPoints.map((d) => ({
    x: toX(d.time),
    y: toY(d.ear_ratio),
  }));
  const polyPoints = polyCoords
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");

  const baselineY = PAD.top + innerH;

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
    <div className="h-full min-h-0 bg-[#FFFFFF] border border-[#E2E8F0] rounded-[8px] px-3.5 py-2.5 flex flex-col gap-1 overflow-hidden text-[#0F172A]">
      <div className="shrink-0 flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[13px] font-semibold text-[#0F172A]">EAR</h3>
          <span className="text-[10px] text-[#64748B]">
            特徴量の推移 / 直近120秒
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 text-[10px] text-[#64748B]">
            <span className="inline-block w-2 h-2 rounded-full bg-[#2563EB]" />
            EAR
          </span>
          <span className="text-[18px] leading-none font-semibold font-mono tabular-nums text-[#0F172A]">
            {latestEar !== null ? latestEar.toFixed(3) : "-.---"}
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
                  stroke="#F1F5F9"
                />
                <text
                  x={PAD.left - 5}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-[#64748B] text-[9px] font-mono tabular-nums"
                >
                  {val.toFixed(1)}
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
                  stroke="#F1F5F9"
                />
                <text
                  x={x}
                  y={height - 3}
                  textAnchor={
                    frac === 0 ? "start" : frac === 1 ? "end" : "middle"
                  }
                  className="fill-[#64748B] text-[9px] font-mono tabular-nums"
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
              x2={width - PAD.right}
              y2={toY(1.0)}
              stroke="#94A3B8"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
          )}

          {validPoints.length > 1 && (
            <polyline
              fill="none"
              stroke="#2563EB"
              strokeWidth={1.85}
              strokeLinejoin="round"
              points={polyPoints}
            />
          )}

          {validPoints.length > 0 && (
            <circle
              cx={toX(validPoints[validPoints.length - 1].time)}
              cy={toY(validPoints[validPoints.length - 1].ear_ratio)}
              r={2.8}
              fill="#2563EB"
            />
          )}

          {hoveredPoint && (
            <g>
              <line
                x1={toX(hoveredPoint.time)}
                y1={PAD.top}
                x2={toX(hoveredPoint.time)}
                y2={baselineY}
                stroke="#94A3B8"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              {typeof hoveredPoint.ear_ratio === "number" && (
                <circle
                  cx={toX(hoveredPoint.time)}
                  cy={toY(hoveredPoint.ear_ratio)}
                  r={3.5}
                  fill="#2563EB"
                  stroke="#FFFFFF"
                  strokeWidth={1.5}
                />
              )}
            </g>
          )}
        </svg>

        {hoveredPoint && (
          <div
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[6px] border border-[#E2E8F0] bg-[#FFFFFF] px-2 py-0.5 text-[10px] font-mono tabular-nums text-[#0F172A] whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), width)}%`,
            }}
          >
            <span className="text-[#64748B] mr-2">
              {formatElapsedMmSs(hoveredPoint.time)}
            </span>
            <span className="text-[#0F172A] font-semibold">
              EAR:{" "}
              {typeof hoveredPoint.ear_ratio === "number"
                ? hoveredPoint.ear_ratio.toFixed(3)
                : "---"}
            </span>
          </div>
        )}

        {validPoints.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-[11px] text-[#64748B]">
              15秒ウォームアップ後に描画を開始します
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
