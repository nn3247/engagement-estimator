// ============================================================
// app/api/summarize/route.ts
// Claude API によるリアルタイム講義文字起こし要約エンドポイント
// - Firebase ID トークン検証（無効化ユーザー排除・タイムアウト付き）
// - サーバー発行 HMAC 署名 HttpOnly Cookie セッション（クライアント指定 sessionId は不使用）
// - 分散ストア対応（Upstash Redis / Vercel KV）多層レート制限
//   （グローバル上限 + IP上限 + UID上限 + セッション上限）
// - 0:00〜currentTime の静的文字起こし抽出 + 12,000文字前後分割キャップ
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import {
  capTranscriptForSummary,
  CNN_TRANSCRIPT_DATA,
  extractTranscriptUntil,
} from "../../data/cnnLecture";
import { verifyFirebaseIdTokenLocally } from "../../lib/firebaseJwtVerify";
import {
  checkAndRecordSummarizeRateLimit,
  resolveOrMintSignedSession,
} from "../../lib/summarizeRateLimit";

const DEFAULT_CLAUDE_MODEL_ID = "claude-haiku-4-5-20251001";
const MAX_REQUEST_BYTES = 4_096;
const UPSTREAM_TIMEOUT_MS = 15_000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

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
  req: NextRequest,
  clientIp: string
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

  const firebaseProjectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    ""
  ).trim();
  const firebaseApiKey = (
    process.env.FIREBASE_API_KEY ||
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
    ""
  ).trim();

  if (!idToken) {
    if (
      isLocalBypass ||
      (!firebaseProjectId && !firebaseApiKey && process.env.NODE_ENV !== "production")
    ) {
      return { uid: `ip:${clientIp}` };
    }
    return {
      errorResponse: NextResponse.json(
        { error: "認証トークンが必要です。" },
        { status: 401, headers: NO_STORE_HEADERS }
      ),
    };
  }

  // M-2: 優先して Google X.509 公開鍵によるローカル RS256 署名検証を行う
  // （ブラウザ用 API キーの Referer 制限に依存せず高速・安全に検証可能）
  if (firebaseProjectId) {
    try {
      const verified = await verifyFirebaseIdTokenLocally(
        idToken,
        firebaseProjectId
      );
      if ("uid" in verified) {
        return { uid: verified.uid };
      }
      return {
        errorResponse: NextResponse.json(
          { error: "認証トークンが無効または期限切れです。" },
          { status: 401, headers: NO_STORE_HEADERS }
        ),
      };
    } catch (err) {
      console.error("[/api/summarize] Local JWKS token verification failed:", err);
      return {
        errorResponse: NextResponse.json(
          { error: "認証確認中に通信エラーが発生しました。" },
          { status: 502, headers: NO_STORE_HEADERS }
        ),
      };
    }
  }

  if (!firebaseApiKey) {
    if (process.env.NODE_ENV !== "production") {
      return { uid: `ip:${clientIp}` };
    }
    console.error(
      "[/api/summarize] Neither FIREBASE_PROJECT_ID nor FIREBASE_API_KEY is configured in production."
    );
    return {
      errorResponse: NextResponse.json(
        { error: "現在要約機能を利用できません。" },
        { status: 503, headers: NO_STORE_HEADERS }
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
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      }
    );
    if (!verifyRes.ok) {
      return {
        errorResponse: NextResponse.json(
          { error: "認証トークンが無効または期限切れです。" },
          { status: 401, headers: NO_STORE_HEADERS }
        ),
      };
    }
    const data = (await verifyRes.json()) as {
      users?: Array<{ localId?: string; disabled?: boolean }>;
    };
    const user = data.users?.[0];
    const uid = user?.localId?.trim();
    if (!uid || user?.disabled === true) {
      return {
        errorResponse: NextResponse.json(
          { error: "有効な認証ユーザーではありません。" },
          { status: 401, headers: NO_STORE_HEADERS }
        ),
      };
    }
    return { uid };
  } catch (err) {
    console.error("[/api/summarize] Firebase token verification failed:", err);
    return {
      errorResponse: NextResponse.json(
        { error: "認証確認中に通信エラーが発生しました。" },
        { status: 502, headers: NO_STORE_HEADERS }
      ),
    };
  }
}

function formatMmSs(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function buildResponseHeaders(
  base: Record<string, string>,
  setCookieHeader: string | null
): Record<string, string> {
  if (!setCookieHeader) return base;
  return { ...base, "Set-Cookie": setCookieHeader };
}

export async function POST(req: NextRequest) {
  const clientIp = resolveClientIp(req);

  // 1. Content-Length guard against oversized JSON payloads
  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const len = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(len) && len > MAX_REQUEST_BYTES) {
      return NextResponse.json(
        { error: "リクエストサイズが大きすぎます。" },
        { status: 413, headers: NO_STORE_HEADERS }
      );
    }
  }

  // 2. Firebase Bearer ID token verification
  const authResult = await verifyFirebaseBearerToken(req, clientIp);
  if ("errorResponse" in authResult) {
    return authResult.errorResponse;
  }

  // 3. Parse & validate request body (clamp currentTimeSec to lecture duration)
  let rawBodyText: string;
  try {
    rawBodyText = await req.text();
  } catch {
    return NextResponse.json(
      { error: "リクエストの読み取りに失敗しました。" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  if (Buffer.byteLength(rawBodyText, "utf8") > MAX_REQUEST_BYTES) {
    return NextResponse.json(
      { error: "リクエストサイズが大きすぎます。" },
      { status: 413, headers: NO_STORE_HEADERS }
    );
  }

  let body: { currentTimeSec?: unknown };
  try {
    body = JSON.parse(rawBodyText) as { currentTimeSec?: unknown };
  } catch {
    return NextResponse.json(
      { error: "リクエスト形式が不正です。" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const rawCurrentTimeSec = Number(body.currentTimeSec);
  if (!Number.isFinite(rawCurrentTimeSec) || rawCurrentTimeSec < 0) {
    return NextResponse.json(
      { error: "再生時刻の指定が不正です。" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  const currentTimeSec = Math.min(
    rawCurrentTimeSec,
    CNN_TRANSCRIPT_DATA.durationSec
  );

  // 4. Extract 0:00..currentTimeSec transcript (no spoiler beyond currentTimeSec)
  const { text: rawTranscript, segmentCount } =
    extractTranscriptUntil(currentTimeSec);
  if (segmentCount === 0 || !rawTranscript.trim()) {
    return NextResponse.json(
      { error: "要約対象となる視聴済み文字起こしがまだありません。" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  // 5. Server-issued HMAC signed session cookie (ignores client body.sessionId)
  const signedSession = resolveOrMintSignedSession(
    req.headers.get("cookie"),
    authResult.uid
  );

  // 6. Multi-layer distributed rate limit check (Global + IP + UID + Signed Session)
  const rateResult = await checkAndRecordSummarizeRateLimit({
    uid: authResult.uid,
    clientIp,
    sessionId: signedSession.sessionId,
    isNewSession: signedSession.isNewSession,
  });
  if (!rateResult.ok) {
    return NextResponse.json(
      { error: rateResult.message },
      {
        status: rateResult.status,
        headers: {
          "Retry-After": String(rateResult.retryAfterSec),
          ...NO_STORE_HEADERS,
        },
      }
    );
  }

  // 7. Apply 12,000-character cap (head 2,000 + tail 10,000)
  const { text: cappedTranscript, truncated } =
    capTranscriptForSummary(rawTranscript);

  // 8. Call Anthropic Claude API
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    console.error("[/api/summarize] ANTHROPIC_API_KEY is not configured.");
    return NextResponse.json(
      { error: "現在要約機能を利用できません。" },
      {
        status: 503,
        headers: buildResponseHeaders(
          { ...NO_STORE_HEADERS },
          signedSession.setCookieHeader
        ),
      }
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
    const requestBody: Record<string, unknown> = {
      model: modelId,
      max_tokens: 4096,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    };
    if (!modelId.startsWith("claude-haiku-4-5")) {
      requestBody.output_config = { effort: "low" };
    }

    const anthropicRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(requestBody),
      cache: "no-store",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (!anthropicRes.ok) {
      const errText = await anthropicRes.text().catch(() => "");
      console.error(
        "[/api/summarize] Anthropic API error:",
        anthropicRes.status,
        errText
      );
      return NextResponse.json(
        { error: "要約の生成に失敗しました。時間をおいて再度お試しください。" },
        {
          status: 502,
          headers: buildResponseHeaders(
            { ...NO_STORE_HEADERS },
            signedSession.setCookieHeader
          ),
        }
      );
    }

    const anthropicJson = (await anthropicRes.json()) as {
      stop_reason?: string | null;
      usage?: Record<string, unknown>;
      content?: Array<{ type?: string; text?: string }>;
    };
    const summaryText = (anthropicJson.content ?? [])
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text?.trim() ?? "")
      .filter(Boolean)
      .join("\n")
      .trim();

    if (!summaryText) {
      console.error("[/api/summarize] Empty summary text from Anthropic API:", {
        model: modelId,
        stop_reason: anthropicJson.stop_reason ?? null,
        contentTypes: (anthropicJson.content ?? []).map((c) => c.type ?? "unknown"),
        usage: anthropicJson.usage ?? null,
      });
      return NextResponse.json(
        { error: "要約テキストを生成できませんでした。" },
        {
          status: 502,
          headers: buildResponseHeaders(
            { ...NO_STORE_HEADERS },
            signedSession.setCookieHeader
          ),
        }
      );
    }

    return NextResponse.json(
      {
        summary: summaryText,
        currentTimeSec,
        charCount: cappedTranscript.length,
        truncated,
        remainingInSession: rateResult.remainingInSession,
        remainingInHour: rateResult.remainingInHour,
      },
      {
        headers: buildResponseHeaders(
          { ...NO_STORE_HEADERS },
          signedSession.setCookieHeader
        ),
      }
    );
  } catch (err) {
    console.error("[/api/summarize] Unexpected error:", err);
    return NextResponse.json(
      { error: "要約処理中に通信エラーが発生しました。" },
      {
        status: 502,
        headers: buildResponseHeaders(
          { ...NO_STORE_HEADERS },
          signedSession.setCookieHeader
        ),
      }
    );
  }
}
