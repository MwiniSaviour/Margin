# Persist document edits to the original file

Date: 2026-12-09
Status: Approved for implementation

## Problem

Edit-mode changes are represented as an in-memory document revision. They survive tab switches but are discarded on tab close/reload. The only durable path is “Save copy”, which writes a new PDF and creates a version snapshot. The user wants edits to overwrite the original file.

## Goals

- Auto-save committed text/image edits back to the original PDF on disk.
- Keep the original bytes as a version in Margin before each overwrite, so version history remains useful.
- Keep the edited document open in Edit mode without a disruptive reload after each commit.
- Keep dropped/downloaded documents safe: they have no writable original path and continue using Save copy.
- Surface write failures clearly without losing the in-memory edit.

## Non-goals

- No overwrite of Word documents (their editable artifact is the converted PDF beside them).
- No arbitrary file paths from the renderer: only paths registered by the main process when the file was opened.
- No change to the Save copy workflow.

## Decisions

1. **Writable token:** main creates a random `pathToken` for each PDF sent to the renderer and keeps `token -> absolute path`. The renderer receives the token with the file bytes and returns it only to `margin:save-document` with new bytes.
2. **Atomic write:** main validates the token and path, writes `<file>.margin-tmp`, then renames over the original. A failure returns an error; the temp file is removed.
3. **Version before overwrite:** renderer calls `saveVersion({ id: original id, name, data: original bytes }, { id: contentKey(newBytes), name, data: newBytes }, changes)` before asking main to write. The original file becomes version 1 in history; every overwrite becomes the next version.
4. **State:** `OpenDoc` gains `sourcePathToken?: string` and `savedRevision?: boolean`. `unsaved` ignores `sourceId` when `savedRevision` is true, so a saved edit does not keep prompting to discard changes.
5. **Commit flow:** `apply` opens the revision as today, then saves the version and overwrites the original. On success it sets `savedRevision: true`; on failure it flashes the error and leaves the edit dirty.
6. **Unwritable documents:** if there is no token (drop/URL/sample/course copy), auto-save is skipped and Save copy remains the durable path.

## IPC

- `margin:save-document(token, data)` in main, trusted-sender only; returns `{ ok: true } | { ok: false, error }`.
- Preload exposes `saveDocument(token, data)`.
- `onOpenFile` callback gains a final `pathToken` argument.

## Testing

- Unit/integration: main-side token write rejects unknown tokens and writes registered paths atomically (test harness where available).
- Renderer test: `saveEditedDocument` stores a version and calls `saveDocument` with the token; failure keeps the revision dirty.
- `npx tsc --noEmit`, targeted Vitest, `npm run build`.

## Risks

- Overwriting user files is destructive by request; version history mitigates it but files larger than 50 MB are not snapshotted. A warning should be flashed if history could not be stored.
