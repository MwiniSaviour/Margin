
const { chatRequest, outputTokensFor, outputLimitError, logFinish, MIN_OUTPUT_TOKENS, imageList } = require("./ai-prompt.cjs");
const { codedError, readAnswer, imageUnsupported } = require("./chat-completions.cjs");

const TOKEN_CHARS = 3;
const IMAGE_TOKENS = 1024;
const OUTPUT_SAFETY_TOKENS = 128;
const MIN_DOC_CHARS = 256;
const KINDS = new Set(["ollama", "llama-server"]);
const Q4_K_M_BPW = 4.89;
const OVERHEAD = 500_000_000;
const KV_BYTES = 1;
const LAYERS = 32;
const KV_HEADS = 8;
const HEAD_DIM = 128;
const STOPWORDS = new Set(["the", "a", "an", "and", "or", "of", "for", "on", "in", "to", "is", "are", "what", "does", "do", "how", "why", "with", "about", "this", "that", "it", "as", "by"]);
const VISION_INSTRUCTIONS = "Describe this page's charts, figures, tables and layout in at most 200 characters. Say 'Mostly text' when there is little to describe. Never invent content.";

function friendlyLocalError(status, detail, hasImages = false) {
  if (/exceed_context_size_error|exceeds? .*context|input length exceeds/i.test(detail)) {
    return codedError("The document and prompt are larger than this model's context window. Narrow the page range, ask a shorter question, free memory, or use a larger-context model.", "PROVIDER_INPUT_TOO_LARGE");
  }
  if (hasImages && (status === 400 || status === 415 || status === 422 || /image|vision|multimodal|mmproj/i.test(String(detail)))) {
    return imageUnsupported();
  }
  const message = `The local runtime returned HTTP ${status}${detail ? `: ${detail.slice(0, 180).trim()}` : ""}.`;
  if (status === 401 || status === 403) return codedError(message, "PROVIDER_AUTH");
  if (status === 404) return codedError(message, /model|not found|pull/i.test(String(detail)) ? "MODEL_NOT_FOUND" : "PROVIDER_CONFIG");
  if (status === 429) return codedError(message, "PROVIDER_TRANSIENT");
  if (status === 502 || status === 503) return codedError(message, "PROVIDER_UNAVAILABLE");
  if (status === 400 || status === 422) return codedError(message, "PROVIDER_CONFIG");
  return codedError(message, "PROVIDER_TRANSIENT");
}

async function readOllamaAnswer(name, response, emit) {
  if (!response.body) throw codedError(`${name} returned an empty answer.`, "MODEL_UNREADABLE");
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = "", finished = false, received = false;
  const consume = line => {
    if (!line.trim()) return;
    let packet;
    try { packet = JSON.parse(line); } catch { throw codedError(`${name} sent an unreadable answer. Please try again.`, "MODEL_UNREADABLE"); }
    if (packet?.error) {
      const detail = typeof packet.error === "string" ? packet.error : packet.error.message;
      if (/exceed_context_size_error|exceeds? .*context|input length exceeds/i.test(String(detail))) {
        throw codedError("The document and prompt are larger than this model's context window. Narrow the page range, ask a shorter question, free memory, or use a larger-context model.", "PROVIDER_INPUT_TOO_LARGE");
      }
      throw codedError(`${name} couldn't complete the request${detail ? `: ${String(detail).slice(0, 180).trim()}` : "."}`, "PROVIDER_TRANSIENT");
    }
    if (packet?.done_reason === "length") throw codedError("The model reached its output limit. Ask for a shorter answer.", "MODEL_UNREADABLE");
    if (typeof packet?.message?.content === "string" && packet.message.content) {
      received = true;
      emit(packet.message.content);
    }
    if (packet?.done === true) finished = true;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let split;
      while ((split = /\r?\n/.exec(buffer))) {
        const line = buffer.slice(0, split.index);
        buffer = buffer.slice(split.index + split[0].length);
        if (line.length > 2_000_000) throw codedError(`${name} sent an oversized response.`, "MODEL_UNREADABLE");
        consume(line);
      }
      if (buffer.length > 2_000_000) throw codedError(`${name} sent an oversized response.`, "MODEL_UNREADABLE");
      if (done) break;
    }
    if (buffer.trim()) consume(buffer);
    if (!finished || !received) throw codedError(`The ${name} connection ended without a complete answer. Please try again.`, "PROVIDER_TRANSIENT");
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function isLoopback(baseUrl) {
  if (typeof baseUrl !== "string" || baseUrl.length > 512) return false;
  let url;
  try { url = new URL(baseUrl); } catch { return false; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password || url.search || url.hash) return false;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return false;
  return true;
}

function parseLocalEndpoints(input) {
  if (!Array.isArray(input)) return [];
  return input.filter(item => item && KINDS.has(item.kind) && isLoopback(item.baseUrl))
    .map(item => ({ kind: item.kind, baseUrl: new URL(item.baseUrl).origin,
      ...(typeof item.token === "string" && item.token ? { token: item.token } : {}) }));
}

function friendlyProbeError(error) {
  const message = String(error?.message ?? "");
  if (error?.name === "AbortError" || /timed? ?out|abort/i.test(message)) {
    return "The local runtime didn't respond in time.";
  }
  const code = error?.cause?.code ?? error?.code ?? "";
  if (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "ENOTFOUND" || /fetch failed|network/i.test(message)) {
    return "The local runtime isn't running. Start it and try again.";
  }
  return message || "The local runtime is unavailable.";
}

function bearerFor(baseUrl, endpoints, token) {
  if (typeof token === "string" && token) return { Authorization: `Bearer ${token}` };
  let origin;
  try { origin = new URL(baseUrl).origin; } catch { return {}; }
  const found = endpoints.find(endpoint => endpoint.baseUrl === origin && typeof endpoint.token === "string" && endpoint.token);
  return found ? { Authorization: `Bearer ${found.token}` } : {};
}

function parseOllamaTags(json) {
  const rows = Array.isArray(json?.models) ? json.models : [];
  return rows.filter(row => row && typeof row.name === "string" && row.name.length > 0 && row.name.length <= 256
    && Number.isFinite(row.size) && row.size >= 0)
    .map(row => ({ id: row.name, name: row.name, bytes: row.size, source: "ollama" }));
}

function parseOllamaCapabilities(json) {
  if (!Array.isArray(json?.capabilities)) return undefined;
  return json.capabilities.includes("vision");
}

function parseOllamaContextLength(json) {
  const info = json?.modelinfo && typeof json.modelinfo === "object" ? json.modelinfo : {};
  for (const [key, value] of Object.entries(info)) {
    if (/context_length$/i.test(key) && Number.isSafeInteger(value) && value >= 1024) return value;
  }
  return 0;
}

function parseLlamaModels(json) {
  const rows = Array.isArray(json?.data) ? json.data : [];
  return rows.filter(row => row && typeof row.id === "string" && /^[\x21-\x7e]{1,256}$/.test(row.id))
    .map(row => ({ id: row.id, name: row.id, bytes: 0, source: "llama-server" }));
}

function paramsFromName(name) {
  const match = String(name).match(/(\d+(?:\.\d+)?)\s*b\b/i);
  const value = match ? Number(match[1]) : 3;
  return Number.isFinite(value) && value > 0 ? value : 3;
}

function localBudget({ model, bytes = 0, contextTokens = 4096, availableBytes }) {
  const available = Number.isFinite(availableBytes) && availableBytes > 0 ? availableBytes : 4 * 1024 ** 3;
  const modelBytes = Number.isFinite(bytes) && bytes > 0 ? bytes : paramsFromName(model) * Q4_K_M_BPW / 8 * 1_000_000_000;
  const compute = (context) => {
    const kv = 2 * LAYERS * KV_HEADS * HEAD_DIM * context * KV_BYTES;
    const total = modelBytes + kv + OVERHEAD;
    return { ok: total <= available, contextTokens: context, weightsBytes: modelBytes, kvBytes: kv, totalBytes: total };
  };
  let result = compute(contextTokens);
  if (!result.ok && contextTokens !== 2048) result = compute(2048);
  return result;
}

function pageBlocks(text) {
  const source = String(text || "");
  const matches = [...source.matchAll(/\[Page (\d+)\]\n/g)];
  return matches.map((match, index) => {
    const end = index + 1 < matches.length ? matches[index + 1].index : source.length;
    const chunk = index === 0 && match.index > 0
      ? source.slice(0, match.index) + source.slice(match.index + match[0].length, end)
      : source.slice(match.index + match[0].length, end);
    return { page: Number(match[1]), text: chunk.trim() };
  });
}

function selectPassages(text, question, maxChars) {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? maxChars : 16_000;
  const words = (String(question || "").toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter(word => !STOPWORDS.has(word));
  const wanted = new Set(words);
  const blocks = pageBlocks(String(text || ""))
    .map(block => {
      let score = 0;
      for (const word of (block.text.toLowerCase().match(/[a-z0-9]{3,}/g) || [])) if (wanted.has(word)) score++;
      return { ...block, score };
    })
    .sort((a, b) => b.score - a.score || a.page - b.page);
  const ranked = blocks.some(block => block.score > 0) ? blocks.filter(block => block.score > 0) : blocks;
  const chosen = [];
  let remaining = limit;
  for (const block of ranked) {
    if (remaining <= 0) break;
    const content = block.text.slice(0, remaining);
    chosen.push({ page: block.page, text: content });
    remaining -= content.length;
  }
  return chosen;
}

function estimateTokens(messages) {
  let images = 0;
  const cleaned = JSON.parse(JSON.stringify(messages ?? [], (_key, value) => {
    if (value && typeof value === "object" && value.type === "image_url") {
      images += 1;
      return { type: "image_url", image_url: { url: "[image]" } };
    }
    return value;
  }));
  return Math.ceil(JSON.stringify(cleaned).length / TOKEN_CHARS) + images * IMAGE_TOKENS;
}

function localDocument(document, messages, maxChars) {
  const last = messages[messages.length - 1];
  const original = String(document?.text ?? "");
  if (document?.contextPack) {
    const capped = original.slice(0, maxChars);
    return { ...document, text: capped, truncated: !!document?.truncated || capped.length < original.length,
      localCompact: true };
  }
  const selected = String(last?.context?.text ?? "");
  let full = original;
  let passageIncluded = false;
  if (last?.context && selected.trim()) {
    const excerpt = selected.slice(0, Math.max(0, maxChars - 32));
    const marker = `[Page ${last.context.page}]\n`;
    const at = original.indexOf(marker);
    full = at >= 0 ? original.slice(0, at + marker.length) + excerpt + "\n" + original.slice(at + marker.length)
      : `${marker}${excerpt}\n\n${original}`;
    passageIncluded = true;
  }
  const capped = full.slice(0, maxChars);
  return { ...document, text: capped, truncated: !!document?.truncated || capped.length < full.length,
    localCompact: true, ...(passageIncluded ? { passageIncluded: true } : {}) };
}

function chatMessages(model, source, messages, maxOutputTokens, images) {
  const { instructions, input } = chatRequest(model, source, messages, images, maxOutputTokens);
  return [{ role: "system", content: instructions }, ...input];
}

function buildRequest(model, document, messages, maxChars, maxOutputTokens, images) {
  const source = localDocument(document, messages, maxChars);
  const { instructions, input, max_tokens } = chatRequest(model, source, messages, images, maxOutputTokens);
  return { model, stream: true, max_tokens, messages: [{ role: "system", content: instructions }, ...input] };
}

function planLocalRequest(model, document, messages, contextTokens, maxOutputTokens, images) {
  const window = Number.isSafeInteger(contextTokens) && contextTokens >= 1024 ? contextTokens : 4096;
  const limit = outputTokensFor(document, maxOutputTokens);
  let docChars = Math.max(MIN_DOC_CHARS, window * TOKEN_CHARS);
  let kept = Array.isArray(messages) ? messages.slice() : [];
  const build = () => {
    const source = localDocument(document, kept, docChars);
    return chatMessages(model, source, kept, maxOutputTokens, images);
  };
  let planned = build();
  let promptTokens = estimateTokens(planned);
  let room = window - promptTokens - OUTPUT_SAFETY_TOKENS;
  while (room < MIN_OUTPUT_TOKENS && (kept.length > 1 || docChars > MIN_DOC_CHARS)) {
    if (kept.length > 1) kept = kept.slice(1);
    else docChars = Math.max(MIN_DOC_CHARS, Math.floor(docChars / 2));
    planned = build();
    promptTokens = estimateTokens(planned);
    room = window - promptTokens - OUTPUT_SAFETY_TOKENS;
  }
  return {
    messages: planned,
    max_tokens: Math.max(MIN_OUTPUT_TOKENS, Math.min(limit, room)),
    fits: room >= MIN_OUTPUT_TOKENS,
    promptTokens,
    contextTokens: window,
  };
}

function ollamaMessages(messages) {
  return messages.map(message => {
    if (!Array.isArray(message?.content)) return message;
    const text = message.content
      .filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("\n");
    const images = message.content.filter(part => part?.type === "image_url").map(part => {
      const match = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i.exec(String(part?.image_url?.url ?? ""));
      if (!match || !match[1].trim()) throw codedError("The attached image couldn't be read. Choose the image again.", "INPUT_FAILED");
      return match[1].replace(/\s+/g, "");
    });
    const rest = { ...message };
    delete rest.content;
    return { ...rest, content: text, ...(images.length ? { images } : {}) };
  });
}

function createLocalRuntime({ fetch: fetchImpl, endpoints = [] }) {
  const allowed = parseLocalEndpoints(endpoints);
  const resident = new Map();
  const unload = async (baseUrl, model) => {
    if (resident.get(baseUrl) !== model) return;
    resident.delete(baseUrl);
    const endpoint = allowed.find(entry => entry.baseUrl === new URL(baseUrl).origin);
    if (!endpoint || endpoint.kind !== "ollama") return;
    try {
      await fetchImpl(endpoint.baseUrl + "/api/generate", {
        method: "POST", body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(5_000),
      });
    } catch { }
  };
  const makeRoom = async (baseUrl, model) => {
    for (const [url, loaded] of resident.entries()) {
      if (url !== baseUrl && loaded !== model) await unload(url, loaded);
      else if (url === baseUrl && loaded !== model) await unload(url, loaded);
    }
    resident.set(baseUrl, model);
  };
  const unloadAll = async () => {
    for (const [baseUrl, model] of [...resident.entries()]) await unload(baseUrl, model);
  };
  return {
    endpoints: allowed,
    unloadAll,
    async status() {
      const results = [];
      for (const endpoint of allowed) {
        const path = endpoint.kind === "ollama" ? "/api/tags" : "/v1/models";
        try {
          const response = await fetchImpl(endpoint.baseUrl + path, { signal: AbortSignal.timeout(3000),
            ...(endpoint.token ? { headers: { Authorization: `Bearer ${endpoint.token}` } } : {}) });
          if (!response.ok) {
            const detail = await response.text().catch(() => "");
            throw new Error(`status ${response.status}${detail ? `: ${detail.slice(0, 180).trim()}` : ""}`);
          }
          const json = await response.json();
          let models = endpoint.kind === "ollama" ? parseOllamaTags(json) : parseLlamaModels(json);
          if (endpoint.kind === "ollama" && models.length) {
            models = await Promise.all(models.map(async (model) => {
              try {
                const shown = await fetchImpl(endpoint.baseUrl + "/api/show", {
                  method: "POST", body: JSON.stringify({ name: model.id }), signal: AbortSignal.timeout(3000),
                });
                if (!shown.ok) return model;
                const details = await shown.json();
                const contextTokens = parseOllamaContextLength(details);
                const vision = parseOllamaCapabilities(details);
                return { ...model, ...(contextTokens ? { contextTokens } : {}), ...(vision === undefined ? {} : { vision }) };
              } catch { return model; }
            }));
          }
          results.push({ kind: endpoint.kind, baseUrl: endpoint.baseUrl, ok: true, models });
        } catch (error) {
          results.push({ kind: endpoint.kind, baseUrl: endpoint.baseUrl, ok: false, models: [], error: friendlyProbeError(error) });
        }
      }
      return results;
    },
    async ask({ baseUrl, model, bytes = 0, token, document, messages, images, image, contextTokens = 4096, maxOutputTokens }, emit, signal) {
      if (!isLoopback(baseUrl)) throw codedError("Local answers can only go to a loopback address.", "PROVIDER_CONFIG");
      if (typeof model !== "string" || !model.trim()) throw codedError("Choose a local model first.", "PROVIDER_CONFIG");
      const pictures = [...imageList(image), ...imageList(images)];
      await makeRoom(baseUrl, model);
      const planned = planLocalRequest(model, document, messages, contextTokens, maxOutputTokens, pictures);
      if (!planned.fits) {
        throw codedError(`The local request needs about ${planned.promptTokens + MIN_OUTPUT_TOKENS} context tokens, but this model only has ${planned.contextTokens}. Free memory, use a larger-context model, or narrow the question.`, "PROVIDER_INPUT_TOO_LARGE");
      }
      const endpoint = allowed.find(entry => entry.baseUrl === new URL(baseUrl).origin);
      const ollama = endpoint?.kind !== "llama-server";
      const qwen3 = /qwen3/i.test(String(model));
      const body = ollama
        ? JSON.stringify({ model, stream: true, messages: ollamaMessages(planned.messages),
            ...(qwen3 ? { think: false } : {}),
            options: { num_ctx: planned.contextTokens, num_predict: planned.max_tokens } })
        : JSON.stringify({ model, stream: true, max_tokens: planned.max_tokens, messages: planned.messages,
            ...(qwen3 ? { chat_template_kwargs: { enable_thinking: false } } : {}) });
      const url = baseUrl.replace(/\/+$/, "") + (ollama ? "/api/chat" : "/v1/chat/completions");
      let response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          body,
          credentials: "omit",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal,
          headers: {
            "Content-Type": "application/json",
            Accept: ollama ? "application/x-ndjson" : "text/event-stream",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        if (error?.name === "AbortError" || error?.name === "TimeoutError") throw codedError("The local runtime didn't respond in time. Check that it is running, then try again.", "LOCAL_TRANSIENT");
        throw codedError("Couldn't reach the local runtime. Start it, check the selected runtime, and try again.", "LOCAL_TRANSIENT");
      }
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw friendlyLocalError(response.status, detail, pictures.length > 0);
      }
      try {
        await (ollama ? readOllamaAnswer("Local model", response, emit)
          : readAnswer("Local model", response, emit, { image: pictures.length > 0 }));
      } catch (error) {
        if (error?.code) throw error;
        if (pictures.length && /image|vision|multimodal|mmproj/i.test(String(error?.message))) throw imageUnsupported();
        throw outputLimitError("Local model", error);
      }
      logFinish("Local model", "stop");
    },
    async describe({ baseUrl, model, bytes = 0, token, image, question = "Describe this page" }, emit, signal) {
      if (!isLoopback(baseUrl)) throw new Error("Vision can only use a loopback address.");
      if (typeof model !== "string" || !model.trim()) throw new Error("Choose a vision model first.");
      if (typeof image !== "string" || !image.startsWith("data:image/")) throw new Error("A page image is required.");
      await makeRoom(baseUrl, model);
      const body = JSON.stringify({ model, stream: true, messages: [
        { role: "system", content: VISION_INSTRUCTIONS },
        { role: "user", content: [{ type: "text", text: question }, { type: "image_url", image_url: { url: image } }] },
      ] });
      const response = await fetchImpl(baseUrl.replace(/\/+$/, "") + "/v1/chat/completions", {
        method: "POST", body, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal,
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...bearerFor(baseUrl, allowed, token) },
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(`The vision model returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 180).trim()}` : ""}. Check that it supports images.`);
      }
      try { await readAnswer("Vision model", response, emit); }
      catch (error) { throw outputLimitError("Vision model", error); }
    },
    async route({ baseUrl, model, token, question, documents = [] }, signal) {
      if (!isLoopback(baseUrl)) throw new Error("Routing can only use a loopback address.");
      if (typeof model !== "string" || !model.trim()) throw new Error("Choose a model first.");
      await makeRoom(baseUrl, model);
      const names = documents.map(entry => String(entry?.name ?? "").slice(0, 120)).filter(Boolean).slice(0, 20);
      const prompt = `Available documents: ${names.join(", ") || "none"}\nQuestion: ${String(question || "").slice(0, 500)}\nReply with NONE, or only the names from the list separated by commas. No other words.`;
      const body = JSON.stringify({ model, stream: false, messages: [
        { role: "system", content: "You select documents. Reply with NONE or matching names only." },
        { role: "user", content: prompt },
      ] });
      const response = await fetchImpl(baseUrl.replace(/\/+$/, "") + "/v1/chat/completions", {
        method: "POST", body, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal,
        headers: { "Content-Type": "application/json", Accept: "application/json", ...bearerFor(baseUrl, allowed, token) },
      });
      if (!response.ok) throw new Error(`Routing failed (${response.status}).`);
      const json = await response.json();
      const answer = String(json?.choices?.[0]?.message?.content ?? "").toLowerCase();
      return names.filter(name => answer.includes(name.toLowerCase()));
    },
  };
}

module.exports = {   isLoopback, parseOllamaTags, parseOllamaCapabilities, parseLlamaModels, parseLocalEndpoints, friendlyProbeError, localBudget,
  pageBlocks, selectPassages, estimateTokens, localDocument, buildRequest, planLocalRequest, createLocalRuntime };
