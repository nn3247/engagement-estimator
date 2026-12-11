// ============================================================
// components/charts/HeadGazeChart.tsx
// 右カラム2段目: 眼球回転角(破線)・頭部回転角(実線)の時系列グラフ（deg単一Y軸・0°基準線・直近120秒）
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

interface HeadGazeChartProps {
  data: ChartPoint[];
}

interface AngleSeriesConfig {
  key: keyof Pick<
    ChartPoint,
    | "head_pitch_diff"
    | "head_yaw_diff"
    | "head_roll_diff"
    | "gaze_v_deg_diff"
    | "gaze_h_deg_diff"
  >;
  label: string;
  color: string;
  isDashed: boolean;
}

const ANGLE_SERIES: AngleSeriesConfig[] = [
  { key: "head_pitch_diff", label: "Head Pitch", color: "#2563EB", isDashed: false },
  { key: "head_yaw_diff", label: "Head Yaw", color: "#D97706", isDashed: false },
  { key: "head_roll_diff", label: "Head Roll", color: "#059669", isDashed: false },
  { key: "gaze_v_deg_diff", label: "Gaze V", color: "#E11D48", isDashed: true },
  { key: "gaze_h_deg_diff", label: "Gaze H", color: "#7C3AED", isDashed: true },
];

const PAD = { top: 10, right: 14, bottom: 18, left: 34 };

export default function HeadGazeChart({ data }: HeadGazeChartProps) {
  const [hiddenKeys, setHiddenKeys] = useState<Record<string, boolean>>({});
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useContainerSize(containerRef, {
    width: 540,
    height: 120,
  });

  const innerW = Math.max(10, width - PAD.left - PAD.right);
  const innerH = Math.max(10, height - PAD.top - PAD.bottom);

  const toggleSeries = (key: string) => {
    setHiddenKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const { yMin, yMax, xMin, xMax } = useMemo(() => {
    const vals: number[] = [];
    for (const pt of data) {
      for (const s of ANGLE_SERIES) {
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

    const t0 = data.length > 0 ? data[0].time : 0;
    const t1 =
      data.length > 1 ? data[data.length - 1].time : Math.max(t0 + 120, 120);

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

  const activeHoverIdx =
    hoverIdx !== null && data.length > 0
      ? Math.min(hoverIdx, data.length - 1)
      : null;
  const hoveredPoint = activeHoverIdx !== null ? data[activeHoverIdx] : null;
  const baselineY = PAD.top + innerH;

  return (
    <div className="h-full min-h-0 bg-[#FFFFFF] border border-[#E2E8F0] rounded-[8px] px-3.5 py-2.5 flex flex-col gap-1 overflow-hidden text-[#0F172A]">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[13px] font-semibold text-[#0F172A]">
            眼球回転角・頭部回転角
          </h3>
          <span className="text-[10px] text-[#64748B]">
            deg（頭部:実線 / 眼球:破線）
          </span>
        </div>

        {/* Flat legend: small colored dot + text only (no borders or pill backgrounds) */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 justify-end">
          {ANGLE_SERIES.map((s) => {
            const hidden = Boolean(hiddenKeys[s.key]);
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => toggleSeries(s.key)}
                className={`p-0 text-[10px] font-medium transition cursor-pointer inline-flex items-center gap-1.5 bg-transparent border-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB] ${
                  hidden
                    ? "text-[#94A3B8] line-through opacity-50"
                    : "text-[#475569] hover:text-[#0F172A]"
                }`}
              >
                <span
                  className="inline-block w-[7px] h-[7px] rounded-full shrink-0"
                  style={{ backgroundColor: hidden ? "#CBD5E1" : s.color }}
                  aria-hidden="true"
                />
                {s.label}
              </button>
            );
          })}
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

          {/* 0 deg baseline */}
          {yMin <= 0 && yMax >= 0 && (
            <line
              x1={PAD.left}
              y1={toY(0)}
              x2={width - PAD.right}
              y2={toY(0)}
              stroke="#94A3B8"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
          )}

          {ANGLE_SERIES.map((s) => {
            if (hiddenKeys[s.key] || data.length === 0) return null;
            const pts = data
              .map((pt) => {
                const v = pt[s.key];
                if (typeof v !== "number" || !Number.isFinite(v)) return null;
                return `${toX(pt.time).toFixed(1)},${toY(v).toFixed(1)}`;
              })
              .filter((p): p is string => p !== null);

            if (pts.length === 0) return null;
            return (
              <polyline
                key={s.key}
                fill="none"
                stroke={s.color}
                strokeWidth={1.75}
                strokeDasharray={s.isDashed ? "5 3" : undefined}
                strokeLinejoin="round"
                points={pts.join(" ")}
              />
            );
          })}

          {hoveredPoint && (
            <line
              x1={toX(hoveredPoint.time)}
              y1={PAD.top}
              x2={toX(hoveredPoint.time)}
              y2={baselineY}
              stroke="#94A3B8"
              strokeWidth={1}
              strokeDasharray="2 2"
            />
          )}
        </svg>

        {hoveredPoint && (
          <div
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[6px] border border-[#E2E8F0] bg-[#FFFFFF] px-2 py-1 text-[9px] font-mono tabular-nums text-[#0F172A] whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), width)}%`,
            }}
          >
            <div className="text-[#64748B] font-semibold mb-0.5">
              {formatElapsedMmSs(hoveredPoint.time)}
            </div>
            <div className="grid grid-cols-2 gap-x-2.5 gap-y-0.5 text-[#0F172A]">
              {ANGLE_SERIES.filter((s) => !hiddenKeys[s.key]).map((s) => {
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
            <span className="text-[11px] text-[#64748B]">
              15秒ウォームアップ後に描画を開始します
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
