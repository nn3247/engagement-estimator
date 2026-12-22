// ============================================================
// components/charts/ConcentrationChart.tsx
// 左下配置: 集中度スコア (0.0-1.0) & 閾値 集中ゾーン強調チャート（直近120秒）
// - 欠損区間（一時停止・切断）は実線で繋がずセグメント分割
// - 凡例（統合スコア / Visual）＋ 5グラフ間クロスヘア連動対応
// ============================================================

"use client";

import React, { useId, useMemo, useRef, useState } from "react";
import type { ChartPoint, WsPredictionMessage } from "../../types";
import {
  DEFAULT_CONCENTRATION_THRESHOLD,
  MIN_REALTIME_SPAN_SEC,
  buildSegmentedAreaPath,
  buildSegmentedLinePath,
  clampTooltipLeftPct,
  computeRealtimeTimeDomain,
  findNearestIndexForTime,
  formatElapsedMmSs,
  resolveNearestIndexByTime,
  splitByTimeGap,
  useContainerSize,
} from "./chartUtils";

interface ConcentrationChartProps {
  data: ChartPoint[];
  latestPrediction: WsPredictionMessage | null;
  syncedHoverTime?: number | null;
  onHoverTimeChange?: (time: number | null) => void;
}

const PAD = { top: 10, right: 14, bottom: 18, left: 34 };

export default function ConcentrationChart({
  data,
  latestPrediction,
  syncedHoverTime = null,
  onHoverTimeChange,
}: ConcentrationChartProps) {
  const [localHoverIdx, setLocalHoverIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useContainerSize(containerRef, {
    width: 600,
    height: 130,
  });
  const uid = useId().replace(/:/g, "");

  const innerW = Math.max(10, width - PAD.left - PAD.right);
  const innerH = Math.max(10, height - PAD.top - PAD.bottom);

  const threshold =
    latestPrediction?.threshold ??
    data[data.length - 1]?.threshold ??
    DEFAULT_CONCENTRATION_THRESHOLD;

  const { xMin, xMax } = useMemo(
    () => computeRealtimeTimeDomain(data, MIN_REALTIME_SPAN_SEC),
    [data]
  );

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

  const segments = useMemo(() => splitByTimeGap(data), [data]);

  const scoreLinePath = buildSegmentedLinePath(
    segments,
    toX,
    (pt) => toY(pt.concentration_score)
  );
  const thresholdAreaPath = buildSegmentedAreaPath(
    segments,
    toX,
    (pt) => toY(pt.concentration_score),
    thresholdY
  );
  const visualLinePath = buildSegmentedLinePath(
    segments,
    toX,
    (pt) => toY(pt.visual_score)
  );
  const isolatedPoints = segments
    .filter((seg) => seg.length === 1)
    .map((seg) => seg[0]);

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
    <div className="h-full min-h-0 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] px-3 py-1.5 flex flex-col gap-1 overflow-hidden text-[#18181B]">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <h3 className="text-[13px] font-semibold text-[#18181B]">
            集中度スコアの時系列グラフ
          </h3>
          <span className="text-[11px] text-[#57534E] font-mono tabular-nums">
            直近120秒 / 閾値 {threshold.toFixed(4)}
          </span>
          {displayedPoint && (
            <span className="text-[11px] font-medium text-[#57534E] whitespace-nowrap">
              {displayedPoint.inference_mode === "full_fusion"
                ? "Full Fusion"
                : "Visual Only"}
            </span>
          )}
          {/* 系列凡例 */}
          <span className="inline-flex items-center gap-2.5 text-[10px] text-[#57534E] ml-0.5">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span
                className="inline-block w-3 h-[2px] rounded-full bg-[#0F766E]"
                aria-hidden="true"
              />
              統合スコア
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span
                className="inline-block w-3 h-[1.5px] rounded-full bg-[#A8A29E]"
                aria-hidden="true"
              />
              Visual
            </span>
          </span>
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
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#44403C] whitespace-nowrap">
              <span
                className={`w-[6px] h-[6px] rounded-full ${
                  isConc ? "bg-[#0F766E]" : "bg-[#78716C]"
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
          onMouseMove={handleMouseMove}
          onMouseLeave={handleMouseLeave}
        >
          <defs>
            <linearGradient id={aboveFillId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0F766E" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#0F766E" stopOpacity="0.02" />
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

          {/* 閾値より上の「集中ゾーン」控えめなティール背景 */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={innerW}
            height={aboveZoneHeight}
            fill="#F0FDFA"
            fillOpacity={0.75}
          />
          <text
            x={width - PAD.right - 4}
            y={PAD.top + 11}
            textAnchor="end"
            className="fill-[#57534E] text-[9px] font-medium"
          >
            集中判定ゾーン（≥ {threshold.toFixed(4)}）
          </text>

          {[0, 0.5, 1.0].map((tick) => {
            const y = toY(tick);
            return (
              <g key={tick}>
                {tick !== 0.5 && (
                  <line
                    x1={PAD.left}
                    y1={y}
                    x2={width - PAD.right}
                    y2={y}
                    stroke="#EFEDE7"
                  />
                )}
                <text
                  x={PAD.left - 5}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-[#57534E] text-[9px] font-mono tabular-nums"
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

          {/* 閾値より上：スコア線と閾値線の間をティールで塗りつぶし（欠損区間は非連結） */}
          {thresholdAreaPath && (
            <path
              fill={`url(#${aboveFillId})`}
              d={thresholdAreaPath}
              clipPath={`url(#${aboveClipId})`}
            />
          )}

          {/* Decision threshold dashed line */}
          <line
            x1={PAD.left}
            y1={thresholdY}
            x2={width - PAD.right}
            y2={thresholdY}
            stroke="#0F766E"
            strokeOpacity={0.6}
            strokeWidth={1.1}
            strokeDasharray="4 4"
          />

          {/* Visual 単体スコア（補助線・薄いウォームグレー） */}
          {visualLinePath && (
            <path
              fill="none"
              stroke="#A8A29E"
              strokeOpacity={0.75}
              strokeWidth={1.1}
              strokeLinejoin="round"
              d={visualLinePath}
            />
          )}

          {/* 閾値未満の折れ線（落ち着いたストーン） */}
          {scoreLinePath && (
            <path
              fill="none"
              stroke="#57534E"
              strokeWidth={1.8}
              strokeLinejoin="round"
              strokeLinecap="round"
              d={scoreLinePath}
              clipPath={`url(#${belowClipId})`}
            />
          )}

          {/* 閾値以上の折れ線（ブランドティール #0F766E） */}
          {scoreLinePath && (
            <path
              fill="none"
              stroke="#0F766E"
              strokeWidth={2.2}
              strokeLinejoin="round"
              strokeLinecap="round"
              d={scoreLinePath}
              clipPath={`url(#${aboveClipId})`}
            />
          )}

          {/* 欠損前後の単独点 */}
          {isolatedPoints.map((pt) => (
            <circle
              key={pt.time}
              cx={toX(pt.time)}
              cy={toY(pt.concentration_score)}
              r={2.5}
              fill={pt.is_concentrated ? "#0F766E" : "#57534E"}
            />
          ))}

          {data.length > 0 && (
            <circle
              cx={toX(data[data.length - 1].time)}
              cy={toY(data[data.length - 1].concentration_score)}
              r={3}
              fill={
                data[data.length - 1].is_concentrated ? "#0F766E" : "#57534E"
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
                stroke="#78716C"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              <circle
                cx={toX(hoveredPoint.time)}
                cy={toY(hoveredPoint.concentration_score)}
                r={3.8}
                fill={hoveredPoint.is_concentrated ? "#0F766E" : "#57534E"}
                stroke="#FFFFFF"
                strokeWidth={1.5}
              />
            </g>
          )}
        </svg>

        {localHoverIdx !== null && hoveredPoint && (
          <div
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] px-2 py-1 text-[10px] font-mono tabular-nums text-[#18181B] whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), width)}%`,
            }}
          >
            <div className="flex items-center justify-between gap-2.5 font-semibold">
              <span className="text-[#57534E]">
                {formatElapsedMmSs(hoveredPoint.time)}
              </span>
              <span
                className={
                  hoveredPoint.is_concentrated
                    ? "text-[#0F766E]"
                    : "text-[#18181B]"
                }
              >
                {hoveredPoint.concentration_score.toFixed(3)}{" "}
                {hoveredPoint.is_concentrated ? "集中" : "非集中"}
              </span>
            </div>
            <div className="text-[9px] text-[#57534E] mt-0.5">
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
            <span className="text-[11px] text-[#57534E]">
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
