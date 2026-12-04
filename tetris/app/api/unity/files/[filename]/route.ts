import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UNITY_DIR = path.resolve(process.cwd(), "unity");

function resolveContentHeaders(filename: string): {
  contentType: string;
  contentEncoding: string | null;
} {
  let contentEncoding: string | null = null;
  let baseName = filename;

  if (filename.endsWith(".gz")) {
    contentEncoding = "gzip";
    baseName = filename.slice(0, -3);
  } else if (filename.endsWith(".br")) {
    contentEncoding = "br";
    baseName = filename.slice(0, -3);
  }

  let contentType = "application/octet-stream";
  if (baseName.endsWith(".wasm")) {
    contentType = "application/wasm";
  } else if (baseName.endsWith(".js")) {
    contentType = "application/javascript; charset=utf-8";
  } else if (baseName.endsWith(".data")) {
    contentType =
      contentEncoding === "gzip" ? "application/gzip" : "application/octet-stream";
  } else if (baseName.endsWith(".json")) {
    contentType = "application/json; charset=utf-8";
  }

  return { contentType, contentEncoding };
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ filename: string }> }
) {
  const { filename } = await context.params;

  if (!filename || filename !== path.basename(filename) || filename.includes("..")) {
    return new Response("Invalid filename", { status: 400 });
  }

  const filePath = path.resolve(UNITY_DIR, filename);
  if (!filePath.startsWith(UNITY_DIR + path.sep)) {
    return new Response("Invalid path", { status: 400 });
  }

  let stat;
  try {
    stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      return new Response("Not found", { status: 404 });
    }
  } catch {
    return new Response("Not found", { status: 404 });
  }

  const { contentType, contentEncoding } = resolveContentHeaders(filename);
  const headers = new Headers();
  headers.set("Content-Type", contentType);
  headers.set("Content-Length", String(stat.size));
  headers.set("Cache-Control", "no-store");
  if (contentEncoding) {
    headers.set("Content-Encoding", contentEncoding);
  }

  const stream = createReadStream(filePath);
  const webStream = Readable.toWeb(stream) as ReadableStream;

  return new Response(webStream, {
    status: 200,
    headers,
  });
}
