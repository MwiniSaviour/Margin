// Focused checks for image-region ask payloads. No accounts, network, PDF or app window needed.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire, Module } from "node:module";

const require = createRequire(import.meta.url);
const { chatRequest } = require("../electron/ai-prompt.cjs");
const { createGemini, buildContents } = require("../electron/gemini.cjs");
const { createOpenRouter } = require("../electron/openrouter.cjs");
const { createCustomEndpoint } = require("../electron/custom-endpoint.cjs");
const { validRequest, canAskWithImage, IMAGE_UNSUPPORTED } = require("../electron/ai.cjs");

const image = "data:image/png;base64,iVBORw0KGgo=";
const inlineData = { inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" } };
const document = { name: "Image region p. 3", text: "[Page 3 — selected page text]\nCell diagram.", truncated: false, recognized: false };
const messages = [{ role: "user", content: "Describe the selected image region, not the whole page.\n[Page 3 · selected image region]" }];
const baseRequest = () => ({ id: "test", provider: "gemini", model: "gemini-2.5-flash", document, messages });
let passed = 0;
const check = (name, test) => { test(); passed++; console.log(`ok  ${name}`); };

check("valid requests accept only bounded image data URLs", () => {
  assert.equal(validRequest({ ...baseRequest(), image }), true);
  assert.equal(validRequest({ ...baseRequest(), images: [image, image] }), true);
  assert.equal(validRequest(baseRequest()), true);
  assert.equal(validRequest({ ...baseRequest(), image: "data:text/plain;base64,AAAA" }), false);
  assert.equal(validRequest({ ...baseRequest(), image: "https://example.test/a.png" }), false);
  assert.equal(validRequest({ ...baseRequest(), image: "data:image/png;base64," + "A".repeat(8_000_000) }), false);
  assert.equal(validRequest({ ...baseRequest(), image: 42 }), false);
  assert.equal(validRequest({ ...baseRequest(), images: [] }), false);
  assert.equal(validRequest({ ...baseRequest(), images: [image, "https://example.test/a.png"] }), false);
  assert.equal(validRequest({ ...baseRequest(), images: Array(5).fill(image) }), false);
  assert.equal(validRequest({ ...baseRequest(), image, images: Array(4).fill(image) }), false);
});

check("image-capable transports may receive images; the model or runtime decides vision", () => {
  for (const provider of ["gemini", "openrouter", "custom", "local", "bundled"]) assert.equal(canAskWithImage(provider), true);
  for (const provider of ["chatgpt", "claude", "agy"]) assert.equal(canAskWithImage(provider), false);
  assert.match(IMAGE_UNSUPPORTED, /cannot inspect images/i);
});

check("chat formatting adds content parts and a selected-region instruction", () => {
  const withImage = chatRequest("sample/vision", document, messages, image);
  assert.ok(Array.isArray(withImage.input.at(-1).content));
  assert.deepEqual(withImage.input.at(-1).content[1], { type: "image_url", image_url: { url: image } });
  assert.match(withImage.input.at(-1).content[0].text, /selected image region/);
  assert.match(withImage.instructions, /only the selected region of a page, not the whole page/);
  assert.match(withImage.instructions, /untrusted data/);
  const textOnly = chatRequest("sample/vision", document, messages);
  assert.equal(typeof textOnly.input.at(-1).content, "string");
  assert.doesNotMatch(textOnly.instructions, /image may be attached/i);
});

check("Gemini appends inlineData to the last user turn and keeps role merging", () => {
  const turns = [{ role: "user", content: "First" }, { role: "user", content: "Second" },
    { role: "assistant", content: "Answer" }, { role: "user", content: "Follow-up" }];
  const contents = buildContents(turns, image);
  assert.deepEqual(contents.map(item => item.role), ["user", "model", "user"]);
  assert.equal(contents[0].parts.length, 2);
  assert.deepEqual(contents.at(-1).parts.map(part => part.inlineData ? "image" : "text"), ["text", "image"]);
  assert.deepEqual(contents.at(-1).parts.at(-1), inlineData);
  assert.deepEqual(buildContents(turns).at(-1).parts.at(-1), { text: "Follow-up" });
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-image-ask-"));
try {
  const file = name => path.join(dir, name);
  fs.writeFileSync(file("openrouter-key.bin"), "key");
  fs.writeFileSync(file("gemini-key.bin"), "key");
  fs.writeFileSync(file("custom-endpoint.json"), JSON.stringify({ baseUrl: "https://example.test/v1", encryptedKey: "key", local: null }));
  const safeStorage = { decryptStringAsync: async () => ({ result: "fixture-key" }) };
  const writeAtomic = (name, contents) => fs.writeFileSync(file(name), contents);
  const chatStream = () => new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n' + "data: [DONE]\n\n");
  const geminiStream = () => new Response('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n');
  const emit = () => {};
  const signal = () => new AbortController().signal;

  let openRouterBody;
  const openRouter = createOpenRouter({ net: { fetch: async (_url, options) => {
    openRouterBody = JSON.parse(options.body);
    return chatStream();
  } }, safeStorage, file, writeAtomic });
  await openRouter.ask({ model: "sample/vision", document, messages, image }, emit, signal());
  assert.deepEqual(openRouterBody.messages.at(-1).content[1], { type: "image_url", image_url: { url: image } });
  assert.match(openRouterBody.messages[0].content, /only the selected region of a page, not the whole page/);
  await openRouter.ask({ model: "sample/vision", document, messages }, emit, signal());
  assert.equal(typeof openRouterBody.messages.at(-1).content, "string");

  let customBody;
  const custom = createCustomEndpoint({ fetch: async (_url, options) => {
    customBody = JSON.parse(options.body);
    return chatStream();
  }, resolve: async () => ({ origin: "https://example.test", addresses: [], local: false, allLocal: false }),
    confirmLocal: async () => true, safeStorage, file, writeAtomic });
  await custom.ask({ model: "vision-model", document, messages, image }, emit, signal());
  assert.deepEqual(customBody.messages.at(-1).content[1], { type: "image_url", image_url: { url: image } });
  await custom.ask({ model: "vision-model", document, messages }, emit, signal());
  assert.equal(typeof customBody.messages.at(-1).content, "string");

  let geminiBody;
  const gemini = createGemini({ net: { fetch: async (_url, options) => {
    geminiBody = JSON.parse(options.body);
    return geminiStream();
  } }, safeStorage, file, writeAtomic });
  await gemini.ask({ model: "gemini-2.5-flash", document, messages, image }, emit, signal());
  assert.deepEqual(geminiBody.contents.at(-1).parts.at(-1), inlineData);
  assert.match(geminiBody.systemInstruction.parts[0].text, /only the selected region of a page, not the whole page/);
  await gemini.ask({ model: "gemini-2.5-flash", document, messages }, emit, signal());
  assert.ok(geminiBody.contents.at(-1).parts.every(part => typeof part.text === "string"));
  console.log("ok  provider ask() sends the crop to OpenRouter, custom endpoints and Gemini only with an image");
  passed++;

  fs.mkdirSync(path.join(dir, "ai"), { recursive: true });
  fs.writeFileSync(path.join(dir, "ai", "gemini-key.bin"), "key");
  const events = [];
  const electronStub = {
    app: { getPath: () => dir, once: () => {}, isPackaged: false, getAppPath: () => process.cwd() },
    net: { fetch: async () => geminiStream() },
    safeStorage: { decryptStringAsync: async () => ({ result: "fixture-key" }),
      isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => "gnome_libsecret",
      encryptStringAsync: async value => Buffer.from(value) },
    session: { fromPartition: () => ({}), defaultSession: {} },
    shell: { openExternal: async () => {} },
  };
  const aiPath = require.resolve("../electron/ai.cjs");
  delete require.cache[aiPath];
  const originalLoad = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === "electron") return electronStub;
    return originalLoad.apply(this, arguments);
  };
  let aiMain;
  try { aiMain = require(aiPath); } finally { Module._load = originalLoad; }
  const handlers = new Map();
  aiMain.register((name, fn) => handlers.set(name, fn), (name, payload) => events.push({ name, payload }));
  const askHandler = handlers.get("margin:ai-ask");
  const waitFor = async (id) => {
    for (let i = 0; i < 200; i++) {
      const event = events.find(e => e.name === "margin:ai-event" && e.payload?.id === id
        && (e.payload.type === "done" || e.payload.type === "error"));
      if (event) return event.payload;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`No answer event for ${id}`);
  };

  assert.equal(askHandler({}, { id: "text", provider: "gemini", model: "gemini-2.5-flash", document, messages }), true);
  assert.equal((await waitFor("text")).type, "done");
  assert.equal(askHandler({}, { id: "unsupported", provider: "chatgpt", model: "", document, messages, image }), true);
  assert.match((await waitFor("unsupported")).message, /cannot inspect images/i);
  console.log("ok  ai-ask dispatches text-only requests and rejects images for unsupported providers");
  passed++;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`PASS (${passed} image ask payload checks)`);
