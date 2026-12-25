const path = require("node:path");
const { app, net } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const modelStore = require("./model-store.cjs");
const { speechModel } = require("./speech-models.cjs");

const RUN_TIMEOUT = 120_000;
const IDLE_MS = 120_000;
const MAX_QUEUE = 8;

const TTS_WORKER = [
  'const { spawn } = require("node:child_process");',
  'let active = null;',
  'let queue = Promise.resolve();',
  'function run(job) {',
  '  return new Promise(resolve => {',
  '    active = spawn(job.exe, job.args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });',
  '    const child = active;',
  '    let stderr = "";',
  '    child.stderr.on("data", chunk => { stderr += String(chunk); });',
  '    child.once("error", error => { active = null; resolve({ id: job.id, error: error.message }); });',
  '    child.once("exit", code => {',
  '      if (active === child) active = null;',
  '      resolve(code === 0 ? { id: job.id } : { id: job.id, error: stderr.trim().split(/\\r?\\n/).slice(-3).join(" ") || "The voice model exited with code " + code });',
  '    });',
  '  }).then(result => process.stdout.write(JSON.stringify(result) + "\\n"));',
  '}',
  'process.stdin.setEncoding("utf8");',
  'let buffer = "";',
  'process.stdin.on("data", chunk => {',
  '  buffer += String(chunk);',
  '  let nl;',
  '  while ((nl = buffer.indexOf("\\n")) >= 0) {',
  '    const line = buffer.slice(0, nl).trim();',
  '    buffer = buffer.slice(nl + 1);',
  '    if (!line) continue;',
  '    let job;',
  '    try { job = JSON.parse(line); } catch { continue; }',
  '    queue = queue.then(() => run(job), () => run(job));',
  '  }',
  '});',
  'process.on("exit", () => { try { active && active.kill(); } catch {} });',
  'process.stdout.write(JSON.stringify({ ready: true }) + "\\n");',
].join("\n");

function binaryName(name, platform = process.platform) {
  if (platform !== "win32") return name;
  return name === "llama-server" ? "margin-runtime.exe" : `${name}.exe`;
}

function binaryPath(root, name, platform = process.platform, arch = process.arch) {
  return path.join(root, "llama-server", `${platform}-${arch}`, binaryName(name, platform));
}

function waitForPrompt(state, start, timeout = RUN_TIMEOUT) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    const check = () => {
      const index = state.buffer.indexOf("\n> ", start);
      if (index >= 0) return resolve(state.buffer.slice(start, index));
      if (state.child.exitCode != null) {
        return reject(new Error(state.stderr.trim().split(/\r?\n/).slice(-2).join(" ") || "The voice model stopped."));
      }
      if (Date.now() > deadline) return reject(new Error("The voice model took too long to answer."));
      setTimeout(check, 50);
    };
    check();
  });
}

function waitForMessage(state, match, timeout = RUN_TIMEOUT) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    state.waiter = { match, resolve, reject, deadline };
    const check = () => {
      const waiter = state.waiter;
      if (!waiter) return;
      let nl;
      while ((nl = state.buffer.indexOf("\n", state.cursor)) >= 0) {
        const line = state.buffer.slice(state.cursor, nl).trim();
        state.cursor = nl + 1;
        if (!line) continue;
        const value = waiter.match(line);
        if (value !== null && value !== undefined && value !== false) {
          state.waiter = null;
          return resolve(value);
        }
      }
      if (state.child.exitCode != null) {
        state.waiter = null;
        return reject(new Error(state.stderr.trim().split(/\r?\n/).slice(-2).join(" ") || "The voice model stopped."));
      }
      if (Date.now() > deadline) {
        state.waiter = null;
        return reject(new Error("The voice model took too long to answer."));
      }
      setTimeout(check, 25);
    };
    check();
  });
}

function createPersistentSession({ spawn: spawnImpl = spawn, command, args, options = {}, ready = async () => {},
  task = async () => {}, idleMs = IDLE_MS, maxQueue = MAX_QUEUE }) {
  let session = null;
  let starting = null;
  let queue = Promise.resolve();
  let pending = 0;

  const resetIdle = state => {
    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
      if (session === state) { session = null; try { state.child.kill(); } catch {} }
    }, idleMs);
    state.idleTimer.unref?.();
  };

  const start = () => {
    if (session) return Promise.resolve(session);
    if (starting) return starting;
    starting = (async () => {
      const child = spawnImpl(command, args, options);
      const state = { child, buffer: "", stderr: "", cursor: 0, waiter: null, idleTimer: null };
      session = state;
      child.stdout.setEncoding?.("utf8");
      child.stderr.setEncoding?.("utf8");
      child.stdout.on("data", chunk => { state.buffer += String(chunk); });
      child.stderr.on("data", chunk => { state.stderr = (state.stderr + String(chunk)).slice(-4000); });
      child.once("error", error => { state.error = error; if (session === state) session = null; });
      child.once("exit", () => {
        if (state.waiter) {
          const waiter = state.waiter;
          state.waiter = null;
          waiter.reject(new Error(state.stderr.trim().split(/\r?\n/).slice(-2).join(" ") || "The voice model stopped."));
        }
        if (session === state) session = null;
      });
      try {
        await ready(state);
      } catch (error) {
        if (session === state) session = null;
        try { child.kill(); } catch {}
        throw error;
      }
      resetIdle(state);
      return state;
    })().finally(() => { starting = null; });
    return starting;
  };

  return {
    get session() { return session; },
    async warm() { await start(); },
    send(payload) {
      if (pending >= maxQueue) return Promise.reject(new Error("The voice queue is full. Please slow down."));
      pending++;
      const work = async () => {
        const state = await start();
        const result = await task(state, payload);
        resetIdle(state);
        return result;
      };
      const result = queue.then(work, work);
      queue = result.then(() => {}, () => {});
      return result.finally(() => { pending--; });
    },
    async stop() {
      const state = session;
      if (!state) return;
      session = null;
      if (state.idleTimer) clearTimeout(state.idleTimer);
      try { state.child.kill(); } catch {}
    },
  };
}

function warmKinds(kind) {
  if (kind === "asr" || kind === "tts") return [kind];
  if (kind === undefined || kind === null || kind === "both") return ["asr", "tts"];
  return [];
}

async function warmSelected(kind, warmers = {}) {
  const kinds = warmKinds(kind);
  if (!kinds.length) return { ok: false, error: "Unknown voice model kind." };
  const errors = [];
  for (const name of kinds) {
    try { await warmers[name]?.(); }
    catch (error) { errors.push(error?.message || "The voice model could not warm up."); }
  }
  return errors.length ? { ok: false, error: errors.join(" ") } : { ok: true };
}

function register(handle, send, { spawn: spawnImpl = spawn, execPath = process.execPath } = {}) {
  const dir = path.join(app.getPath("userData"), "offline-speech");
  const root = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), "build");
  const bin = name => binaryPath(root, name);
  let download = null;

  const status = async kind => {
    const model = speechModel(kind);
    if (!model) return null;
    const states = await Promise.all(model.files.map(file => modelStore.modelStatus(dir, file)));
    const installed = states.every(state => state.state === "ready");
    const damaged = states.some(state => state.state === "damaged");
    return {
      kind, id: model.id, name: model.name, license: model.license, source: model.source,
      installed, state: installed ? "ready" : damaged ? "damaged" : "missing",
      bytes: states.reduce((sum, state) => sum + (state.state === "ready" ? state.bytes : 0), 0),
      totalBytes: model.files.reduce((sum, file) => sum + file.sizeBytes, 0),
    };
  };
  const paths = kind => {
    const model = speechModel(kind);
    return {
      model: modelStore.modelPath(dir, model.files.find(file => file.id === model.runtime.model)),
      mmproj: modelStore.modelPath(dir, model.files.find(file => file.id === model.runtime.mmproj)),
    };
  };

  const asrSession = createPersistentSession({
    spawn: spawnImpl, command: bin("llama-mtmd-cli"),
    args: ["-m", paths("asr").model, "-mm", paths("asr").mmproj, "-c", "4096", "-ngl", "0", "--no-mmproj-offload"],
    options: { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    ready: state => waitForPrompt(state, 0, 180_000),
    task: (state, work) => work(state, line => {
      const start = state.buffer.length;
      state.child.stdin.write(`${line}\n`);
      return waitForPrompt(state, start);
    }),
  });
  const ttsSession = createPersistentSession({
    spawn: spawnImpl, command: execPath, args: ["-e", TTS_WORKER],
    options: { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } },
    ready: state => waitForMessage(state, line => {
      try { return JSON.parse(line).ready ? true : null; } catch { return null; }
    }, 180_000),
    task: async (state, job) => {
      const id = crypto.randomUUID();
      const result = waitForMessage(state, line => {
        try { const message = JSON.parse(line); return message.id === id ? message : null; } catch { return null; }
      });
      state.child.stdin.write(JSON.stringify({ ...job, id }) + "\n");
      const message = await result;
      if (message.error) throw new Error(message.error);
      return message;
    },
  });

  const downloadModel = async kind => {
    const model = speechModel(kind);
    const current = await status(kind);
    if (!model || !current) throw new Error("Unknown voice model.");
    if (current.installed) return { ok: true };
    if (download) return { ok: false, error: "Another voice model is still downloading." };
    const controller = new AbortController();
    download = { kind, controller };
    try {
      let completed = 0;
      for (const file of model.files) {
        const existing = await modelStore.modelStatus(dir, file);
        if (existing.state === "ready") { completed += file.sizeBytes; continue; }
        if (existing.state === "damaged") await modelStore.removeModel(dir, file);
        await modelStore.downloadModel({
          dir, model: file, fetch: (url, options) => net.fetch(url, options), signal: controller.signal,
          onProgress: progress => send("margin:speech-progress", {
            kind, file: file.id, at: completed + progress.at, total: current.totalBytes,
          }),
        });
        completed += file.sizeBytes;
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: controller.signal.aborted ? "Download cancelled." : error?.message || "The voice model could not be downloaded." };
    } finally {
      if (download?.controller === controller) download = null;
    }
  };

  handle("margin:speech-status", async () => ({ asr: await status("asr"), tts: await status("tts") }));
  handle("margin:speech-download", async (_event, kind) => {
    try { return await downloadModel(kind); }
    catch (error) { return { ok: false, error: error?.message || "The voice model could not be downloaded." }; }
  });
  handle("margin:speech-cancel", async () => {
    download?.controller.abort();
    download = null;
    return { ok: true };
  });
  handle("margin:speech-remove", async (_event, kind) => {
    const model = speechModel(kind);
    if (!model) return { ok: false, error: "Unknown voice model." };
    for (const file of model.files) await modelStore.removeModel(dir, file);
    return { ok: true };
  });
  handle("margin:speech-warm", async (_event, kind) => warmSelected(kind, {
    asr: () => asrSession.warm(), tts: () => ttsSession.warm(),
  }));
  handle("margin:speech-stop", async () => {
    await Promise.all([asrSession.stop(), ttsSession.stop()]);
    return { ok: true };
  });
  handle("margin:speech-transcribe", async (_event, wav) => {
    if (typeof wav !== "string" || wav.length < 32 || wav.length > 24_000_000) return { ok: false, error: "Invalid audio." };
    const current = await status("asr");
    if (!current?.installed) return { ok: false, error: "Download the offline voice model to use voice input.", code: "missing" };
    const file = path.join(app.getPath("temp"), `margin-voice-${crypto.randomUUID()}.wav`);
    try {
      await fs.writeFile(file, Buffer.from(wav, "base64"));
      const text = await asrSession.send(async (state, command) => {
        await command("/clear");
        await command(`/audio ${file}`);
        const output = await command("Transcribe this audio.");
        const clean = output.replace(/\x1b\[[0-9;]*m/g, "");
        const marker = clean.lastIndexOf("<asr_text>");
        return marker < 0 ? "" : clean.slice(marker + "<asr_text>".length).replace(/\[end of text\]/gi, "").trim();
      });
      return text ? { ok: true, text } : { ok: false, error: "No speech was detected." };
    } catch (error) {
      return { ok: false, error: error?.message || "Voice input could not transcribe the audio." };
    } finally {
      await fs.rm(file, { force: true }).catch(() => {});
    }
  });
  handle("margin:speech-speak", async (_event, text) => {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "Nothing to speak." };
    const current = await status("tts");
    if (!current?.installed) return { ok: false, error: "Download the offline voice model to hear replies.", code: "missing" };
    const file = path.join(app.getPath("temp"), `margin-speech-${crypto.randomUUID()}.wav`);
    try {
      const { model, mmproj } = paths("tts");
      await ttsSession.send({ exe: bin("llama-tts"), args: [
        "-m", model, "-mm", mmproj, "-p", text.slice(0, 8000), "--tts-voice", "af_heart",
        "-c", "512", "-ngl", "0", "--no-mmproj-offload", "-o", file,
      ] });
      const audio = Buffer.from(await fs.readFile(file)).toString("base64");
      return { ok: true, audio, mime: "audio/wav" };
    } catch (error) {
      return { ok: false, error: error?.message || "The reply could not be spoken." };
    } finally {
      await fs.rm(file, { force: true }).catch(() => {});
    }
  });

  app.once("before-quit", () => {
    void asrSession.stop();
    void ttsSession.stop();
  });
}

module.exports = { register, binaryName, binaryPath, createPersistentSession, warmKinds, warmSelected };
