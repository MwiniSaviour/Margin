// Ask-AI providers, run in the main process so credentials never reach the page.
//
// - ChatGPT: OpenAI's "Sign in with ChatGPT" for open-source apps (OAuth 2.0 + PKCE with a loopback
//   redirect). Requests use the person's own ChatGPT plan through the public Responses API.
//   https://developers.openai.com/siwc/token-sharing-open-source/sign-in
// - Claude: the person's own, unmodified Claude Code CLI, signed in with their Claude subscription
//   through Anthropic's own flow. Margin never sees or stores Claude credentials; it runs `claude -p`
//   with every tool disabled and reads the streamed answer.
const { app, net, safeStorage, session: sessions, shell } = require("electron");
const { spawn, execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chatRequest, claudePrompt, validResponseFormat, validOutputTokens, OUTPUT_LIMIT_MESSAGE, logFinish } = require("./ai-prompt.cjs");
const { cloudDocument } = require("./cloud-context.cjs");
const { createOpenRouter } = require("./openrouter.cjs");
const { createGemini } = require("./gemini.cjs");
const { createAgy } = require("./agy.cjs");
const { createCustomEndpoint } = require("./custom-endpoint.cjs");
const { createWebSearchConfig } = require("./web-search.cjs");
const { createLocalRuntime, isLoopback, localBudget } = require("./local-runtime.cjs");
const { imageUnsupported, IMAGE_UNSUPPORTED } = require("./chat-completions.cjs");
const { createRuntimeManager } = require("./runtime-manager.cjs");
const { MISSING_RUNTIME_ERROR, resolveRuntime, ensureUserDataRuntime, friendlySpawnError } = require("./runtime-download.cjs");
const modelCatalog = require("./model-catalog.cjs");
const modelStore = require("./model-store.cjs");
const { createHfClient, validModelId, isOllamaLibraryId } = require("./hf.cjs");
const { guardSession, resolveDestination } = require("./network.cjs");
const { claudeChildPath, findClaude: lookUpClaude } = require("./claude-path.cjs");
const { findAgy } = require("./agy-path.cjs");

const AUTH_ISSUER = "https://auth.openai.com";
const AUTHORIZE_URL = "https://auth.openai.com/api/accounts/authorize";
const TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";
const API = "https://api.openai.com/v1";
const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const USAGE_URL = "https://chatgpt.com/settings/usage";
const REFRESH_FAILURES = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
  "refresh_token_invalidated", "refresh_token_reused"]);

const dir = () => path.join(app.getPath("userData"), "ai");
const file = (name) => path.join(dir(), name);
const openRouter = createOpenRouter({ net, safeStorage, file, writeAtomic });
const gemini = createGemini({ net, safeStorage, file, writeAtomic });
const agy = createAgy({
  dir,
  findExe: () => findAgy({ platform: process.platform, home: os.homedir(), localAppData: process.env.LOCALAPPDATA, envPath: process.env.PATH }),
});
// Set by register(): main.cjs owns the window, so it shows the local-address question.
let confirmLocalAddress = async () => false;
const customEndpoint = createCustomEndpoint({ fetch: endpointFetch, resolve: (url) => resolveDestination(url, sessions.defaultSession),
  confirmLocal: (url, addresses) => confirmLocalAddress(url, addresses), safeStorage, file, writeAtomic });
// Same guarded fetch and approval prompt as custom endpoints: a local search address is never used silently.
const webSearch = createWebSearchConfig({ fetch: endpointFetch, resolve: (url) => resolveDestination(url, sessions.defaultSession),
  confirmLocal: (url, addresses) => confirmLocalAddress(url, addresses), safeStorage, file, writeAtomic });
const b64url = (buf) => Buffer.from(buf).toString("base64url");

function writeAtomic(name, contents) {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file(name) + ".tmp", contents, { mode: 0o600 });
  fs.renameSync(file(name) + ".tmp", file(name));
}

function readSelectedModel() {
  try {
    const stored = JSON.parse(fs.readFileSync(file("offline-selected-model.json"), "utf8"));
    return typeof stored?.id === "string" ? stored.id : "";
  } catch { return ""; }
}

function writeSelectedModel(id) {
  writeAtomic("offline-selected-model.json", JSON.stringify({ id }));
}

// ── Custom endpoints ───────────────────────────────────────────────────────────────────────
// Each request gets its own in-memory session behind network.cjs's guard, the one URL downloads use: Margin connects
// to the addresses it resolved itself, and reaches this computer or the local network only at the origin and
// addresses the person approved. A plain http address can't reach anywhere else, even if its name later resolves to
// a public address. The guard closes once the answer has been read.
async function endpointFetch(url, options, approvedLocal) {
  const ses = sessions.fromPartition(`margin-endpoint-${crypto.randomUUID()}`); // in-memory only
  const guard = await guardSession(ses, sessions.defaultSession, approvedLocal, app, { localOnly: url.startsWith("http:") });
  let response;
  try { response = await ses.fetch(url, options); }
  catch (error) {
    guard.close();
    if (guard.refusedLocal()) throw Object.assign(new Error("Local address not approved"), { code: "local_refused" });
    if (guard.refusedPublic()) throw Object.assign(new Error("Plain http to a public address"), { code: "public_refused" });
    throw error;
  }
  if (!response.body) { guard.close(); return response; }
  const reader = response.body.getReader();
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) { guard.close(); controller.close(); } else controller.enqueue(value);
      } catch (error) { guard.close(); controller.error(error); }
    },
    cancel(reason) { guard.close(); return reader.cancel(reason); },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

// ── ChatGPT credentials (encrypted with Windows' per-user data protection) ──────────────────
function loadHost() {
  try {
    const host = JSON.parse(fs.readFileSync(file("chatgpt-host.json"), "utf8"));
    if (typeof host.hostId === "string") return host;
  } catch {}
  const host = { hostId: `urn:uuid:${crypto.randomUUID()}`, clientId: null, welcomeSeen: false };
  writeAtomic("chatgpt-host.json", JSON.stringify(host));
  return host;
}
function saveHost(host) {
  writeAtomic("chatgpt-host.json", JSON.stringify(host));
}

// Linux without a keyring "encrypts" with a key that is the same on every computer. That protects nothing.
// (The OpenRouter key is refused in that case too: see openrouter.cjs.)
const hardcodedKey = () => process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text";
const canProtectSession = async () => (await safeStorage.isAsyncEncryptionAvailable()) && !hardcodedKey();

let session = null; // { accessToken, refreshToken, idToken, expiresAt, scopes, email, name }
async function loadSession() {
  if (session) return session;
  try {
    if (!fs.existsSync(file("chatgpt-session.bin")) || !(await safeStorage.isAsyncEncryptionAvailable())) return null;
    if (hardcodedKey()) {
      // Saved under the shared key by an earlier version, or unreadable without the keyring: don't leave it on disk.
      fs.rmSync(file("chatgpt-session.bin"), { force: true });
      return null;
    }
    const { result } = await safeStorage.decryptStringAsync(fs.readFileSync(file("chatgpt-session.bin")));
    session = JSON.parse(result);
  } catch { session = null; }
  return session;
}
async function saveSession(next) {
  session = next;
  if (!next) {
    try { fs.rmSync(file("chatgpt-session.bin"), { force: true }); } catch {}
    return;
  }
  // Without OS encryption, keep the session in memory only (sign in again next launch).
  if (await canProtectSession()) writeAtomic("chatgpt-session.bin", await safeStorage.encryptStringAsync(JSON.stringify(next)));
}

async function postForm(url, params) {
  const response = await net.fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params).toString(),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { ok: response.ok, status: response.status, json, text };
}

let openIdConfig = null;
async function getOpenIdConfig() {
  if (openIdConfig) return openIdConfig;
  const response = await net.fetch(`${AUTH_ISSUER}/.well-known/openid-configuration`, { redirect: "error" });
  if (!response.ok) throw new Error("Couldn't reach OpenAI's sign-in service.");
  const config = await response.json();
  const endpoints = [config.jwks_uri];
  if (config.revocation_endpoint != null) endpoints.push(config.revocation_endpoint);
  for (const value of endpoints) {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== AUTH_ISSUER || url.username || url.password) {
      throw new Error("Unexpected sign-in configuration.");
    }
  }
  openIdConfig = config;
  return openIdConfig;
}

/** Verifies the ID token's RS256 signature and claims; returns its payload. */
async function verifyIdToken(idToken, clientId, nonce) {
  const parts = String(idToken).split(".");
  if (parts.length !== 3) throw new Error("Unexpected sign-in token.");
  const [h, p, sig] = parts;
  const header = JSON.parse(Buffer.from(h, "base64url").toString());
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  const config = await getOpenIdConfig();
  const jwks = await (await net.fetch(config.jwks_uri, { redirect: "error" })).json();
  const jwk = jwks.keys?.find((k) => k.kid === header.kid);
  if (!jwk || header.alg !== "RS256") throw new Error("Unexpected sign-in token.");
  const valid = crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(sig, "base64url"));
  const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const authorizedParty = audience.length > 1 ? payload.azp === clientId : payload.azp === undefined || payload.azp === clientId;
  if (!valid || payload.iss !== AUTH_ISSUER || !audience.includes(clientId) || !authorizedParty || payload.nonce !== nonce
    || !Number.isFinite(payload.exp) || payload.exp * 1000 < Date.now()) {
    throw new Error("The sign-in response couldn't be verified. Please try again.");
  }
  return payload;
}

const CALLBACK_PAGE = `<!doctype html><meta charset="utf-8"><title>Margin</title>
<body style="font:16px system-ui;display:grid;place-items:center;height:90vh;color:#222">
<p>You can close this tab and return to Margin.</p></body>`;

let signInInProgress = null;
// The page of the sign-in that is waiting for the browser, kept so it can be opened again.
let signInPage = null;

async function signInChatGPT() {
  if (signInInProgress) {
    // Asked again while waiting: the browser tab was probably closed. Without this, nothing could reopen it
    // until the wait timed out.
    if (signInPage) void shell.openExternal(signInPage).catch(() => {});
    return signInInProgress;
  }
  signInInProgress = (async () => {
    const host = loadHost();
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
    const state = b64url(crypto.randomBytes(24));
    const nonce = b64url(crypto.randomBytes(24));

    // Loopback redirect on 127.0.0.1; only the port may differ between sign-ins.
    const server = http.createServer();
    const callback = new Promise((resolve, reject) => {
      server.on("request", (req, res) => {
        try {
          const url = new URL(req.url, "http://127.0.0.1");
          // Only a response carrying this attempt's state counts; anything else is ignored, so stray
          // requests from other local software or web pages can't end the sign-in.
          if (url.pathname !== "/auth/callback" || url.searchParams.get("state") !== state) { res.writeHead(404).end(); return; }
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(CALLBACK_PAGE);
          if (url.searchParams.get("error")) return reject(new Error(url.searchParams.get("error") === "access_denied" ? "Sign-in was cancelled." : "ChatGPT sign-in failed."));
          resolve(url.searchParams);
        } catch {
          // A malformed request line shouldn't be able to take the app down.
          res.writeHead(400).end();
        }
      });
    });
    callback.catch(() => {}); // handled by the race below; avoids an early unhandled rejection
    let waitTimer;
    try {
      let listenTimer;
      await new Promise((resolve, reject) => {
        let fellBack = false;
        server.on("error", (error) => {
          // Port 1455 is the documented default; any free loopback port also works.
          if (!fellBack && error.code === "EADDRINUSE") { fellBack = true; server.listen(0, "127.0.0.1", resolve); }
          else reject(new Error("Couldn't start sign-in."));
        });
        server.listen(1455, "127.0.0.1", resolve);
        listenTimer = setTimeout(() => reject(new Error("Couldn't start sign-in.")), 5000);
      }).finally(() => clearTimeout(listenTimer));
      const redirectUri = `http://127.0.0.1:${server.address().port}/auth/callback`;
      const timeout = new Promise((_, reject) => {
        waitTimer = setTimeout(() => reject(new Error("Sign-in timed out. Please try again.")), 5 * 60_000);
      });
      timeout.catch(() => {});

      const params = {
        response_type: "code",
        client_id: host.clientId || "dynamic_agent_client",
        redirect_uri: redirectUri,
        scope: SCOPES,
        resource: API,
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: "S256",
        ext_agent_host_id: host.hostId,
      };
      if (!host.clientId) params.agent_name_hint = "Margin";
      signInPage = `${AUTHORIZE_URL}?${new URLSearchParams(params)}`;
      await shell.openExternal(signInPage);

      const query = await Promise.race([callback, timeout]);
      signInPage = null; // answered: the page has done its job
      const clientId = host.clientId || query.get("client_id");
      if (!clientId) throw new Error("ChatGPT didn't finish registering Margin. Please try again.");
      // Keep the issued client ID for every later sign-in on this computer, even if the rest fails.
      if (!host.clientId) saveHost({ ...host, clientId });
      const exchange = await postForm(TOKEN_URL, {
        grant_type: "authorization_code", client_id: clientId, code: query.get("code"), code_verifier: verifier, redirect_uri: redirectUri, resource: API,
      });
      if (!exchange.ok || !exchange.json?.access_token) throw new Error("ChatGPT sign-in failed. Please try again.");
      const tokens = exchange.json;
      const claims = await verifyIdToken(tokens.id_token, clientId, nonce);
      const scopes = String(tokens.scope || query.get("scope") || "").split(/[\s+]+/);
      if (!scopes.includes("chatgpt.tokens.use.direct")) {
        throw new Error("ChatGPT plan usage wasn't granted. Sign in again and allow Margin to use your plan.");
      }
      await saveSession({
        accessToken: tokens.access_token, refreshToken: tokens.refresh_token, idToken: tokens.id_token,
        expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000, scopes, email: claims.email ?? "", name: claims.name ?? "",
      });
      return await chatgptStatus();
    } finally {
      clearTimeout(waitTimer);
      server.close();
    }
  })();
  try { return await signInInProgress; } finally { signInInProgress = null; signInPage = null; }
}

let refreshing = null;
async function accessToken(force = false) {
  const current = await loadSession();
  if (!current) throw Object.assign(new Error("Continue with ChatGPT to use your plan in Margin."), { code: "signed_out" });
  if (!force && current.expiresAt - 60_000 > Date.now()) return current.accessToken;
  // Refresh tokens rotate: never run two refreshes at once.
  refreshing ??= (async () => {
    const { clientId } = loadHost();
    const result = await postForm(TOKEN_URL, { grant_type: "refresh_token", client_id: clientId, refresh_token: current.refreshToken, resource: API });
    if (!result.ok) {
      const code = result.json?.error;
      if (REFRESH_FAILURES.has(code)) {
        await saveSession(null);
        throw Object.assign(new Error("Your ChatGPT sign-in has ended. Continue with ChatGPT to reconnect."), { code: "signed_out" });
      }
      throw new Error("Couldn't refresh your ChatGPT sign-in. Check your connection and try again.");
    }
    const t = result.json;
    // Signed out while this refresh was in flight: don't bring the session back.
    if (!session || session.refreshToken !== current.refreshToken) {
      throw Object.assign(new Error("Continue with ChatGPT to use your plan in Margin."), { code: "signed_out" });
    }
    await saveSession({ ...current, accessToken: t.access_token, refreshToken: t.refresh_token ?? current.refreshToken,
      idToken: t.id_token ?? current.idToken, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000 });
    return session.accessToken;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

async function signOutChatGPT() {
  // Let an in-flight refresh finish first, so the newest refresh token is the one revoked.
  await refreshing?.catch(() => {});
  const current = await loadSession();
  await saveSession(null);
  if (!current?.refreshToken) return chatgptStatus();
  try {
    const { revocation_endpoint } = await getOpenIdConfig();
    if (revocation_endpoint) {
      await postForm(revocation_endpoint, { token: current.refreshToken, token_type_hint: "refresh_token", client_id: loadHost().clientId });
    }
  } catch {
    /* tokens are already cleared locally; the person can also disconnect Margin in ChatGPT settings */
  }
  return chatgptStatus();
}

async function chatgptStatus() {
  const current = await loadSession();
  const host = loadHost();
  return { connected: !!current, email: current?.email ?? "", name: current?.name ?? "", welcomeSeen: !!host.welcomeSeen,
    encrypted: await canProtectSession() };
}

async function chatgptModels() {
  const token = await accessToken();
  const response = await net.fetch(`${API}/models`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`Couldn't load ChatGPT models (${response.status}).`);
  const json = await response.json();
  const list = Array.isArray(json.models) ? json.models : Array.isArray(json.data) ? json.data : [];
  return list.filter((m) => m.visibility === undefined || m.visibility === "list")
    .map((m) => ({ id: m.slug ?? m.id, name: m.display_name ?? m.slug ?? m.id }))
    .filter((m) => typeof m.id === "string");
}

async function askChatGPT({ model, document, messages, maxOutputTokens }, emit, signal) {
  const { max_tokens, ...responses } = chatRequest(model, cloudDocument(document, messages), messages, undefined, maxOutputTokens);
  const body = JSON.stringify({ ...responses, max_output_tokens: max_tokens });
  const send = (token) => net.fetch(`${API}/responses`, {
    method: "POST", signal, body,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "text/event-stream" },
  });
  let response = await send(await accessToken());
  if (response.status === 401) response = await send(await accessToken(true));
  if (!response.ok) {
    let code = "";
    try { const j = await response.json(); code = j.error?.code ?? j.code ?? ""; } catch {}
    throw usageError(code, response.status);
  }
  // Server-sent events: blank-line separated blocks of "event:" / "data:" lines.
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let split;
    while ((split = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
      if (!data || data === "[DONE]") continue;
      let event;
      try { event = JSON.parse(data); } catch { continue; }
      if (event.type === "response.output_text.delta" && typeof event.delta === "string") emit(event.delta);
      else if (event.type === "response.completed") { completed = true; logFinish("ChatGPT", event.response?.status ?? "completed"); }
      else if (event.type === "response.failed" || event.type === "error") {
        throw usageError(event.response?.error?.code ?? event.error?.code ?? event.code ?? "", 0);
      } else if (event.type === "response.incomplete") {
        throw new Error(event.response?.incomplete_details?.reason === "max_output_tokens"
          ? OUTPUT_LIMIT_MESSAGE : "The answer was cut short. Try a shorter question or a smaller selection.");
      }
    }
  }
  if (!completed) throw new Error("The connection to ChatGPT ended early. Please try again.");
}

function usageError(code, status) {
  if (code === "subscription_sharing_usage_limit_exceeded" || status === 429) {
    return Object.assign(new Error("You've reached a ChatGPT usage limit."), { code: "usage_limit", link: USAGE_URL });
  }
  if (code === "subscription_sharing_usage_unavailable" || status === 503) {
    return new Error("ChatGPT is temporarily unavailable. Please try again in a moment.");
  }
  if (code === "subscription_sharing_invalid_user" || status === 401) {
    return Object.assign(new Error("ChatGPT couldn't confirm your plan. Continue with ChatGPT to reconnect."), { code: "signed_out" });
  }
  return new Error(`ChatGPT couldn't answer${status ? ` (${status})` : ""}. Please try again.`);
}

// ── Claude Code ────────────────────────────────────────────────────────────────────────────
function makeClaudeDir() {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  return fs.mkdtempSync(path.join(dir(), "claude-"));
}

function run(cmd, args, timeout = 10_000) {
  return new Promise((resolve) => {
    let cwd;
    try { cwd = makeClaudeDir(); } catch { return resolve(null); }
    execFile(cmd, args, { cwd, timeout, windowsHide: true, env: claudeEnv() }, (error, stdout) => {
      try { fs.rmSync(cwd, { recursive: true, force: true }); } catch {}
      resolve(error ? null : String(stdout));
    });
  });
}

function claudeEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (claudePath && process.platform !== "win32") env.PATH = claudeChildPath(env.PATH, claudePath);
  return env;
}

let claudePath;
async function findClaude() {
  if (claudePath) return claudePath;
  claudePath = lookUpClaude({ platform: process.platform, home: os.homedir(), envPath: process.env.PATH });
  return claudePath;
}

// Checking Claude Code runs two short processes; reuse the answer for a little while.
let claudeStatusCache = null;
async function claudeStatus(fresh = false) {
  if (!fresh && claudeStatusCache && Date.now() - claudeStatusCache.at < 30_000) return claudeStatusCache.value;
  const exe = await findClaude();
  let value = { installed: false, loggedIn: false };
  if (exe) {
    const version = (await run(exe, ["--version"]))?.trim().split(/\s/)[0] ?? "";
    let auth = null;
    try { auth = JSON.parse((await run(exe, ["auth", "status"])) ?? "null"); } catch {}
    value = { installed: true, version, loggedIn: !!auth?.loggedIn, subscription: auth?.authMethod === "claude.ai", authMethod: auth?.authMethod ?? "" };
  }
  claudeStatusCache = { at: Date.now(), value };
  return value;
}

const CLAUDE_MODELS = new Set(["", "sonnet", "opus", "haiku"]);
const CLAUDE_TIMEOUT_MS = 5 * 60_000;

/** Removes prompt folders left behind if Margin or Claude Code exited mid-answer. */
function cleanStaleClaudeFolders() {
  try {
    for (const entry of fs.readdirSync(dir(), { withFileTypes: true })) {
      if (entry.isDirectory() && /^claude-[a-z0-9]{6}$/i.test(entry.name)) {
        fs.rmSync(path.join(dir(), entry.name), { recursive: true, force: true });
      }
    }
  } catch {}
  // Older versions left only system.txt in a per-run folder in the system temp directory.
  try {
    for (const entry of fs.readdirSync(os.tmpdir(), { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^margin-claude-[a-z0-9]{6}$/i.test(entry.name)) continue;
      const legacy = path.join(os.tmpdir(), entry.name);
      try {
        if (process.getuid && fs.lstatSync(legacy).uid !== process.getuid()) continue;
        fs.rmSync(path.join(legacy, "system.txt"), { force: true });
        fs.rmdirSync(legacy);
      } catch {}
    }
  } catch {}
}

async function askClaude({ model, document, messages }, emit, signal) {
  const exe = await findClaude();
  if (!exe) throw new Error("Claude Code isn't installed.");
  if (signal.aborted) return;
  const prompt = claudePrompt(document, messages);
  // Claude reads and answers from a private working folder with settings, MCP servers, slash commands and tools disabled.
  const cwd = makeClaudeDir();
  const cleanup = () => { try { fs.rmSync(cwd, { recursive: true, force: true }); } catch {} };
  const promptFile = path.join(cwd, "system.txt");
  try {
    fs.writeFileSync(promptFile, prompt.system, { mode: 0o600 });
  } catch (error) {
    cleanup();
    throw error;
  }
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--tools", "",
    "--system-prompt-file", promptFile, "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence"];
  if (model && CLAUDE_MODELS.has(model)) args.push("--model", model);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(exe, args, { cwd, env: claudeEnv(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      cleanup();
      return reject(error);
    }
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, CLAUDE_TIMEOUT_MS);
    const abort = () => child.kill();
    signal.addEventListener("abort", abort, { once: true });
    // Decode each stream as a whole: a character of several bytes can arrive split across two chunks.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let buffer = "";
    let streamed = false;
    let result = null;
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.type === "stream_event" && event.event?.delta?.type === "text_delta") {
          streamed = true;
          emit(event.event.delta.text);
        } else if (event.type === "result") result = event;
      }
    });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.stdin.on("error", () => {}); // the process may exit before reading everything
    child.on("error", (error) => { clearTimeout(timer); cleanup(); reject(error); });
    child.on("close", () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      cleanup();
      if (signal.aborted) return resolve();
      if (timedOut) return reject(new Error("Claude took too long to answer. Please try again."));
      if (result && !result.is_error) {
        if (!streamed && result.result) emit(result.result);
        return resolve();
      }
      const message = String(result?.result || stderr || "");
      if (/log ?in|logged in|authenticat/i.test(message)) return reject(new Error("Claude Code isn't signed in. Open a terminal, run `claude`, and sign in with your Claude account."));
      if (/limit|usage/i.test(message)) return reject(Object.assign(new Error("You've reached your Claude usage limit. " + message.split("\n")[0]), { code: "usage_limit" }));
      reject(new Error(message.split("\n")[0] || "Claude Code couldn't answer."));
    });
    child.stdin.end(prompt.input);
  });
}

// ── IPC surface ────────────────────────────────────────────────────────────────────────────
const active = new Map();
const MAX_CHARS = 1_500_000;
const MAX_IMAGE_CHARS = 8_000_000;
const MAX_TOTAL_IMAGE_CHARS = 24_000_000;
const MAX_IMAGES = 4;
const IMAGE_DATA_URL = /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\r\n]+$/i;
const IMAGE_TRANSPORTS = new Set(["gemini", "openrouter", "custom", "local", "bundled"]);

const canAskWithImage = (provider) => IMAGE_TRANSPORTS.has(provider);
const MODEL_REQUIRED = new Set(["gemini", "openrouter", "custom", "local"]);

function validRequest(req) {
  return req && typeof req.id === "string" && req.id.length < 100 && ["chatgpt", "claude", "agy", "gemini", "openrouter", "custom", "local", "bundled"].includes(req.provider)
    && typeof req.model === "string" && req.model.length <= (req.provider === "agy" || req.provider === "gemini" || req.provider === "openrouter" || req.provider === "custom" || req.provider === "local" || req.provider === "bundled" ? 256 : 99)
    && (!MODEL_REQUIRED.has(req.provider) || req.model.trim().length > 0)
    && (req.provider !== "local" || (typeof req.baseUrl === "string" && isLoopback(req.baseUrl)))
    && (req.bytes === undefined || (Number.isFinite(req.bytes) && req.bytes >= 0))
    && (req.maxOutputTokens === undefined || validOutputTokens(req.maxOutputTokens))
    && (req.contextTokens === undefined || (Number.isSafeInteger(req.contextTokens) && req.contextTokens >= 1024 && req.contextTokens <= 1_000_000))
    && (req.image === undefined || (typeof req.image === "string" && req.image.length < MAX_IMAGE_CHARS && IMAGE_DATA_URL.test(req.image)))
    && (req.images === undefined || (Array.isArray(req.images) && req.images.length > 0 && req.images.length <= MAX_IMAGES
      && req.images.every(image => typeof image === "string" && image.length < MAX_IMAGE_CHARS && IMAGE_DATA_URL.test(image))))
    && (req.image === undefined ? 0 : 1) + (Array.isArray(req.images) ? req.images.length : 0) <= MAX_IMAGES
    && (typeof req.image === "string" ? req.image.length : 0)
      + (Array.isArray(req.images) ? req.images.reduce((sum, image) => sum + (typeof image === "string" ? image.length : 0), 0) : 0) < MAX_TOTAL_IMAGE_CHARS
    && (req.webSearch === undefined || (req.webSearch && ["off", "endpoint", "native"].includes(req.webSearch.mode)
      && (req.webSearch.query === undefined || (typeof req.webSearch.query === "string" && req.webSearch.query.length <= 500))))
    && typeof req.document?.name === "string" && typeof req.document.text === "string" && typeof req.document.truncated === "boolean" && typeof req.document.recognized === "boolean"
    && (req.document.contextPack === undefined || typeof req.document.contextPack === "boolean")
    && (req.document.localCompact === undefined || typeof req.document.localCompact === "boolean")
    && (req.document.responseFormat === undefined || validResponseFormat(req.document.responseFormat))
    && Array.isArray(req.messages) && req.messages.length > 0 && req.messages.length < 200
    && req.messages.every((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string"
      && (m.context === undefined || (m.role === "user" && typeof m.context?.text === "string" && Number.isSafeInteger(m.context.page) && m.context.page >= 1)))
    && req.document.name.length + req.document.text.length + req.messages.reduce((n, m) => n + m.content.length + (m.context?.text.length ?? 0), 0) < MAX_CHARS;
}

function validVisionRequest(req) {
  return req && typeof req.baseUrl === "string" && isLoopback(req.baseUrl)
    && typeof req.model === "string" && req.model.trim().length > 0 && req.model.length <= 256
    && typeof req.image === "string" && req.image.startsWith("data:image/") && req.image.length < 8_000_000
    && (req.question === undefined || (typeof req.question === "string" && req.question.length <= 500))
    && (req.bytes === undefined || (Number.isFinite(req.bytes) && req.bytes >= 0));
}

const MAX_ACTIVE = 2;

function publicOfflineStatus({ totalRamBytes, model, status, runtime, phase = "", error = "", selectedModel = "", modelUnavailableReason = "" }) {
  const current = runtime && typeof runtime === "object" ? runtime : { state: "stopped" };
  return {
    totalRamBytes,
    selectedModel,
    modelUnavailableReason: model ? "" : modelUnavailableReason,
    model: model ? { id: model.id, name: model.name, sizeBytes: model.sizeBytes,
      contextTokens: model.contextTokens, license: model.license, vision: model.vision === true } : null,
    installed: status?.state === "ready",
    modelState: phase || status?.state || "missing",
    partialBytes: status?.partialBytes ?? 0,
    runtimeError: error || current.error || "",
    runtime: {
      state: current.state ?? "stopped",
      baseUrl: current.baseUrl ?? "",
      modelPath: current.modelPath ?? "",
      contextTokens: current.contextTokens ?? model?.contextTokens ?? 4096,
      error: current.error ?? "",
    },
  };
}

function resolveOfflineModel({ id, selected, ram, catalog = modelCatalog }) {
  return catalog.modelById(id) || catalog.modelById(selected) || catalog.chooseModel(ram);
}

function createSelectionStore({ read, write, catalog = modelCatalog }) {
  return {
    get() {
      const id = read();
      return catalog.modelById(id) ? id : "";
    },
    select(id) {
      if (!catalog.modelById(id)) return { ok: false, error: "Unknown offline model." };
      write(id);
      return { ok: true };
    },
  };
}

function needsOfflineRuntimeRestart({ runtime, runtimeModel, runtimeBinary, runtimeContext, modelPath, binaryPath, contextTokens }) {
  return !runtime || runtimeModel !== modelPath || runtimeBinary !== binaryPath || runtimeContext !== contextTokens;
}

function offlineProgress(id, progress) {
  return {
    id,
    at: progress?.at ?? 0,
    total: progress?.total ?? 0,
    phase: progress?.phase ?? "download",
    ...(progress?.error ? { error: progress.error } : {}),
  };
}

function runtimeTokenFor(runtime, baseUrl) {
  if (!runtime || runtime.state !== "ready" || !runtime.token || typeof baseUrl !== "string") return "";
  try {
    if (new URL(baseUrl).origin !== new URL(runtime.baseUrl).origin) return "";
  } catch { return ""; }
  return runtime.token;
}

// The packaged binary is preferred; a copy already installed in userData is reused, and only a genuinely
// missing runtime triggers a download. Both resolvers throw the same precise message, never a raw ENOENT.
async function resolveOfflineBinary({ resourcesPath, userData, fetch: fetchImpl,
  resolve = resolveRuntime, install = ensureUserDataRuntime } = {}) {
  const found = await resolve({ resourcesPath, userData });
  return found || install({ userData, fetch: fetchImpl });
}

function selectFallbackOllama(statuses, preferredModel) {
  const ollama = (Array.isArray(statuses) ? statuses : []).find(status => status && status.kind === "ollama"
    && status.ok && isLoopback(status.baseUrl) && Array.isArray(status.models));
  if (!ollama) return null;
  const models = ollama.models.filter(model => model && typeof model.id === "string" && model.id.trim());
  if (!models.length) return null;
  const preferred = typeof preferredModel === "string" && preferredModel.trim() ? preferredModel : "";
  const match = preferred ? models.find(model => model.id === preferred) : null;
  return { baseUrl: ollama.baseUrl, model: (match || models[0]).id };
}

// A second download waits for the running one instead of aborting it and reopening the same .part.
function createOfflineDownloadQueue() {
  let active = null;
  let queue = Promise.resolve();
  return {
    get active() { return active; },
    idle() { return queue.catch(() => { }); },
    cancel() { active?.abort(); active = null; },
    run(work) {
      const begin = () => {
        const controller = new AbortController();
        active = controller;
        return Promise.resolve().then(() => work(controller.signal))
          .finally(() => { if (active === controller) active = null; });
      };
      const result = queue.then(begin, begin);
      queue = result.then(() => { }, () => { });
      return result;
    },
  };
}

function register(handle, send, { confirmLocal } = {}) {
  if (confirmLocal) confirmLocalAddress = confirmLocal;
  cleanStaleClaudeFolders();
  agy.cleanStaleFolders();
  const hf = createHfClient({ fetch: (url, options) => net.fetch(url, { ...options, signal: AbortSignal.timeout(10_000) }) });
  const localFetch = (url, options) => net.fetch(url, options);
  let localEndpoints = [];
  let bundledEndpoint = null;
  const makeLocal = () => createLocalRuntime({ fetch: localFetch,
    endpoints: [...localEndpoints, ...(bundledEndpoint ? [bundledEndpoint] : [])] });
  let local = makeLocal();
  const offlineUserData = app.getPath("userData");
  const offlineDir = path.join(offlineUserData, "offline-models");
  const offlineResources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), "build");
  let offlineRuntime = null;
  let offlineRuntimeModel = "";
  let offlineRuntimeBinary = "";
  let offlineRuntimeContext = 0;
  const offlineDownloads = createOfflineDownloadQueue();
  let offlinePhase = "";
  let offlineError = "";
  const selection = createSelectionStore({ read: readSelectedModel, write: writeSelectedModel });
  const offlineModel = (id) => resolveOfflineModel({ id, selected: selection.get(), ram: os.totalmem() });
  const findOllamaFallback = async (preferredModel) => {
    try { return selectFallbackOllama(await local.status(), preferredModel); }
    catch { return null; }
  };
  const ensureOfflineRuntime = async (id) => {
    const model = offlineModel(id);
    if (!model) throw new Error("No built-in model fits this device. Use an existing Ollama model instead.");
    const status = await modelStore.modelStatus(offlineDir, model);
    if (status.state !== "ready") throw new Error("The offline model is not installed yet.");
    try {
      const binary = await resolveOfflineBinary({ resourcesPath: offlineResources, userData: offlineUserData, fetch: localFetch });
      // Pick a smaller context when RAM is tight, but never refuse before the runtime has actually tried to load.
      const contextTokens = localBudget({
        model: model.id,
        bytes: model.sizeBytes,
        contextTokens: model.contextTokens,
        availableBytes: os.freemem(),
      }).contextTokens;
      if (needsOfflineRuntimeRestart({ runtime: !!offlineRuntime, runtimeModel: offlineRuntimeModel,
        runtimeBinary: offlineRuntimeBinary, runtimeContext: offlineRuntimeContext, modelPath: status.path,
        binaryPath: binary.path, contextTokens })) {
        if (offlineRuntime) await offlineRuntime.stop();
        offlineRuntime = createRuntimeManager({
          binaryPath: binary.path,
          modelPath: status.path,
          contextTokens,
          fetch: localFetch,
        });
        offlineRuntimeModel = status.path;
        offlineRuntimeBinary = binary.path;
        offlineRuntimeContext = contextTokens;
      }
      const started = await offlineRuntime.ensureStarted();
      offlineError = "";
      bundledEndpoint = { kind: "llama-server", baseUrl: started.baseUrl, token: started.token };
      local = makeLocal();
      return { baseUrl: started.baseUrl, token: started.token, model: model.id, bytes: model.sizeBytes,
        contextTokens, source: "bundled" };
    } catch (error) {
      const cause = friendlySpawnError(error);
      const raw = String(cause?.message ?? "");
      const message = /ENOENT/i.test(raw) ? MISSING_RUNTIME_ERROR : (raw || MISSING_RUNTIME_ERROR);
      offlineError = message;
      bundledEndpoint = null;
      local = makeLocal();
      const precise = message === raw ? cause : Object.assign(new Error(message), { code: "runtime_missing" });
      const fallback = await findOllamaFallback(model.id);
      if (fallback) return { ...fallback, token: "", bytes: 0, contextTokens: model.contextTokens, source: "ollama" };
      throw precise;
    }
  };
  let offlineEnsure = null;
  const ensureOfflineOnce = (id) => {
    if (!offlineEnsure) {
      offlineEnsure = ensureOfflineRuntime(id).finally(() => { offlineEnsure = null; });
    }
    return offlineEnsure;
  };
  handle("margin:offline-ensure", async () => {
    const model = offlineModel();
    if (!model) return { ok: false, error: "No built-in model is available on this device." };
    const state = await modelStore.modelStatus(offlineDir, model);
    if (state.state !== "ready") return { ok: false, error: "The offline model is not installed yet." };
    try {
      await ensureOfflineOnce(model.id);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error?.message || "The offline runtime could not start." };
    }
  });
  handle("margin:offline-catalog", async () => {
    const selected = selection.get();
    const installed = [];
    for (const model of modelCatalog.catalog()) {
      const state = await modelStore.modelStatus(offlineDir, model);
      if (state.state === "ready") installed.push(model.id);
    }
    return modelCatalog.catalog({ installed, selected }).map(model => ({
      id: model.id, name: model.name, sizeBytes: model.sizeBytes, contextTokens: model.contextTokens,
      ...(model.description ? { description: model.description } : {}), installed: model.installed, selected: model.selected,
    }));
  });
  handle("margin:offline-select", async (_event, id) => {
    const result = selection.select(id);
    if (!result.ok) return result;
    const model = modelCatalog.modelById(id);
    const state = await modelStore.modelStatus(offlineDir, model);
    if (state.state === "ready" && offlineRuntime) {
      try { await ensureOfflineRuntime(id); }
      catch {
        await offlineRuntime.stop().catch(() => {});
        offlineRuntime = null;
        offlineRuntimeModel = "";
        offlineRuntimeBinary = "";
        offlineRuntimeContext = 0;
        bundledEndpoint = null;
        local = makeLocal();
      }
    }
    return { ok: true };
  });
  handle("margin:offline-status", async () => {
    const model = offlineModel();
    const status = model ? await modelStore.modelStatus(offlineDir, model) : null;
    const reason = model ? "" : `Built-in offline AI needs at least ${Math.round(modelCatalog.minimumRamBytes() / 1024 ** 3)} GB of memory.`;
    return publicOfflineStatus({ totalRamBytes: os.totalmem(), model, status, modelUnavailableReason: reason,
      runtime: offlineRuntime?.status(), phase: offlinePhase, error: offlineError, selectedModel: selection.get() });
  });
  handle("margin:offline-download", async (_event, id) => {
    const model = offlineModel(id);
    if (!model) return { ok: false, error: "No built-in model fits this device. Use an existing Ollama model instead." };
    offlinePhase = "";
    offlineError = "";
    return offlineDownloads.run(async signal => {
      let at = 0;
      const finish = (phase, error) => send("margin:offline-progress",
        offlineProgress(model.id, { at, total: model.sizeBytes, phase, error }));
      try {
        const result = await modelStore.downloadModel({
          dir: offlineDir, model,
          fetch: localFetch,
          signal,
          onProgress: progress => {
            at = progress.at ?? at;
            offlinePhase = progress.phase === "verify" ? "verifying" : progress.phase === "resume" ? "resuming" : "downloading";
            send("margin:offline-progress", offlineProgress(model.id, progress));
          },
        });
        offlinePhase = "";
        finish("download");
        return { ok: true, path: result.path };
      } catch (error) {
        const message = signal.aborted ? "Download cancelled." : error?.message || "The model could not be downloaded.";
        offlinePhase = "error";
        offlineError = message;
        finish("download", message);
        return { ok: false, error: message };
      }
    });
  });
  handle("margin:offline-cancel", async () => {
    offlineDownloads.cancel();
    return { ok: true };
  });
  handle("margin:offline-remove", async () => {
    offlineDownloads.cancel();
    await offlineDownloads.idle();
    const model = offlineModel();
    if (offlineRuntime) { await offlineRuntime.stop(); offlineRuntime = null; offlineRuntimeModel = ""; offlineRuntimeBinary = ""; offlineRuntimeContext = 0; }
    bundledEndpoint = null;
    offlineError = "";
    local = makeLocal();
    if (model) await modelStore.removeModel(offlineDir, model);
    return { ok: true };
  });
  handle("margin:offline-stop", async () => {
    if (offlineRuntime) await offlineRuntime.stop();
    bundledEndpoint = null;
    offlineError = "";
    local = makeLocal();
    return { ok: true };
  });
  app.once("before-quit", () => {
    if (offlineRuntime) void offlineRuntime.stop();
    void local.unloadAll();
  });

  handle("margin:ai-local-status", async (_event, endpoints) => {
    localEndpoints = Array.isArray(endpoints) ? endpoints : [];
    local = makeLocal();
    return local.status();
  });
  handle("margin:hf-scan", async (_event, query, maxBytes) => {
    try { return { ok: true, models: await hf.scan(query, maxBytes) }; }
    catch (error) { return { ok: false, error: error.message || "Couldn't search for models." }; }
  });
  handle("margin:hf-pull", async (_event, id) => {
    if (!validModelId(id)) return { ok: false, error: "Choose a model from the list." };
    if (!isOllamaLibraryId(id)) {
      return { ok: false, error: "This is a Hugging Face repository, not an Ollama model. Install it from the bundled model list instead." };
    }
    try {
      await new Promise((resolve, reject) => execFile("ollama", ["pull", id], { timeout: 30 * 60_000, windowsHide: true },
        error => error ? reject(error) : resolve()));
      return { ok: true };
    } catch {
      return { ok: false, error: "Couldn't download the model. Check that Ollama is installed and running." };
    }
  });
  handle("margin:local-route", async (_event, req) => {
    if (!req || typeof req.baseUrl !== "string" || !isLoopback(req.baseUrl) || typeof req.model !== "string") {
      return { ok: false, error: "Invalid routing request." };
    }
    try {
      const names = await local.route({ baseUrl: req.baseUrl, model: req.model, token: runtimeTokenFor(offlineRuntime?.status(), req.baseUrl),
        question: req.question, documents: req.documents }, AbortSignal.timeout(20_000));
      return { ok: true, names };
    } catch (error) {
      return { ok: false, error: error.message || "Couldn't check which documents are needed." };
    }
  });
  handle("margin:vision-describe", async (_event, req) => {
    if (!validVisionRequest(req)) throw new Error("Invalid vision request");
    let text = "";
    try {
      await local.describe({ baseUrl: req.baseUrl, model: req.model, bytes: req.bytes,
        token: runtimeTokenFor(offlineRuntime?.status(), req.baseUrl), image: req.image, question: req.question },
      chunk => { text += chunk; }, AbortSignal.timeout(120_000));
      return { ok: true, text: text.trim().slice(0, 200) };
    } catch (error) {
      return { ok: false, error: error.message || "The vision model couldn't describe this page." };
    }
  });
  handle("margin:ai-status", async () => {
    const [chatgpt, claude, agyStatus] = await Promise.all([chatgptStatus(), claudeStatus(), agy.status()]);
    return { chatgpt, claude, agy: agyStatus, gemini: gemini.status(), openrouter: openRouter.status(), custom: customEndpoint.status(),
      webSearch: webSearch.status() };
  });
  handle("margin:web-search-config", async (_event, action, input) => {
    try {
      if (action === "save") await webSearch.save(input);
      else if (action === "remove") webSearch.remove();
      else if (action === "check") {
        const { sources } = await webSearch.check();
        return { ok: true, status: webSearch.status(), sources };
      } else throw new Error("Unknown web search action.");
      return { ok: true, status: webSearch.status() };
    } catch (error) { return { ok: false, error: error.message }; }
  });
  handle("margin:ai-router-key", async (_event, action, key) => {
    try {
      if (action === "save") await openRouter.save(key);
      else if (action === "remove") await openRouter.remove();
      else if (action === "check") await openRouter.check();
      else throw new Error("Unknown key action.");
      return { ok: true, configured: openRouter.status().configured };
    } catch (error) { return { ok: false, error: error.message }; }
  });
  handle("margin:ai-router-models", async () => {
    try { return { ok: true, models: await openRouter.models() }; }
    catch { return { ok: false, error: "Couldn't load OpenRouter models. Check your key and connection, or enter a model ID." }; }
  });
  handle("margin:ai-gemini-key", async (_event, action, key) => {
    try {
      if (action === "save") await gemini.save(key);
      else if (action === "remove") await gemini.remove();
      else if (action === "check") await gemini.check();
      else throw new Error("Unknown key action.");
      return { ok: true, configured: gemini.status().configured };
    } catch (error) { return { ok: false, error: error.message }; }
  });
  handle("margin:ai-gemini-models", async () => {
    try { return { ok: true, models: await gemini.models() }; }
    catch { return { ok: false, error: "Couldn't load Gemini models. Check your key and connection, or enter a model ID." }; }
  });
  handle("margin:ai-custom-endpoint", async (_event, action, input) => {
    try {
      if (action === "save") await customEndpoint.save(input);
      else if (action === "remove") await customEndpoint.remove();
      else if (action === "check") await customEndpoint.check();
      else throw new Error("Unknown endpoint action.");
      return { ok: true, status: customEndpoint.status() };
    } catch (error) { return { ok: false, error: error.message }; }
  });
  handle("margin:ai-custom-models", async () => {
    try { return { ok: true, models: await customEndpoint.models() }; }
    catch (error) { return { ok: false, error: error.message + " You can still enter a model ID." }; }
  });
  handle("margin:ai-chatgpt-signin", async () => {
    try { return { ok: true, status: await signInChatGPT() }; } catch (e) { return { ok: false, error: e.message }; }
  });
  handle("margin:ai-chatgpt-signout", () => signOutChatGPT());
  handle("margin:ai-chatgpt-welcome-seen", () => { saveHost({ ...loadHost(), welcomeSeen: true }); return true; });
  handle("margin:ai-chatgpt-models", async () => {
    try { return { ok: true, models: await chatgptModels() }; } catch (e) { return { ok: false, error: e.message, code: e.code }; }
  });
  let lastRecheck = 0;
  handle("margin:ai-claude-recheck", async () => {
    if (Date.now() - lastRecheck < 2000) return claudeStatus();
    lastRecheck = Date.now();
    claudePath = undefined;
    return claudeStatus(true);
  });
  let lastAgyRecheck = 0;
  handle("margin:ai-agy-recheck", async () => {
    if (Date.now() - lastAgyRecheck < 2000) return agy.status();
    lastAgyRecheck = Date.now();
    return agy.status(true);
  });
  handle("margin:ai-ask", (_event, req) => {
    if (!validRequest(req) || active.has(req.id)) throw new Error("Invalid request");
    if (active.size >= MAX_ACTIVE) throw new Error("Another answer is still in progress.");
    const controller = new AbortController();
    active.set(req.id, controller);
    const emit = (text) => send("margin:ai-event", { id: req.id, type: "delta", text });
    const images = [...(typeof req.image === "string" ? [req.image] : []), ...(Array.isArray(req.images) ? req.images : [])];
    const selected = { chatgpt: askChatGPT, claude: askClaude, agy: agy.ask, gemini: gemini.ask, openrouter: openRouter.ask, custom: customEndpoint.ask,
      local: (input, emit, signal) => {
        return local.ask({ baseUrl: req.baseUrl, model: input.model,
bytes: req.bytes, document: input.document,
        messages: input.messages, images: input.images, contextTokens: input.contextTokens, maxOutputTokens: input.maxOutputTokens }, emit, signal);
      },
      bundled: async (input, emit, signal) => {
        const runtime = await ensureOfflineRuntime(input.model);
        const model = runtime.source === "ollama" ? runtime.model : (input.model || runtime.model);
        return local.ask({ baseUrl: runtime.baseUrl, token: runtime.token, model,
          bytes: runtime.bytes, document: input.document, messages: input.messages, images: input.images, contextTokens: runtime.contextTokens,
          maxOutputTokens: input.maxOutputTokens }, emit, signal);
      } }[req.provider];
    const guarded = (input, emit, signal) => (input.images?.length ?? 0) > 0 && !canAskWithImage(req.provider)
      ? Promise.reject(imageUnsupported())
      : selected(input, emit, signal);
    const { name, text, truncated, recognized } = req.document;
    const messages = req.messages.map(({ role, content, context }) => context
      ? { role, content, context: { text: context.text, page: context.page } } : { role, content });
    const cloud = !["local", "bundled"].includes(req.provider);
    const requested = req.webSearch?.mode;
    const mode = cloud && (requested === "endpoint" || requested === "native") ? requested : "off";
    const notice = (message) => { if (!controller.signal.aborted) send("margin:ai-event", { id: req.id, type: "notice", message }); };
    emit.notice = notice;
    void (async () => {
      let document = { name, text, truncated, recognized };
      if (req.document.contextPack !== undefined) document.contextPack = req.document.contextPack;
      if (req.document.responseFormat !== undefined) document.responseFormat = req.document.responseFormat;
      if (req.document.localCompact !== undefined) document.localCompact = req.document.localCompact;
      let native = false;
      if (mode === "endpoint") {
        const query = String(req.webSearch?.query ?? messages.at(-1)?.content ?? "").slice(0, 500);
        try {
          const result = await webSearch.search(query, controller.signal);
          if (result.error) notice(result.error);
          else document = { ...document, webSources: result.sources };
        } catch (error) { notice(error?.message || "Web search couldn't be reached. Document answers still work."); }
      } else if (mode === "native") {
        if (req.provider === "gemini") native = true;
        else notice("Native web search is only available with Gemini. Choose another Web mode or switch providers.");
      }
      if (controller.signal.aborted) return;
      console.info(`[Margin] ai ask id=${req.id} provider=${req.provider} model=${req.model}`
        + ` inputChars=${JSON.stringify({ document, messages }).length} maxOutputTokens=${req.maxOutputTokens ?? "default"}`);
      return guarded({ model: req.model, document, messages, images, webSearch: native,
        maxOutputTokens: req.maxOutputTokens, contextTokens: req.contextTokens }, emit, controller.signal);
    })()
      .then(() => send("margin:ai-event", { id: req.id, type: "done" }))
      .catch((e) => send("margin:ai-event", controller.signal.aborted ? { id: req.id, type: "done" }
        : { id: req.id, type: "error", message: e.message || "Something went wrong.", code: e.code ?? "", link: e.link ?? "" }))
      .finally(() => active.delete(req.id));
    return true;
  });
  handle("margin:ai-cancel", (_event, id) => { active.get(id)?.abort(); return true; });
}

module.exports = { register, validRequest, validVisionRequest, canAskWithImage, IMAGE_UNSUPPORTED,
  publicOfflineStatus, offlineProgress, runtimeTokenFor, createOfflineDownloadQueue,
    resolveOfflineBinary, selectFallbackOllama, resolveOfflineModel, createSelectionStore, 
needsOfflineRuntimeRestart };
