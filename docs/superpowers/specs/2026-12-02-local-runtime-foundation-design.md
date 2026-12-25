# Offline-First Local Runtime Foundation for Margin — Design Spec

**Date:** 2026-12-02
**Status:** Approved design — implementation plan follows after spec review
**Product:** Margin (verified: `package.json` `name: margin`, `productName: Margin`, `appId: app.margin.reader`; `README.md` title `# Margin`)

## 1. Problem and goals

Margin's Ask AI currently depends on cloud providers. The product direction is **local AI first, offline by default**: all AI work happens on the user's device, with network access used only to download a runtime or model (and the existing, user-controlled update check). The app should recommend the smallest capable local model for the device, run it through mature runtimes, and enforce a hard RAM/disk budget.

Goals for v1:
- Local chat with detected Ollama or llama-server models, entirely offline.
- Guided setup that suggests models already on the device before suggesting downloads.
- Hard memory budget with context-first reduction and explicit refusal.
- No bundled weights, no bundled runtime binary, no in-app inference engine.
- Production-grade lifecycle, cancellation, error handling, tests and cross-platform verification.

Non-goals for v1:
- Vision / page-image inference, TTS, STT, phone support, AirLLM, bundled binaries or weights.
- Cloud inference in offline mode. Cloud providers remain reachable only after an explicit **Switch to online** action.

## 2. Decisions (locked)

| Decision | Choice |
|---|---|
| Codebase | Modify the existing desktop app in place; reuse `electron/ai.cjs`, `electron/custom-endpoint.cjs`, `electron/network.cjs`, `src/AiPanel.tsx`, `src/documentText.ts`, existing IPC and CSP |
| Product name | Margin |
| Default mode | Offline · Local only; no network calls for AI status, discovery, retrieval or inference |
| Online mode | Explicit user action; cloud providers only reachable there |
| Runtimes | Ollama (`/api/tags`) and llama-server (`/v1/models`), both OpenAI Chat Completions compatible |
| Provisioning | Detect + guide: no Margin-managed downloads; user downloads models via the runtime; Margin supplies OS-specific steps and copyable commands |
| Selection | Local preferred when healthy; detected existing models suggested first |
| Memory policy | Hard budget, context-first; refuse before any request that would thrash |
| Long documents | Passage retrieval ranked by the existing search index, with page numbers; no full-document dump |
| Model discovery | Query runtimes plus a manual GGUF path; no filesystem scanning |
| Verification | Unit + mocked-SSE integration + opt-in real-runtime smoke + `tsc`/`build`/`smoke` on all three platforms |

## 3. Architecture

### 3.1 Main process (owner of all local state)

New module `electron/local-runtime.cjs`, registered from `electron/ai.cjs` alongside the existing provider handlers:

- **`LocalRuntimeRegistry`** — probes loopback endpoints when the panel mounts, when Settings change, and every 30 seconds while the panel is open:
  - Ollama: `GET http://127.0.0.1:11434/api/tags` (model names, byte sizes, modified dates).
  - llama-server: `GET http://127.0.0.1:8080/v1/models` (loaded model id).
  - Ports configurable in Settings; only loopback origins are probed.
  - Results are cached with a timestamp and shown as "Detected" / "Not running".
- **`LocalRuntimeAdapter`** — implements `ask(model, messages, emit, signal)` against `/v1/chat/completions`, parsing SSE `data:` blocks, supporting cancel via `AbortController`, timeouts, and structured errors. Offline mode targets loopback only; a configured endpoint that resolves off-loopback is refused. If online mode is used with a custom endpoint, the request goes through the existing `network.cjs` `guardSession`/`resolveDestination` guard and the local-address approval flow. Loopback probes are read-only and carry no document text.
- **`ModelDiscovery`** — merges detected models with a curated shortlist of device-sized recommendations (Qwen3 0.6B / 1.7B / 4B as defaults; Gemma 3 1B / 4B and Llama 3.2 1B / 3B as alternatives). Existing detected models always appear first and are labeled "Already on this device". Suggestions include a copyable runtime-specific download command.
- **`MemoryBudget`** — computes `weights + KV + overhead` before every request.
- **`PassageRetriever`** — selects context-sized passages from the document text with page numbers.
- **`LocalProvider`** — plugged into the provider map in `electron/ai.cjs:641`.

### 3.2 Renderer (`src/AiPanel.tsx`)

Displays only: mode indicator, local status, detected models, suggestion cards, model picker (size/quant/context), budget information, and the existing message stream. It holds no credentials and makes no direct local HTTP calls; all runtime traffic goes through the main process.

### 3.3 Mode switching

- Offline is the default and is fully functional on a fresh install with no account and no internet.
- A header control shows `Offline · Local only` and offers `Switch to online`. Switching to online is an explicit, remembered setting; only then are cloud provider status checks and requests allowed. Switching back to offline cancels any in-flight cloud answer and returns to local-only operation.
- In offline mode a failed or absent local runtime produces an actionable local setup/error card. It never silently uses a cloud provider.

## 4. Data flow

1. User submits a question in the panel.
2. Main process checks local health and model availability.
3. `MemoryBudget` validates the request for the selected model and context size.
4. `PassageRetriever` scores the `[Page N]` blocks returned by `src/documentText.ts` by term overlap with the question (ignoring stopwords), keeping only matching pages when any exist, and fits them to the context's character budget. Selected-passage questions use the existing context chip verbatim. Whole-document questions with no term matches fall back to evenly sampled pages, all labeled `[Page N]`.
5. `LocalRuntimeAdapter` sends the Chat Completions request with `stream: true` to the loopback endpoint.
6. SSE deltas flow through the existing `margin:ai-event` channel; the panel renders them with the existing Markdown/citation UI.
7. On completion, error or cancellation, the existing persistence path stores the conversation locally (password-protected documents remain session-only).

## 5. Memory budget

Formula: `weights_bytes + 2 * layers * kv_heads * head_dim * context_tokens * bytes_per_kv_element + overhead`, where overhead is 0.5–1.5 GB depending on platform. A small curated metadata table provides `layers`, `kv_heads`, `head_dim` and max context for the shortlist models; unknown models use conservative defaults of 32 layers, 8 KV heads, 128 head dim and 2 bytes per element.

Policy:
- Default context 4096 tokens; KV cache precision `q8_0` where the runtime supports it.
- The available-memory threshold is a Settings value defaulting to 60% of reported system memory, or 4 GB when system memory cannot be reported. If the computed budget exceeds that threshold, reduce context to 2048 tokens and recompute.
- If it still exceeds the threshold, refuse the request before any network call with a message that names the model, the computed budget and the two remedies (choose a smaller model, or reduce context).
- The panel shows the computed context and budget so the user can see why a request was refused.

## 6. Interface changes

- `src/desktop.d.ts`: extend `MarginAi` with `localStatus()`, `localModels()`, `localSetConfig()` and `mode()` / `setMode()`; add `provider: "local"` to the `ask` request type.
- `electron/ai.cjs`: add `"local"` to `validRequest`'s provider list and to the provider map; register local handlers; do not add a new IPC namespace.
- `electron/preload.cjs`: expose the new methods through the existing `window.marginDesktop.ai` surface.
- Settings → Ask AI: local endpoints/ports, manual GGUF path, mode switch, kill switch for local runtime support.

## 7. Error handling

| Condition | Behavior |
|---|---|
| No runtime detected | Guided setup card; offline mode remains usable for reading and OCR |
| Runtime unhealthy / timeout | Structured error with code and "Check runtime" action; no cloud fallback in offline mode |
| Budget exceeded | Refuse before network call; actionable message |
| Local address refused by guard | Existing `local_refused` code and explanation |
| Cancellation | Existing Stop button, panel close, focus mode and tab switch cancel via `AbortController` |
| Online mode requested | Explicit switch; cloud errors use the existing `usage_limit` / `signed_out` flows |

## 8. Security and privacy

- No telemetry, no account requirement, no AI status calls to the internet in offline mode.
- Loopback probes are read-only and carry no document text. Sending document text requires the existing local-address approval flow for non-default origins.
- No filesystem scanning; a GGUF path is only read when the user supplies it explicitly.
- Credentials for online mode continue to live in the main process behind `safeStorage`; they are never exposed to the renderer.
- Model suggestions contain no binary downloads; the user downloads through their runtime.

## 9. Verification (production gate)

- Unit tests: endpoint parsing, model-list parsing, budget math (including the conservative unknown-model path), passage ranking and `[Page N]` labeling, SSE delta/error/done mapping, mode switching rules.
- Integration tests: mocked OpenAI-compatible HTTP server covering streaming, cancellation, timeout, malformed SSE, budget refusal before any request, and offline-mode guarantee (assert zero non-loopback requests).
- Opt-in real-runtime smoke when Ollama or llama-server is installed locally; skipped cleanly otherwise and recorded in the test output.
- Cross-platform: `npx tsc --noEmit`, `npm run build`, `npm run smoke` on Windows, macOS and Linux per `AGENTS.md`.
- No ship without all of the above. The PR follows `.github/pull_request_template.md` and does not change version or changelog.

## 10. Rollout and risks

- A Settings kill switch disables local runtime support without affecting reading features.
- README and in-app help gain an offline/local setup section; screenshots are refreshed if UI changes are visible.
- Risks: Ollama defaults can hold models resident (use `keep_alive: 0` guidance); unknown-model metadata may over- or under-estimate KV (conservative defaults chosen); local answers are only as good as the chosen model (citations remain mandatory); small-context documents need retrieval quality validation on real PDFs.
- Follow-on projects (separate specs): voice input and read-aloud, on-demand vision for scans/charts, phone runtimes (LiteRT-LM/ExecuTorch/MNN), curated AirLLM profile only after sustained-throughput benchmarks.

## 11. References

- Research report: `C:\Users\pc\Desktop\ScalMint\REPORT-Local-First-AI.md`
- Existing code: `electron/ai.cjs`, `electron/custom-endpoint.cjs`, `electron/network.cjs`, `electron/local-runtime.cjs`, `src/AiPanel.tsx`, `src/ai.ts`, `src/documentText.ts`, `src/desktop.d.ts`, `AGENTS.md`
- Primary evidence: [llama.cpp quantize README](https://github.com/ggml-org/llama.cpp/blob/master/tools/quantize/README.md), [Ollama OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility), [Gemma 3 report](https://arxiv.org/html/2503.19786v1), [Qwen3 report](https://arxiv.org/html/2505.09388v1), [KV survey](https://arxiv.org/html/2607.02574v1)
