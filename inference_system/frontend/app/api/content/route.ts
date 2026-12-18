// ============================================================
// app/api/content/route.ts
// 利用規約・プライバシーポリシーのマークダウンファイルを返すAPIルート
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";

const ALLOWED_FILES = ["terms", "privacy"] as const;
type AllowedFile = (typeof ALLOWED_FILES)[number];

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function GET(req: NextRequest) {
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
