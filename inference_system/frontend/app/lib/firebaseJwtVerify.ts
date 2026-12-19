// ============================================================
// app/lib/firebaseJwtVerify.ts
// Google 公式 X.509 公開鍵証明書による Firebase ID トークンローカル RS256 検証
// - NEXT_PUBLIC_FIREBASE_API_KEY の HTTP Referer 制限に依存せずサーバー側で完結
// - Cache-Control: max-age に従い公開鍵証明書をキャッシュ
// ============================================================

import { verify as cryptoVerify } from "node:crypto";

const GOOGLE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const CERT_FETCH_TIMEOUT_MS = 10_000;
const CLOCK_SKEW_SEC = 300;

interface CachedCerts {
  certs: Record<string, string>;
  expiresAtMs: number;
}

let cachedCerts: CachedCerts | null = null;

function parseMaxAgeSec(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = /max-age=(\d+)/i.exec(cacheControl);
  if (!match) return 3600;
  const sec = Number.parseInt(match[1], 10);
  return Number.isFinite(sec) && sec > 60 ? sec : 3600;
}

async function fetchGooglePublicCerts(
  forceRefresh = false
): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && cachedCerts.expiresAtMs > now) {
    return cachedCerts.certs;
  }

  const res = await fetch(GOOGLE_CERTS_URL, {
    method: "GET",
    cache: "no-store",
    signal: AbortSignal.timeout(CERT_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Google X.509 certs (HTTP ${res.status})`);
  }
  const certs = (await res.json()) as Record<string, string>;
  const maxAgeSec = parseMaxAgeSec(res.headers.get("cache-control"));
  cachedCerts = {
    certs,
    expiresAtMs: now + maxAgeSec * 1000,
  };
  return certs;
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const json = Buffer.from(segment, "base64url").toString("utf8");
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

export async function verifyFirebaseIdTokenLocally(
  idToken: string,
  projectId: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): Promise<{ uid: string } | { reason: string }> {
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    return { reason: "malformed_jwt" };
  }
  const [headerB64, payloadB64, sigB64] = parts;

  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
  const payload = decodeBase64UrlJson<{
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
  }>(payloadB64);

  if (!header || !payload) {
    return { reason: "invalid_json" };
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    return { reason: "invalid_header" };
  }
  if (payload.aud !== projectId) {
    return { reason: "invalid_audience" };
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    return { reason: "invalid_issuer" };
  }
  if (typeof payload.sub !== "string" || !payload.sub.trim() || payload.sub.length > 128) {
    return { reason: "invalid_subject" };
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSec) {
    return { reason: "token_expired" };
  }
  if (
    typeof payload.iat !== "number" ||
    !Number.isFinite(payload.iat) ||
    payload.iat > nowSec + CLOCK_SKEW_SEC
  ) {
    return { reason: "invalid_iat" };
  }
  if (
    typeof payload.auth_time === "number" &&
    payload.auth_time > nowSec + CLOCK_SKEW_SEC
  ) {
    return { reason: "invalid_auth_time" };
  }

  let certs = await fetchGooglePublicCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    // 鍵ローテーション直後の場合は 1 回だけ強制再取得する
    certs = await fetchGooglePublicCerts(true);
    pem = certs[header.kid];
  }
  if (!pem) {
    return { reason: "unknown_kid" };
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const signature = Buffer.from(sigB64, "base64url");
  const valid = cryptoVerify("RSA-SHA256", signingInput, pem, signature);
  if (!valid) {
    return { reason: "invalid_signature" };
  }

  return { uid: payload.sub.trim() };
}
