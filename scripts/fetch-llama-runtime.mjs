import { spawnSync } from "node:child_process";
import { createWriteStream, mkdirSync, rmSync, existsSync, readdirSync, statSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const require = createRequire(import.meta.url);
const { assertBundledRuntime } = require("../electron/runtime-download.cjs");

const RELEASE = "b13023";
const assets = {
  "win32-x64": "llama-b13023-bin-win-vulkan-x64.zip",
  "darwin-arm64": "llama-b13023-bin-macos-arm64.tar.gz",
  "darwin-x64": "llama-b13023-bin-macos-x64.tar.gz",
  "linux-x64": "llama-b13023-bin-ubuntu-vulkan-x64.tar.gz",
  "linux-arm64": "llama-b13023-bin-ubuntu-vulkan-arm64.tar.gz",
};

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export function archiveSizeError(actual, expected) {
  if (!Number.isFinite(expected) || expected <= 0 || actual === expected) return null;
  return new Error(`The runtime archive is incomplete: received ${actual} of ${expected} bytes. Check your connection and try again.`);
}

export async function downloadArchive(url, archive, { fetch: fetchImpl = globalThis.fetch, save,
  attempts = 3, backoffMs = 500 } = {}) {
  let last = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetchImpl(url, { redirect: "follow" });
      if (!response.ok || !response.body) throw new Error(`The runtime download returned HTTP ${response.status}.`);
      const expected = Number(response.headers?.get?.("content-length")) || 0;
      const actual = await save(response.body);
      const sizeError = archiveSizeError(actual, expected);
      if (sizeError) throw sizeError;
      return actual;
    } catch (error) {
      last = error;
      if (attempt === attempts) break;
      console.log(`Runtime download attempt ${attempt} failed: ${error.message} Retrying.`);
      rmSync(archive, { force: true });
      await delay(backoffMs * 2 ** (attempt - 1));
    }
  }
  throw last;
}

function findBinary(dir, runtimeName) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      const nested = findBinary(full, runtimeName);
      if (nested) return nested;
    } else if (entry === runtimeName) return full;
  }
  return null;
}

async function main() {
  if (process.env.MARGIN_SKIP_RUNTIME_FETCH === "1") { console.log("Runtime fetch skipped."); return; }
  const key = `${process.platform}-${process.arch}`;
  const asset = assets[key];
  if (!asset) throw new Error(`No llama.cpp runtime asset is mapped for ${key}.`);
  const windows = process.platform === "win32";
  const sourceName = windows ? "llama-server.exe" : "llama-server";
  const runtimeName = windows ? "margin-runtime.exe" : "llama-server";
  const root = path.resolve(import.meta.dirname, "..");
  const target = path.join(root, "build", "llama-server", key);
  const existing = path.join(target, runtimeName);
  if (existsSync(existing) && !process.argv.includes("--force")) {
    console.log(`Runtime already present: ${existing}`);
    return;
  }
  const archive = path.join(tmpdir(), asset);
  const url = `https://github.com/ggml-org/llama.cpp/releases/download/${RELEASE}/${asset}`;

  console.log(`Downloading ${url}`);
  await downloadArchive(url, archive, {
    save: async body => {
      await pipeline(Readable.fromWeb(body), createWriteStream(archive));
      return statSync(archive).size;
    },
  });
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });

  if (windows) {
    const extract = spawnSync("tar", ["-xf", archive, "-C", target, "--exclude", sourceName], { stdio: "inherit" });
    if (extract.status !== 0) throw new Error("Could not extract the runtime archive.");
    const command = [
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      `$zip=[System.IO.Compression.ZipFile]::OpenRead('${archive.replace(/'/g, "''")}')`,
      `$entry=$zip.Entries | Where-Object { $_.FullName -eq '${sourceName}' }`,
      `[System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry,'${path.join(target, runtimeName).replace(/'/g, "''")}',$true)`,
      "$zip.Dispose()",
    ].join("; ");
    const renamed = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", command], { stdio: "inherit" });
    if (renamed.status !== 0) throw new Error("Could not install the renamed Windows runtime.");
  } else {
    const extract = spawnSync("tar", ["-xzf", archive, "-C", target], { stdio: "inherit" });
    if (extract.status !== 0) throw new Error("Could not extract the runtime archive.");
  }

  const found = findBinary(target, runtimeName);
  const missing = `The ${key} llama.cpp release archive has no ${runtimeName}. The offline runtime could not be installed.`;
  if (!found) throw new Error(missing);
  if (path.dirname(found) !== target) {
    for (const entry of readdirSync(path.dirname(found))) {
      renameSync(path.join(path.dirname(found), entry), path.join(target, entry));
    }
    rmSync(path.dirname(found), { recursive: true, force: true });
  }
  const binary = path.join(target, runtimeName);
  if (!existsSync(binary)) throw new Error(missing);
  assertBundledRuntime({ resourcesPath: path.join(root, "build") });
  console.log(`Ready: ${binary}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
