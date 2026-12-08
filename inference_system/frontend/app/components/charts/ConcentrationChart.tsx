// ============================================================
// components/charts/ConcentrationChart.tsx
// 左下配置: 集中度スコア (0.0-1.0) & 閾値 (0.5175) チャート（直近120秒固定）
// ============================================================

"use client";

import React, { useState } from "react";
import type { ChartPoint, WsPredictionMessage } from "../../types";
import {
  clampTooltipLeftPct,
  formatElapsedMmSs,
  resolveHoverIndex,
} from "./chartUtils";

interface ConcentrationChartProps {
  data: ChartPoint[];
  latestPrediction: WsPredictionMessage | null;
}

const WIDTH = 680;
const HEIGHT = 156;
const PAD = { top: 12, right: 16, bottom: 22, left: 38 };
const INNER_W = WIDTH - PAD.left - PAD.right;
const INNER_H = HEIGHT - PAD.top - PAD.bottom;

export default function ConcentrationChart({
  data,
  latestPrediction,
}: ConcentrationChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const threshold = latestPrediction?.threshold ?? 0.5175;
  const xMin = data.length > 0 ? data[0].time : 0;
  const xMax =
    data.length > 1 ? data[data.length - 1].time : Math.max(xMin + 120, 120);

  const toX = (t: number) =>
    PAD.left + ((t - xMin) / Math.max(1e-6, xMax - xMin)) * INNER_W;
  const toY = (v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    return PAD.top + (1 - clamped) * INNER_H;
  };

  const scoreCoords = data.map((d) => ({
    x: toX(d.time),
    y: toY(d.concentration_score),
  }));
  const scorePoints = scoreCoords
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");

  const baselineY = PAD.top + INNER_H;
  const areaPoints =
    scoreCoords.length > 1
      ? `${scoreCoords[0].x.toFixed(1)},${baselineY} ${scorePoints} ${scoreCoords[scoreCoords.length - 1].x.toFixed(1)},${baselineY}`
      : "";

  const visualPoints = data
    .map((d) => `${toX(d.time).toFixed(1)},${toY(d.visual_score).toFixed(1)}`)
    .join(" ");

  const activeHoverIdx =
    hoverIdx !== null && data.length > 0
      ? Math.min(hoverIdx, data.length - 1)
      : null;
  const hoveredPoint = activeHoverIdx !== null ? data[activeHoverIdx] : null;
  const displayedPoint = hoveredPoint ?? latestPrediction ?? null;

  const score = hoveredPoint
    ? hoveredPoint.concentration_score
    : (latestPrediction?.concentration_score ?? null);
  const isConc = hoveredPoint
    ? hoveredPoint.is_concentrated
    : (latestPrediction?.is_concentrated ?? false);

  return (
    <div className="bg-[#1e293b] border border-[#334155] rounded-[12px] p-4 flex flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-[14px] font-bold text-[#f1f5f9]">
              集中度スコアの時系列グラフ
            </h3>
            {displayedPoint && (
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                  displayedPoint.inference_mode === "full_fusion"
                    ? "bg-[#123c49] text-[#22d3ee] border-[#22d3ee]/30"
                    : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                }`}
              >
                {displayedPoint.inference_mode === "full_fusion"
                  ? "Full Fusion"
                  : "Visual Only (暫定)"}
              </span>
            )}
          </div>
          <p className="text-[11px] text-[#94a3b8] mt-0.5">
            直近120秒 / 閾値 {threshold.toFixed(4)}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <span
            className={`text-[26px] leading-none font-semibold font-mono tabular-nums ${
              score === null
                ? "text-[#94a3b8]"
                : isConc
                  ? "text-[#6ee7b7]"
                  : "text-[#cbd5e1]"
            }`}
          >
            {score !== null ? score.toFixed(3) : "-.---"}
          </span>
          {(latestPrediction || hoveredPoint) && (
            <span
              className={`px-3 py-1 rounded-full text-[12px] font-medium ${
                isConc
                  ? "bg-[#16463d] text-[#6ee7b7]"
                  : "bg-[#172234] text-[#cbd5e1] border border-[#334155]"
              }`}
            >
              {isConc ? "集中" : "非集中"}
            </span>
          )}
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
            <linearGradient id="concFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#34d399" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#34d399" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {[0, 0.5, 1.0].map((tick) => {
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
                  {tick.toFixed(1)}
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

          {/* Decision threshold dashed line */}
          <line
            x1={PAD.left}
            y1={toY(threshold)}
            x2={WIDTH - PAD.right}
            y2={toY(threshold)}
            stroke="#94a3b8"
            strokeOpacity={0.75}
            strokeWidth={1.1}
            strokeDasharray="4 4"
          />

          {areaPoints && <polygon fill="url(#concFill)" points={areaPoints} />}

          {data.length > 1 && (
            <polyline
              fill="none"
              stroke="#38bdf8"
              strokeOpacity={0.35}
              strokeWidth={1.2}
              points={visualPoints}
            />
          )}

          {data.length > 1 && (
            <polyline
              fill="none"
              stroke="#34d399"
              strokeWidth={2.2}
              strokeLinejoin="round"
              points={scorePoints}
            />
          )}

          {data.length > 0 && (
            <circle
              cx={toX(data[data.length - 1].time)}
              cy={toY(data[data.length - 1].concentration_score)}
              r={3.5}
              fill={
                data[data.length - 1].is_concentrated ? "#6ee7b7" : "#94a3b8"
              }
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
              <circle
                cx={toX(hoveredPoint.time)}
                cy={toY(hoveredPoint.concentration_score)}
                r={4.2}
                fill="#6ee7b7"
                stroke="#0f172a"
                strokeWidth={1.5}
              />
            </g>
          )}
        </svg>

        {hoveredPoint && (
          <div
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[8px] border border-[#475569] bg-[#0f172a]/95 px-2.5 py-1.5 text-[11px] font-mono tabular-nums text-[#f1f5f9] shadow-xl whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), WIDTH)}%`,
            }}
          >
            <div className="flex items-center justify-between gap-3 text-[#6ee7b7] font-semibold">
              <span>{formatElapsedMmSs(hoveredPoint.time)}</span>
              <span>
                {hoveredPoint.concentration_score.toFixed(3)} (
                {hoveredPoint.is_concentrated ? "集中" : "非集中"})
              </span>
            </div>
            <div className="text-[10px] text-[#94a3b8] mt-0.5">
              Vis: {hoveredPoint.visual_score.toFixed(3)} | Vit:{" "}
              {hoveredPoint.vital_score !== null
                ? hoveredPoint.vital_score.toFixed(3)
                : "---"}{" "}
              | 有効 {(hoveredPoint.valid_frame_ratio * 100).toFixed(0)}%
            </div>
          </div>
        )}

        {data.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-xs text-[#94a3b8]">
              15秒ウォームアップ後に集中度推論を開始します
            </span>
          </div>
        )}
      </div>

      {latestPrediction && (
        <div className="flex flex-wrap items-center justify-between text-[11px] text-[#94a3b8] font-mono tabular-nums border-t border-[#334155]/80 pt-2">
          <span>Visual: {latestPrediction.details.visual_score.toFixed(3)}</span>
          <span>
            Vital:{" "}
            {latestPrediction.details.vital_score !== null
              ? latestPrediction.details.vital_score.toFixed(3)
              : "Warmup (<45s)"}
          </span>
          <span>
            有効フレーム率:{" "}
            {(latestPrediction.details.valid_frame_ratio * 100).toFixed(0)}%
          </span>
        </div>
      )}
    </div>
  );
}
