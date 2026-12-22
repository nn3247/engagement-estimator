// ============================================================
// components/charts/HeartRateChart.tsx
// 右カラム4段目: 心拍数 (BPM) 時系列チャート（45-150 BPM・直近120秒）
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

interface HeartRateChartProps {
  data: ChartPoint[];
  latestBpm: number | null;
  syncedHoverTime?: number | null;
  onHoverTimeChange?: (time: number | null) => void;
}

const PAD = { top: 10, right: 14, bottom: 18, left: 34 };
const Y_MIN = 45;
const Y_MAX = 150;
const Y_TICKS = [45, 80, 115, 150];

export default function HeartRateChart({
  data,
  latestBpm,
  syncedHoverTime = null,
  onHoverTimeChange,
}: HeartRateChartProps) {
  const [localHoverIdx, setLocalHoverIdx] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useContainerSize(containerRef, {
    width: 540,
    height: 96,
  });

  const innerW = Math.max(10, width - PAD.left - PAD.right);
  const innerH = Math.max(10, height - PAD.top - PAD.bottom);

  const { xMin, xMax } = useMemo(
    () => computeRealtimeTimeDomain(data, MIN_REALTIME_SPAN_SEC),
    [data]
  );

  const toX = (t: number) =>
    PAD.left + ((t - xMin) / Math.max(1e-6, xMax - xMin)) * innerW;
  const toY = (bpm: number) => {
    const clamped = Math.max(Y_MIN, Math.min(Y_MAX, bpm));
    return PAD.top + (1 - (clamped - Y_MIN) / (Y_MAX - Y_MIN)) * innerH;
  };

  // null BPM 区間と時間ギャップ（一時停止・切断）の両方でセグメント分割
  const segments = useMemo(() => {
    type ValidBpmPoint = ChartPoint & { bpm: number };
    const nullSplit: ValidBpmPoint[][] = [];
    let current: ValidBpmPoint[] = [];
    for (const pt of data) {
      if (typeof pt.bpm === "number" && Number.isFinite(pt.bpm)) {
        current.push(pt as ValidBpmPoint);
      } else if (current.length > 0) {
        nullSplit.push(current);
        current = [];
      }
    }
    if (current.length > 0) {
      nullSplit.push(current);
    }
    return nullSplit.flatMap((seg) => splitByTimeGap(seg));
  }, [data]);

  const linePath = buildSegmentedLinePath(segments, toX, (pt) => toY(pt.bpm));
  const isolatedPoints = segments
    .filter((seg) => seg.length === 1)
    .map((seg) => seg[0]);

  const baselineY = PAD.top + innerH;
  const hasAnyValid = segments.length > 0;
  const lastValidPoint = hasAnyValid
    ? segments[segments.length - 1][segments[segments.length - 1].length - 1]
    : null;
  const latestIsValid =
    data.length > 0 &&
    typeof data[data.length - 1].bpm === "number" &&
    Number.isFinite(data[data.length - 1].bpm);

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
  const shownBpm = hoveredPoint ? hoveredPoint.bpm : latestBpm;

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
      <div className="shrink-0 flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[13px] font-semibold text-[#18181B]">心拍数</h3>
          <span className="text-[10px] text-[#57534E]">
            rPPG 推定値 / 直近120秒
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-[18px] leading-none font-semibold font-mono tabular-nums text-[#18181B]">
            {shownBpm !== null ? shownBpm.toFixed(1) : "--.-"}
          </span>
          <span className="text-[10px] font-medium text-[#57534E] self-end">
            BPM
          </span>
        </div>
      </div>

      <div ref={containerRef} className="relative flex-1 min-h-[60px] w-full">
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${width} ${height}`}
          className="absolute inset-0 block w-full h-full select-none"
          onMouseMove={handleMouseMove}
          onMouseLeave={handleMouseLeave}
        >
          {Y_TICKS.map((tick) => {
            const y = toY(tick);
            return (
              <g key={tick}>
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

          {linePath && (
            <path
              fill="none"
              stroke="#E11D48"
              strokeWidth={1.85}
              strokeLinejoin="round"
              strokeLinecap="round"
              d={linePath}
            />
          )}

          {isolatedPoints.map((pt) => (
            <circle
              key={pt.time}
              cx={toX(pt.time)}
              cy={toY(pt.bpm)}
              r={2.5}
              fill="#E11D48"
            />
          ))}

          {latestIsValid && lastValidPoint && (
            <circle
              cx={toX(lastValidPoint.time)}
              cy={toY(lastValidPoint.bpm)}
              r={3}
              fill="#E11D48"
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
              {typeof hoveredPoint.bpm === "number" && (
                <circle
                  cx={toX(hoveredPoint.time)}
                  cy={toY(hoveredPoint.bpm)}
                  r={3.5}
                  fill="#E11D48"
                  stroke="#FFFFFF"
                  strokeWidth={1.5}
                />
              )}
            </g>
          )}
        </svg>

        {localHoverIdx !== null && hoveredPoint && (
          <div
            className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 rounded-[4px] border border-[#E4E2DC] bg-[#FFFFFF] px-2 py-0.5 text-[10px] font-mono tabular-nums text-[#18181B] whitespace-nowrap"
            style={{
              left: `${clampTooltipLeftPct(toX(hoveredPoint.time), width)}%`,
            }}
          >
            <span className="text-[#57534E] mr-2">
              {formatElapsedMmSs(hoveredPoint.time)}
            </span>
            <span className="text-[#18181B] font-semibold">
              {typeof hoveredPoint.bpm === "number"
                ? `${hoveredPoint.bpm.toFixed(1)} BPM`
                : "BPM 算出待機中"}
            </span>
          </div>
        )}

        {!hasAnyValid && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-[11px] text-[#57534E]">
              {data.length > 0
                ? "rPPG 信号不良 / 計測待機中..."
                : "rPPG 信号蓄積中..."}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
