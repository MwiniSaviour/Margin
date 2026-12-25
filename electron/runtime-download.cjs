const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const RELEASE = "b13023";
const ASSETS = {
  "win32-x64": "llama-b13023-bin-win-vulkan-x64.zip",
  "darwin-arm64": "llama-b13023-bin-macos-arm64.tar.gz",
  "darwin-x64": "llama-b13023-bin-macos-x64.tar.gz",
  "linux-x64": "llama-b13023-bin-ubuntu-vulkan-x64.tar.gz",
  "linux-arm64": "llama-b13023-bin-ubuntu-vulkan-arm64.tar.gz",
};

const MISSING_RUNTIME_ERROR = "Built-in runtime is missing; reinstall Margin or switch to existing Ollama";
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function runtimeKey(platform, arch) {
  return `${platform}-${arch}`;
}

function runtimeName(platform) {
  return platform === "win32" ? "margin-runtime.exe" : "llama-server";
}

function sourceName(platform) {
  return platform === "win32" ? "llama-server.exe" : "llama-server";
}

function archiveUrl(key) {
  return `https://github.com/ggml-org/llama.cpp/releases/download/${RELEASE}/${ASSETS[key]}`;
}

function userDataRuntimePath({ userData, platform = process.platform, arch = process.arch }) {
  return path.join(userData, "runtime", runtimeKey(platform, arch), runtimeName(platform));
}

function bundledRuntimePath({ resourcesPath, platform = process.platform, arch = process.arch }) {
  return path.join(resourcesPath, "llama-server", runtimeKey(platform, arch), runtimeName(platform));
}

function resolveRuntime({ resourcesPath, userData, platform = process.platform, arch = process.arch, fileSystem = fs }) {
  const packaged = bundledRuntimePath({ resourcesPath, platform, arch });
  if (fileSystem.existsSync(packaged)) return { path: packaged, source: "packaged" };
  if (userData) {
    const local = userDataRuntimePath({ userData, platform, arch });
    if (fileSystem.existsSync(local)) return { path: local, source: "userData" };
  }
  return null;
}

function friendlySpawnError(error) {
  const code = error?.code ?? error?.cause?.code ?? "";
  if (code === "ENOENT" || /ENOENT/i.test(error?.message ?? "")) {
    return Object.assign(new Error(MISSING_RUNTIME_ERROR), { code: "runtime_missing" });
  }
  return error;
}

function archiveSizeError(actual, expected) {
  if (!Number.isFinite(expected) || expected <= 0 || actual === expected) return null;
  return new Error(`The runtime archive is incomplete: received ${actual} of ${expected} bytes. Check your connection and try again.`);
}

async function downloadArchive(url, archive, { fetch: fetchImpl = globalThis.fetch, save,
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
      await delay(backoffMs * 2 ** (attempt - 1));
    }
  }
  throw last;
}

function findBinary(dir, name, fileSystem = fs) {
  for (const entry of fileSystem.readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (fileSystem.statSync(full).isDirectory()) {
      const nested = findBinary(full, name, fileSystem);
      if (nested) return nested;
    } else if (entry === name) return full;
  }
  return null;
}

async function extractArchive({ archive, target, platform = process.platform, arch = process.arch,
  spawnSyncImpl = spawnSync, fileSystem = fs }) {
  const name = runtimeName(platform);
  fileSystem.mkdirSync(target, { recursive: true });
  if (platform === "win32") {
    const extract = spawnSyncImpl("tar", ["-xf", archive, "-C", target, "--exclude", sourceName(platform)], { stdio: "ignore" });
    if (extract?.status !== 0) throw new Error("Could not extract the runtime archive.");
    const command = [
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      `$zip=[System.IO.Compression.ZipFile]::OpenRead('${archive.replace(/'/g, "''")}')`,
      `$entry=$zip.Entries | Where-Object { $_.FullName -eq '${sourceName(platform)}' }`,
      `[System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry,'${path.join(target, name).replace(/'/g, "''")}',$true)`,
      "$zip.Dispose()",
    ].join("; ");
    const renamed = spawnSyncImpl("powershell", ["-NoProfile", "-NonInteractive", "-Command", command], { stdio: "ignore" });
    if (renamed?.status !== 0) throw new Error("Could not install the renamed Windows runtime.");
  } else {
    const extract = spawnSyncImpl("tar", ["-xzf", archive, "-C", target], { stdio: "ignore" });
    if (extract?.status !== 0) throw new Error("Could not extract the runtime archive.");
  }
  const found = findBinary(target, name, fileSystem);
  if (!found) throw new Error(`The llama.cpp archive for ${runtimeKey(platform, arch)} has no ${name}.`);
  if (path.dirname(found) !== target) {
    for (const entry of fileSystem.readdirSync(path.dirname(found))) {
      fileSystem.renameSync(path.join(path.dirname(found), entry), path.join(target, entry));
    }
    fileSystem.rmSync(path.dirname(found), { recursive: true, force: true });
  }
  const binary = path.join(target, name);
  if (!fileSystem.existsSync(binary)) throw new Error(`The llama.cpp archive for ${runtimeKey(platform, arch)} has no ${name}.`);
  return binary;
}

async function ensureUserDataRuntime({ userData, platform = process.platform, arch = process.arch,
  fetch: fetchImpl = globalThis.fetch, download = downloadArchive, extract = extractArchive,
  archiveDir = os.tmpdir(), fileSystem = fs, attempts = 3, backoffMs = 500 } = {}) {
  const target = userDataRuntimePath({ userData, platform, arch });
  if (fileSystem.existsSync(target)) return { path: target, source: "userData" };
  const key = runtimeKey(platform, arch);
  if (!ASSETS[key]) throw new Error(MISSING_RUNTIME_ERROR);
  const archive = path.join(archiveDir, ASSETS[key]);
  try {
    await download(archiveUrl(key), archive, {
      fetch: fetchImpl, attempts, backoffMs,
      save: async body => {
        await pipeline(Readable.fromWeb(body), fileSystem.createWriteStream(archive));
        return fileSystem.statSync(archive).size;
      },
    });
    await extract({ archive, target: path.dirname(target), platform, arch, fileSystem });
  } catch {
    throw new Error(MISSING_RUNTIME_ERROR);
  } finally {
    try { fileSystem.rmSync(archive, { force: true }); } catch { }
  }
  if (!fileSystem.existsSync(target)) throw new Error(MISSING_RUNTIME_ERROR);
  return { path: target, source: "downloaded" };
}

function assertBundledRuntime({ resourcesPath, platform = process.platform, arch = process.arch,
  skip = false, fileSystem = fs } = {}) {
  const target = bundledRuntimePath({ resourcesPath, platform, arch });
  if (skip) return { path: target, skipped: true };
  if (!fileSystem.existsSync(target)) {
    throw new Error(`The bundled ${runtimeName(platform)} binary is missing at ${target}. Run npm run runtime:fetch before building.`);
  }
  return { path: target, skipped: false };
}

module.exports = { RELEASE, ASSETS, MISSING_RUNTIME_ERROR, runtimeKey, runtimeName, sourceName, archiveUrl,
  bundledRuntimePath, userDataRuntimePath, resolveRuntime, friendlySpawnError, archiveSizeError,
  downloadArchive, extractArchive, ensureUserDataRuntime, assertBundledRuntime };
