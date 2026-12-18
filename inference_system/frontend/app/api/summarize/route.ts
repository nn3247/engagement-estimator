// ============================================================
// app/api/summarize/route.ts
// Claude API によるリアルタイム講義文字起こし要約エンドポイント
// - Firebase ID トークン検証
// - 最小15秒間隔・セッション10回/1時間20回レート制限 (429)
// - 0:00〜currentTime の文字起こし抽出 + 12,000文字前後分割キャップ
// - CLAUDE_MODEL_ID (デフォルト claude-haiku-4-5-20251001)
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import {
  capTranscriptForSummary,
  CNN_TRANSCRIPT_DATA,
  extractTranscriptUntil,
} from "../../data/cnnLecture";

const DEFAULT_CLAUDE_MODEL_ID = "claude-haiku-4-5-20251001";
const MIN_INTERVAL_MS = 15 * 1000;
const MAX_PER_SESSION = 10;
const MAX_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

interface UserRateState {
  lastRequestAt: number;
  hourTimestamps: number[];
  sessionCounts: Map<string, number>;
}

const rateStateMap = new Map<string, UserRateState>();

function cleanupRateStates(now: number): void {
  if (rateStateMap.size <= 2000) return;
  for (const [key, state] of rateStateMap.entries()) {
    if (now - state.lastRequestAt > HOUR_MS) {
      rateStateMap.delete(key);
    }
  }
}

function resolveClientIp(req: NextRequest): string {
  const trustedHeader =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-vercel-forwarded-for")?.split(",").pop() ||
    req.headers.get("x-real-ip");
  if (trustedHeader?.trim()) {
    return trustedHeader.trim();
  }
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }
  return "unknown";
}

async function verifyFirebaseBearerToken(
  req: NextRequest
): Promise<{ uid: string } | { errorResponse: NextResponse }> {
  const authHeader = req.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const idToken = match ? match[1].trim() : "";

  const requireAuthEnv = (process.env.INFERENCE_REQUIRE_AUTH ?? "true")
    .trim()
    .toLowerCase();
  const isLocalBypass =
    process.env.NODE_ENV !== "production" &&
    (requireAuthEnv === "false" || requireAuthEnv === "0");

  const firebaseApiKey =
    process.env.FIREBASE_API_KEY ||
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
    "";

  if (!idToken) {
    if (isLocalBypass || (!firebaseApiKey && process.env.NODE_ENV !== "production")) {
      return { uid: `ip:${resolveClientIp(req)}` };
    }
    return {
      errorResponse: NextResponse.json(
        { error: "Unauthorized: Missing Firebase Bearer token" },
        { status: 401, headers: NO_STORE_HEADERS }
      ),
    };
  }

  if (!firebaseApiKey) {
    if (process.env.NODE_ENV !== "production") {
      return { uid: `ip:${resolveClientIp(req)}` };
    }
    return {
      errorResponse: NextResponse.json(
        { error: "Server misconfiguration: Firebase API key is not configured" },
        { status: 500, headers: NO_STORE_HEADERS }
      ),
    };
  }

  try {
    const verifyRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
        cache: "no-store",
      }
    );
    if (!verifyRes.ok) {
      return {
        errorResponse: NextResponse.json(
          { error: "Unauthorized: Invalid or expired Firebase ID token" },
          { status: 401, headers: NO_STORE_HEADERS }
        ),
      };
    }
    const data = (await verifyRes.json()) as {
      users?: Array<{ localId?: string }>;
    };
    const uid = data.users?.[0]?.localId?.trim();
    if (!uid) {
      return {
        errorResponse: NextResponse.json(
          { error: "Unauthorized: Token does not map to a valid user" },
          { status: 401, headers: NO_STORE_HEADERS }
        ),
      };
    }
    return { uid };
  } catch {
    return {
      errorResponse: NextResponse.json(
        { error: "Failed to verify Firebase ID token" },
        { status: 502, headers: NO_STORE_HEADERS }
      ),
    };
  }
}

function checkAndRecordRateLimit(
  actorKey: string,
  sessionKey: string
):
  | { ok: true; remainingInSession: number; remainingInHour: number }
  | { ok: false; retryAfterSec: number; message: string } {
  const now = Date.now();
  cleanupRateStates(now);

  let state = rateStateMap.get(actorKey);
  if (!state) {
    state = {
      lastRequestAt: 0,
      hourTimestamps: [],
      sessionCounts: new Map<string, number>(),
    };
    rateStateMap.set(actorKey, state);
  }

  // Prune timestamps older than 1 hour
  state.hourTimestamps = state.hourTimestamps.filter(
    (ts) => now - ts < HOUR_MS
  );

  const elapsedSinceLast = now - state.lastRequestAt;
  if (state.lastRequestAt > 0 && elapsedSinceLast < MIN_INTERVAL_MS) {
    const retryAfterSec = Math.ceil((MIN_INTERVAL_MS - elapsedSinceLast) / 1000);
    return {
      ok: false,
      retryAfterSec,
      message: `連続リクエスト制限中です。${retryAfterSec}秒後に再度お試しください。`,
    };
  }

  const currentSessionCount = state.sessionCounts.get(sessionKey) ?? 0;
  if (currentSessionCount >= MAX_PER_SESSION) {
    return {
      ok: false,
      retryAfterSec: 60,
      message: `1セッションあたりの要約上限（${MAX_PER_SESSION}回）に達しました。`,
    };
  }

  if (state.hourTimestamps.length >= MAX_PER_HOUR) {
    const oldest = state.hourTimestamps[0];
    const retryAfterSec = Math.max(
      1,
      Math.ceil((HOUR_MS - (now - oldest)) / 1000)
    );
    return {
      ok: false,
      retryAfterSec,
      message: `1時間あたりの要約上限（${MAX_PER_HOUR}回）に達しました。時間をおいてお試しください。`,
    };
  }

  // Record accepted request
  state.lastRequestAt = now;
  state.hourTimestamps.push(now);
  const nextSessionCount = currentSessionCount + 1;
  state.sessionCounts.set(sessionKey, nextSessionCount);

  return {
    ok: true,
    remainingInSession: MAX_PER_SESSION - nextSessionCount,
    remainingInHour: MAX_PER_HOUR - state.hourTimestamps.length,
  };
}

function formatMmSs(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export async function POST(req: NextRequest) {
  // 1. Firebase Bearer ID token verification
  const authResult = await verifyFirebaseBearerToken(req);
  if ("errorResponse" in authResult) {
    return authResult.errorResponse;
  }

  // 3. Parse request body
  let body: { currentTimeSec?: unknown; sessionId?: unknown };
  try {
    body = (await req.json()) as { currentTimeSec?: unknown; sessionId?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const currentTimeSec = Number(body.currentTimeSec);
  if (!Number.isFinite(currentTimeSec) || currentTimeSec < 0) {
    return NextResponse.json(
      { error: "currentTimeSec must be a non-negative finite number" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const sessionKey =
    typeof body.sessionId === "string" && body.sessionId.trim().length > 0
      ? body.sessionId.trim().slice(0, 64)
      : "default";

  // 4. Extract 0:00..currentTimeSec transcript (no spoiler beyond currentTimeSec)
  const { text: rawTranscript, segmentCount } =
    extractTranscriptUntil(currentTimeSec);
  if (segmentCount === 0 || !rawTranscript.trim()) {
    return NextResponse.json(
      { error: "要約対象となる視聴済み文字起こしがまだありません。" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  // 5. Rate limit check (15s interval / 10 per session / 20 per hour)
  const rateResult = checkAndRecordRateLimit(authResult.uid, sessionKey);
  if (!rateResult.ok) {
    return NextResponse.json(
      { error: rateResult.message },
      {
        status: 429,
        headers: {
          "Retry-After": String(rateResult.retryAfterSec),
          ...NO_STORE_HEADERS,
        },
      }
    );
  }

  // 6. Apply 12,000-character cap (head 2,000 + tail 10,000)
  const { text: cappedTranscript, truncated } =
    capTranscriptForSummary(rawTranscript);

  // 7. Call Anthropic Claude API
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          "サーバーに ANTHROPIC_API_KEY が設定されていないため要約を実行できません。",
      },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const modelId =
    process.env.CLAUDE_MODEL_ID?.trim() || DEFAULT_CLAUDE_MODEL_ID;

  const systemPrompt = [
    "あなたはオンライン講義の学習アシスタントです。",
    "与えられた講義文字起こし（動画開始から現在の再生時刻まで）だけを根拠に、未視聴部分の推測やネタバレを含めず、簡潔に日本語で要約してください。",
    "出力は合計250〜350文字程度に収め、必ず以下の2見出し構成にしてください。",
    "",
    "■ ここまでの要点",
    "・（40字以内の箇条書き 1）",
    "・（40字以内の箇条書き 2）",
    "・（40字以内の箇条書き 3）",
    "",
    "■ 直近のトピック補足",
    "（1〜2文で、直近で説明されていた内容のポイントをわかりやすく補足）",
  ].join("\n");

  const userPrompt = [
    `講義タイトル: ${CNN_TRANSCRIPT_DATA.title}`,
    `現在の再生位置: ${formatMmSs(currentTimeSec)} まで`,
    "",
    "以下が現在位置までの文字起こしです:",
    cappedTranscript,
  ].join("\n");

  try {
    const anthropicRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 600,
        temperature: 0.2,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      }),
      cache: "no-store",
    });

    if (!anthropicRes.ok) {
      const errText = await anthropicRes.text().catch(() => "");
      console.error("[/api/summarize] Anthropic API error:", anthropicRes.status, errText);
      return NextResponse.json(
        { error: `要約APIの呼び出しに失敗しました (HTTP ${anthropicRes.status})` },
        { status: 502, headers: NO_STORE_HEADERS }
      );
    }

    const anthropicJson = (await anthropicRes.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const summaryText = (anthropicJson.content ?? [])
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text?.trim() ?? "")
      .filter(Boolean)
      .join("\n")
      .trim();

    if (!summaryText) {
      return NextResponse.json(
        { error: "要約テキストを生成できませんでした。" },
        { status: 502, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        summary: summaryText,
        model: modelId,
        currentTimeSec,
        charCount: cappedTranscript.length,
        truncated,
        remainingInSession: rateResult.remainingInSession,
        remainingInHour: rateResult.remainingInHour,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    console.error("[/api/summarize] Unexpected error:", err);
    return NextResponse.json(
      { error: "要約処理中に通信エラーが発生しました。" },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
}
