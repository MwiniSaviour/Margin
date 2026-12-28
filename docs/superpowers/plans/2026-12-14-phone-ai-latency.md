# Phone AI Latency & Robustness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) tracking.

**Goal:** Cut first-token and decode latency on the Capacitor phone app, make downloads and model scan observable, and build our own llama.cpp JNI fallback for file-backed weights.

**Architecture:** Phase 1 tunes the existing LiteRT-LM runtime and fixes UI/API defects. Phase 2 builds a locally compiled llama.cpp JNI library (no third-party provider AAR) with mmap/Q4_K_M/KV quantization. Phase 3 applies MoE/Engram streaming patterns on top of Phase 2.

**Tech Stack:** Capacitor 9 / Kotlin / LiteRT-LM 0.19→0.20.x / React 19 / TypeScript / Vitest / NDK r27 / CMake / llama.cpp pinned source.

**Spec:** `/storage/emulated/0/Documents/Obsidian /New AI Quantitization and development/Ask AI robustness and speed report.md` (technique discoveries) and `Qwen4 technique.md`.

## Global Constraints

- No third-party llama.cpp AAR; build from pinned upstream source with our own JNI.
- Keep the single `StudyGuideAi` contract; all new methods optional.
- `maxNumTokens = 2048` on ≤4 GB; never raise it to fit long prompts.
- MTP enabled only when a drafter exists; auto-disable on measured regression.
- Every performance claim needs a measured before/after on a device; no device here, so expose metrics and document the matrix.
- Commit only files owned by the task; never commit concurrent unrelated work.

## Review Focus

- First download must show progress and a preparing state until `prepare()` finishes.
- HF scan must show real results for a query such as "qwen".
- A CPU-fallback device must not silently pin 1.2 tok/s with no explanation.
- llama.cpp JNI must load a Q4_K_M GGUF with mmap and no anonymous full-weight copy.

---

### Task 1 (Phase 1a): Observable download and working model scan

**Files:** `src/AiPanel.tsx`, `src/AiPanel.test.ts`, `src/mobileAi.ts`, `src/mobileAi.test.ts`, `scripts/phone-check.test.ts`, `android/.../StudyGuideAiPlugin.kt` (hfSearch only).
**Interfaces:** `offlineDownload`, `onOfflineProgress`, `hfScan` unchanged.
- [ ] Show progress/status for first download; keep busy until prepare finishes.
- [ ] Fix `hfSearch`: per-model `?blobs=true` lookup, default query "qwen", empty-state message.
- [ ] Tests: progress visible with null model; scan calls native and renders results.
- [ ] Verify `tsc`, targeted tests, Kotlin compile; commit.

### Task 2 (Phase 1b): Runtime tuning and measurement

**Files:** `android/app/build.gradle`, `android/.../StudyGuideAiPlugin.kt` (engine config only), `src/phoneModels.ts`, `src/phoneModels.test.ts`, `src/mobileAi.ts`, `src/AiPanel.tsx`, tests.
- [ ] Upgrade LiteRT-LM to 0.20.x; verify API compiles.
- [ ] Pin official `litert-community/Qwen3-0.6B` bundle by commit+SHA.
- [ ] Persist backend choice with measured tok/s; try GPU→NPU→CPU.
- [ ] Add `ADAPTIVE` speculative decoding with fallback OFF; bind CPU threads to big cores.
- [ ] Surface `BenchmarkInfo` numbers in the UI.
- [ ] Tests + Kotlin compile; commit.

### Task 3 (Phase 2): Our own llama.cpp JNI engine

**Files:** `android/app/build.gradle`, `android/app/src/main/cpp/*`, `CMakeLists.txt`, `android/.../LlamaRuntime.kt`, plugin routing, tests.
- [ ] Vendor pinned llama.cpp source; CMake with NDK r27; build arm64 `.so`.
- [ ] JNI wrapper: load GGUF with mmap, Q4_K_M, q8_0 KV, flash attention, big-core threads.
- [ ] Plugin routes ≤4 GB devices to llama.cpp when GGUF present; no third-party AAR.
- [ ] Verify Gradle assembleDebug; device matrix documented; commit.

### Task 4 (Phase 3): MoE/Engram streaming patterns

**Files:** as needed on top of Task 3.
- [ ] PLE/per-layer embedding CPU placement + lazy mmap.
- [ ] Expert cache sizing with hit-rate measurement.
- [ ] Dynamic IQ quant catalog; MTP depth 2.
- [ ] Tests/compile; commit.

## Execution rules

- Parallel agents only when file ownership is disjoint; native build tasks serialized due to one Kotlin file and limited RAM.
- Each task gets implementer → task reviewer → fix loop → completion in ledger.
- Final whole-branch review after Task 4.
