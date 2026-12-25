# Background Vision Notes for Margin — Design Spec

**Date:** 2026-12-03
**Status:** Approved design — implementation follows spec review
**Product:** Margin (desktop, offline-first, local AI preferred)

## 1. Problem and goals

Ask AI currently uses extracted text only. The goal is to give the assistant richer context gradually, without making vision primary: pages with charts, figures or no usable text should acquire short, local, per-page visual notes in the background over time, so later answers can be tailored while text extraction remains the primary source.

Goals:
- On-demand description of a page, image or chart using a separate small local VLM.
- Idle, incremental background analysis of near-current pages, with strict RAM, disk and battery discipline.
- Labeled secondary context in answers; text always wins.
- Inspectable, deletable, per-document local notes.
- Offline only; no cloud vision.

Non-goals:
- Phone/tablet apps (deferred until a Capacitor app exists).
- Always-on rendering of every page, cloud vision APIs, bundled VLM weights, changing PDF export.
- Replacing OCR: scanned-page recognition remains the primary way to obtain selectable text.

## 2. Decisions (locked)

| Decision | Choice |
|---|---|
| Trigger | On-demand plus idle background fallback; automatic only for pages with no usable text layer |
| Background output | Short per-page visual notes, stored locally and inspectable |
| Scheduling | Idle only, current page and ±2 first, one image at a time, cancel on question/document switch/low battery |
| VLM | Separate small multimodal model via llama-server's OpenAI-compatible endpoint: SmolVLM2 500M/2.2B default, Qwen3-VL 4B optional |
| Storage | Per-document local store beside chats/annotations; excluded for password-protected PDFs |
| Context use | Notes labeled `[Visual note p. N]`; included only when relevant; capped in count and characters |
| Mode | Offline only; no cloud vision |

## 3. Architecture

### 3.1 Renderer

- **`src/visualNotes.ts`** owns the idle queue and page rasterization. It uses pdf.js `page.render` into an offscreen canvas (the same pattern as `src/pageOcr.ts`), caps the longest edge at 1536 px, encodes JPEG at quality 0.7, and hands the data URL to the main process. It prioritizes the current page and its two neighbors, then outward one page at a time.
- **`src/AiPanel.tsx`** shows vision status (VLM name, note count), a "Describe this page" button, a Pause control for background work, and a small notes list with page jumps and delete buttons.
- **`src/recent.ts`** gains `getVisualNotes(docId)` and `saveVisualNotes(docId, notes, generation)` using the existing per-document IndexedDB store. The same generation mechanism as chat clears notes when a document's content identity changes.

### 3.2 Main process

- **`electron/local-runtime.cjs`** gains `describe({ baseUrl, model, image, question }, emit, signal)`. It posts an OpenAI-style Chat Completions request with `messages` containing a `user` part of type `image_url` (base64 data URL) plus a fixed instruction: describe charts, figures, tables and layout concisely, and say when the page is mostly text. Reuses `readAnswer` from `chat-completions.cjs`, the loopback guard, timeout and cancellation.
- New IPC handlers `margin:vision-status` and `margin:vision-describe` are registered from `electron/ai.cjs` and exposed through `window.marginDesktop.ai` in `electron/preload.cjs`. No new protocol and no cloud path.

### 3.3 Context flow

1. User asks a question. Text extraction (`src/documentText.ts`) runs as today and is passed first.
2. If a page has little usable text, or the question's distinctive words match a stored note, the corresponding notes are appended under `[Visual note p. N]`, capped at 8 notes and 2000 characters.
3. Selected-passage questions keep the exact passage and do not add unrelated notes.
4. The existing local provider sends the composed document text to the chat model; citations continue to use page numbers.

## 4. Memory, disk and scheduling policy

- Before any vision call the same budget is computed as for chat: `weights + KV + overhead`. If it exceeds the available threshold, vision is disabled with a message naming the model and the remedy.
- One image at a time; the queue holds at most three encoded pages in memory. A page that fails is marked and skipped for the session; it is retried only by an explicit "Describe this page" action.
- Idle means no question in flight, no typing in the composer for five seconds, and no document switch in progress. If `navigator.getBattery()` reports low battery or the device is discharging below 20%, background work pauses. User-initiated description always runs.
- Notes are capped at ~200 characters each, 8 notes / 2000 characters per answer, and one note per page. No images are stored.

## 5. Error handling and privacy

- No VLM detected → the panel shows a setup card with the same guided model steps as local chat; on-demand is disabled until a VLM is chosen.
- Malformed or empty VLM answer → that page is marked failed; no note is saved; no error is shown to the user unless they requested the description.
- Cancellation → partial note discarded; queue advances only when idle conditions hold again.
- Nothing leaves the device. Notes are local, per-document, and excluded for password-protected PDFs. Vision is never used in online mode.

## 6. Verification

- Unit tests: queue priority and cancellation, note filtering/caps, page-text detection, budget refusal before any request.
- Integration tests: mocked `image_url` Chat Completions SSE response producing a note; assert no note saved on malformed response; assert selected-passage questions do not add unrelated notes.
- Opt-in real-VLM smoke when a multimodal llama-server is installed; skipped cleanly otherwise.
- `npx tsc --noEmit`, `npm run build`, `npm test`, and `npm run smoke` on Windows, macOS and Linux per `AGENTS.md`.
- No version or changelog edits in the PR.

## 7. Rollout and risks

- Background vision is on when a healthy VLM is detected, with a visible Pause control and an explicit kill switch in Settings → Ask AI.
- Risks: small VLMs are weak on precise OCR (keep OCR primary); vision token settings dominate usable context; sustained image work can heat a machine (idle/battery gating); a VLM that does not support `image_url` will fail cleanly and be reported in setup.
- The note store must be cleared with the document's other local data; add a "Visual notes" category to Storage settings.

## 8. References

- Prior research report: `C:\Users\pc\Desktop\ScalMint\REPORT-Local-First-AI.md`
- Local foundation spec: `docs/superpowers/specs/2026-12-02-local-runtime-foundation-design.md`
- Existing code: `electron/local-runtime.cjs`, `electron/ai.cjs`, `electron/preload.cjs`, `src/AiPanel.tsx`, `src/documentText.ts`, `src/pageOcr.ts`, `src/recent.ts`, `src/desktop.d.ts`
