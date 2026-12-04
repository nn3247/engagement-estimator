// ============================================================
// tetris/app/components/TetrisApp.tsx
// テトリス生体データ収集アプリケーション メインUIコンポーネント（安定版）
// ============================================================

"use client";

import { useWebcam } from "../hooks/useWebcam";
import { useFaceLandmarker } from "../hooks/useFaceLandmarker";
import { useTetrisMeasurement } from "../hooks/useTetrisMeasurement";
import { UnityPlayer } from "./UnityPlayer";
import type { TetrisGameResult } from "../types";

export function TetrisApp() {
  const { videoRef, isRunning: isCameraRunning, startCamera, error: cameraError } = useWebcam();
  const { faceLandmarkerRef, isReady: isModelReady, error: modelError } = useFaceLandmarker();

  const {
    canvasRef,
    phase,
    status,
    isFaceDetected,
    calibrationTime,
    playTime,
    recordedFramesCount,
    downloadedFileName,
    calibrationStats,
    tetrisResults,
    recordTetrisResult,
    startMeasurement,
    finishMeasurement,
    redownloadCsv,
    downloadMetadataJson,
    startLoop,
  } = useTetrisMeasurement({
    videoRef,
    faceLandmarkerRef,
  });

  const handleTetrisGameOver = (result: TetrisGameResult) => {
    recordTetrisResult(result);
    finishMeasurement();
  };

  const latestTetrisResult =
    tetrisResults.length > 0 ? tetrisResults[tetrisResults.length - 1] : null;

  const handleStartCamera = () => {
    startCamera(() => {
      startLoop();
    });
  };

  const handleStartMeasurement = () => {
    if (!isCameraRunning) {
      alert("先にカメラを起動してください");
      return;
    }
    if (!isModelReady) {
      alert("AIモデルの読み込みが完了するまでお待ちください");
      return;
    }
    startMeasurement();
  };

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  };

  // カメラを画面上に表示するフェーズかどうか
  const isCameraVisible = phase === "idle" || phase === "calibrating";

  return (
    <div className="flex flex-col items-center min-h-screen bg-gray-950 text-white p-4 font-sans select-none">
      {/* 隠しCanvas (ランドマーク & RGB抽出用) */}
      <canvas ref={canvasRef} className="hidden" />

      {/* 
        ★重要: video要素は常にDOMに存在させ、ストリームが途切れないようにする。
        テトリス計測中は 1px × 1px で不可視化し、CPU推論とrPPG計測のみバックグラウンドで継続。
      */}
      <div
        className={
          isCameraVisible
            ? "relative w-full max-w-xl aspect-video bg-black rounded-2xl overflow-hidden border-2 border-gray-800 shadow-xl mb-4"
            : "fixed top-0 left-0 w-[1px] h-[1px] opacity-0 pointer-events-none z-[-1]"
        }
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover"
        />

        {/* カメラ未起動時のプレースホルダー (idle中のみ) */}
        {phase === "idle" && !isCameraRunning && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-gray-900/90 text-gray-400 p-6 text-center">
            <svg
              className="w-14 h-14 mb-2 text-gray-600"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.5"
                d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"
              />
            </svg>
            <p className="text-sm font-semibold text-gray-300">カメラ未起動</p>
            <p className="text-xs text-gray-500">下の「カメラ起動」ボタンを押してください</p>
          </div>
        )}

        {/* 顔認識状態バッジ (idle中) */}
        {phase === "idle" && isCameraRunning && (
          <div
            className={`absolute top-3 left-3 px-3 py-1 rounded-full text-xs font-mono backdrop-blur border ${
              isFaceDetected
                ? "bg-green-950/80 border-green-500 text-green-300"
                : "bg-red-950/80 border-red-500 text-red-300 animate-pulse"
            }`}
          >
            {isFaceDetected ? "✓ 正面顔を検出中" : "✗ 顔が検出されていません"}
          </div>
        )}

        {/* キャリブレーション中のオーバーレイ (5秒間) */}
        {phase === "calibrating" && (
          <div className="absolute inset-0 bg-black/60 backdrop-blur-xs flex flex-col items-center justify-center p-6 text-center z-20">
            <div className="w-14 h-14 rounded-full border-4 border-green-400 border-t-transparent animate-spin mb-3" />
            <h2 className="text-2xl font-black tracking-wide text-white mb-1">
              キャリブレーション中
            </h2>
            <p className="text-sm text-green-200 mb-5 font-medium">
              画面を見て、目を開けたまま自然な姿勢を保ってください
            </p>

            {/* プログレスバー */}
            <div className="w-72 h-3.5 bg-gray-800 rounded-full overflow-hidden border border-gray-700 p-0.5 mb-2">
              <div
                className="h-full bg-gradient-to-r from-green-500 to-emerald-400 rounded-full transition-all duration-100 ease-linear shadow-lg"
                style={{ width: `${((5 - calibrationTime) / 5) * 100}%` }}
              />
            </div>
            <p className="font-mono text-2xl font-bold text-green-400">
              {Math.ceil(calibrationTime)} 秒
            </p>
          </div>
        )}
      </div>

      {/* ヘッダーエリア */}
      <header className="w-full max-w-4xl flex flex-wrap items-center justify-between py-3 px-6 bg-gray-900/90 backdrop-blur border border-gray-800 rounded-2xl mb-3 shadow-lg">
        <div className="flex items-center gap-3">
          <div className="w-3.5 h-3.5 rounded-full bg-blue-500 animate-pulse" />
          <div>
            <h1 className="text-lg font-black tracking-wide bg-gradient-to-r from-blue-400 to-indigo-300 bg-clip-text text-transparent">
              Tetris Data Collector
            </h1>
            <p className="text-[11px] text-gray-400">顔ランドマーク & rPPG 計測システム</p>
          </div>
        </div>

        {/* 状態バッジ & タイマー */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 px-3 py-1 bg-gray-800 border border-gray-700 rounded-full text-xs font-mono">
            <span
              className={`w-2 h-2 rounded-full ${
                phase === "calibrating"
                  ? "bg-green-400 animate-ping"
                  : phase === "playing"
                  ? "bg-red-500 animate-pulse"
                  : phase === "completed"
                  ? "bg-purple-400"
                  : "bg-gray-500"
              }`}
            />
            <span className="font-semibold uppercase tracking-wider text-gray-200">
              {phase === "calibrating"
                ? "キャリブレーション"
                : phase === "playing"
                ? "テトリス計測中"
                : phase === "completed"
                ? "計測完了"
                : "待機中"}
            </span>
          </div>

          {phase === "playing" && (
            <div className="flex items-center gap-2 bg-blue-950/60 border border-blue-800 px-3 py-1 rounded-full text-xs font-mono text-blue-300">
              <span>経過: {formatTime(playTime)}</span>
            </div>
          )}

          <div className="bg-gray-800/80 px-3 py-1 rounded-full text-xs font-mono text-gray-300">
            記録: <span className="text-green-400 font-bold">{recordedFramesCount}</span> frames
          </div>
        </div>
      </header>

      {/* ステータスバー */}
      <div className="w-full max-w-4xl mb-3 flex items-center justify-between px-4 py-1.5 bg-gray-900/60 border border-gray-800 rounded-lg text-xs text-gray-300">
        <div className="flex items-center gap-2">
          <span className="text-blue-400">●</span>
          <span>{status}</span>
        </div>
        {isCameraRunning && (
          <div className="flex items-center gap-2">
            <span>顔認識:</span>
            <span
              className={`px-2 py-0.5 rounded font-bold ${
                isFaceDetected
                  ? "bg-green-950 text-green-400 border border-green-800"
                  : "bg-red-950 text-red-400 border border-red-800 animate-pulse"
              }`}
            >
              {isFaceDetected ? "✓ 正常" : "✗ 外れ"}
            </span>
          </div>
        )}
      </div>

      {/* ── メイン画面切り替え ─────────────────────────────────── */}
      <main
        className={`w-full flex-1 flex flex-col items-center justify-center ${
          phase === "playing" ? "max-w-6xl" : "max-w-4xl"
        }`}
      >
        {/* ── 1. 待機中 (idle) ─────────────────────────────────── */}
        {phase === "idle" && (
          <div className="w-full max-w-xl bg-gray-900/90 border border-gray-800 rounded-2xl p-6 shadow-xl flex flex-col gap-4">
            <div>
              <h2 className="text-base font-bold text-gray-100 mb-2 flex items-center gap-2">
                <span>🎮</span> 実験手順
              </h2>
              <ol className="text-xs text-gray-300 space-y-1.5 list-decimal list-inside bg-gray-950/60 p-3 rounded-xl border border-gray-800/80">
                <li>「カメラ起動」ボタンを押し、映像と顔検出（緑バッジ）を確認します。</li>
                <li>「キャリブレーション開始」を押すと、5秒間のカウントダウンが始まります。</li>
                <li>完了後、自動でテトリスが全画面中央に表示され、計測が開始されます。</li>
                <li>ゲームオーバー（または制限時間到達）時に CSV ファイルがローカルに自動ダウンロードされます。</li>
              </ol>
            </div>

            {/* ボタンエリア */}
            <div className="flex gap-3 pt-2">
              {!isCameraRunning ? (
                <button
                  onClick={handleStartCamera}
                  disabled={!isModelReady}
                  className="flex-1 py-3 bg-blue-600 hover:bg-blue-500 text-white font-bold text-sm rounded-xl shadow-lg shadow-blue-600/20 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                >
                  {!isModelReady ? "AIモデル準備中..." : "📷 カメラを起動する"}
                </button>
              ) : (
                <button
                  onClick={handleStartMeasurement}
                  disabled={!isFaceDetected}
                  className="flex-1 py-3 bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-500 hover:to-amber-500 text-white font-bold text-sm rounded-xl shadow-lg shadow-orange-600/20 disabled:opacity-40 disabled:cursor-not-allowed transition transform active:scale-[0.99] cursor-pointer"
                >
                  {isFaceDetected
                    ? "▶ キャリブレーションを開始する"
                    : "顔をカメラ正面に合わせてください"}
                </button>
              )}
            </div>

            {/* 単体テストリンク（安心の事前動作確認用） */}
            <div className="pt-2 text-center border-t border-gray-800/80">
              <a
                href="/unity/index.html"
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-blue-400 hover:text-blue-300 underline inline-flex items-center gap-1"
              >
                <span>🔗 テトリス単体を別タブで事前確認する</span>
              </a>
            </div>
          </div>
        )}

        {/* ── 2. キャリブレーション中 (calibrating) ───────────── */}
        {phase === "calibrating" && (
          <div className="text-center text-gray-400 text-xs mt-2 animate-pulse">
            5秒後に自動的にテトリスが中央に起動します...
          </div>
        )}

        {/* ── 3. テトリス計測中 (playing) ★中央に大きく表示 ───── */}
        {phase === "playing" && (
          <div className="w-full flex flex-col items-center">
            <div className="w-full flex flex-col lg:flex-row items-center lg:items-start justify-center gap-4">
              {/* 左側：操作方法ガイド（ボタン風キーキャップ表示） */}
              <aside className="w-full max-w-4xl lg:w-56 shrink-0 bg-gray-900/90 border border-gray-800 rounded-2xl p-4 shadow-xl">
                <h2 className="text-xs font-bold text-gray-300 tracking-wider uppercase mb-3 flex items-center gap-2 border-b border-gray-800 pb-2">
                  <span>⌨️</span>
                  <span>操作方法</span>
                </h2>
                <ul className="grid grid-cols-2 lg:grid-cols-1 gap-2.5">
                  <li className="flex items-center justify-between gap-2 bg-gray-950/70 border border-gray-800/80 rounded-xl px-3 py-2.5">
                    <kbd className="inline-flex items-center justify-center min-w-9 h-9 px-2.5 rounded-lg bg-gradient-to-b from-gray-700 to-gray-800 border border-gray-600 border-b-[3px] border-b-gray-950 text-white font-mono font-bold text-sm shadow-md">
                      ↑
                    </kbd>
                    <span className="text-xs font-semibold text-gray-100">回転</span>
                  </li>
                  <li className="flex items-center justify-between gap-2 bg-gray-950/70 border border-gray-800/80 rounded-xl px-3 py-2.5">
                    <div className="flex items-center gap-1.5">
                      <kbd className="inline-flex items-center justify-center min-w-9 h-9 px-2 rounded-lg bg-gradient-to-b from-gray-700 to-gray-800 border border-gray-600 border-b-[3px] border-b-gray-950 text-white font-mono font-bold text-sm shadow-md">
                        ←
                      </kbd>
                      <kbd className="inline-flex items-center justify-center min-w-9 h-9 px-2 rounded-lg bg-gradient-to-b from-gray-700 to-gray-800 border border-gray-600 border-b-[3px] border-b-gray-950 text-white font-mono font-bold text-sm shadow-md">
                        →
                      </kbd>
                    </div>
                    <span className="text-xs font-semibold text-gray-100">移動</span>
                  </li>
                  <li className="flex items-center justify-between gap-2 bg-gray-950/70 border border-gray-800/80 rounded-xl px-3 py-2.5">
                    <kbd className="inline-flex items-center justify-center min-w-9 h-9 px-2.5 rounded-lg bg-gradient-to-b from-gray-700 to-gray-800 border border-gray-600 border-b-[3px] border-b-gray-950 text-white font-mono font-bold text-sm shadow-md">
                      ↓
                    </kbd>
                    <span className="text-xs font-semibold text-gray-100">ソフトドロップ</span>
                  </li>
                  <li className="flex items-center justify-between gap-2 bg-gray-950/70 border border-gray-800/80 rounded-xl px-3 py-2.5">
                    <kbd className="inline-flex items-center justify-center h-9 px-3 rounded-lg bg-gradient-to-b from-gray-700 to-gray-800 border border-gray-600 border-b-[3px] border-b-gray-950 text-white font-mono font-bold text-xs tracking-wide shadow-md">
                      Space
                    </kbd>
                    <span className="text-xs font-semibold text-gray-100">ハードドロップ</span>
                  </li>
                </ul>
              </aside>

              {/* テトリス Canvas (iframeで独立実行・一切の競合なし) */}
              <div className="relative w-full max-w-4xl h-[600px] rounded-2xl overflow-hidden border-2 border-gray-800 bg-black shadow-2xl">
                <UnityPlayer
                  isPlaying={true}
                  onTetrisGameOver={handleTetrisGameOver}
                  onGameOverOrQuit={() => {
                    console.log("[App] Unity終了イベントを検知しました");
                    finishMeasurement();
                  }}
                />

                {/* 顔未検出の警告バー（操作の邪魔にならないよう上部に表示） */}
                {!isFaceDetected && (
                  <div className="absolute top-4 left-1/2 -translate-x-1/2 z-50 pointer-events-none">
                    <div className="bg-red-600/90 text-white px-6 py-2 rounded-full text-xs font-bold animate-pulse shadow-xl border border-red-400 flex items-center gap-2">
                      <span>⚠️</span>
                      <span>顔が認識できません。カメラの正面を向いてください。</span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 計測終了ボタン */}
            <div className="mt-4 flex items-center gap-4">
              <button
                onClick={finishMeasurement}
                className="px-8 py-3 bg-red-600 hover:bg-red-500 text-white font-bold text-sm rounded-xl shadow-lg shadow-red-600/30 transition transform active:scale-95 cursor-pointer"
              >
                ⏹ 計測を終了して保存 (CSVダウンロード)
              </button>
            </div>
          </div>
        )}

        {/* ── 4. 計測完了 (completed) ─────────────────────────── */}
        {phase === "completed" && (
          <div className="w-full max-w-xl bg-gray-900/90 border border-gray-800 rounded-2xl p-8 flex flex-col items-center text-center shadow-2xl">
            <div className="w-16 h-16 bg-green-500/20 border-2 border-green-500 rounded-full flex items-center justify-center text-green-400 text-3xl mb-4">
              ✓
            </div>
            <h2 className="text-xl font-bold text-white mb-1">計測が完了しました！</h2>
            <p className="text-xs text-gray-300 mb-6">
              計測データ（LM座標・RGB値・重心座標）が CSV ファイルとして自動ダウンロードされました。
            </p>

            <div className="w-full bg-gray-950/80 border border-gray-800 rounded-xl p-4 text-left font-mono text-xs space-y-2 mb-6">
              <div className="flex justify-between border-b border-gray-800 pb-1.5">
                <span className="text-gray-500">保存ファイル:</span>
                <span className="text-blue-400 font-bold break-all">{downloadedFileName || "出力済み"}</span>
              </div>
              <div className="flex justify-between border-b border-gray-800 pb-1.5">
                <span className="text-gray-500">記録フレーム数:</span>
                <span className="text-green-400">{recordedFramesCount} frames</span>
              </div>
              <div className="flex justify-between border-b border-gray-800 pb-1.5">
                <span className="text-gray-500">総計測時間:</span>
                <span className="text-gray-200">{formatTime(playTime)}</span>
              </div>
              <div className="flex justify-between border-b border-gray-800 pb-1.5">
                <span className="text-gray-500">キャリブレーション:</span>
                <span className="text-gray-200">
                  {calibrationStats ? `${calibrationStats.durationSec}秒 (${calibrationStats.frameCount} frames)` : "なし"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">テトリス結果 ({tetrisResults.length}回):</span>
                <span className="text-amber-300 text-right">
                  {latestTetrisResult
                    ? `Score ${latestTetrisResult.score} / ${latestTetrisResult.linesCleared} lines / ${latestTetrisResult.playTime}s (${latestTetrisResult.reason})`
                    : "未受信"}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                onClick={redownloadCsv}
                className="px-5 py-2.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 font-semibold text-sm rounded-xl transition cursor-pointer"
              >
                ⬇ CSVを再ダウンロード
              </button>
              <button
                onClick={downloadMetadataJson}
                className="px-5 py-2.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-300 font-semibold text-sm rounded-xl transition cursor-pointer"
              >
                📄 詳細JSONも保存
              </button>
              <button
                onClick={() => window.location.reload()}
                className="px-6 py-2.5 bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm rounded-xl transition cursor-pointer"
              >
                もう一度計測を行う
              </button>
            </div>
          </div>
        )}
      </main>

      {/* エラーアラート */}
      {(cameraError || modelError) && (
        <div className="fixed bottom-4 right-4 bg-red-900/90 border border-red-500 text-white px-4 py-3 rounded-xl text-xs max-w-sm shadow-2xl">
          {cameraError || modelError}
        </div>
      )}
    </div>
  );
}
