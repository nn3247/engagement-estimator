// ============================================================
// app/data/cnnLecture.ts
// 講義動画 (cnn.mp4) の文字起こし・4択クイズ JSON 静的 import & ヘルパー
// ============================================================

import rawTranscript from "./cnn_transcript.json";
import rawQuizzes from "./cnn_quizzes.json";
import type {
  LectureQuizData,
  LectureQuizItem,
  LectureSection,
  LectureTranscriptData,
  TranscriptSegment,
} from "../types";

export const CNN_TRANSCRIPT_DATA: LectureTranscriptData =
  rawTranscript as LectureTranscriptData;

export const CNN_QUIZ_DATA: LectureQuizData = rawQuizzes as LectureQuizData;

export interface FlatTranscriptEntry {
  sectionId: string;
  sectionTitle: string;
  segment: TranscriptSegment;
}

/** 全セグメントを時刻昇順のフラット配列で返す */
export const CNN_FLAT_TRANSCRIPTS: readonly FlatTranscriptEntry[] =
  CNN_TRANSCRIPT_DATA.sections.flatMap((section) =>
    section.transcripts.map((segment) => ({
      sectionId: section.sectionId,
      sectionTitle: section.title,
      segment,
    }))
  );

/** 指定時刻 (秒) が属するセクションを返す */
export function findSectionAtTime(sec: number): LectureSection | null {
  const clamped = Math.max(0, sec);
  for (const section of CNN_TRANSCRIPT_DATA.sections) {
    if (clamped >= section.startSec && clamped <= section.endSec) {
      return section;
    }
  }
  const sections = CNN_TRANSCRIPT_DATA.sections;
  if (sections.length === 0) return null;
  if (clamped > sections[sections.length - 1].endSec) {
    return sections[sections.length - 1];
  }
  return sections[0];
}

/** クイズの自動出題時刻（秒）を解決する（triggerSec 優先、未指定時は所属 section.endSec） */
export function resolveQuizTriggerSec(quiz: LectureQuizItem): number {
  if (typeof quiz.triggerSec === "number" && Number.isFinite(quiz.triggerSec)) {
    return quiz.triggerSec;
  }
  const section = CNN_TRANSCRIPT_DATA.sections.find(
    (s) => s.sectionId === quiz.sectionId
  );
  return section ? section.endSec : 0;
}

/**
 * 動画冒頭 0:00 〜 currentTimeSec までに該当する文字起こしテキストを連結抽出する
 * （未視聴区間のネタバレを含めない）
 */
export function extractTranscriptUntil(currentTimeSec: number): {
  text: string;
  segmentCount: number;
} {
  const safeSec = Math.max(0, currentTimeSec);
  const lines: string[] = [];
  let lastSectionId = "";
  let segmentCount = 0;

  for (const entry of CNN_FLAT_TRANSCRIPTS) {
    if (entry.segment.startSec > safeSec) {
      break;
    }
    if (entry.sectionId !== lastSectionId) {
      lines.push(`【${entry.sectionTitle}】`);
      lastSectionId = entry.sectionId;
    }
    lines.push(entry.segment.text);
    segmentCount += 1;
  }

  return { text: lines.join("\n"), segmentCount };
}

/**
 * 長尺動画向け入力上限キャップ（12,000文字）と前後分割抽出
 * 超過時: 冒頭 2,000文字 + "\n[...中略...]\n" + 直近 10,000文字
 */
export const MAX_SUMMARIZE_INPUT_CHARS = 12_000;
const HEAD_SLICE_CHARS = 2_000;
const TAIL_SLICE_CHARS = 10_000;

export function capTranscriptForSummary(text: string): {
  text: string;
  truncated: boolean;
} {
  if (text.length <= MAX_SUMMARIZE_INPUT_CHARS) {
    return { text, truncated: false };
  }
  const head = text.slice(0, HEAD_SLICE_CHARS);
  const tail = text.slice(-TAIL_SLICE_CHARS);
  return {
    text: `${head}\n[...中略...]\n${tail}`,
    truncated: true,
  };
}
