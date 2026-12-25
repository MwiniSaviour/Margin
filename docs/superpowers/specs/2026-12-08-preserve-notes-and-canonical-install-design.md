# Preserve pending notes on close and one canonical install

Date: 2026-12-08
Status: Approved for implementation

## Problem

Notes typed into the Notes panel are debounced for 500 ms. If the document/panel closes before the timer fires, the cleanup clears the timer without committing the draft, so the note is lost. We also confirmed the app had two install roots (`Margin` and `MarginApp`) and shortcuts pointed at the wrong one, so users could launch stale builds.

## Goals

- Commit any pending note draft when its panel unmounts or the app/page closes.
- Keep one install name and location: `Margin`, never `MarginApp`.
- Point Desktop and Start Menu shortcuts at the canonical `Margin` install.
- Verify the installed app launches a visible window.

## Non-goals

- No change to debounce delay while typing.
- No change to note storage schema.
- No change to the updater.

## Decisions

1. **Draft commit:** `useDebouncedField` keeps refs for the latest draft, last committed value, and commit callback. Its unmount cleanup clears the timer and commits if `draft !== value`.
2. **Close flush:** the App `pagehide` flush blurs the active element first, so a focused note textarea commits through its `onBlur` before `markup.sync()` and `markup.flush()`.
3. **Canonical install:** publish/copy the built exe and resources to `C:\Users\pc\AppData\Local\Programs\Margin`. Update both shortcuts to that exe. Remove the redundant `MarginApp` folder after the canonical copy is verified.
4. **Launch verification:** start the canonical executable, confirm a process has a non-zero `MainWindowHandle`, then close it. This proves the UI opens, not just that a process exists.

## Testing

- Unit test: typing in the document-note field then unmounting the Notes panel commits the note.
- `npx tsc --noEmit`, full Vitest, `npm run build`.
- Start the canonical installed exe and verify a visible main window.
