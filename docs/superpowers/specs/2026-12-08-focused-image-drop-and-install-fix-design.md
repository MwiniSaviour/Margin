# Correct installed build and focused image drops

Date: 2026-12-08
Status: Approved for implementation

## Problem

The user reports that none of the note/prompt image features appear in the running app. Verification shows the running executable is `C:\Users\pc\AppData\Local\Programs\Margin\Margin.exe` (an older build), while new builds were installed to `...\MarginApp\Margin.exe`. Both desktop and Start Menu shortcuts still point to the old path. Separately, dragging an image onto a focused note/prompt field still triggers the global “Drop a PDF or link to open” overlay because the global window drop handler always wins when the drop lands outside the textarea.

## Goals

- Ensure the app launched from desktop/Start Menu runs the current build.
- Route an image dropped anywhere in the window into the currently focused image-capable input instead of opening it as a document.
- Keep global document import for drops when no image-capable input is focused.
- Keep paste behavior unchanged: focused text fields already handle image paste locally.

## Non-goals

- No change to PDF/link drop behavior when no field is focused.
- No change to drag/drop inside the sidebar organizer.
- No change to note persistence or export.

## Decisions

1. **Install target:** use only `...\Programs\Margin\Margin.exe`. Do not create or use a `MarginApp` location. Update both `.lnk` shortcuts to the canonical `Margin` executable.
2. **Focused drop registry:** add `src/imageDropTarget.ts` with a `WeakMap<HTMLElement, (files: File[]) => void>` and helpers to register/unregister a field and read the focused handler.
3. **Field registration:** note textareas, the on-page NoteBox, Ask AI composer, and QuickDiscuss composer register their `addImages` handler via a ref and mark themselves `data-image-drop="true"`.
4. **Global drop routing:** in `App.tsx`, before document import, check whether `document.activeElement` is a registered image-drop field. If so and the drop contains image files, call that field's handler, prevent default, suppress the overlay, and return. Otherwise keep the existing document/link import path.
5. **Overlay suppression:** dragenter/dragover for an image over a registered focused field do not show the full-window drop overlay.

## Architecture

### imageDropTarget.ts

- `registerImageDropTarget(element, handler): () => void`
- `focusedImageDropHandler(): handler | null`
- `isImageFile(file: File): boolean`

### Field components

- Use a small hook/ref callback to register each textarea and expose the same add-images function used by its local paste/drop handlers.
- Local handlers still stop propagation when the drop lands directly on the textarea.

### App.tsx

- Modify the global `enter`/`over`/`drop` handlers to consult `focusedImageDropHandler()` and image file lists first.

## Error handling

- Non-image files dropped into a focused field fall through to normal document import.
- A field that is focused but unmounted has no handler; normal import applies.
- Sidebar organizer drops continue to be ignored by the global handler.

## Testing

- `npx tsc --noEmit`
- Full Vitest suite
- `npm run build`
- Verify installed executable path and that both install folders contain the current `app.asar`.
