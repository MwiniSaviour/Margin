# Phone AI Durability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Capacitor app's on-device AI start fast, survive 2–4 GB phones, detect/import existing models, and browse/download models from the UI without a terminal.

**Architecture:** Keep one `StudyGuideAi` contract shared by Electron and Capacitor. Extend the native `StudyGuideAiPlugin` for engine preparation, SAF import, and HF discovery; keep model selection/UX in `src/AiPanel.tsx` and the adapter in `src/mobileAi.ts`. LiteRT-LM stays the single engine; llama.cpp JNI is explicitly out of scope because no Android NDK exists on this host.

**Tech Stack:** Capacitor 9 / Kotlin / LiteRT-LM 0.19.0 / React 19 / TypeScript / Vitest / Gradle 9.8.2.

**Spec:** `docs/superpowers/specs/2026-12-03-phone-runtime-design.md`. Research evidence: LiteRT cache 59 s cold vs 3 s warm, cache ~759–788 MB per backend, `maxNumTokens` default PSS ~2.7 GB (2.9 GB at 8192), GPU can silently return empty, MTP/speculative decoding up to 2.2× on GPU, file-backed weights survive lmkd where anonymous weights do not.

## Global Constraints

- No full code in this document; each step names the exact signature, file, and assertion only.
- `maxNumTokens = 2048`, never below the model prefill chunk; do not raise it to fit long prompts.
- Cache directory is per model sha prefix and per backend; unused backend cache is deleted after a probe decides.
- All downloads remain SHA-256 pinned and Hugging-Face-only.
- Kotlin and Java targets stay 21; LiteRT-LM stays 0.19.0 until a device matrix justifies a change.
- Commit each task separately; never commit concurrent, unrelated working-tree changes.
- No NDK / no `externalNativeBuild` on this host: llama.cpp dual-engine (P3) is deferred, not silently dropped.

## Review Focus

- Cold start after download: user must not wait ~60 s on the first question — Task 1 pins prewarm and asserts the prepared flag.
- Phone with a `.gguf` file in Downloads but no sidecar: must appear in the drawer and be selectable — Task 2 asserts detection and import.
- "Model browsing is unavailable here.": must be replaced by live results for phone users — Task 3 asserts `hfScan`/`hfPull` call the plugin.
- `maxNumTokens` left at default on a 4 GB phone: must be 2048 — Task 1/5 assert the value in status and adapter.
- Unverified or damaged model: must be labeled, never presented as verified — Task 2 asserts `verified` is emitted and used.

---

### Task 1: Engine preparation, bounded context, backend probe (P0/P1/P2)

**Files:** Modify `android/app/src/main/java/.../StudyGuideAiPlugin.kt`; modify `src/mobileAi.ts`, `src/desktop.d.ts`; test `src/mobileAi.test.ts`.

**Interfaces:**
- Produces: `prepare(path: String, backend: String): JSObject` plugin method; `statusObject()` gains `prepared: Boolean`, `backend: String`, `maxNumTokens: Int`; adapter `offlineStatus()` exposes `contextTokens: 2048`.
- Consumes: `ModelStore.list()`, `EngineConfig` 7-arg constructor verified from the 0.19.0 API jar.

- [ ] **Step 1:** Write failing adapter test asserting `offlineStatus().runtime.contextTokens === 2048` and that `offlineEnsure` reports the prepared state.
- [ ] **Step 2:** Run `npx vitest run src/mobileAi.test.ts` and confirm the new assertion fails.
- [ ] **Step 3:** Implement native `prepare` with per-model/backend cache dir, `maxNumTokens = 2048`, 32-token probe, persisted backend choice, and deletion of the losing backend cache; wire it into `download()` and `pickModel()` results.
- [ ] **Step 4:** Run `./gradlew :app:compileDebugKotlin --no-daemon --offline` and the adapter test; both pass.
- [ ] **Step 5:** Commit.

### Task 2: Detect and import local models (fixes "doesn't detect local models")

**Files:** Modify `StudyGuideAiPlugin.kt`, `src/mobileAi.ts`, `src/desktop.d.ts`, `src/AiPanel.tsx`, `src/AiPanel.test.ts`, `src/mobileAi.test.ts`.

**Interfaces:**
- Produces: plugin methods `pickModel(call)` + `@ActivityCallback onPickModelResult(call, result)` + `importPath(uri)` helper; `StudyGuideAi.importLocalModel?(): Promise<{ok:boolean; error?:string}>`; `PhoneModelInfo.toJson()` includes `verified`; `PhoneDownloadModel` catalog unchanged.
- Consumes: Capacitor 9 `Plugin.startActivityForResult(call, intent, callbackName)` and `Intent.ACTION_OPEN_DOCUMENT` (both verified locally).

- [ ] **Step 1:** Write failing tests: a phone model with no sidecar and a filename without `<n>b` is still returned by `runtimeStatuses`/`offlineStatus`; `importLocalModel()` resolves after a successful native pick.
- [ ] **Step 2:** Run the targeted tests; confirm failure.
- [ ] **Step 3:** Change native `list()` to fall back to a nonzero `paramsB` for verified/unknown models, emit `verified`, add SAF import that copies into `files/models`, computes SHA-256, and writes a sidecar.
- [ ] **Step 4:** Add the "Add model from this phone" button to `LocalSetup` and the models drawer; wire selection to `saveLocalModel` + bundled choice.
- [ ] **Step 5:** Run targeted tests and Kotlin compile; commit.

### Task 3: Live HF browsing and pull on phone (fixes "Model browsing is unavailable here")

**Files:** Modify `StudyGuideAiPlugin.kt`, `src/mobileAi.ts`, `src/AiPanel.tsx`, `src/AiPanel.test.ts`, `src/mobileAi.test.ts`.

**Interfaces:**
- Produces: plugin methods `hfSearch(query: String, maxBytes: Int): JSObject` and `hfModel(id: String): JSObject` returning `{url, sha256, bytes, paramsB, quant, name}`; adapter `hfScan`/`hfPull` use them.
- Consumes: native download allowlist and SHA-256 verification from Task 1/2.

- [ ] **Step 1:** Write failing tests: `hfScan("qwen")` calls `plugin.hfSearch`; `hfPull("org/model")` resolves a pinned file and calls `plugin.download` with a 64-hex checksum; `hfPullBlockReason` allows repo IDs on phone.
- [ ] **Step 2:** Run targeted tests; confirm failure.
- [ ] **Step 3:** Implement native HF API search/tree requests with HTTPS, hostname validation, size filtering, and typed results; implement the adapter methods; pass an `allowRepoId` flag into `hfPullBlockReason` from `window.studyGuideDesktop?.platform === "android"`.
- [ ] **Step 4:** Run targeted tests and Kotlin compile; commit.

### Task 4: Pin the shipped model revision (P4)

**Files:** Modify `src/phoneModels.ts`, `src/phoneModels.test.ts`.

- [ ] **Step 1:** Write failing test asserting the catalog URL contains a 40-hex Hugging Face commit revision and still passes `isAllowedDownloadUrl`.
- [ ] **Step 2:** Run the test; confirm failure.
- [ ] **Step 3:** Change the catalog URL to `/resolve/<commit>/...` using the verified commit for the pinned file; keep size and sha256 unchanged.
- [ ] **Step 4:** Run the test; commit.

### Task 5: Context discipline (P2)

**Files:** Modify `src/mobileAi.ts`, `src/AiPanel.tsx`, `src/mobileAi.test.ts`.

- [ ] **Step 1:** Write failing test that a long phone document is capped to `MOBILE_DOCUMENT_CHARS` and history to `MOBILE_HISTORY_TURNS` when the adapter reports 2048 context tokens.
- [ ] **Step 2:** Run the test; confirm failure.
- [ ] **Step 3:** Use the adapter's reported `contextTokens` for `offlineContextTokensForAsk` instead of 4096; keep chunk-summarize-merge behavior unchanged.
- [ ] **Step 4:** Run targeted tests; commit.

### Task 6: Remote runtime robustness

**Files:** Modify `StudyGuideAiPlugin.kt`, `src/mobileAi.ts`, `src/mobileAi.test.ts`.

- [ ] **Step 1:** Write failing test that a loopback endpoint with a path or non-HTTP scheme is rejected before any request.
- [ ] **Step 2:** Implement strict `URI` parsing (scheme http, host 127.0.0.1/localhost, no path/query/userinfo) in `loopbackBaseUrl`, response-code checks in `probeRemote`, and cancellation of the remote HTTP stream in `cancel()`.
- [ ] **Step 3:** Run Kotlin compile and targeted tests; commit.

### Task 7: Verification and device matrix (P5)

**Files:** Modify `package.json` (add `phone:check` script), create `docs/superpowers/plans/2026-12-13-phone-ai-durability.md` (this file is the matrix record).

- [ ] **Step 1:** Add `phone:check` running TypeScript check, the four targeted Vitest files, Kotlin compile, and `assembleDebug`.
- [ ] **Step 2:** Run `npm run phone:check`; record which steps pass on this host.
- [ ] **Step 3:** Record the required physical matrix in this plan: 2 GB / 4 GB / 6 GB / 8 GB, airplane mode, cold start, warmed start, TTFT, sustained tok/s after 2 min, peak PSS, download→first answer, GPU-probe fallback.
- [ ] **Step 4:** Commit; explicitly report that physical-device results are not obtainable here and that llama.cpp dual-engine remains deferred because no NDK exists.

## Physical device matrix (to run where devices are available)

Run each row in airplane mode, after a fresh install and one model download. Record cold start, warmed start, TTFT, sustained tok/s after 2 minutes, peak PSS (`dumpsys meminfo`), and download→first-answer time.

| Tier | Example | Must pass |
|---|---|---|
| 2 GB | entry Android Go | model appears in drawer, download completes, answer returns without lmkd kill; CPU backend |
| 4 GB | Galaxy A05s-class | 2048-token context, prepared flag true, first answer < 10 s after prewarm, no OOM |
| 6 GB | mid-range | GPU probe result persisted, unused backend cache removed, sustained tok/s stable after 2 min |
| 8 GB+ | flagship | larger repo model selectable from HF browse, vision/voice paths still unload the chat engine |

Also verify: imported `.gguf` via "Add from phone" is detected on next launch; existing Ollama on `127.0.0.1:11434` is listed and answered; a path-bearing or non-loopback endpoint is rejected; cancel stops a remote answer.

This host has no physical devices and no Android NDK. The automated portion is `npm run phone:check`; the matrix above is the remaining verification.
