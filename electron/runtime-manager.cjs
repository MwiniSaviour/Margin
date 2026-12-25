const net = require("node:net");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { spawn: defaultSpawn, spawnSync } = require("node:child_process");
const { MISSING_RUNTIME_ERROR, friendlySpawnError } = require("./runtime-download.cjs");

const DEFAULT_TIMEOUT = 120_000;
const DEFAULT_IDLE = 30 * 60_000;

function killProcessTree(current, platform = process.platform, spawnSyncImpl = spawnSync) {
  if (!current || current.exitCode != null) return false;
  let killedTree = false;
  if (platform === "win32" && Number.isInteger(current.pid)) {
    try {
      const result = spawnSyncImpl("taskkill", ["/PID", String(current.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killedTree = !result?.error && result?.status === 0;
    } catch { }
  }
  try { current.kill("SIGTERM"); } catch { }
  return killedTree;
}


function binaryPath({ resourcesPath, platform = process.platform, arch = process.arch }) {
  const name = platform === "win32" ? "margin-runtime.exe" : "llama-server";
  return path.join(resourcesPath, "llama-server", `${platform}-${arch}`, name);
}

function buildArgs({ modelPath, mmprojPath, port, token, contextTokens, extraArgs = [], argsPrefix = [] }) {
  return [
    ...argsPrefix,
    "--host", "127.0.0.1",
    "--port", String(port),
    "--model", modelPath,
    ...(mmprojPath ? ["--mmproj", mmprojPath] : []),
    "--ctx-size", String(contextTokens),
    "--api-key", token,
    "--no-webui",
    ...extraArgs,
  ];
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function createRuntimeManager({
  binaryPath: executable = binaryPath({ resourcesPath: process.resourcesPath }),
  modelPath,
  mmprojPath,
  contextTokens = 4096,
  extraArgs = [],
  argsPrefix = [],
  spawn = defaultSpawn,
  exists = fs.existsSync,
  fetch: fetchImpl = globalThis.fetch,
  findPort = freePort,
  token = crypto.randomBytes(24).toString("base64url"),
  pollMs = 250,
  timeoutMs = DEFAULT_TIMEOUT,
  retryDelayMs = 1_000,
  attempts = 3,
  idleMs = DEFAULT_IDLE,
  env = process.env,
  platform = process.platform,
} = {}) {
  let state = "stopped";
  let child = null;
  let baseUrl = "";
  let sessionToken = token;
  let error = "";
  let stderr = "";
  let idleTimer = null;
  let starting = null;

  const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
  const stop = async () => {
    clearIdle();
    const current = child;
    child = null;
    killProcessTree(current, platform);
    state = "stopped";
    baseUrl = "";
    error = "";
  };
  const scheduleIdle = () => {
    clearIdle();
    if (idleMs > 0) idleTimer = setTimeout(() => { void stop(); }, idleMs);
    idleTimer?.unref?.();
  };
  const startAttempt = async (attempt) => {
    state = "starting";
    error = "";
    stderr = "";
    if (!exists(executable)) {
      const cause = friendlySpawnError(Object.assign(new Error(`spawn ${executable} ENOENT`), { code: "ENOENT" }));
      state = "failed";
      error = cause.message;
      throw cause;
    }
    const port = await findPort();
    baseUrl = `http://127.0.0.1:${port}`;
    const args = buildArgs({ modelPath, mmprojPath, port, token: sessionToken, contextTokens, extraArgs, argsPrefix });
    const current = spawn(executable, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env });
    child = current;
    current.stdout?.on?.("data", chunk => { });
    current.on?.("error", cause => {
      const friendly = friendlySpawnError(cause);
      state = "failed";
      error = friendly?.message || "The offline AI runtime could not start.";
      stderr = `${stderr}${error}\n`;
    });
    current.stderr?.on?.("data", chunk => {
      stderr = `${stderr}${String(chunk)}`.slice(-4000);
    });
    current.once?.("exit", code => {
      if (child === current && state === "starting") {
        state = "failed";
        error = stderr.trim() || `The offline AI runtime exited with code ${code}.`;
      }
    });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      if (current.exitCode != null || state === "failed") {
        throw new Error(stderr.trim() || `The offline AI runtime exited with code ${current.exitCode}.`);
      }
      try {
        const response = await fetchImpl(`${baseUrl}/health`, {
          headers: { Authorization: `Bearer ${sessionToken}` },
          signal: AbortSignal.timeout(Math.min(5_000, timeoutMs)),
        });
        if (response.ok) {
          state = "ready";
          error = "";
          scheduleIdle();
          return;
        }
      } catch { }
      await delay(pollMs);
    }
    throw new Error(stderr.trim() || "The offline AI runtime did not become ready in time.");
  };
  return {
    async ensureStarted() {
      if (state === "ready" && child?.exitCode == null) return this.status();
      if (starting) return starting;
      starting = (async () => {
        let last = null;
        for (let attempt = 1; attempt <= attempts; attempt++) {
          try {
            await startAttempt(attempt);
            return this.status();
          } catch (cause) {
            last = cause;
            error = cause instanceof Error ? cause.message : String(cause);
            state = "failed";
            const current = child;
            child = null;
            killProcessTree(current, platform);
            if (attempt < attempts) await delay(retryDelayMs * attempt);
          }
        }
        state = "failed";
        throw new Error(error || last?.message || "The offline AI runtime could not start.");
      })().finally(() => { starting = null; });
      return starting;
    },
    stop,
    touch() { if (state === "ready") scheduleIdle(); },
    status() {
      return { state, baseUrl: state === "ready" ? baseUrl : "", token: sessionToken, modelPath, error, contextTokens };
    },
  };
}

module.exports = { binaryPath, buildArgs, freePort, killProcessTree, createRuntimeManager, DEFAULT_IDLE };
