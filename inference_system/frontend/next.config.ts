import type { NextConfig } from "next";

function extractOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl?.trim()) return null;
  try {
    return new URL(rawUrl.trim()).origin;
  } catch {
    return null;
  }
}

function buildContentSecurityPolicy(): string {
  const isDev = process.env.NODE_ENV !== "production";
  const connectSources = new Set<string>([
    "'self'",
    "https://identitytoolkit.googleapis.com",
    "https://securetoken.googleapis.com",
    "https://cdn.jsdelivr.net",
    "https://storage.googleapis.com",
    "https://*.run.app",
    "wss://*.run.app",
  ]);

  const httpOrigin = extractOrigin(process.env.NEXT_PUBLIC_BACKEND_HTTP_URL);
  if (httpOrigin) {
    connectSources.add(httpOrigin);
    connectSources.add(
      httpOrigin.replace(/^https:/, "wss:").replace(/^http:/, "ws:")
    );
  }
  const wsOrigin = extractOrigin(process.env.NEXT_PUBLIC_BACKEND_WS_URL);
  if (wsOrigin) {
    connectSources.add(wsOrigin);
    connectSources.add(
      wsOrigin.replace(/^wss:/, "https:").replace(/^ws:/, "http:")
    );
  }
  if (isDev) {
    connectSources.add("http://localhost:*");
    connectSources.add("ws://localhost:*");
    connectSources.add("http://127.0.0.1:*");
    connectSources.add("ws://127.0.0.1:*");
  }

  const scriptSrc = [
    "'self'",
    "'unsafe-inline'",
    "'wasm-unsafe-eval'",
    "https://cdn.jsdelivr.net",
    ...(isDev ? ["'unsafe-eval'"] : []),
  ].join(" ");

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    `connect-src ${Array.from(connectSources).join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

const nextConfig: NextConfig = {
  devIndicators: false,
  async headers() {
    const csp = buildContentSecurityPolicy();
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "Content-Security-Policy",
            value: csp,
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
