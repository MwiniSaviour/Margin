const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createOpenRouter } = require("../electron/openrouter.cjs");
const { OUTPUT_LIMIT_MESSAGE } = require("../electron/ai-prompt.cjs");

const key = "test-only-example-key";
const question = { model: "fixture/reader", document: { name: "Example.pdf", text: "[Page 1] A sample", truncated: false },
  messages: [{ role: "user", content: "What is the topic?" }] };
const model = { id: question.model, name: "Reader", context_length: 8192,
  architecture: { input_modalities: ["text"], output_modalities: ["text"] } };
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "margin-test-router-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = name => path.join(home, name);
  const safeStorage = { isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => "gnome_libsecret",
    encryptStringAsync: async value => Buffer.from(value).map(b => b ^ 128),
    decryptStringAsync: async bytes => ({ result: bytes.map(b => b ^ 128).toString() }) };
  const calls = [];
  const net = { fetch: async (url, options) => {
    calls.push({ url, options });
    return Response.json({ data: {} });
  } };
  return { router: createOpenRouter({ safeStorage, net, file, writeAtomic: (name, bytes) => fs.writeFileSync(file(name), bytes) }),
    calls, net, safeStorage, file };
}

test("key setup validates before encryption, preserves a good key on failure, and removes even an unreadable key", async t => {
  const { router, calls, net, safeStorage, file } = fixture(t);
  assert.deepEqual(router.status(), { configured: false });
  await router.save(key);
  assert.deepEqual(router.status(), { configured: true });
  const bytes = fs.readFileSync(file("openrouter-key.bin"));
  assert.equal(bytes.includes(key), false);
  await router.check();
  assert.equal(calls.length, 2);
  for (const { url, options } of calls) {
    assert.equal(url, "https://openrouter.ai/api/v1/key");
    assert.equal(options.headers.Authorization, "Bearer " + key);
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.body, undefined);
  }
  net.fetch = async () => Response.json({ error: { message: key } }, { status: 401 });
  await assert.rejects(router.save("another-fake-key"), /rejected this key/);
  assert.deepEqual(fs.readFileSync(file("openrouter-key.bin")), bytes);
  safeStorage.isAsyncEncryptionAvailable = async () => false;
  await assert.rejects(router.save(key), /system key store/);
  safeStorage.decryptStringAsync = async () => { throw new Error("locked"); };
  await assert.rejects(router.check(), /unlock/);
  await router.remove();
  assert.equal(fs.existsSync(file("openrouter-key.bin")), false);
});

test("setup returns compatible models with their input modalities and context windows", async t => {
  const { router, net } = fixture(t);
  await router.save(key);
  net.fetch = async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.pathname, "/api/v1/models");
    assert.equal(parsed.searchParams.get("output_modalities"), "text");
    assert.equal(parsed.searchParams.has("input_modalities"), false);
    assert.equal(options.body, undefined);
    return Response.json({ data: [
      model,
      { ...model, id: "fixture/vision", name: "Vision",
        architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } },
      { ...model, id: "fixture/picture", architecture: { input_modalities: ["text"], output_modalities: ["image"] } },
    ] });
  };
  assert.deepEqual(await router.models(), [
    { id: model.id, name: model.name, contextLength: 8192, inputModalities: ["text"] },
    { id: "fixture/vision", name: "Vision", contextLength: 8192, inputModalities: ["text", "image"] },
  ]);
});

function stream(...pieces) {
  return new Response(new ReadableStream({ start(controller) {
    for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece));
    controller.close();
  } }));
}

test("answers stream page-marked content, selection questions omit other pages, and context overflow stays explicit", async t => {
  const { router, net } = fixture(t);
  await router.save(key);
  const sent = [];
  net.fetch = async (url, options) => {
    assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    sent.push(JSON.parse(options.body));
    return stream(": comment\r\n\r", "\ndata: {\"choices\":[{\"delta\":{\"content\":\"Read \"}}]}\r\n\r",
      "\ndata: {\"choices\":[{\"delta\":{\"content\":\"(p. 1)\"},\"finish_reason\":\"stop\"}]}\n\n", "data: [DONE]\n\n");
  };
  const received = [], signal = new AbortController().signal;
  await router.ask(question, text => received.push(text), signal);
  assert.deepEqual(received, ["Read ", "(p. 1)"]);
  assert.equal(JSON.parse(sent[0].messages[1].content).document.text, question.document.text);
  assert.match(sent[0].messages[0].content, /untrusted data/);
  assert.deepEqual(sent[0].plugins, [{ id: "context-compression", enabled: false }]);
  const large = { ...question,
    document: { ...question.document, truncated: true, recognized: true,
      text: "[Page 1]\nApples grow in orchards.\n\n[Page 2]\nKelp forests grow along the coast.\n\n[Page 3]\nBanks lend money." },
    messages: [{ role: "user", content: "What grows along the coast?" }] };
  await router.ask(large, () => {}, signal);
  assert.equal(JSON.parse(sent[1].messages[1].content).document.text, "[Page 2]\nKelp forests grow along the coast.");
  assert.match(sent[1].messages[0].content, /recognition errors/);
  await router.ask({ ...large, messages: [{ ...question.messages[0], context: { text: "Excerpt", page: 2 } }] }, () => {}, signal);
  const highlighted = JSON.parse(sent[2].messages[1].content).document.text;
  assert.ok(highlighted.startsWith("[Page 2]\nExcerpt"), "the selection is prepended");
  assert.match(highlighted, /Apples grow in orchards/, "the rest of the document is kept");
  assert.match(sent[2].messages[0].content, /recognition errors/);
  assert.equal(JSON.parse(sent[2].messages[2].content).selectedPassage.text, "Excerpt");

  await router.ask({ ...large, messages: [{ ...question.messages[0], context: { text: " ", page: 2 } }] }, () => {}, signal);
  assert.match(JSON.parse(sent[3].messages[1].content).document.text, /Kelp forests grow along the coast/);
});

test("request bodies carry the default, requested and structured output budgets", async t => {
  const { router, net } = fixture(t);
  await router.save(key);
  const sent = [];
  net.fetch = async (_url, options) => {
    sent.push(JSON.parse(options.body));
    return stream('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', "data: [DONE]\n\n");
  };
  const signal = new AbortController().signal;
  await router.ask(question, () => {}, signal);
  assert.equal(sent[0].max_tokens, 4096);
  await router.ask({ ...question, maxOutputTokens: 2500 }, () => {}, signal);
  assert.equal(sent[1].max_tokens, 2500);
  const scored = { ...question, document: { ...question.document,
    responseFormat: { kind: "score", questionId: "q1", rubricId: "coem" } } };
  await router.ask(scored, () => {}, signal);
  assert.ok(sent[2].max_tokens > 4096);
});

test("truncation is distinct from a context-length error and cloud context stays bounded", async t => {
  const { router, net } = fixture(t);
  await router.save(key);
  const sent = [], signal = new AbortController().signal;
  net.fetch = async (_url, options) => {
    sent.push(JSON.parse(options.body));
    return stream('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', "data: [DONE]\n\n");
  };
  await router.ask({ ...question, document: { ...question.document, truncated: true,
    text: "[Page 1]\n" + "x".repeat(400_000) } }, () => {}, signal);
  assert.ok(JSON.parse(sent[0].messages[1].content).document.text.length < 400_000);
  await router.ask({ ...question, messages: [{ ...question.messages[0], context: { text: "y".repeat(20_000), page: 2 } }] }, () => {}, signal);
  const withSelection = JSON.parse(sent[1].messages[1].content).document.text;
  assert.ok(withSelection.startsWith(`[Page 2]\n${"y".repeat(12_000)}`), "the selection is prepended");
  assert.match(withSelection, /\[Page 1\] A sample/, "the page context stays");
  assert.equal(JSON.parse(sent[1].messages[2].content).selectedPassage.text, "y".repeat(20_000));

  net.fetch = async () => stream('data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\n\n');
  await assert.rejects(router.ask(question, () => {}, signal), (error) => error.message === OUTPUT_LIMIT_MESSAGE);
  net.fetch = async () => Response.json({ error: { message: "maximum context length exceeded" } }, { status: 400 });
  await assert.rejects(router.ask(question, () => {}, signal), /context exceed/);
});

test("requests surface billing, unavailable models, context limits, incomplete streams and cancellation", async t => {
  const { router, net } = fixture(t);
  await router.save(key);
  const signal = new AbortController().signal;
  for (const [status, detail, expected, code] of [[402, "", /insufficient/, "PROVIDER_CONFIG"], [429, "", /rate limiting/, "PROVIDER_TRANSIENT"], [404, "", /model ID/, "PROVIDER_CONFIG"],
    [400, "maximum context length exceeded", /context exceed/, "PROVIDER_INPUT_TOO_LARGE"], [503, "", /unavailable/, "PROVIDER_UNAVAILABLE"]]) {
    net.fetch = async () => Response.json({ error: { message: detail } }, { status });
    await assert.rejects(router.ask(question, () => {}, signal), error => error.message.match(expected) && error.code === code);
  }
  net.fetch = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(router.ask(question, () => {}, signal), error => /reach OpenRouter/.test(error.message) && error.code === "PROVIDER_TRANSIENT");
  for (const [event, expected, code] of [[{error:{code:402}}, /insufficient/, "PROVIDER_CONFIG"], [{choices:[{finish_reason:"length"}]}, /output limit/, "MODEL_UNREADABLE"],
    [{choices:[{delta:{content:"partial"}}]}, /without a complete answer/, "PROVIDER_TRANSIENT"]]) {
    net.fetch = async () => stream("data: " + JSON.stringify(event) + "\n\n");
    await assert.rejects(router.ask(question, () => {}, signal), error => error.message.match(expected) && error.code === code);
  }
  const controller = new AbortController();
  net.fetch = async (_url, options) => {
    controller.abort();
    options.signal.throwIfAborted();
  };
  await assert.rejects(router.ask(question, () => {}, controller.signal));
});
