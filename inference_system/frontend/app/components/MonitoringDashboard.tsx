// ============================================================
// components/MonitoringDashboard.tsx
// 開発者モード 2カラム固定ダッシュボードビュー
// 左カラム: 講義動画＋カメラ2分割（下部操作バー）+ 集中度スコア（余剰スペースへ拡張）+ Decision Maker 判定結果 + 注意事項
// 右カラム: 縦4段均等 (EAR / 眼球回転角 / 頭部回転角 / 心拍数 BPM)
// ============================================================

"use client";

import React, { useState } from "react";
import type {
  ChartPoint,
  SessionPhase,
  WsPredictionMessage,
} from "../types";
import CameraPreview from "./CameraPreview";
import DecisionMakerPanel from "./DecisionMakerPanel";
import ConcentrationChart from "./charts/ConcentrationChart";
import EarChart from "./charts/EarChart";
import GazeChart from "./charts/GazeChart";
import HeadPoseChart from "./charts/HeadPoseChart";
import HeartRateChart from "./charts/HeartRateChart";

export interface MonitoringDashboardProps {
  stream: MediaStream | null;
  lectureVideoEl: HTMLVideoElement | null;
  phase: SessionPhase;
  isModelReady: boolean;
  isCameraPaused: boolean;
  pauseRemainingSec: number;
  isFaceDetected: boolean;
  calibrationRemainingSec: number;
  warmupElapsedSec: number;
  warmupRequiredSec: number;
  latestPrediction: WsPredictionMessage | null;
  chartHistory: ChartPoint[];
  logCount: number;
  cameraError: string | null;
  serverWarning: string | null;
  errorMessage: string | null;
  onPrepareCamera: () => void;
  onStopCameraPreview: () => void;
  onStartFresh: () => void;
  onRestartWithAutoExport: () => void;
  onPauseStop: () => void;
  onResume: () => void;
}

export default function MonitoringDashboard({
  stream,
  lectureVideoEl,
  phase,
  isModelReady,
  isCameraPaused,
  pauseRemainingSec,
  isFaceDetected,
  calibrationRemainingSec,
  warmupElapsedSec,
  warmupRequiredSec,
  latestPrediction,
  chartHistory,
  logCount,
  cameraError,
  serverWarning,
  errorMessage,
  onPrepareCamera,
  onStopCameraPreview,
  onStartFresh,
  onRestartWithAutoExport,
  onPauseStop,
  onResume,
}: MonitoringDashboardProps) {
  const [syncedHoverTime, setSyncedHoverTime] = useState<number | null>(null);

  return (
    <div
      id="panel-developer"
      role="tabpanel"
      aria-labelledby="tab-developer"
      className="flex-1 min-h-0 w-full max-w-[1600px] mx-auto px-3 sm:px-4 py-2.5 grid grid-cols-1 lg:grid-cols-12 gap-3 lg:overflow-hidden"
    >
      {/* 左カラム (lg:col-span-6): 講義動画+カメラ2分割 / 集中度スコア（拡張） / Decision Maker（コンテンツ高フィット） / 注意事項 */}
      <section className="lg:col-span-6 lg:h-full lg:min-h-0 bg-[#FFFFFF] border border-[#E4E2DC] rounded-[4px] p-3 flex flex-col gap-2 overflow-hidden">
        <CameraPreview
          stream={stream}
          lectureVideoEl={lectureVideoEl}
          phase={phase}
          isModelReady={isModelReady}
          isCameraPaused={isCameraPaused}
          pauseRemainingSec={pauseRemainingSec}
          isFaceDetected={isFaceDetected}
          calibrationRemainingSec={calibrationRemainingSec}
          warmupElapsedSec={warmupElapsedSec}
          warmupRequiredSec={warmupRequiredSec}
          latestPrediction={latestPrediction}
          logCount={logCount}
          cameraError={cameraError}
          serverWarning={serverWarning}
          errorMessage={errorMessage}
          onPrepareCamera={onPrepareCamera}
          onStopCameraPreview={onStopCameraPreview}
          onStartFresh={onStartFresh}
          onRestartWithAutoExport={onRestartWithAutoExport}
          onPauseStop={onPauseStop}
          onResume={onResume}
        />

        <div className="flex-1 min-h-[150px] flex flex-col">
          <ConcentrationChart
            data={chartHistory}
            latestPrediction={latestPrediction}
            syncedHoverTime={syncedHoverTime}
            onHoverTimeChange={setSyncedHoverTime}
          />
        </div>

        <DecisionMakerPanel
          diagnostics={latestPrediction?.decision_diagnostics ?? null}
          phase={phase}
        />

        <div className="shrink-0 border-t border-[#E4E2DC] pt-1.5 text-[11px] leading-tight text-[#57534E] flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5">
          <span>映像は端末内でのみ処理されます。</span>
          <span>スコアは推定値です。</span>
        </div>
      </section>

      {/* 右カラム (lg:col-span-6): 縦4段均等 (EAR / 眼球回転角 / 頭部回転角 / 心拍数 BPM) */}
      <section className="lg:col-span-6 lg:h-full lg:min-h-0 grid grid-cols-1 lg:grid-rows-4 gap-2 lg:overflow-hidden">
        <EarChart
          data={chartHistory}
          syncedHoverTime={syncedHoverTime}
          onHoverTimeChange={setSyncedHoverTime}
        />
        <GazeChart
          data={chartHistory}
          syncedHoverTime={syncedHoverTime}
          onHoverTimeChange={setSyncedHoverTime}
        />
        <HeadPoseChart
          data={chartHistory}
          syncedHoverTime={syncedHoverTime}
          onHoverTimeChange={setSyncedHoverTime}
        />
        <HeartRateChart
          data={chartHistory}
          latestBpm={latestPrediction?.bpm ?? null}
          syncedHoverTime={syncedHoverTime}
          onHoverTimeChange={setSyncedHoverTime}
        />
      </section>
    </div>
  );
}
