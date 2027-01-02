// Google Gemini Developer API provider (https://generativelanguage.googleapis.com/v1beta).
// Runs in the main process so the API key stays in OS secure storage and never reaches the page.
const fs = require("node:fs");
const { chatRequest, outputTokensFor, logFinish, OUTPUT_LIMIT_MESSAGE, imageList } = require("./ai-prompt.cjs");
const { cloudDocument } = require("./cloud-context.cjs");
const { codedError, secureStorageAvailable, serial, imageUnsupported } = require("./chat-completions.cjs");

const API = "https://generativelanguage.googleapis.com/v1beta";
const KEY_FILE = "gemini-key.bin";
const NAME = "Gemini";
const MAX_MODEL_PAGES = 5;
const BLOCK_REASONS = new Set(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY"]);
const MODEL_NOT_FOUND_MESSAGE = `${NAME} couldn't find this model. Check the model ID or choose another text model.`;
const GROUNDING_QUOTA_MESSAGE = "Google Search grounding quota reached for this project. Continuing from the document only.";

const normalizeModel = (id) => (typeof id === "string" ? id.trim().replace(/^models\//, "") : "");
const validModel = (id) => typeof id === "string" && /^[a-z\d][a-z\d._-]{0,127}$/i.test(id) && !id.includes("..");

function geminiError(status, detail = {}, webSearch = false, image = false) {
  const parts = [detail?.status, detail?.message];
  if (Array.isArray(detail?.details)) {
    for (const item of detail.details) parts.push(item?.reason, item?.message);
  }
  const text = parts.filter(Boolean).join(" ");
  const readable = text.replace(/[_-]+/g, " ");
  if (status === 401 || /\bAPI_KEY_INVALID\b|api key not valid|invalid api key/i.test(text)) {
    return codedError(`${NAME} rejected this key. Check your API key in Settings.`, "PROVIDER_AUTH");
  }
  if (status === 403) return codedError(`${NAME} declined this request. Check your API key permissions or choose another model.`, "PROVIDER_AUTH");
  if (status === 404 || /\bnot found\b|\bdoes not exist\b|\bunknown model\b/i.test(readable)) {
    return codedError(MODEL_NOT_FOUND_MESSAGE, "MODEL_NOT_FOUND");
  }
  if (status === 429 || /\bRESOURCE_EXHAUSTED\b/i.test(text)) {
    if (webSearch) return codedError(GROUNDING_QUOTA_MESSAGE, "WEB_GROUNDING_QUOTA");
    return codedError(`${NAME} rate limit or quota exceeded. Check your plan or try again shortly.`, "PROVIDER_TRANSIENT");
  }
  if (status === 413 || /token count exceeds|exceeds the maximum number of tokens|input token count|context.length|context.window|maximum context|too many tokens/i.test(text)) {
    return codedError("This question and its context exceed the model's limit. Select a shorter passage or choose a larger-context model.", "PROVIDER_INPUT_TOO_LARGE");
  }
  if (image && (status === 400 || status === 415 || status === 422)) return imageUnsupported();
  if (status === 400 || status === 422) {
    return codedError(`${NAME} couldn't use this model for the request. Check the model ID or choose another text model.`, "PROVIDER_CONFIG");
  }
  if (status === 502 || status === 503 || /\bUNAVAILABLE\b/i.test(text)) {
    return codedError(`The model is unavailable. Try another ${NAME} model or try again later.`, "PROVIDER_UNAVAILABLE");
  }
  return codedError(`${NAME} couldn't complete the request. Please try again.`, "PROVIDER_TRANSIENT");
}

/** The crop travels as inline data, not as a URL: Gemini expects base64 bytes plus their MIME type. */
function geminiImagePart(image) {
  const match = typeof image === "string" && /^data:image\/([a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(image);
  if (!match || !match[2].trim()) throw codedError("The selected image couldn't be attached. Try selecting the area again.", "INPUT_FAILED");
  return { inlineData: { mimeType: `image/${match[1].toLowerCase()}`, data: match[2].replace(/\s+/g, "") } };
}

/** Converts Margin's chat turns to Gemini's alternating user/model contents array. */
function buildContents(input, images) {
  const contents = [];
  for (const item of input) {
    const role = item.role === "assistant" ? "model" : "user";
    const text = typeof item.content === "string" ? item.content
      : Array.isArray(item.content) ? item.content.filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("\n") : "";
    const last = contents.at(-1);
    if (last && last.role === role) last.parts.push({ text });
    else contents.push({ role, parts: [{ text }] });
  }
  for (const image of imageList(images)) {
    const last = contents.at(-1);
    if (last?.role === "user") last.parts.push(geminiImagePart(image));
    else contents.push({ role: "user", parts: [geminiImagePart(image)] });
  }
  return contents;
}

function plainTitle(value, url) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[\[\]()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160)
    || new URL(url).hostname;
}

/** Gemini's native web search returns grounding metadata we show as plain-text/Markdown sources. */
function groundingFooter(metadata) {
  if (!metadata) return "";
  const seen = new Set();
  const sources = [];
  for (const chunk of Array.isArray(metadata.groundingChunks) ? metadata.groundingChunks : []) {
    const web = chunk?.web;
    if (typeof web?.uri !== "string" || !/^https:\/\//i.test(web.uri) || seen.has(web.uri)) continue;
    seen.add(web.uri);
    sources.push(`[${plainTitle(web.title, web.uri)}](${web.uri.slice(0, 512)})`);
    if (sources.length === 5) break;
  }
  const parts = [];
  if (sources.length) parts.push("\n\nWeb sources: " + sources.join(", "));
  // The API also supplies an HTML search widget; Margin shows the queries as plain text instead of rendering HTML.
  const queries = (Array.isArray(metadata.webSearchQueries) ? metadata.webSearchQueries : [])
    .filter(query => typeof query === "string" && query.trim()).slice(0, 3).map(query => query.trim().slice(0, 120));
  if (queries.length) parts.push("\n\nRelated searches: " + queries.join(" · "));
  return parts.join("");
}

/** Streams text from Gemini's SSE response to `emit`; skips thinking parts and throws on blocks or truncation. */
async function readGeminiAnswer(response, emit, onGrounding, webSearch = false, image = false) {
  if (!response.body) throw codedError(`${NAME} returned an empty answer.`, "MODEL_UNREADABLE");
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = "", finished = false, received = false;
  const consume = block => {
    const data = block.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
    if (!data || data === "[DONE]") return;
    let packet;
    try { packet = JSON.parse(data); } catch { throw codedError(`${NAME} sent an unreadable answer. Please try again.`, "MODEL_UNREADABLE"); }
    if (packet?.error) throw geminiError(Number(packet.error.code), packet.error, webSearch, image);
    if (packet?.promptFeedback?.blockReason) throw codedError("The model declined to return this answer.", "MODEL_UNREADABLE");
    const candidate = packet?.candidates?.[0];
    if (candidate?.groundingMetadata && onGrounding) onGrounding(candidate.groundingMetadata);
    const parts = candidate?.content?.parts;
    if (Array.isArray(parts)) {
      for (const part of parts) {
        if (typeof part?.text === "string" && part.text && !part.thought) { received = true; emit(part.text); }
      }
    }
    const reason = candidate?.finishReason;
    if (reason) logFinish(NAME, reason);
    if (reason === "MAX_TOKENS") throw codedError(OUTPUT_LIMIT_MESSAGE, "MODEL_UNREADABLE");
    if (reason && BLOCK_REASONS.has(reason)) throw codedError("The model declined to return this answer.", "MODEL_UNREADABLE");
    if (reason === "STOP") finished = true;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let split;
      while ((split = /\r?\n\r?\n/.exec(buffer))) {
        consume(buffer.slice(0, split.index));
        buffer = buffer.slice(split.index + split[0].length);
      }
      if (buffer.length > 2_000_000) throw codedError(`${NAME} sent an oversized response.`, "MODEL_UNREADABLE");
      if (done) break;
    }
    if (buffer.trim()) consume(buffer);
    if (!finished || !received) throw codedError(`The ${NAME} connection ended without a complete answer. Please try again.`, "PROVIDER_TRANSIENT");
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function createGemini({ net, safeStorage, file, writeAtomic }) {
  const status = () => ({ configured: fs.existsSync(file(KEY_FILE)) });
  async function credential() {
    if (!status().configured) throw codedError("Connect a Gemini API key in Settings.", "PROVIDER_CONFIG");
    try {
      const { result } = await safeStorage.decryptStringAsync(fs.readFileSync(file(KEY_FILE)));
      return result;
    } catch { throw codedError("Couldn't unlock the Gemini key. Unlock your system key store or replace the key in Settings.", "PROVIDER_CONFIG"); }
  }

  async function request(endpoint, key, options = {}, webSearch = false, image = false) {
    const signal = options.signal || AbortSignal.timeout(20_000);
    let response;
    try {
      response = await net.fetch(API + endpoint, {
        ...options, signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        // Pass the key in a header instead of the URL so it never lands in logs or error messages.
        headers: { Accept: options.body ? "text/event-stream" : "application/json", "x-goog-api-key": key,
          ...(options.body ? { "Content-Type": "application/json" } : {}) },
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw codedError("Couldn't reach Gemini. Check your connection and try again.", "PROVIDER_TRANSIENT");
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const detail = Array.isArray(body) ? body[0]?.error : body?.error;
      throw geminiError(response.status, detail ?? {}, webSearch, image);
    }
    return response;
  }

  async function check(key) {
    const response = await request("/models?pageSize=1", key);
    const data = await response.json().catch(() => null);
    if (!Array.isArray(data?.models)) throw codedError("Gemini couldn't verify the API key.", "PROVIDER_UNAVAILABLE");
  }

  const change = serial();
  return {
    status,
    check: async () => check(await credential()),
    save: (input) => change(async () => {
      if (typeof input !== "string" || !/^[\x21-\x7e]{8,512}$/.test(input.trim())) throw new Error("Enter a valid Gemini API key.");
      const key = input.trim();
      if (!(await secureStorageAvailable(safeStorage))) {
        throw new Error("Unlock or enable your system key store to save a Gemini key.");
      }
      await check(key);
      try { writeAtomic(KEY_FILE, await safeStorage.encryptStringAsync(key)); }
      catch { throw new Error("Couldn't save the key securely. Check your system key store and try again."); }
    }),
    remove: () => change(() => fs.rmSync(file(KEY_FILE), { force: true })),
    models: async () => {
      const key = await credential();
      const seen = new Map();
      let pageToken = "";
      for (let page = 0; page < MAX_MODEL_PAGES; page++) {
        const query = pageToken ? `/models?pageSize=1000&pageToken=${encodeURIComponent(pageToken)}` : "/models?pageSize=1000";
        const data = await (await request(query, key)).json().catch(() => null);
        if (!Array.isArray(data?.models)) throw codedError("Couldn't read the model list. Enter a model ID or try again.", "PROVIDER_UNAVAILABLE");
        for (const m of data.models) {
          if (!Array.isArray(m?.supportedGenerationMethods) || !m.supportedGenerationMethods.includes("generateContent")) continue;
          const id = normalizeModel(m.name);
          if (!validModel(id) || seen.has(id)) continue;
          seen.set(id, {
            id,
            name: typeof m.displayName === "string" && m.displayName ? m.displayName.slice(0, 160) : id,
            contextLength: Number.isSafeInteger(m.inputTokenLimit) && m.inputTokenLimit > 0 ? m.inputTokenLimit : null,
          });
        }
        if (typeof data.nextPageToken !== "string" || !data.nextPageToken) break;
        pageToken = data.nextPageToken;
      }
      return [...seen.values()].sort((a, b) => {
        const aGemini = a.id.startsWith("gemini-"), bGemini = b.id.startsWith("gemini-");
        if (aGemini !== bGemini) return aGemini ? -1 : 1;
        if (a.id.startsWith(b.id + "-")) return 1;
        if (b.id.startsWith(a.id + "-")) return -1;
        return b.id.localeCompare(a.id, undefined, { numeric: true });
      });
    },
    ask: async ({ model, document, messages, images, image, webSearch, maxOutputTokens }, emit, signal) => {
      const id = normalizeModel(model);
      if (!validModel(id)) throw codedError("Choose a Gemini model in Settings.", "PROVIDER_CONFIG");
      const scoped = cloudDocument(document, messages);
      const pictures = [...imageList(image), ...imageList(images)];
      const { instructions, input } = chatRequest(id, scoped, messages, pictures, maxOutputTokens);
      const budget = outputTokensFor(scoped, maxOutputTokens);
      const thinkingBudget = /^gemini-(2\.5|3)/.test(id) ? Math.min(2048, Math.max(256, Math.floor(budget / 4))) : 0;
      let streamed = false;
      const emitText = (text) => { streamed = true; emit(text); };
      const attempt = async (native) => {
        const body = JSON.stringify({
          systemInstruction: { parts: [{ text: instructions }] },
          contents: buildContents(input, pictures),
          generationConfig: { maxOutputTokens: budget,
            ...(thinkingBudget ? { thinkingConfig: { thinkingBudget } } : {}) },
          ...(native ? { tools: [{ googleSearch: {} }] } : {}),
        });
        const timer = AbortSignal.timeout(5 * 60_000);
        try {
          const response = await request(`/models/${id}:streamGenerateContent?alt=sse`, await credential(),
            { method: "POST", body, signal: AbortSignal.any([signal, timer]) }, native, pictures.length > 0);
          let grounding = null;
          await readGeminiAnswer(response, emitText, (metadata) => { grounding = metadata; }, native, pictures.length > 0);
          if (native) { const footer = groundingFooter(grounding); if (footer) emit(footer); }
        } catch (error) {
          if (timer.aborted && !signal.aborted) throw codedError("Gemini didn't finish answering within 5 minutes. Try again, or ask about a shorter passage.", "PROVIDER_TRANSIENT");
          throw error;
        }
      };
      try {
        await attempt(!!webSearch);
      } catch (error) {
        if (error?.code === "WEB_GROUNDING_QUOTA" && webSearch && !streamed && !signal.aborted) {
          emit.notice?.(GROUNDING_QUOTA_MESSAGE);
          await attempt(false);
          return;
        }
        throw error;
      }
    },
  };
}

module.exports = { createGemini, validModel, buildContents, geminiImagePart, groundingFooter };
