// ============================================================
// components/charts/ConcentrationChart.tsx
// 左下配置: 集中度スコア (0.0-1.0) & 閾値 (0.5175) 集中ゾーン強調チャート（直近120秒固定）
// ============================================================

"use client";

import React, { useId, useRef, useState } from "react";
import type { ChartPoint, WsPredictionMessage } from "../../types";
import {
  clampTooltipLeftPct,
  formatElapsedMmSs,
  resolveHoverIndex,
  useContainerSize,
} from "./chartUtils";

interface ConcentrationChartProps {
  data: ChartPoint[];
  latestPrediction: WsPredictionMessage | null;
}

const PAD = { top: 10, right: 14, bottom: 18, left: 34 };

export default function ConcentrationChart({
  data,
  latestPrediction,
}: ConcentrationChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useContainerSize(containerRef, {
    width: 600,
    height: 130,
  });
  const uid = useId().replace(/:/g, "");

  const innerW = Math.max(10, width - PAD.left - PAD.right);
  const innerH = Math.max(10, height - PAD.top - PAD.bottom);

  const threshold = latestPrediction?.threshold ?? 0.5175;
  const xMin = data.length > 0 ? data[0].time : 0;
  const xMax =
    data.length > 1 ? data[data.length - 1].time : Math.max(xMin + 120, 120);

  const toX = (t: number) =>
    PAD.left + ((t - xMin) / Math.max(1e-6, xMax - xMin)) * innerW;
  const toY = (v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    return PAD.top + (1 - clamped) * innerH;
  };

  const baselineY = PAD.top + innerH;
  const thresholdY = toY(threshold);
  const aboveZoneHeight = Math.max(0, thresholdY - PAD.top);
  const belowZoneHeight = Math.max(0, baselineY - thresholdY);

  const scoreCoords = data.map((d) => ({
    x: toX(d.time),
    y: toY(d.concentration_score),
  }));
  const scorePoints = scoreCoords
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");

  // 閾値基準で上下に塗り分けるポリゴン（上側クリップ領域内では閾値ライン〜スコア線間のみが緑に塗られる）
  const thresholdAreaPoints =
    scoreCoords.length > 1
      ? `${scoreCoords[0].x.toFixed(1)},${thresholdY.toFixed(1)} ${scorePoints} ${scoreCoords[scoreCoords.length - 1].x.toFixed(1)},${thresholdY.toFixed(1)}`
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

  const aboveClipId = `conc-above-${uid}`;
  const belowClipId = `conc-below-${uid}`;
  const aboveFillId = `conc-above-fill-${uid}`;

  return (
    <div className="h-full min-h-0 bg-[#172234]/75 border border-[#334155] rounded-[10px] px-3.5 py-2 flex flex-col gap-1 overflow-hidden">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h3 className="text-[13px] font-bold text-[#f1f5f9]">
            集中度スコアの時系列グラフ
          </h3>
          <span className="text-[10px] text-[#94a3b8]">
            直近120秒 / 閾値 {threshold.toFixed(4)}
          </span>
          {displayedPoint && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[9px] font-semibold border ${
                displayedPoint.inference_mode === "full_fusion"
                  ? "bg-[#123c49] text-[#22d3ee] border-[#22d3ee]/30"
                  : "bg-amber-500/15 text-amber-300 border-amber-500/30"
              }`}
            >
              {displayedPoint.inference_mode === "full_fusion"
                ? "Full Fusion"
                : "Visual Only"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`text-[20px] leading-none font-semibold font-mono tabular-nums ${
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
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                isConc
                  ? "bg-[#16463d] text-[#6ee7b7] border border-[#34d399]/40"
                  : "bg-[#1e293b] text-[#cbd5e1] border border-[#334155]"
              }`}
            >
              {isConc ? "集中" : "非集中"}
            </span>
          )}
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
            <linearGradient id={aboveFillId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#34d399" stopOpacity="0.16" />
            </linearGradient>
            <clipPath id={aboveClipId}>
              <rect
                x={PAD.left}
                y={PAD.top}
                width={innerW}
                height={aboveZoneHeight}
              />
            </clipPath>
            <clipPath id={belowClipId}>
              <rect
                x={PAD.left}
                y={thresholdY}
                width={innerW}
                height={belowZoneHeight}
              />
            </clipPath>
          </defs>

          {/* 閾値より上の「集中ゾーン」背景ハイライト */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={innerW}
            height={aboveZoneHeight}
            fill="#10b981"
            fillOpacity={0.11}
          />
          <text
            x={width - PAD.right - 4}
            y={PAD.top + 11}
            textAnchor="end"
            className="fill-[#6ee7b7] text-[9px] font-medium"
            fillOpacity={0.85}
          >
            集中判定ゾーン（≥ {threshold.toFixed(4)}）
          </text>

          {[0, 0.5, 1.0].map((tick) => {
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
                  {tick.toFixed(1)}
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

          {/* 閾値より上：スコア線と閾値線の間をエメラルドグリーンで塗りつぶし */}
          {thresholdAreaPoints && (
            <polygon
              fill={`url(#${aboveFillId})`}
              points={thresholdAreaPoints}
              clipPath={`url(#${aboveClipId})`}
            />
          )}

          {/* Decision threshold dashed line */}
          <line
            x1={PAD.left}
            y1={thresholdY}
            x2={width - PAD.right}
            y2={thresholdY}
            stroke="#34d399"
            strokeOpacity={0.85}
            strokeWidth={1.2}
            strokeDasharray="5 4"
          />

          {data.length > 1 && (
            <polyline
              fill="none"
              stroke="#38bdf8"
              strokeOpacity={0.28}
              strokeWidth={1}
              points={visualPoints}
            />
          )}

          {/* 閾値未満の折れ線（落ち着いたスレート色） */}
          {data.length > 1 && (
            <polyline
              fill="none"
              stroke="#94a3b8"
              strokeWidth={1.9}
              strokeLinejoin="round"
              points={scorePoints}
              clipPath={`url(#${belowClipId})`}
            />
          )}

          {/* 閾値以上の折れ線（鮮やかなエメラルドグリーン） */}
          {data.length > 1 && (
            <polyline
              fill="none"
              stroke="#34d399"
              strokeWidth={2.4}
              strokeLinejoin="round"
              points={scorePoints}
              clipPath={`url(#${aboveClipId})`}
            />
          )}

          {data.length > 0 && (
            <circle
              cx={toX(data[data.length - 1].time)}
              cy={toY(data[data.length - 1].concentration_score)}
              r={3.5}
              fill={
                data[data.length - 1].is_concentrated ? "#34d399" : "#94a3b8"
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
                r={4}
                fill={hoveredPoint.is_concentrated ? "#34d399" : "#cbd5e1"}
                stroke="#0f172a"
                strokeWidth={1.5}
              />
            </g>
          )}
        </svg>

        {hoveredPoint && (
          <div
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[6px] border border-[#475569] bg-[#0f172a]/95 px-2 py-1 text-[10px] font-mono tabular-nums text-[#f1f5f9] shadow-xl whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), width)}%`,
            }}
          >
            <div className="flex items-center justify-between gap-2.5 font-semibold">
              <span className="text-[#94a3b8]">
                {formatElapsedMmSs(hoveredPoint.time)}
              </span>
              <span
                className={
                  hoveredPoint.is_concentrated
                    ? "text-[#6ee7b7]"
                    : "text-[#cbd5e1]"
                }
              >
                {hoveredPoint.concentration_score.toFixed(3)} (
                {hoveredPoint.is_concentrated ? "集中" : "非集中"})
              </span>
            </div>
            <div className="text-[9px] text-[#94a3b8] mt-0.5">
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
            <span className="text-[11px] text-[#94a3b8]">
              15秒ウォームアップ後に集中度推論を開始します
            </span>
          </div>
        )}
      </div>

      {latestPrediction && (
        <div className="shrink-0 flex flex-wrap items-center justify-between text-[10px] text-[#94a3b8] font-mono tabular-nums border-t border-[#334155]/70 pt-1">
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
