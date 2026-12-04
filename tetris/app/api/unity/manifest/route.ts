import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UNITY_DIR = path.resolve(process.cwd(), "unity");

type FileEntry = {
  name: string;
  mtimeMs: number;
  size: number;
};

function findMatchingFile(
  files: FileEntry[],
  prefix: string,
  suffixes: string[]
): FileEntry | undefined {
  for (const suffix of suffixes) {
    const exact = files.find((f) => f.name === `${prefix}${suffix}`);
    if (exact) return exact;
  }
  for (const suffix of suffixes) {
    const fallback = files.find((f) => f.name.endsWith(suffix));
    if (fallback) return fallback;
  }
  return undefined;
}

export async function GET() {
  try {
    const dirEntries = await fs.readdir(UNITY_DIR, { withFileTypes: true });
    const fileEntries: FileEntry[] = [];

    for (const entry of dirEntries) {
      if (!entry.isFile()) continue;
      const stat = await fs.stat(path.join(UNITY_DIR, entry.name));
      fileEntries.push({
        name: entry.name,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      });
    }

    // 新しく配置されたビルドを優先
    fileEntries.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const loaderFile = fileEntries.find((f) => f.name.endsWith(".loader.js"));
    if (!loaderFile) {
      return NextResponse.json(
        { error: "unity ディレクトリに *.loader.js が見つかりません。" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const buildName = loaderFile.name.slice(0, -".loader.js".length);

    const dataFile = findMatchingFile(fileEntries, buildName, [
      ".data.br",
      ".data.gz",
      ".data",
    ]);
    const frameworkFile = findMatchingFile(fileEntries, buildName, [
      ".framework.js.br",
      ".framework.js.gz",
      ".framework.js",
    ]);
    const wasmFile = findMatchingFile(fileEntries, buildName, [
      ".wasm.br",
      ".wasm.gz",
      ".wasm",
    ]);

    const missing: string[] = [];
    if (!dataFile) missing.push(`${buildName}.data(.gz|.br)`);
    if (!frameworkFile) missing.push(`${buildName}.framework.js(.gz|.br)`);
    if (!wasmFile) missing.push(`${buildName}.wasm(.gz|.br)`);

    if (missing.length > 0) {
      return NextResponse.json(
        {
          error: `unity ディレクトリに必要なファイルが不足しています: ${missing.join(", ")}`,
        },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const versionSource = [loaderFile, dataFile!, frameworkFile!, wasmFile!]
      .map((f) => `${f.name}:${Math.floor(f.mtimeMs)}:${f.size}`)
      .join("|");
    const buildVersion = crypto
      .createHash("sha256")
      .update(versionSource)
      .digest("hex")
      .slice(0, 16);

    return NextResponse.json(
      {
        buildName,
        buildVersion,
        loaderUrl: `/api/unity/files/${encodeURIComponent(loaderFile.name)}`,
        dataUrl: `/api/unity/files/${encodeURIComponent(dataFile!.name)}`,
        frameworkUrl: `/api/unity/files/${encodeURIComponent(frameworkFile!.name)}`,
        codeUrl: `/api/unity/files/${encodeURIComponent(wasmFile!.name)}`,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[Unity Manifest API] Error:", err);
    return NextResponse.json(
      { error: "unity ディレクトリの読み込みに失敗しました。" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
