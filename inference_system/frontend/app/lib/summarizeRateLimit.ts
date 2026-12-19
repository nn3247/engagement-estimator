// ============================================================
// app/lib/summarizeRateLimit.ts
// /api/summarize 向け多層レート制限 + サーバー発行 HMAC 署名セッション管理
// - 分散ストア: Upstash Redis / Vercel KV REST API（単一原子 Lua EVAL）
// - ローカル開発フォールバック: プロセス内インメモリ（同一ロジック）
// - 多層防御: グローバル上限(時間/日次) + IP上限(分/時間/新規セッション)
//            + UID上限(最小15秒間隔/時間/新規セッション) + サーバー発行セッション上限(10回)
// ============================================================

import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

export interface SummarizeRateLimitConfig {
  minIntervalSec: number;
  maxPerSession: number;
  maxPerHourPerUid: number;
  maxNewSessionsPerHourPerUid: number;
  maxPerMinutePerIp: number;
  maxPerHourPerIp: number;
  maxNewSessionsPerHourPerIp: number;
  globalMaxPerHour: number;
  globalMaxPerDay: number;
  sessionTtlSec: number;
  requireDistributed: boolean;
}

export type RateLimitDecision =
  | {
      ok: true;
      remainingInSession: number;
      remainingInHour: number;
      backend: "redis" | "memory";
    }
  | {
      ok: false;
      status: 429 | 503;
      retryAfterSec: number;
      message: string;
      reason: string;
    };

export interface SignedSessionResult {
  sessionId: string;
  isNewSession: boolean;
  setCookieHeader: string | null;
}

const SESSION_COOKIE_NAME_PROD = "__Host-summarize_sid";
const SESSION_COOKIE_NAME_DEV = "summarize_sid";
const SESSION_TTL_SEC = 4 * 60 * 60; // 4時間
const HOUR_SEC = 60 * 60;
const DAY_SEC = 24 * 60 * 60;
const MINUTE_SEC = 60;
const REDIS_TIMEOUT_MS = 3_000;

let fallbackEphemeralSecret: string | null = null;
let hasWarnedMissingDistributed = false;

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getSummarizeRateLimitConfig(): SummarizeRateLimitConfig {
  const reqDistRaw = (process.env.SUMMARIZE_REQUIRE_DISTRIBUTED_RL ?? "false")
    .trim()
    .toLowerCase();
  return {
    minIntervalSec: readPositiveIntEnv("SUMMARIZE_MIN_INTERVAL_SEC", 15),
    maxPerSession: readPositiveIntEnv("SUMMARIZE_MAX_PER_SESSION", 10),
    maxPerHourPerUid: readPositiveIntEnv("SUMMARIZE_MAX_PER_HOUR_PER_UID", 20),
    maxNewSessionsPerHourPerUid: readPositiveIntEnv(
      "SUMMARIZE_MAX_NEW_SESSIONS_PER_HOUR_PER_UID",
      3
    ),
    maxPerMinutePerIp: readPositiveIntEnv("SUMMARIZE_MAX_PER_MIN_PER_IP", 6),
    maxPerHourPerIp: readPositiveIntEnv("SUMMARIZE_MAX_PER_HOUR_PER_IP", 40),
    maxNewSessionsPerHourPerIp: readPositiveIntEnv(
      "SUMMARIZE_MAX_NEW_SESSIONS_PER_HOUR_PER_IP",
      8
    ),
    globalMaxPerHour: readPositiveIntEnv("SUMMARIZE_GLOBAL_MAX_PER_HOUR", 200),
    globalMaxPerDay: readPositiveIntEnv("SUMMARIZE_GLOBAL_MAX_PER_DAY", 600),
    sessionTtlSec: SESSION_TTL_SEC,
    requireDistributed: reqDistRaw === "true" || reqDistRaw === "1",
  };
}

function getSessionCookieName(): string {
  return process.env.NODE_ENV === "production"
    ? SESSION_COOKIE_NAME_PROD
    : SESSION_COOKIE_NAME_DEV;
}

function resolveSessionSecret(): string {
  const explicit = process.env.SUMMARIZE_SESSION_SECRET?.trim();
  if (explicit && explicit.length >= 16) {
    return explicit;
  }
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (anthropicKey) {
    return createHmac("sha256", anthropicKey)
      .update("inference-system:summarize-session-secret:v1")
      .digest("hex");
  }
  if (!fallbackEphemeralSecret) {
    fallbackEphemeralSecret = randomBytes(32).toString("hex");
  }
  return fallbackEphemeralSecret;
}

function signSessionToken(
  sid: string,
  uid: string,
  expSec: number,
  secret: string
): string {
  const payload = `v1|${sid}|${uid}|${expSec}`;
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `v1.${sid}.${expSec}.${sig}`;
}

function verifySessionToken(
  token: string,
  uid: string,
  nowSec: number,
  secret: string
): string | null {
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  const [, sid, expRaw, providedSig] = parts;
  if (!/^[0-9a-f-]{16,64}$/i.test(sid)) return null;
  const expSec = Number.parseInt(expRaw, 10);
  if (!Number.isFinite(expSec) || expSec <= nowSec) return null;

  const expectedSig = createHmac("sha256", secret)
    .update(`v1|${sid}|${uid}|${expSec}`)
    .digest("base64url");

  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }
  return sid;
}

function parseCookieHeader(cookieHeader: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (name) map.set(name, val);
  }
  return map;
}

/**
 * リクエストの HttpOnly HMAC 署名 Cookie からサーバー発行セッション ID を検証する。
 * クライアント送信の body.sessionId は一切信頼しない。
 */
export function resolveOrMintSignedSession(
  cookieHeader: string | null,
  uid: string,
  nowMs: number = Date.now()
): SignedSessionResult {
  const cookieName = getSessionCookieName();
  const cookies = parseCookieHeader(cookieHeader);
  const rawToken = cookies.get(cookieName);
  const secret = resolveSessionSecret();
  const nowSec = Math.floor(nowMs / 1000);

  if (rawToken) {
    const verifiedSid = verifySessionToken(rawToken, uid, nowSec, secret);
    if (verifiedSid) {
      return {
        sessionId: verifiedSid,
        isNewSession: false,
        setCookieHeader: null,
      };
    }
  }

  const newSid = randomUUID();
  const expSec = nowSec + SESSION_TTL_SEC;
  const signedToken = signSessionToken(newSid, uid, expSec, secret);
  const isProd = process.env.NODE_ENV === "production";
  const attrs = [
    `${cookieName}=${signedToken}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${SESSION_TTL_SEC}`,
  ];
  if (isProd) {
    attrs.push("Secure");
  }
  return {
    sessionId: newSid,
    isNewSession: true,
    setCookieHeader: attrs.join("; "),
  };
}

function hashKeyPart(raw: string): string {
  return createHash("sha256").update(raw).digest("hex").slice(0, 24);
}

// ============================================================
// Upstash Redis / Vercel KV REST API（単一原子 Lua EVAL）
// ============================================================

const ATOMIC_RATE_LIMIT_LUA = `
local k_g_hour = KEYS[1]
local k_g_day  = KEYS[2]
local k_ip_min = KEYS[3]
local k_ip_hr  = KEYS[4]
local k_ip_ns  = KEYS[5]
local k_u_int  = KEYS[6]
local k_u_hr   = KEYS[7]
local k_u_ns   = KEYS[8]
local k_sess   = KEYS[9]

local lim_g_hour = tonumber(ARGV[1])
local lim_g_day  = tonumber(ARGV[2])
local lim_ip_min = tonumber(ARGV[3])
local lim_ip_hr  = tonumber(ARGV[4])
local lim_ip_ns  = tonumber(ARGV[5])
local min_int    = tonumber(ARGV[6])
local lim_u_hr   = tonumber(ARGV[7])
local lim_u_ns   = tonumber(ARGV[8])
local lim_sess   = tonumber(ARGV[9])
local is_new_s   = tonumber(ARGV[10])
local sess_ttl   = tonumber(ARGV[11])

local function ttl_or(k, def)
  local t = redis.call('TTL', k)
  if t == nil or t < 1 then return def end
  return t
end

-- 1. Global circuit breaker
local g_day = tonumber(redis.call('GET', k_g_day) or '0')
if g_day >= lim_g_day then
  return {0, 'global_day', ttl_or(k_g_day, 3600), 0, 0}
end
local g_hour = tonumber(redis.call('GET', k_g_hour) or '0')
if g_hour >= lim_g_hour then
  return {0, 'global_hour', ttl_or(k_g_hour, 600), 0, 0}
end

-- 2. Per-UID minimum interval
local u_int_ttl = redis.call('TTL', k_u_int)
if u_int_ttl ~= nil and u_int_ttl > 0 then
  return {0, 'uid_interval', u_int_ttl, 0, 0}
end

-- 3. Per-IP limits (defeats anonymous UID minting)
local ip_min = tonumber(redis.call('GET', k_ip_min) or '0')
if ip_min >= lim_ip_min then
  return {0, 'ip_minute', ttl_or(k_ip_min, 60), 0, 0}
end
local ip_hr = tonumber(redis.call('GET', k_ip_hr) or '0')
if ip_hr >= lim_ip_hr then
  return {0, 'ip_hour', ttl_or(k_ip_hr, 3600), 0, 0}
end
if is_new_s == 1 then
  local ip_ns = tonumber(redis.call('GET', k_ip_ns) or '0')
  if ip_ns >= lim_ip_ns then
    return {0, 'ip_new_session', ttl_or(k_ip_ns, 3600), 0, 0}
  end
end

-- 4. Per-UID hourly & new-session limits
local u_hr = tonumber(redis.call('GET', k_u_hr) or '0')
if u_hr >= lim_u_hr then
  return {0, 'uid_hour', ttl_or(k_u_hr, 3600), 0, 0}
end
if is_new_s == 1 then
  local u_ns = tonumber(redis.call('GET', k_u_ns) or '0')
  if u_ns >= lim_u_ns then
    return {0, 'uid_new_session', ttl_or(k_u_ns, 3600), 0, 0}
  end
end

-- 5. Server-issued session limit
local s_cnt = tonumber(redis.call('GET', k_sess) or '0')
if s_cnt >= lim_sess then
  return {0, 'session_limit', 60, 0, 0}
end

-- All checks passed: atomically increment all counters
local function incr_with_ttl(k, ttl)
  local v = redis.call('INCR', k)
  if v == 1 then
    redis.call('EXPIRE', k, ttl)
  end
  return v
end

incr_with_ttl(k_g_hour, 3600)
incr_with_ttl(k_g_day, 86400)
incr_with_ttl(k_ip_min, 60)
incr_with_ttl(k_ip_hr, 3600)
if is_new_s == 1 then
  incr_with_ttl(k_ip_ns, 3600)
  incr_with_ttl(k_u_ns, 3600)
end
redis.call('SET', k_u_int, '1', 'EX', min_int)
local next_u_hr = incr_with_ttl(k_u_hr, 3600)
local next_s_cnt = incr_with_ttl(k_sess, sess_ttl)

return {1, 'ok', 0, math.max(0, lim_sess - next_s_cnt), math.max(0, lim_u_hr - next_u_hr)}
`;

function formatRejection(
  reason: string,
  retryAfterSec: number,
  cfg: SummarizeRateLimitConfig
): RateLimitDecision {
  const retry = Math.max(1, Math.ceil(retryAfterSec));
  switch (reason) {
    case "uid_interval":
      return {
        ok: false,
        status: 429,
        retryAfterSec: retry,
        reason,
        message: `連続リクエスト制限中です。${retry}秒後に再度お試しください。`,
      };
    case "session_limit":
      return {
        ok: false,
        status: 429,
        retryAfterSec: retry,
        reason,
        message: `1セッションあたりの要約上限（${cfg.maxPerSession}回）に達しました。`,
      };
    case "uid_hour":
      return {
        ok: false,
        status: 429,
        retryAfterSec: retry,
        reason,
        message: `1時間あたりの要約上限（${cfg.maxPerHourPerUid}回）に達しました。時間をおいてお試しください。`,
      };
    case "uid_new_session":
    case "ip_new_session":
      return {
        ok: false,
        status: 429,
        retryAfterSec: retry,
        reason,
        message:
          "短時間に多数の新規セッションが検出されたため一時制限中です。時間をおいてお試しください。",
      };
    case "ip_minute":
    case "ip_hour":
      return {
        ok: false,
        status: 429,
        retryAfterSec: retry,
        reason,
        message:
          "同一ネットワークからのリクエスト上限に達しました。時間をおいて再度お試しください。",
      };
    case "global_hour":
    case "global_day":
      return {
        ok: false,
        status: 429,
        retryAfterSec: retry,
        reason,
        message:
          "現在要約サービスの利用上限に達しているため一時停止しています。時間をおいて再度お試しください。",
      };
    default:
      return {
        ok: false,
        status: 429,
        retryAfterSec: retry,
        reason,
        message: "リクエスト上限に達しました。時間をおいて再度お試しください。",
      };
  }
}

function getDistributedRedisCredentials(): { url: string; token: string } | null {
  const url = (
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");
  const token = (
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    ""
  ).trim();
  if (!url || !token) return null;
  return { url, token };
}

async function runDistributedRateLimit(
  creds: { url: string; token: string },
  params: {
    uid: string;
    clientIp: string;
    sessionId: string;
    isNewSession: boolean;
  },
  cfg: SummarizeRateLimitConfig
): Promise<RateLimitDecision> {
  const uidHash = hashKeyPart(params.uid);
  const ipHash = hashKeyPart(params.clientIp);
  const sidHash = hashKeyPart(params.sessionId);

  const keys = [
    "rl:sum:v1:g:hr",
    "rl:sum:v1:g:day",
    `rl:sum:v1:ip:min:${ipHash}`,
    `rl:sum:v1:ip:hr:${ipHash}`,
    `rl:sum:v1:ip:ns:${ipHash}`,
    `rl:sum:v1:u:int:${uidHash}`,
    `rl:sum:v1:u:hr:${uidHash}`,
    `rl:sum:v1:u:ns:${uidHash}`,
    `rl:sum:v1:s:${sidHash}`,
  ];

  const args = [
    String(cfg.globalMaxPerHour),
    String(cfg.globalMaxPerDay),
    String(cfg.maxPerMinutePerIp),
    String(cfg.maxPerHourPerIp),
    String(cfg.maxNewSessionsPerHourPerIp),
    String(cfg.minIntervalSec),
    String(cfg.maxPerHourPerUid),
    String(cfg.maxNewSessionsPerHourPerUid),
    String(cfg.maxPerSession),
    params.isNewSession ? "1" : "0",
    String(cfg.sessionTtlSec),
  ];

  const res = await fetch(creds.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([
      "EVAL",
      ATOMIC_RATE_LIMIT_LUA,
      String(keys.length),
      ...keys,
      ...args,
    ]),
    cache: "no-store",
    signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Redis REST HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    result?: [number, string, number, number, number];
    error?: string;
  };
  if (data.error || !Array.isArray(data.result) || data.result.length < 5) {
    throw new Error(data.error || "Unexpected Redis EVAL response");
  }

  const [allowed, reason, retrySec, remSession, remHour] = data.result;
  if (allowed !== 1) {
    return formatRejection(String(reason), Number(retrySec), cfg);
  }
  return {
    ok: true,
    remainingInSession: Number(remSession),
    remainingInHour: Number(remHour),
    backend: "redis",
  };
}

// ============================================================
// プロセス内インメモリフォールバック（ローカル開発・Redis未設定時）
// ============================================================

interface MemoryCounter {
  count: number;
  expiresAtMs: number;
}

const memCounters = new Map<string, MemoryCounter>();

function pruneMemoryCounters(nowMs: number): void {
  if (memCounters.size <= 4000) return;
  for (const [k, v] of memCounters.entries()) {
    if (v.expiresAtMs <= nowMs) {
      memCounters.delete(k);
    }
  }
}

function memGet(key: string, nowMs: number): MemoryCounter | null {
  const entry = memCounters.get(key);
  if (!entry) return null;
  if (entry.expiresAtMs <= nowMs) {
    memCounters.delete(key);
    return null;
  }
  return entry;
}

function memIncr(key: string, ttlSec: number, nowMs: number): number {
  const existing = memGet(key, nowMs);
  if (existing) {
    existing.count += 1;
    return existing.count;
  }
  memCounters.set(key, { count: 1, expiresAtMs: nowMs + ttlSec * 1000 });
  return 1;
}

function memTtlSec(key: string, fallbackSec: number, nowMs: number): number {
  const existing = memGet(key, nowMs);
  if (!existing) return fallbackSec;
  return Math.max(1, Math.ceil((existing.expiresAtMs - nowMs) / 1000));
}

function runInMemoryRateLimit(
  params: {
    uid: string;
    clientIp: string;
    sessionId: string;
    isNewSession: boolean;
    nowMs: number;
  },
  cfg: SummarizeRateLimitConfig
): RateLimitDecision {
  const { nowMs } = params;
  pruneMemoryCounters(nowMs);

  const uidHash = hashKeyPart(params.uid);
  const ipHash = hashKeyPart(params.clientIp);
  const sidHash = hashKeyPart(params.sessionId);

  const kGHour = "g:hr";
  const kGDay = "g:day";
  const kIpMin = `ip:min:${ipHash}`;
  const kIpHr = `ip:hr:${ipHash}`;
  const kIpNs = `ip:ns:${ipHash}`;
  const kUInt = `u:int:${uidHash}`;
  const kUHr = `u:hr:${uidHash}`;
  const kUNs = `u:ns:${uidHash}`;
  const kSess = `s:${sidHash}`;

  // 1. Global circuit breaker
  if ((memGet(kGDay, nowMs)?.count ?? 0) >= cfg.globalMaxPerDay) {
    return formatRejection("global_day", memTtlSec(kGDay, HOUR_SEC, nowMs), cfg);
  }
  if ((memGet(kGHour, nowMs)?.count ?? 0) >= cfg.globalMaxPerHour) {
    return formatRejection("global_hour", memTtlSec(kGHour, 600, nowMs), cfg);
  }

  // 2. Per-UID minimum interval
  const uInt = memGet(kUInt, nowMs);
  if (uInt) {
    return formatRejection(
      "uid_interval",
      memTtlSec(kUInt, cfg.minIntervalSec, nowMs),
      cfg
    );
  }

  // 3. Per-IP limits
  if ((memGet(kIpMin, nowMs)?.count ?? 0) >= cfg.maxPerMinutePerIp) {
    return formatRejection("ip_minute", memTtlSec(kIpMin, MINUTE_SEC, nowMs), cfg);
  }
  if ((memGet(kIpHr, nowMs)?.count ?? 0) >= cfg.maxPerHourPerIp) {
    return formatRejection("ip_hour", memTtlSec(kIpHr, HOUR_SEC, nowMs), cfg);
  }
  if (
    params.isNewSession &&
    (memGet(kIpNs, nowMs)?.count ?? 0) >= cfg.maxNewSessionsPerHourPerIp
  ) {
    return formatRejection(
      "ip_new_session",
      memTtlSec(kIpNs, HOUR_SEC, nowMs),
      cfg
    );
  }

  // 4. Per-UID hourly & new-session limits
  if ((memGet(kUHr, nowMs)?.count ?? 0) >= cfg.maxPerHourPerUid) {
    return formatRejection("uid_hour", memTtlSec(kUHr, HOUR_SEC, nowMs), cfg);
  }
  if (
    params.isNewSession &&
    (memGet(kUNs, nowMs)?.count ?? 0) >= cfg.maxNewSessionsPerHourPerUid
  ) {
    return formatRejection(
      "uid_new_session",
      memTtlSec(kUNs, HOUR_SEC, nowMs),
      cfg
    );
  }

  // 5. Server-issued session limit
  if ((memGet(kSess, nowMs)?.count ?? 0) >= cfg.maxPerSession) {
    return formatRejection("session_limit", 60, cfg);
  }

  // Record accepted request
  memIncr(kGHour, HOUR_SEC, nowMs);
  memIncr(kGDay, DAY_SEC, nowMs);
  memIncr(kIpMin, MINUTE_SEC, nowMs);
  memIncr(kIpHr, HOUR_SEC, nowMs);
  if (params.isNewSession) {
    memIncr(kIpNs, HOUR_SEC, nowMs);
    memIncr(kUNs, HOUR_SEC, nowMs);
  }
  memCounters.set(kUInt, {
    count: 1,
    expiresAtMs: nowMs + cfg.minIntervalSec * 1000,
  });
  const nextUHr = memIncr(kUHr, HOUR_SEC, nowMs);
  const nextSess = memIncr(kSess, cfg.sessionTtlSec, nowMs);

  return {
    ok: true,
    remainingInSession: Math.max(0, cfg.maxPerSession - nextSess),
    remainingInHour: Math.max(0, cfg.maxPerHourPerUid - nextUHr),
    backend: "memory",
  };
}

export async function checkAndRecordSummarizeRateLimit(params: {
  uid: string;
  clientIp: string;
  sessionId: string;
  isNewSession: boolean;
  nowMs?: number;
}): Promise<RateLimitDecision> {
  const cfg = getSummarizeRateLimitConfig();
  const nowMs = params.nowMs ?? Date.now();
  const creds = getDistributedRedisCredentials();

  if (creds) {
    try {
      return await runDistributedRateLimit(creds, params, cfg);
    } catch (err) {
      console.error("[/api/summarize] Distributed rate-limit error:", err);
      if (cfg.requireDistributed) {
        return {
          ok: false,
          status: 503,
          retryAfterSec: 30,
          reason: "rate_limit_backend_unavailable",
          message:
            "現在要約サービスを一時利用できません。しばらく経ってから再度お試しください。",
        };
      }
      // 障害時もインメモリ多層上限で安全側に防御する
      return runInMemoryRateLimit({ ...params, nowMs }, cfg);
    }
  }

  if (cfg.requireDistributed) {
    return {
      ok: false,
      status: 503,
      retryAfterSec: 60,
      reason: "distributed_rate_limit_not_configured",
      message:
        "現在要約サービスを一時利用できません。しばらく経ってから再度お試しください。",
    };
  }

  if (process.env.NODE_ENV === "production" && !hasWarnedMissingDistributed) {
    hasWarnedMissingDistributed = true;
    console.warn(
      "[/api/summarize] UPSTASH_REDIS_REST_URL/TOKEN (or KV_REST_API_*) is not configured; falling back to in-memory multi-layer rate limiting."
    );
  }

  return runInMemoryRateLimit({ ...params, nowMs }, cfg);
}

export function _resetInMemoryRateLimitForTests(): void {
  memCounters.clear();
}
