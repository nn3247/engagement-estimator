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
    <div className="h-full min-h-0 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] px-3 py-1.5 flex flex-col gap-1 overflow-hidden text-[#18181B]">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <h3 className="text-[13px] font-semibold text-[#0F172A]">
            集中度スコアの時系列グラフ
          </h3>
          <span className="text-[11px] text-[#57534E] font-mono tabular-nums">
            直近120秒 / 閾値 {threshold.toFixed(4)}
          </span>
          {displayedPoint && (
            <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">
              {displayedPoint.inference_mode === "full_fusion"
                ? "Full Fusion"
                : "Visual Only"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          <span
            className={`text-[20px] leading-none font-bold font-mono tabular-nums ${
              score === null ? "text-[#57534E]" : "text-[#18181B]"
            }`}
          >
            {score !== null ? score.toFixed(3) : "-.---"}
          </span>
          {(latestPrediction || hoveredPoint) && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 whitespace-nowrap">
              <span
                className={`w-[6px] h-[6px] rounded-full ${
                  isConc ? "bg-emerald-500" : "bg-slate-400"
                }`}
                aria-hidden="true"
              />
              {isConc ? "集中" : "非集中"}
            </span>
          )}
        </div>
      </div>

      <div ref={containerRef} className="relative flex-1 min-h-[68px] w-full">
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
              <stop offset="0%" stopColor="#059669" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#059669" stopOpacity="0.02" />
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

          {/* 閾値より上の「集中ゾーン」控えめなライトエメラルド背景 */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={innerW}
            height={aboveZoneHeight}
            fill="#ECFDF5"
            fillOpacity={0.65}
          />
          <text
            x={width - PAD.right - 4}
            y={PAD.top + 11}
            textAnchor="end"
            className="fill-[#64748B] text-[9px] font-medium"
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
                  stroke="#F1F5F9"
                />
                <text
                  x={PAD.left - 5}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-[#64748B] text-[9px] font-mono tabular-nums"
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

          {/* 閾値より上：スコア線と閾値線の間をエメラルドで塗りつぶし */}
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
            stroke="#94A3B8"
            strokeWidth={1.1}
            strokeDasharray="4 4"
          />

          {data.length > 1 && (
            <polyline
              fill="none"
              stroke="#CBD5E1"
              strokeWidth={1}
              points={visualPoints}
            />
          )}

          {/* 閾値未満の折れ線（落ち着いたスレート） */}
          {data.length > 1 && (
            <polyline
              fill="none"
              stroke="#64748B"
              strokeWidth={1.8}
              strokeLinejoin="round"
              points={scorePoints}
              clipPath={`url(#${belowClipId})`}
            />
          )}

          {/* 閾値以上の折れ線（落ち着いたエメラルド #059669） */}
          {data.length > 1 && (
            <polyline
              fill="none"
              stroke="#059669"
              strokeWidth={2.2}
              strokeLinejoin="round"
              points={scorePoints}
              clipPath={`url(#${aboveClipId})`}
            />
          )}

          {data.length > 0 && (
            <circle
              cx={toX(data[data.length - 1].time)}
              cy={toY(data[data.length - 1].concentration_score)}
              r={3}
              fill={
                data[data.length - 1].is_concentrated ? "#059669" : "#64748B"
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
                stroke="#94A3B8"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              <circle
                cx={toX(hoveredPoint.time)}
                cy={toY(hoveredPoint.concentration_score)}
                r={3.8}
                fill={hoveredPoint.is_concentrated ? "#059669" : "#64748B"}
                stroke="#FFFFFF"
                strokeWidth={1.5}
              />
            </g>
          )}
        </svg>

        {hoveredPoint && (
          <div
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[6px] border border-[#E2E8F0] bg-[#FFFFFF] px-2 py-1 text-[10px] font-mono tabular-nums text-[#0F172A] whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), width)}%`,
            }}
          >
            <div className="flex items-center justify-between gap-2.5 font-semibold">
              <span className="text-[#64748B]">
                {formatElapsedMmSs(hoveredPoint.time)}
              </span>
              <span
                className={
                  hoveredPoint.is_concentrated
                    ? "text-emerald-700"
                    : "text-slate-900"
                }
              >
                {hoveredPoint.concentration_score.toFixed(3)}{" "}
                {hoveredPoint.is_concentrated ? "集中" : "非集中"}
              </span>
            </div>
            <div className="text-[9px] text-slate-500 mt-0.5">
              Vis {hoveredPoint.visual_score.toFixed(3)} / Vit{" "}
              {hoveredPoint.vital_score !== null
                ? hoveredPoint.vital_score.toFixed(3)
                : "---"}{" "}
              / 有効 {(hoveredPoint.valid_frame_ratio * 100).toFixed(0)}%
            </div>
          </div>
        )}

        {data.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-[11px] text-[#64748B]">
              15秒ウォームアップ後に集中度推論を開始します
            </span>
          </div>
        )}
      </div>

      {latestPrediction && (
        <div className="shrink-0 flex flex-wrap items-center justify-between text-[10px] text-[#57534E] font-mono tabular-nums border-t border-[#E4E2DC] pt-1">
          <span>
            <span className="text-[#57534E] mr-1">Visual</span>
            {latestPrediction.details.visual_score.toFixed(3)}
          </span>
          <span>
            <span className="text-[#57534E] mr-1">Vital</span>
            {latestPrediction.details.vital_score !== null
              ? latestPrediction.details.vital_score.toFixed(3)
              : "待機"}
          </span>
          <span>
            <span className="text-[#57534E] mr-1">有効フレーム率</span>
            {(latestPrediction.details.valid_frame_ratio * 100).toFixed(0)}%
          </span>
        </div>
      )}
    </div>
  );
}
