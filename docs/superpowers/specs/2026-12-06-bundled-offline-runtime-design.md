# Bundled Offline Runtime - Design Spec

**Date:** 2026-12-06
**Status:** Approved design - implementation plan follows
**Product:** Margin (`margin`, `app.margin.reader`)

## 1. Problem

The current offline AI path depends on a user-installed Ollama or llama-server process. That is a setup barrier for non-technical users and makes Margin responsible for explaining someone else's daemon. In practice it also produced a false "Not enough memory" message before the runtime was contacted, hiding an Ollama HTTP 500.

The new default must be:

- No Ollama installation required.
- No terminal, port, or model-path configuration by the user.
- One automatic download on first use.
- Fully offline after that download.
- Existing healthy Ollama remains an explicit optional path.

## 2. Decisions (locked)

| Decision | Choice |
|---|---|
| Default runtime | Bundled `llama-server` sidecar from llama.cpp |
| Model provisioning | One-time app-managed GGUF download |
| Model selection | Automatic by total system RAM tier |
| Installer contents | Runtime binary included; no model weights bundled |
| Existing Ollama | One-time opt-in choice; never silently preferred |
| Inference protocol | OpenAI-compatible `/v1/chat/completions` |
| Network after setup | None for local AI |
| Model import from Ollama | Not supported |
| Mobile | Out of scope; Android keeps its native LiteRT-LM path |

## 3. Architecture

### 3.1 Components

- `electron/runtime-manager.cjs` - owns the bundled `llama-server` process lifecycle.
- `electron/model-store.cjs` - downloads, verifies, stores, and deletes GGUF models.
- `electron/model-catalog.cjs` - pinned model metadata and RAM-tier selection.
- `electron/ai.cjs` - keeps the existing IPC surface, routes bundled requests through the runtime manager, and retains the optional Ollama/llama-server client.
- `src/AiPanel.tsx` - first-run setup, download progress, runtime choice, and error reporting.
- `src/offlineRuntime.ts` - renderer-side types and pure model-tier helpers.

No renderer code receives the server token, model path, or a writable runtime handle.

### 3.2 Runtime binary

- The app packages one `llama-server` binary per supported desktop platform:
  - Windows x64: Vulkan build with CPU fallback.
  - macOS arm64/x64: Metal build.
  - Linux x64: Vulkan build with CPU fallback.
- Binaries are pinned to a specific llama.cpp release and verified during release packaging.
- The binary lives under app resources, not the user data directory.
- The app update replaces the binary. The downloaded model survives app updates.

### 3.3 Model catalog

Each pinned catalog entry contains:

- Stable model id and display name.
- Exact GGUF download URL.
- SHA-256 checksum.
- File size.
- License and source page.
- Required context default and fallback.
- Minimum total RAM.

Initial tiers use Apache-2.0 Qwen3 GGUF instruct models:

| Total RAM | Model | Quant | Approx. size |
|---|---|---|---|
| 4-7.9 GB | Qwen3 1.7B | Q4_K_M | ~1.1 GB |
| 8-15.9 GB | Qwen3 4B | Q4_K_M | ~2.5 GB |
| 16 GB+ | Qwen3 8B | Q4_K_M | ~5.0 GB |

The exact release URLs and checksums are pinned in `electron/model-catalog.cjs` before shipping. A catalog entry is invalid if its checksum or size is missing.

Machines below 4 GB total RAM do not offer built-in offline AI; reading and OCR continue to work.

### 3.4 Model store

- Directory: `app.getPath("userData")/offline-models/`.
- Download to `<id>.gguf.part`, then atomic rename after checksum verification.
- Resumable HTTP `Range` downloads when the server supports it.
- Refuse to start a download when free disk space is below `file size + 512 MB`.
- Progress events: received bytes, total bytes, state, error.
- Cancellation removes the `.part` file.
- A model is usable only when its checksum sidecar matches the file size and SHA-256.

## 4. Process lifecycle

States: `stopped` -> `starting` -> `ready` -> `failed` -> `stopped`.

- Start lazily on the first Ask AI request after setup.
- Choose a free loopback port at runtime.
- Generate a random per-session API token.
- Start `llama-server` with:
  - `--host 127.0.0.1`
  - chosen `--port`
  - `--model <verified GGUF path>`
  - `--ctx-size 4096` (fallback 2048 when required)
  - `--api-key <session token>`
  - GPU offload enabled where the bundled build supports it
  - web UI disabled
- Health check `/health` until the server reports ready. Startup timeout: 120 seconds for the largest tier.
- If the process exits unexpectedly, restart at most twice with backoff. Repeated failure stops the loop and reports the actual stderr tail.
- Stop the server after 10 minutes with no requests, and on app quit. The next request restarts it.
- Kill the whole process tree on Windows and the child process group on macOS/Linux.

The token, port, and process handle live only in the Electron main process.

## 5. First-run behavior

### 5.1 No Ollama present

1. Ask AI opens in offline mode.
2. The panel selects the RAM-tier model and shows one action: `Set up offline AI`.
3. The app downloads the model with progress.
4. On completion, the first question runs immediately.
5. No terminal instructions are shown.

### 5.2 Healthy Ollama present

The panel detects Ollama once and offers a one-time choice:

- `Use my existing Ollama` - continue with the existing Ollama endpoint and model, no duplicate download.
- `Use Margin's built-in offline AI` - download the RAM-tier model and use the bundled runtime from then on.

The built-in choice is the default. The choice is persisted as `margin:offline-runtime` with `bundled` or `ollama`.

### 5.3 Unhealthy Ollama present

- Show the real failure: HTTP status and a short response-body excerpt.
- Do not translate it into a memory error.
- Offer `Switch to built-in offline AI`.
- Never silently fall back to Ollama later.

### 5.4 Existing users with a working Ollama selection

- Preserve the selected Ollama endpoint and model.
- Show the one-time choice on the first offline-AI use after this update.
- If Ollama becomes unhealthy, show its actual error and keep the built-in option available.

## 6. Error model

| Condition | Renderer message |
|---|---|
| Ollama/llama-server HTTP error | `Ollama returned HTTP 500: <short body>` or `The local runtime returned HTTP 500: <short body>` |
| Runtime start failed | `The offline AI runtime could not start. <stderr tail>` |
| Model checksum mismatch | `The downloaded model is damaged. Download it again.` |
| No disk space | `Not enough disk space to install the offline model.` |
| Model unavailable | `Choose a model or download the offline model.` |
| Machine below minimum RAM | `This device does not have enough memory for built-in offline AI.` |
| Real model load failure | pass through the runtime's error, never a preflight "memory" message |

Memory policy:

- Bundled runtime: select a model by total system RAM; verify model size plus context against the tier budget before download, not against instantaneous free RAM.
- Ollama: do not preflight-refuse based on `os.freemem()`. Let Ollama manage its own memory and surface its real error.
- Remove the current `Math.min(freemem(), totalmem() * 0.6)` refusal path.

## 7. Settings and switching

Settings > Ask AI shows:

- Offline AI engine: `Built-in (recommended)` or `Existing Ollama`.
- Built-in model state: not installed, downloading, ready, damaged.
- Model size and tier.
- `Download`, `Cancel`, `Remove model`.
- `Switch to existing Ollama` when a healthy endpoint is detected.

Switching runtimes cancels in-flight work, stops the bundled server when leaving `bundled`, and refreshes local status.

## 8. Security and privacy

- Loopback only; no LAN or public interface.
- Random high port and random API token per process.
- No web UI; no CORS exposure.
- No telemetry or model-usage reporting.
- Model downloads use pinned HTTPS URLs and SHA-256 verification.
- No filesystem scan for models; the user path is never requested for the bundled runtime.
- Existing Ollama remains a loopback client and is never auto-started, reconfigured, or written to.

## 9. Testing and acceptance

### Unit tests

- RAM-tier selection and minimum-RAM behavior.
- Model catalog validation: missing URL, size, or checksum is rejected.
- Download state machine: progress, cancel, resume, checksum failure, disk-space refusal.
- Runtime manager: free-port selection, token creation, health timeout, restart limit, shutdown.
- Error mapping: HTTP 500, stderr tail, damaged model, missing model, real memory failure, no false budget error.
- Runtime preference migration: existing Ollama selection, healthy choice, unhealthy error path.

### Integration tests

- Fake HTTP model server for download and checksum.
- Fake `llama-server` executable for start/health/restart/shutdown tests.
- Renderer setup flow: no Ollama, healthy Ollama, unhealthy Ollama, download progress, switch runtime.

### Acceptance criteria

- Fresh Windows install with no Ollama: Ask AI -> one setup button -> automatic model download -> offline answer.
- Restart the app with no network: same model answers without download or setup.
- Existing healthy Ollama: one-time choice; choosing Ollama avoids the model download.
- Existing Ollama returning 500: the UI shows HTTP 500, not "Not enough memory."
- Quitting the app leaves no `llama-server` process behind.
- No terminal, manual model file, or port entry is required.

## 10. Non-goals

- Bundling model weights in the installer.
- Importing Ollama blob storage into the bundled runtime.
- Managing or auto-starting an external Ollama daemon.
- Mobile runtime changes.
- Multi-model downloads or an in-app model marketplace.
- Cloud fallback in offline mode.

## 11. Risks

- Per-platform binary packaging, signing, and notarization add release work.
- Vulkan/Metal drivers vary; CPU fallback must remain available.
- Large model downloads need resumability and clear progress.
- App updates must not delete downloaded models.
- The sidecar process must be reliably terminated on crash and quit.
