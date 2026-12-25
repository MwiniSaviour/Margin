// Optional web-search fallback for Ask AI. Margin only talks to an endpoint the person supplies:
// no crawler, server, index or bundled service is shipped. Results are short, cited snippets; the
// document stays the primary source (the prompt rules live in ai-prompt.cjs).
//
// Plain http is allowed only on this computer or the local network, and only after the same local
// address approval the other endpoints use (ai.cjs supplies a guarded fetch and the approval prompt).
const fs = require("node:fs");
const { secureStorageAvailable, serial } = require("./chat-completions.cjs");

const CONFIG_FILE = "web-search.json";
const MAX_RESULTS = 5;
const MAX_SOURCE_CHARS = 600;
const MAX_TITLE_CHARS = 160;
const MAX_RESPONSE_BYTES = 1_000_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const CACHE_MS = 10 * 60_000;
const HTTPS_ONLY = "Use an https:// address. Plain http works only for this computer or your local network.";
const SENSITIVE_PARAM = /(key|token|secret|auth|password|apikey|api_key)/i;

/** The stored address, or null. Credentials, fragments and key-like query parameters are refused. */
function endpointUrl(input, { allowLocal = false } = {}) {
  if (typeof input !== "string" || input.trim().length > 512) return null;
  let url;
  try { url = new URL(input.trim()); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.hash) return null;
  for (const [name] of url.searchParams) if (SENSITIVE_PARAM.test(name)) return null;
  if (url.protocol === "http:") {
    const host = url.hostname.toLowerCase();
    if (!allowLocal || !["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) return null;
  }
  return url.origin + url.pathname.replace(/\/+$/, "") + url.search;
}

function clean(value, max) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Keeps at most five results, each a short plain-text snippet with a safe https link. */
function clipSources(results) {
  if (!Array.isArray(results)) return [];
  const sources = [];
  for (const item of results) {
    if (sources.length >= MAX_RESULTS) break;
    if (!item || typeof item !== "object") continue;
    let url;
    try { url = new URL(String(item.url ?? item.link ?? "")); } catch { continue; }
    if (url.protocol !== "https:" || url.username || url.password) continue;
    const title = clean(item.title || url.hostname, MAX_TITLE_CHARS) || url.hostname;
    const snippet = clean(item.content ?? item.snippet ?? item.description ?? "", MAX_SOURCE_CHARS);
    sources.push({ title, url: url.href.slice(0, 512), snippet });
  }
  return sources;
}

async function readText(response) {
  if (!response.body?.getReader) {
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) throw Object.assign(new Error("Web search response was too large."), { code: "too_large" });
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || text.length + value.byteLength > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw Object.assign(new Error("Web search response was too large."), { code: "too_large" });
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally { try { reader.releaseLock?.(); } catch {} }
  return text;
}

function parseResults(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw Object.assign(new Error("The web search endpoint didn't return JSON."), { code: "bad_json" }); }
  const list = Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : Array.isArray(data?.data?.results) ? data.data.results : [];
  return clipSources(list);
}

function failure(status) {
  if (status === 401 || status === 403) return "The web search endpoint rejected the key.";
  if (status === 429) return "The web search endpoint is rate limiting. Try again shortly.";
  return `The web search endpoint couldn't answer (${status}).`;
}

/** In-memory, per-query cache. Keys are never part of the cache key or of any error message. */
function createWebSearch({ fetch, now = Date.now, timeoutMs = DEFAULT_TIMEOUT_MS, cacheMs = CACHE_MS }) {
  const cache = new Map();

  async function search({ baseUrl, key = "", local = null, query }, externalSignal) {
    const question = clean(query, 500);
    if (!question) return { sources: [], error: "Enter a question to search the web." };
    const address = endpointUrl(baseUrl, { allowLocal: !!local });
    if (!address) return { sources: [], error: "The web search address isn't valid. Check it in Settings." };
    const cacheKey = address + "\n" + question;
    const hit = cache.get(cacheKey);
    if (hit && now() - hit.at < cacheMs) return { sources: hit.sources.slice(), error: null };
    cache.delete(cacheKey);

    const url = new URL(address);
    url.searchParams.set("q", question);
    if (!url.searchParams.has("format")) url.searchParams.set("format", "json");
    const timer = new AbortController();
    const timeout = setTimeout(() => timer.abort(), timeoutMs);
    const signal = externalSignal ? AbortSignal.any([externalSignal, timer.signal]) : timer.signal;
    try {
      const response = await fetch(url.href, {
        method: "GET", signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        headers: { Accept: "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      }, local);
      if (!response.ok) { try { await response.body?.cancel(); } catch {} return { sources: [], error: failure(response.status) }; }
      const sources = parseResults(await readText(response));
      if (!sources.length) return { sources: [], error: "The web search endpoint returned no usable results." };
      cache.set(cacheKey, { at: now(), sources });
      return { sources, error: null };
    } catch (error) {
      const code = error?.code;
      if (code === "too_large" || code === "bad_json") return { sources: [], error: error.message };
      if (code === "local_refused") return { sources: [], error: "The local web search address wasn't approved." };
      if (code === "public_refused") return { sources: [], error: HTTPS_ONLY };
      if (externalSignal?.aborted) return { sources: [], error: "Web search was stopped." };
      if (timer.signal.aborted) return { sources: [], error: "Web search timed out. Document answers still work." };
      return { sources: [], error: "Web search couldn't be reached. Document answers still work." };
    } finally { clearTimeout(timeout); }
  }

  return { search, clearCache: () => cache.clear() };
}

function validApproval(local, baseUrl) {
  return local === null || (typeof local?.origin === "string" && local.origin === new URL(baseUrl).origin
    && Array.isArray(local.addresses) && local.addresses.length > 0 && local.addresses.length <= 64
    && local.addresses.every((a) => typeof a === "string" && a.length <= 64));
}

/** Saved endpoint, optional encrypted key and local approval, plus the IPC operations the UI uses. */
function createWebSearchConfig({ fetch, resolve, confirmLocal, safeStorage, file, writeAtomic }) {
  const engine = createWebSearch({ fetch });
  function config() {
    try {
      const saved = JSON.parse(fs.readFileSync(file(CONFIG_FILE), "utf8"));
      const local = saved?.local ?? null;
      const baseUrl = endpointUrl(saved?.baseUrl, { allowLocal: !!local });
      if (!baseUrl || !validApproval(local, baseUrl)) return null;
      if (baseUrl.startsWith("http:") && !local) return null;
      return { baseUrl, local, hasKey: typeof saved.encryptedKey === "string", encryptedKey: saved.encryptedKey };
    } catch { return null; }
  }
  const status = () => {
    const saved = config();
    return saved ? { configured: true, baseUrl: saved.baseUrl, hasKey: saved.hasKey } : { configured: false, baseUrl: "", hasKey: false };
  };
  async function connection() {
    const saved = config();
    if (!saved) throw new Error("Add a web search endpoint in Settings.");
    if (!saved.hasKey) return { ...saved, key: "" };
    try {
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(saved.encryptedKey, "base64"));
      return { ...saved, key: result };
    } catch { throw new Error("Couldn't unlock the web search key. Unlock your system key store or enter it again in Settings."); }
  }
  const change = serial();
  return {
    status,
    search: async (query, signal) => {
      const { baseUrl, key, local } = await connection();
      return engine.search({ baseUrl, key, local, query }, signal);
    },
    check: async () => {
      const { baseUrl, key, local } = await connection();
      const result = await engine.search({ baseUrl, key, local, query: "Margin connection test" });
      if (result.error) throw new Error(result.error);
      return { sources: result.sources };
    },
    save: (input) => change(async () => {
      const baseUrl = endpointUrl(input?.baseUrl, { allowLocal: true });
      if (!baseUrl) throw new Error("Enter the web search address, such as https://search.example.com/search?format=json.");
      const key = typeof input?.key === "string" ? input.key.trim() : "";
      if (key && !/^[\x21-\x7e]{1,1024}$/.test(key)) throw new Error("Enter a valid key, or leave it empty if the endpoint needs none.");
      if (key && !(await secureStorageAvailable(safeStorage))) throw new Error("Unlock or enable your system key store to save a web search key.");
      const url = new URL(baseUrl);
      let destination;
      try { destination = await resolve(url); } catch { throw new Error(`Couldn't find ${url.host}. Check the address.`); }
      if (url.protocol === "http:" && !destination.allLocal) throw new Error(HTTPS_ONLY);
      if (destination.local && !(await confirmLocal(url, destination.addresses))) throw new Error(`Margin didn't connect to ${url.host}.`);
      const local = destination.local ? { origin: destination.origin, addresses: destination.addresses } : null;
      const result = await engine.search({ baseUrl, key, local, query: "Margin connection test" });
      if (result.error) throw new Error(result.error);
      try {
        const encryptedKey = key ? (await safeStorage.encryptStringAsync(key)).toString("base64") : null;
        writeAtomic(CONFIG_FILE, JSON.stringify({ baseUrl, encryptedKey, local }));
      } catch { throw new Error("Couldn't save the web search settings. Check your system key store and try again."); }
    }),
    remove: () => change(() => fs.rmSync(file(CONFIG_FILE), { force: true })),
  };
}

module.exports = { createWebSearch, createWebSearchConfig, endpointUrl, clipSources, MAX_RESULTS, MAX_SOURCE_CHARS, MAX_RESPONSE_BYTES, CACHE_MS };
