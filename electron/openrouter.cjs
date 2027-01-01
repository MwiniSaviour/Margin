const fs = require("node:fs");
const { chatRequest, outputLimitError, logFinish, imageList } = require("./ai-prompt.cjs");
const { cloudDocument } = require("./cloud-context.cjs");
const { codedError, providerError: sharedError, readAnswer, secureStorageAvailable, serial } = require("./chat-completions.cjs");

const API = "https://openrouter.ai/api/v1";
const KEY_FILE = "openrouter-key.bin";
const validModel = (id) => typeof id === "string" && /^[a-z\d_~@.-]+\/[a-z\d_:./~@-]+$/i.test(id) && id.length <= 256;

const NAME = "OpenRouter";
const providerError = (status, detail, options) => sharedError(NAME, status, detail, options);

function createOpenRouter({ net, safeStorage, file, writeAtomic }) {
  const status = () => ({ configured: fs.existsSync(file(KEY_FILE)) });
  async function credential() {
    if (!status().configured) throw codedError("Connect an OpenRouter API key in Settings.", "PROVIDER_CONFIG");
    try {
      const { result } = await safeStorage.decryptStringAsync(fs.readFileSync(file(KEY_FILE)));
      return result;
    } catch { throw codedError("Couldn't unlock the OpenRouter key. Unlock your system key store or replace the key in Settings.", "PROVIDER_CONFIG"); }
  }

  async function request(endpoint, key, options = {}, image = false) {
    const signal = options.signal || AbortSignal.timeout(20_000);
    let response;
    try {
      response = await net.fetch(API + endpoint, {
        ...options, signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        headers: { Accept: options.body ? "text/event-stream" : "application/json", Authorization: "Bearer " + key,
          ...(options.body ? { "Content-Type": "application/json" } : {}) },
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw codedError("Couldn't reach OpenRouter. Check your connection and try again.", "PROVIDER_TRANSIENT");
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw providerError(response.status, body?.error ?? {}, { image });
    }
    return response;
  }

  async function check(key) {
    const response = await request("/key", key);
    const data = await response.json().catch(() => null);
    if (!data?.data || typeof data.data !== "object") throw codedError("OpenRouter couldn't verify the API key.", "PROVIDER_UNAVAILABLE");
  }

  // Order writes across windows, so removing a key during a connection check takes effect last.
  const change = serial();
  return {
    status,
    check: async () => check(await credential()),
    save: (input) => change(async () => {
      if (typeof input !== "string" || !/^[\x21-\x7e]{8,512}$/.test(input.trim())) throw new Error("Enter a valid OpenRouter API key.");
      const key = input.trim();
      if (!(await secureStorageAvailable(safeStorage))) {
        throw new Error("Unlock or enable your system key store to save an OpenRouter key.");
      }
      await check(key);
      try { writeAtomic(KEY_FILE, await safeStorage.encryptStringAsync(key)); }
      catch { throw new Error("Couldn't save the key securely. Check your system key store and try again."); }
    }),
    remove: () => change(() => fs.rmSync(file(KEY_FILE), { force: true })),
    models: async () => {
      const response = await request("/models?output_modalities=text", await credential());
      const { data } = await response.json();
      if (!Array.isArray(data)) throw codedError("Couldn't read the model list. Enter a model ID or try again.", "PROVIDER_UNAVAILABLE");
      return data.filter(m => validModel(m?.id) && m.architecture?.input_modalities?.includes("text") && m.architecture?.output_modalities?.includes("text"))
        .map(m => ({ id: m.id, name: typeof m.name === "string" ? m.name.slice(0, 160) : m.id,
          contextLength: Number.isSafeInteger(m.context_length) && m.context_length > 0 ? m.context_length : null,
          inputModalities: m.architecture.input_modalities.filter(mode => typeof mode === "string") }));
    },
    ask: async ({ model, document, messages, images, image, maxOutputTokens }, emit, signal) => {
      if (!validModel(model)) throw codedError("Choose an OpenRouter model in Settings.", "PROVIDER_CONFIG");
      const pictures = [...imageList(image), ...imageList(images)];
      const { instructions, input, max_tokens } = chatRequest(model, cloudDocument(document, messages), messages, pictures, maxOutputTokens);
      // Small-context endpoints can otherwise silently drop the middle of the document.
      const body = JSON.stringify({ model, messages: [{ role: "system", content: instructions }, ...input], stream: true, max_tokens,
        plugins: [{ id: "context-compression", enabled: false }] });
      const timer = AbortSignal.timeout(5 * 60_000);
      let response;
      try {
        response = await request("/chat/completions", await credential(), { method: "POST", body, signal: AbortSignal.any([signal, timer]) }, pictures.length > 0);
      } catch (error) {
        if (timer.aborted && !signal.aborted) throw codedError("OpenRouter didn't finish answering within 5 minutes. Try again, or ask about a shorter passage.", "PROVIDER_TRANSIENT");
        throw error;
      }
      try { await readAnswer(NAME, response, emit, { image: pictures.length > 0 }); }
      catch (error) { throw outputLimitError(NAME, error); }
      logFinish(NAME, "stop");
    },
  };
}

module.exports = { createOpenRouter };
