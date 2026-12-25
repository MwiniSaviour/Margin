# Output budget, bounded context, and voice controls

Date: 2026-12-08
Status: Approved for implementation

## Problems

1. Highlighted-text questions can take a long time then fail with "The model reached its output limit. Ask for a shorter answer." A retry often works.
2. The same latency appears with cloud and local models, mostly before the first token, and feels like a cold start.
3. Voice input ends too quickly; a user may be cut off mid-sentence.
4. Readout has no stop/interrupt button, speaks symbols not visible in the answer, and its "Speaking…" indicator is static text.

## Diagnosis

- No request sets an output-token budget. Long JSON answers and hidden Gemini thinking hit provider defaults; the error message wrongly blames the user's question (`chat-completions.cjs:29`, `gemini.cjs:121`).
- Prompts grow unbounded: up to 400k document chars, highlighted passages duplicated in both document text and `selectedPassage`, every prior highlight replayed through history, wiki built synchronously, web sources injected twice, and local runtime/model cold starts.
- Retry succeeds because runtime/provider/prompt caches are warm, not because the prompt changed.
- VAD endpoint is 700 ms with no pause grace; `stopVoice()` exists but is not exposed for readout and pausing leaves the playback promise unresolved; `speechText` has no currency/LaTeX/math handling; `voiceLevel` is unused and the Speaking indicator has no wave.

## Decisions

- Do not add a general memory subsystem. Use bounded context, compaction, and existing caches; optional provider prompt caching is enough.
- Set explicit output budgets per provider and make truncation errors accurate.
- Bound/deduplicate document and history context before IPC.
- Raise the voice endpoint to a natural pause budget and add optional push-to-talk.
- Expose readout Interrupt, clean TTS symbols, and animate the Speaking indicator from audio level.

## Architecture

### Output budgets and honest errors

- `electron/ai-prompt.cjs`: add `outputTokens` to `chatRequest()` body (`max_tokens`) with a default 4096 and higher cap for exam/score response formats.
- `electron/gemini.cjs`: add `generationConfig: { maxOutputTokens }` and a bounded `thinkingConfig.thinkingBudget` for thinking models.
- `electron/openrouter.cjs`, `electron/custom-endpoint.cjs`, `electron/local-runtime.cjs`: add `max_tokens`.
- Map `finish_reason:"length"` / `MAX_TOKENS` to "The response was cut off by the model's output limit. Try a shorter answer or increase the response length setting." Keep context-length errors distinct.
- Add a user setting `margin:ai-max-output` (default 4096, range 1024-16384) surfaced in Ask AI settings and passed with ask requests.

### Bounded context

- `src/AiPanel.tsx`: history builder keeps at most the last 12 turns, only the newest `context`, and clamps each turn/transcript to a small budget; visible chat history remains unchanged.
- Cap highlighted text at 12,000 chars before placing it in context.
- `electron/cloud-context.cjs`: cap explicit highlights, always run `selectPassages` for full documents, and stop returning 400k raw chars.
- `electron/ai-prompt.cjs`: include the passage either as document text or as `selectedPassage`, not both; include web sources once (instructions only or a user message, not both).
- Emit a "Preparing context / loading model…" notice before the provider call, and log input char counts/finish reasons for observability.
- Extend the bundled runtime idle lifetime and avoid `keep_alive:0` churn for the active model.

### Voice controls

- `src/voice/vad.ts`: default endpoint ~1400 ms, min speech 250 ms, max turn 30 s, 300 ms pre-buffer, separate lower hang threshold; add `createVad({ silenceMs })`.
- `src/audioRecorder.ts`: accept `silenceMs` option and pass it to VAD; keep manual stop.
- `src/AiPanel.tsx`: mic chip supports press-and-hold push-to-talk (with click-toggle fallback); add an Interrupt button while `voiceStatus === "Speaking…"` wired to `stopVoice()`; make `stopVoice()` resolve the pending playback promise and clear status/level.
- `src/voice/speechText.ts`: convert `$12.50` to "12.50 dollars", strip math delimiters and map minimal LaTeX/symbol characters to spoken words before TTS.
- `src/AiPanel.tsx` + `src/reading-tools.css`: render a small continuous wave during Speaking, driven by an RMS envelope sampled from the returned WAV via a cached AudioBuffer/AnalyserNode; keep the existing input wave for Listening; respect reduced motion.

## Tests

- Provider request-body assertions for output budgets; truncation error mapping; cloud context caps; history builder caps/dedup.
- VAD pause grace and configurable endpoint; PTT; interrupt clears Speaking state; speechText currency/math/symbol cases; Speaking wave reacts to level.
- `npx tsc --noEmit`, focused vitest, full vitest, then rebuild/install.

## Implementation split

- **A — provider output budgets and context bounds (main):** `electron/ai-prompt.cjs`, `electron/ai.cjs`, `electron/gemini.cjs`, `electron/openrouter.cjs`, `electron/custom-endpoint.cjs`, `electron/local-runtime.cjs`, `electron/cloud-context.cjs`, `electron/runtime-manager.cjs`, `electron/preload.cjs`, `src/desktop.d.ts`, `src/SettingsDialog.tsx`, scripts tests.
- **B — renderer context/history and voice UX:** `src/AiPanel.tsx`, `src/ai.ts`, `src/audioRecorder.ts`, `src/reading-tools.css`, `src/AiPanel.test.ts`, `src/SettingsDialog.test.ts`.
- **C — voice utilities:** `src/voice/vad.ts`, `src/voice/speechText.ts`, `src/voice/sentences.ts`, their tests.

No shared files. User-owned changes must not be touched.
