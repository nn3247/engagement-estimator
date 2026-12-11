// ============================================================
// app/api/content/route.ts
// パスワード保護されたマークダウンファイルを返すAPIルート
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";

interface RateLimitRecord {
  count: number;
  resetTime: number;
}

const rateLimitMap = new Map<string, RateLimitRecord>();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_FAILED_ATTEMPTS_PER_WINDOW = 15;

const ALLOWED_FILES = ["terms", "privacy"] as const;
type AllowedFile = (typeof ALLOWED_FILES)[number];

function cleanupExpiredRecords(now: number): void {
  if (rateLimitMap.size <= 5000) return;
  for (const [key, record] of rateLimitMap.entries()) {
    if (now > record.resetTime) {
      rateLimitMap.delete(key);
    }
  }
}

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const record = rateLimitMap.get(ip);
  if (!record || now > record.resetTime) {
    return false;
  }
  return record.count >= MAX_FAILED_ATTEMPTS_PER_WINDOW;
}

function recordFailedAttempt(ip: string): void {
  const now = Date.now();
  cleanupExpiredRecords(now);

  const record = rateLimitMap.get(ip);
  if (!record || now > record.resetTime) {
    rateLimitMap.set(ip, { count: 1, resetTime: now + RATE_LIMIT_WINDOW_MS });
    return;
  }
  record.count += 1;
}

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

function resolveClientIp(req: NextRequest): string {
  // L-3: プロキシ付与ヘッダを優先し、x-forwarded-for は最右端（プロキシ直前）を参照して偽装耐性を高める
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

export async function GET(req: NextRequest) {
  const ip = resolveClientIp(req);

  if (isRateLimited(ip)) {
    return NextResponse.json(
      { error: "Too many failed attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": "60", ...NO_STORE_HEADERS } }
    );
  }

  const clientPassword = req.headers.get("x-experiment-password") || "";
  const correctPassword = process.env.EXPERIMENT_PASSWORD || "";

  if (clientPassword.length > 64) {
    recordFailedAttempt(ip);
    return NextResponse.json(
      { error: "Bad Request: Password exceeds maximum allowed length" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (!correctPassword) {
    return NextResponse.json(
      { error: "Unauthorized: EXPERIMENT_PASSWORD is not configured" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const a = Buffer.from(clientPassword);
  const b = Buffer.from(correctPassword);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    recordFailedAttempt(ip);
    return NextResponse.json(
      { error: "Unauthorized: Invalid password" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  // 認証成功時は失敗カウンタをリセット
  rateLimitMap.delete(ip);

  const { searchParams } = new URL(req.url);
  const file = searchParams.get("file");

  if (file === "all") {
    try {
      const entries = await Promise.all(
        ALLOWED_FILES.map(async (name) => {
          const filePath = path.join(process.cwd(), "content", `${name}.md`);
          const content = await fs.readFile(filePath, "utf-8");
          return [name, content] as const;
        })
      );
      return NextResponse.json(
        { contents: Object.fromEntries(entries) },
        { headers: NO_STORE_HEADERS }
      );
    } catch {
      return NextResponse.json(
        { error: "file not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
  }

  if (!file || !ALLOWED_FILES.includes(file as AllowedFile)) {
    return NextResponse.json(
      { error: "invalid file" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const filePath = path.join(process.cwd(), "content", `${file}.md`);
  try {
    const content = await fs.readFile(filePath, "utf-8");
    return NextResponse.json({ content }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json(
      { error: "file not found" },
      { status: 404, headers: NO_STORE_HEADERS }
    );
  }
}
