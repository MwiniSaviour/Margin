// Shared by the providers that speak the OpenAI-style Chat Completions API (OpenRouter and custom endpoints).

const IMAGE_UNSUPPORTED_CODE = "IMAGE_UNSUPPORTED";
const IMAGE_UNSUPPORTED = "The selected model cannot inspect images. Choose a vision-capable model.";

function imageUnsupported() {
  return Object.assign(new Error(IMAGE_UNSUPPORTED), { code: IMAGE_UNSUPPORTED_CODE });
}

function codedError(message, code) {
  return Object.assign(new Error(message), { code });
}

function providerError(name, status, detail = {}, options = {}) {
  if (status === 401) return codedError(`${name} rejected this key. Check your API key in Settings.`, "PROVIDER_AUTH");
  if (status === 403) return codedError(`${name} declined this request. Check your key permissions or choose another model.`, "PROVIDER_AUTH");
  if (status === 402) return codedError(`There are insufficient ${name} credits for this request. Check your balance or choose a less expensive model.`, "PROVIDER_CONFIG");
  if (status === 429) return codedError(`${name} is rate limiting requests. Try again shortly.`, "PROVIDER_TRANSIENT");
  const text = `${String(detail.code ?? "")} ${String(detail.message ?? "")}`;
  if (status === 413 || /context.length|context.window|maximum context|too many tokens/i.test(text)) {
    return codedError("This question and its context exceed the model’s limit. Select a shorter passage or choose a larger-context model.", "PROVIDER_INPUT_TOO_LARGE");
  }
  if (options.image && (status === 400 || status === 415 || status === 422 || (status === 404 && /image|vision|multimodal/i.test(text)))) {
    return imageUnsupported();
  }
  if (status === 404 || status === 400 || status === 422) return codedError(`${name} couldn't use this model for the request. Check the model ID or choose another text model.`, "PROVIDER_CONFIG");
  if (status === 502 || status === 503) return codedError(`The model is unavailable. Try another ${name} model or try again later.`, "PROVIDER_UNAVAILABLE");
  return codedError(`${name} couldn't complete the request. Please try again.`, "PROVIDER_TRANSIENT");
}

/** Streams the text of a Chat Completions answer to `emit`; throws if it ends early or reports an error. */
async function readAnswer(name, response, emit, options = {}) {
  if (!response.body) throw codedError(`${name} returned an empty answer.`, "MODEL_UNREADABLE");
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = "", finished = false, received = false;
  const consume = block => {
    const data = block.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
    if (!data) return;
    if (data === "[DONE]") { finished = true; return; }
    let packet;
    try { packet = JSON.parse(data); } catch { throw codedError(`${name} sent an unreadable answer. Please try again.`, "MODEL_UNREADABLE"); }
    const choice = packet?.choices?.[0];
    if (packet?.error || choice?.finish_reason === "error") throw providerError(name, Number(packet?.error?.code), packet?.error, options);
    if (choice?.finish_reason === "length") throw codedError("The model reached its output limit. Ask for a shorter answer.", "MODEL_UNREADABLE");
    if (choice?.finish_reason === "content_filter") throw codedError("The model declined to return this answer.", "MODEL_UNREADABLE");
    if (typeof choice?.delta?.content === "string" && choice.delta.content) { received = true; emit(choice.delta.content); }
    if (choice?.finish_reason === "stop") finished = true;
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
      if (buffer.length > 2_000_000) throw codedError(`${name} sent an oversized response.`, "MODEL_UNREADABLE");
      if (done) break;
    }
    if (buffer.trim()) consume(buffer);
    if (!finished || !received) throw codedError(`The ${name} connection ended without a complete answer. Please try again.`, "PROVIDER_TRANSIENT");
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

/** Saves secrets only where the operating system protects them (never Linux's plain-text fallback). */
async function secureStorageAvailable(safeStorage) {
  return (await safeStorage.isAsyncEncryptionAvailable())
    && !(process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text");
}

/** Runs actions one after another, so removing a key during a connection check takes effect last. */
function serial() {
  let changes = Promise.resolve();
  return (action) => {
    const result = changes.then(action);
    changes = result.catch(() => {});
    return result;
  };
}

module.exports = { providerError, readAnswer, codedError, secureStorageAvailable, serial, imageUnsupported, IMAGE_UNSUPPORTED, IMAGE_UNSUPPORTED_CODE };
