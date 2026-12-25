# Phone AI / llama.cpp journey

A compact record of the research, feature decisions, implementation milestones, and breaks while
making offline on-device AI usable in the Android phone app. Both runtimes are shipped:
LiteRT-LM (`.litertlm`) and our own llama.cpp JNI engine (`.gguf`).

## Researched constraints

- Device: 8 cores (6×1.8 GHz + 2×2.0 GHz), ARMv8.2-A with `dotprod`/`fp16`, no `i8mm`/`sve`.
  CPU build targets `armv8.2-a+dotprod+fp16`; older devices may hit SIGILL (accepted for debug).
- Genuinely slow phone: LiteRT Qwen3 0.6B first token 4m21s; GGUF prefill of ~1500 tokens hung
  >5–10 min before `dotprod`. Prompt = document + system, capped at `MOBILE_DOCUMENT_CHARS=12_000`.
- Accelerators are opt-in (`allowAccelerators`): bad GPU/NPU drivers abort inside LiteRT and no
  Kotlin `try/catch` can recover. Default path is CPU: GPU→NPU→CPU probes only when allowed.
- `ThinkingConfig(enableThinking=false)` is ignored by the pinned Qwen3 `.litertlm`; Qwen3 prompts
  now get `\n\n/no_think` appended.
- `MAX_NUM_TOKENS=2048`; UI settings allow up to 16384, so JS clamps to `PHONE_MAX_OUTPUT_TOKENS=2048`
  and Kotlin clamps to `LlamaParams.MAX_TOKENS` (`maxTokens must be between 1 and 2048`).
- Android `extractNativeLibs=false` keeps `.so` files inside the APK, so llama.cpp's dynamic
  backend loader cannot discover `libggml-cpu-*.so`.

## Feature milestones

| Stage | Commit / checkpoint | What changed |
| --- | --- | --- |
| Feature | `04ebec8`, `ae7409c`–`4bb3935`, `db0df36` | First-download progress, preparing state, working Hugging Face scan with per-model `?blobs=true`, visible lookup/scan failures. |
| Research | `ff03491`, `33608f2`, `f40dd15`, `81140d3` | LiteRT-LM 0.20.1, pinned official `litert-community/Qwen3-0.6B` by commit+SHA, GPU→NPU→CPU probes with gated speculative decoding, measured first-token/decode speed in UI. |
| Implementation | `e929330`, `ed97b0c`, `58f2ed8` | Pinned llama.cpp `v1.1.1` (`1579b025`), own JNI engine (mmap, Q4_K_M, q8_0 KV, big-core threads), PLE lazy placement + expert cache, release soname/UTF-8/cancellation/context fixes; `scripts/phone-check.test.ts`. |
| Completion | `5ff7b36`, `be31ab0`, `8ed565f`, `15f7e26` | Re-prepare caches after upgrade, native `offlineEnsure` from JS with probe explanations, per-request context sizing (4096 for exams), note-input and navigation fixes. |
| Completion | `2f175c0`, `18d8e7f`, `0967260`, `87e16e7`, `440d818`, `b530e96` | Stream LiteRT deltas immediately, survive memory errors, 6 GGUF threads, fast accelerator probes, non-stalling checksums/thinking, safe conversation options, GGUF chat template. |

## Breaks and how they were resolved

1. **`dlopen failed: cannot locate symbol` / IE-TLS + GWP-ASan**: NDK C/C++ runtime linkage missed
   Android's libc. Fixed by linking `-lc` (plus API-level sysroot path) in
   `scripts/llama-android-toolchain.cmake`.
2. **GGUF load returned null in ~15 ms**: `GGML_BACKEND_DL=ON` + `GGML_CPU_ALL_VARIANTS=ON` could
   not enumerate CPU backends under `extractNativeLibs=false`. Fixed with `GGML_BACKEND_DL=OFF`,
   `GGML_CPU_ALL_VARIANTS=OFF`, static `ggml_backend_cpu_reg()`, and `libggml-cpu.so` staged as a
   normal `DT_NEEDED` library (soname normalized).
3. **Tokenize failed on valid prompts**: this llama.cpp returns `-count` when the output buffer is
   too small (a null probe always is); only `INT32_MIN` is an error. Fixed in `llama_jni.cpp` with
   `parse_special=true` and `<limits>`.
4. **Capacitor named-argument mismatch**: `selectModel`, `remove`, `hfSearch`, `hfModel`,
   `setReadingRate` were called positionally while the plugin takes a JSObject. Fixed in
   `src/mobileAi.ts` with named arguments; `offlineCatalog` reports real `selected`.
5. **`maxTokens must be between 1 and 2048`**: clamped in both TS and Kotlin.
6. **Qwen3 emitted thinking despite `enableThinking=false`**: append `/no_think`.
7. **Slow prefill**: compiled CPU backend for `armv8.2-a+dotprod+fp16`; added JNI/Kotlin stage
   markers (`native tokenize`, `native prompt batch k/total`, `native generate start/token`) routed
   to the app log (`/storage/emulated/0/Download/studyGuide-llama.log.txt`) to locate the stall.
8. **Open issue**: `.litertlm` prepare can still report `"The model could not be prepared on this
   phone"` without the real per-backend `probeFailures` reason; two engines (GGUF + LiteRT) can
   remain loaded concurrently, a likely source of memory pressure and post-response crashes.

## Verification checklist

- `npx tsc --noEmit` and `vitest run src/mobileAi.test.ts` (37 tests).
- Build web assets with `npx vite build` + `npx cap copy android` (Gradle does not rebuild `dist/`).
- `cd android && ./gradlew :app:assembleDebug --no-daemon --offline --console=plain`.
- APK delivered to `/storage/emulated/0/Download/studyguide-phone-ai-debug.apk`.
- On-device checks require manual testing; no adb/logcat access from the Termux build host.
