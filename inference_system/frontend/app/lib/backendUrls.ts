// ============================================================
// lib/backendUrls.ts
// Cloud Run HTTP (/health) および WebSocket (/ws/infer) URL 解決
// （本番ビルドでは非 localhost への平文 http://・ws:// を自動的に https://・wss:// へ昇格）
// ============================================================

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1";
}

function enforceProductionTls(url: string, protocolKind: "http" | "ws"): string {
  const trimmed = url.replace(/\/+$/, "");
  if (process.env.NODE_ENV !== "production") {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (isLocalHostname(parsed.hostname)) {
      return trimmed;
    }
    if (protocolKind === "http" && parsed.protocol === "http:") {
      parsed.protocol = "https:";
      return parsed.toString().replace(/\/+$/, "");
    }
    if (protocolKind === "ws" && parsed.protocol === "ws:") {
      parsed.protocol = "wss:";
      return parsed.toString().replace(/\/+$/, "");
    }
  } catch {
    // 形式不正時はそのまま返し呼び出し側でエラーハンドリング
  }
  return trimmed;
}

export function getBackendHttpUrl(): string {
  const raw = process.env.NEXT_PUBLIC_BACKEND_HTTP_URL?.trim();
  if (raw) {
    return enforceProductionTls(raw, "http");
  }
  const wsRaw = process.env.NEXT_PUBLIC_BACKEND_WS_URL?.trim();
  if (wsRaw) {
    const derived = wsRaw
      .replace(/^wss:/, "https:")
      .replace(/^ws:/, "http:")
      .replace(/\/ws\/infer\/?$/, "");
    return enforceProductionTls(derived, "http");
  }
  if (process.env.NODE_ENV === "production") {
    console.error(
      "[backendUrls] NEXT_PUBLIC_BACKEND_HTTP_URL / NEXT_PUBLIC_BACKEND_WS_URL is not configured in production."
    );
  }
  return "http://localhost:8080";
}

export function getBackendWsUrl(): string {
  const wsRaw = process.env.NEXT_PUBLIC_BACKEND_WS_URL?.trim();
  if (wsRaw) {
    return enforceProductionTls(wsRaw, "ws");
  }
  const httpUrl = getBackendHttpUrl();
  const wsBase = httpUrl
    .replace(/^https:/, "wss:")
    .replace(/^http:/, "ws:");
  return enforceProductionTls(`${wsBase}/ws/infer`, "ws");
}
