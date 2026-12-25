# Phone Runtime (Android First) — Design Spec

**Date:** 2026-12-03
**Status:** Approved direction — implementation follows, with native build limits stated explicitly
**Product:** Margin mobile, the same webview as desktop, fully offline

## 1. Goals and decisions

The phone app reuses the exact Margin web UI inside a Capacitor WebView. Everything works offline after the user downloads models. Android is first, iOS later. The web layer keeps one AI contract (`MarginAi` in `src/desktop.d.ts`) so no screens are rewritten.

| Decision | Choice |
|---|---|
| Shell | Capacitor, web assets shared with the Electron build |
| Runtime | Google LiteRT-LM for chat and vision (NPU/GPU delegates, on-demand KV); small local STT/TTS models |
| Bridge | Capacitor plugin exposing `status / models / ask / cancel / onEvent / visionDescribe / speech` with the desktop shapes |
| Models | App-managed download from an allowlist into app-private storage, SHA-256 verified, resumable, deletable |
| Detection | Detect installed models on launch: scan app-private model directory plus an optional user-selected file; read a sidecar manifest for name, kind, parameters, quantization and size; existing models are suggested first |
| Memory | Exactly one model resident at a time; unload before switching chat/vision/voice; refuse before loading a model that will not fit; pause background work on heat/low battery |
| Scope | Text chat, on-demand and background vision notes, voice input and read-aloud; no cloud calls of any kind |
| Platforms | Android first; iOS designed later with the same JS contract |

## 2. Architecture

### Web layer
- `src/mobileAi.ts` implements `MarginAi` by calling a Capacitor plugin, mapping plugin events to `AiEvent`, and exposing the same `onEvent` subscription shape as Electron.
- `src/mobile.ts` installs the adapter as `window.marginDesktop` when Capacitor is detected, leaving the existing UI untouched.
- `src/phoneModels.ts` holds the shared model catalog, device-tier sizing rules, filename/manifest parsing and download URL allowlist. It is pure TypeScript and unit-tested.
- `src/PhoneModelSettings.tsx` provides the model list, detection results, download progress, deletion, and the "use this one" action.

### Native Android layer
- `MarginAiPlugin` (Java, Capacitor `@Plugin`/`@PluginMethod`) implements the bridge.
- `ModelSessionManager` owns the single active LiteRT-LM session, cancellation, streaming callbacks and unload.
- `ModelStore` lists detected models, verifies downloads, writes sidecar manifests and deletes files.
- `VisionSession` and `SpeechSession` reuse the same manager, with one model resident at a time.
- Only loopback or no network is used at inference time; downloads are explicit HTTPS requests to allowlisted hosts with TLS and checksum verification.

### Detection details
On launch the plugin returns every model in app-private storage. A model is a `.litertlm` or `.gguf` file with a JSON sidecar (`name`, `kind`, `params`, `quant`, `sha256`, `size`, `capabilities`). Files without sidecars are parsed from a strict filename convention and marked `unverified`; they can be used but are never presented as verified. A user-selected file via the system picker is copied into app storage with a computed sidecar. Existing models always appear before download suggestions.

## 3. Data flow

1. Webview asks `ai.status()`: native reports detected models, active model, memory budget and thermal state.
2. Webview chooses a detected model or requests a verified download; download events stream progress and finish with a checksum check.
3. `ask`, `visionDescribe` and `speech` calls all go to `ModelSessionManager`; it unloads the current model if the requested one differs, checks memory, then streams results back through the event channel.
4. Cancellation is a native abort that releases partial output; no model is left half-loaded.
5. After inference, text/notes remain in the existing per-document local store; audio is never retained.

## 4. Memory and thermal policy

Default chat model tiers: 0.6B for 4–6 GB devices, 1.7B for 8 GB, 4B for 12 GB+. Vision uses SmolVLM2 500M/2.2B; STT a 0.6B-class model; TTS an 82M-class model. The budget is `weights + KV + runtime overhead`, computed natively before loading. Background vision pauses when the device is charging below a safe temperature, hot, or low on battery; user-initiated requests are never paused silently.

## 5. Verification and limits

- Unit tests: model catalog parsing, sidecar detection, filename fallback, download allowlist, checksum handling, tier selection, event mapping.
- Web integration: mocked Capacitor plugin proving the unchanged UI contract (chat, cancel, vision, speech, model list).
- Native: Android instrumentation tests for `ModelStore` detection/verification and `ModelSessionManager` unload/cancel ordering.
- `npm run build`, `npm test`, `npm run smoke` must remain green.
- **Environment limit:** this machine has no Android SDK and Java 8, so the native Gradle build and device tests cannot run here. The native source and Gradle scaffold are produced; final device verification must run where Android SDK 35+ and JDK 17+ are available. This is stated, not hidden.

## 6. Risks

LiteRT-LM APIs must be pinned to exact published versions before native compilation; no guessed class names are acceptable. Model hosts must allow direct downloads without authentication. A verified manifest mismatch deletes the file and asks the user to retry. iOS needs its own native implementation later; the JS contract does not change.

## 7. References

- Prior specs: `docs/superpowers/specs/2026-12-02-local-runtime-foundation-design.md`, `docs/superpowers/specs/2026-12-03-vision-notes-design.md`
- Research: `C:\Users\pc\Desktop\ScalMint\REPORT-Local-First-AI.md`
