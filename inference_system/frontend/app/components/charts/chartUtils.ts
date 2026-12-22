// ============================================================
// components/charts/chartUtils.ts
// SVG 時系列チャート共通のレスポンシブ計測・時間軸・欠損分割・ホバー解決ヘルパー
// ============================================================

"use client";

import { useEffect, useState } from "react";
import type React from "react";

export interface ContainerSize {
  width: number;
  height: number;
}

/** バックエンド未受信時のフォールバック判定閾値 (0.0-1.0) */
export const DEFAULT_CONCENTRATION_THRESHOLD = 0.5175;

/** 計測開始直後の横軸ガタつきを防ぐ最低表示幅（秒） */
export const MIN_REALTIME_SPAN_SEC = 30;

/** 一時停止・欠損で線が途切れたとみなす時間ギャップ閾値（秒） */
export const GAP_THRESHOLD_SEC = 3.5;

/** 要素の実際の幅・高さを ResizeObserver で監視し、全 PC 画面サイズで歪みのない SVG 描画を行う */
export function useContainerSize(
  ref: React.RefObject<HTMLDivElement | null>,
  fallback: ContainerSize = { width: 540, height: 120 }
): ContainerSize {
  const [size, setSize] = useState<ContainerSize>(fallback);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      // 1x1px 退避領域や非表示時はサイズを壊さない
      if (rect.width < 100 || rect.height < 40) return;
      const nextW = Math.max(220, Math.floor(rect.width));
      const nextH = Math.max(56, Math.floor(rect.height));
      setSize((prev) =>
        prev.width === nextW && prev.height === nextH
          ? prev
          : { width: nextW, height: nextH }
      );
    };

    update();
    if (typeof ResizeObserver === "undefined") return;

    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);

  return size;
}

/** アクティブ経過秒 (sec) を MM:SS 形式で表示する */
export function formatElapsedMmSs(sec: number): string {
  const sTotal = Math.max(0, Math.round(sec));
  const m = Math.floor(sTotal / 60);
  const s = sTotal % 60;
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

/**
 * リアルタイムグラフ用の X 軸レンジを算出する。
 * データ蓄積序盤でも minSpanSec 分の横幅を確保し、左から右へ滑らかに伸びる描画にする。
 */
export function computeRealtimeTimeDomain(
  data: readonly { time: number }[],
  minSpanSec: number = MIN_REALTIME_SPAN_SEC
): { xMin: number; xMax: number } {
  if (data.length === 0) {
    return { xMin: 0, xMax: Math.max(minSpanSec, 120) };
  }
  const xMin = data[0].time;
  const latest = data[data.length - 1].time;
  return {
    xMin,
    xMax: Math.max(xMin + minSpanSec, latest),
  };
}

/**
 * 時系列データを時間ギャップ（一時停止・切断・未検出）で連続セグメントに分割する。
 */
export function splitByTimeGap<T extends { time: number }>(
  points: readonly T[],
  maxGapSec: number = GAP_THRESHOLD_SEC
): T[][] {
  if (points.length === 0) return [];
  const segments: T[][] = [];
  let current: T[] = [points[0]];

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    if (curr.time - prev.time > maxGapSec) {
      segments.push(current);
      current = [curr];
    } else {
      current.push(curr);
    }
  }
  if (current.length > 0) {
    segments.push(current);
  }
  return segments;
}

/**
 * 連続セグメント配列から、欠損区間で途切れる SVG 折れ線パス (M ... L ...) を生成する。
 */
export function buildSegmentedLinePath<T extends { time: number }>(
  segments: readonly (readonly T[])[],
  toX: (t: number) => number,
  toY: (pt: T) => number
): string {
  const parts: string[] = [];
  for (const seg of segments) {
    if (seg.length < 2) continue;
    const cmds = seg.map(
      (pt, idx) =>
        `${idx === 0 ? "M" : "L"}${toX(pt.time).toFixed(1)},${toY(pt).toFixed(1)}`
    );
    parts.push(cmds.join(" "));
  }
  return parts.join(" ");
}

/**
 * 連続セグメント配列から、欠損区間をまたがずに baseY まで閉じる SVG エリアパスを生成する。
 */
export function buildSegmentedAreaPath<T extends { time: number }>(
  segments: readonly (readonly T[])[],
  toX: (t: number) => number,
  toY: (pt: T) => number,
  baseY: number
): string {
  const parts: string[] = [];
  const baseYStr = baseY.toFixed(1);
  for (const seg of segments) {
    if (seg.length < 2) continue;
    const firstX = toX(seg[0].time).toFixed(1);
    const lastX = toX(seg[seg.length - 1].time).toFixed(1);
    const cmds = seg.map(
      (pt, idx) =>
        `${idx === 0 ? "M" : "L"}${toX(pt.time).toFixed(1)},${toY(pt).toFixed(1)}`
    );
    parts.push(`${cmds.join(" ")} L${lastX},${baseYStr} L${firstX},${baseYStr} Z`);
  }
  return parts.join(" ");
}

/**
 * SVG マウス座標を実時間軸 (xMin〜xMax) に変換し、最も時刻が近いデータ点インデックスを返す。
 * 時間欠損や序盤の固定表示幅があってもカーソル位置と吸着点がズレない。
 */
export function resolveNearestIndexByTime<T extends { time: number }>(
  e: React.MouseEvent<SVGSVGElement>,
  svgWidth: number,
  padLeft: number,
  innerWidth: number,
  xMin: number,
  xMax: number,
  data: readonly T[]
): number | null {
  if (data.length === 0) return null;
  const rect = e.currentTarget.getBoundingClientRect();
  if (rect.width <= 0 || innerWidth <= 0) return null;

  const relX = ((e.clientX - rect.left) / rect.width) * svgWidth;
  const ratio = Math.max(0, Math.min(1, (relX - padLeft) / innerWidth));
  const targetTime = xMin + ratio * Math.max(1e-6, xMax - xMin);

  return findNearestIndexForTime(data, targetTime);
}

/**
 * 指定時刻に最も近いデータ点のインデックスを返す（複数グラフのクロスヘア連動にも使用）。
 */
export function findNearestIndexForTime<T extends { time: number }>(
  data: readonly T[],
  targetTime: number | null,
  maxDeltaSec?: number
): number | null {
  if (targetTime === null || data.length === 0) return null;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < data.length; i++) {
    const dist = Math.abs(data[i].time - targetTime);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  if (maxDeltaSec !== undefined && bestDist > maxDeltaSec) {
    return null;
  }
  return bestIdx;
}

/** ホバーツールチップがカード枠外にはみ出さないように左位置 (%) をクランプする */
export function clampTooltipLeftPct(svgX: number, svgWidth: number): number {
  const rawPct = (svgX / Math.max(1, svgWidth)) * 100;
  return Math.max(16, Math.min(84, rawPct));
}
