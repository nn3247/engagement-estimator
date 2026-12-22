import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const SOURCE_UNITY_DIR = path.join(ROOT_DIR, "unity");
const PUBLIC_UNITY_DIR = path.join(ROOT_DIR, "public", "unity");

const GENERATED_FILE_PATTERNS = [
  /\.loader\.js$/,
  /\.data(\.(gz|br))?$/,
  /\.framework\.js(\.(gz|br))?$/,
  /\.wasm(\.(gz|br))?$/,
  /^manifest\.json$/,
];

async function listFiles(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(dir, entry.name);
      const stat = await fs.stat(fullPath);
      files.push({
        name: entry.name,
        fullPath,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      });
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files;
  } catch {
    return [];
  }
}

function findMatchingFile(files, prefix, suffixes) {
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

function resolveBuildFiles(files) {
  const loaderFile = files.find((f) => f.name.endsWith(".loader.js"));
  if (!loaderFile) return null;

  const buildName = loaderFile.name.slice(0, -".loader.js".length);
  const dataFile = findMatchingFile(files, buildName, [
    ".data.br",
    ".data.gz",
    ".data",
  ]);
  const frameworkFile = findMatchingFile(files, buildName, [
    ".framework.js.br",
    ".framework.js.gz",
    ".framework.js",
  ]);
  const wasmFile = findMatchingFile(files, buildName, [
    ".wasm.br",
    ".wasm.gz",
    ".wasm",
  ]);

  const missing = [];
  if (!dataFile) missing.push(`${buildName}.data(.gz|.br)`);
  if (!frameworkFile) missing.push(`${buildName}.framework.js(.gz|.br)`);
  if (!wasmFile) missing.push(`${buildName}.wasm(.gz|.br)`);

  if (missing.length > 0) {
    throw new Error(
      `Unity ビルドに必要なファイルが不足しています: ${missing.join(", ")}`
    );
  }

  return { buildName, loaderFile, dataFile, frameworkFile, wasmFile };
}

async function computeBuildVersion(buildFiles) {
  const hash = crypto.createHash("sha256");
  for (const file of buildFiles) {
    const content = await fs.readFile(file.fullPath);
    hash.update(file.name);
    hash.update(":");
    hash.update(String(file.size));
    hash.update(":");
    hash.update(content);
  }
  return hash.digest("hex").slice(0, 16);
}

async function cleanStalePublicUnityFiles() {
  const existing = await listFiles(PUBLIC_UNITY_DIR);
  for (const file of existing) {
    if (file.name === "index.html") continue;
    if (GENERATED_FILE_PATTERNS.some((re) => re.test(file.name))) {
      await fs.unlink(file.fullPath);
    }
  }
}

async function main() {
  await fs.mkdir(PUBLIC_UNITY_DIR, { recursive: true });

  const sourceFiles = await listFiles(SOURCE_UNITY_DIR);
  let resolved = resolveBuildFiles(sourceFiles);
  let copyFromSource = true;

  if (!resolved) {
    const publicFiles = await listFiles(PUBLIC_UNITY_DIR);
    resolved = resolveBuildFiles(publicFiles);
    copyFromSource = false;
  }

  if (!resolved) {
    throw new Error(
      "tetris/unity または tetris/public/unity に *.loader.js が見つかりません。"
    );
  }

  const { buildName, loaderFile, dataFile, frameworkFile, wasmFile } = resolved;
  const selectedFiles = [loaderFile, dataFile, frameworkFile, wasmFile];

  if (copyFromSource) {
    await cleanStalePublicUnityFiles();
    for (const file of selectedFiles) {
      const destPath = path.join(PUBLIC_UNITY_DIR, file.name);
      await fs.copyFile(file.fullPath, destPath);
    }
  }

  const buildVersion = await computeBuildVersion(selectedFiles);
  const manifest = {
    buildName,
    buildVersion,
    loaderUrl: `/unity/${encodeURIComponent(loaderFile.name)}`,
    dataUrl: `/unity/${encodeURIComponent(dataFile.name)}`,
    frameworkUrl: `/unity/${encodeURIComponent(frameworkFile.name)}`,
    codeUrl: `/unity/${encodeURIComponent(wasmFile.name)}`,
  };

  const manifestPath = path.join(PUBLIC_UNITY_DIR, "manifest.json");
  await fs.writeFile(
    manifestPath,
    JSON.stringify(manifest, null, 2) + "\n",
    "utf-8"
  );

  console.log(
    `[prepare-unity] Prepared "${buildName}" (${buildVersion}) -> public/unity/`
  );
}

main().catch((err) => {
  console.error("[prepare-unity] Error:", err);
  process.exit(1);
});
