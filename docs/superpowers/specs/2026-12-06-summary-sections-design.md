# Page-Range Summary Sections - Design Spec

**Date:** 2026-12-06
**Status:** Approved design - implementation plan follows
**Product:** Margin (`margin`, `app.margin.reader`)

## 1. Problem

`buildSummary()` in `src/study.ts` ranks sentences across the whole document by term frequency. It can combine a sentence from page 3 with one from page 57, producing a summary that is fast but disconnected and sometimes nonsensical.

The summary must remain local and extractive. No language model is used for summaries, flashcards, or quizzes.

The new behavior:

- Split long documents into fixed 10-page ranges.
- Generate a coherent summary for each range.
- Navigate ranges with Previous and Next.
- Regenerate only the current range with Refresh.
- Never move the PDF page while generating.
- Only citation clicks move the reader.

## 2. Decisions (locked)

| Decision | Choice |
|---|---|
| Generation | Local extractive algorithm; no model |
| Window size | Fixed 10 pages |
| First window | Pages 1-10 |
| Next/previous | Move between page-range summaries |
| Refresh | Regenerate the current range only |
| Refresh versioning | Does not keep history; replaces current lines |
| Summary history | Not implemented |
| Page navigation | Generation never changes the page |
| Existing summaries | Migrated into their page ranges |
| Flashcards/quiz | Continue to use the current range's summary lines |

## 3. Data model

Replace the flat `DocumentStudy.summary` field with:

```ts
interface SummarySection {
  id: string;
  startPage: number;
  endPage: number;
  lines: SummaryLine[];
  updatedAt: number;
  variant: number;
}

interface DocumentStudy {
  id: string;
  quiz: StudyQuestion[];
  flashcards: StudyFlashcard[];
  summaries: SummarySection[];
  summaryIndex: number;
  lastAttempt: QuizAttempt | null;
}
```

- `startPage` and `endPage` are inclusive.
- Every section represents exactly 10 pages except the final section, which ends at the document's last page.
- `variant` increments on Refresh and seeds the alternate selection.
- `summaryIndex` is the last viewed section index and is persisted.

Legacy records with `summary: SummaryLine[]` migrate on read:

- Group each saved line into its 10-page window using the line's `page`.
- Create a section for each window that received at least one line.
- Sort sections by `startPage`.
- Set `summaryIndex` to the first migrated section.
- After a new generation, all document windows are represented.

## 4. Generation pipeline

Generation is pure, deterministic per variant except for the seeded candidate tie-break.

1. Extract document text once through the existing `documentText(pdf)` path.
2. Parse `[Page N]` markers and build sentences with their page numbers.
3. Create windows: `1-10`, `11-20`, ..., ending at `pdf.numPages`.
4. For each window:
   - Keep only sentences whose page belongs to that window.
   - Ignore sentences shorter than six words or 35 characters.
   - Strip page markers and normalize whitespace.
5. Build a term-frequency map from that window only.
6. Score each sentence:
   - Weighted sum of meaningful term frequencies.
   - Penalize sentences that are mostly stop words.
   - Give a small bonus to sentences near the window's highest-scoring sentences so the result flows.
7. Select up to six lines with maximal marginal relevance:
   - Start with a high-centrality sentence, varied by `variant`.
   - Prefer candidates similar to the chosen thread.
   - Penalize candidates that repeat terms already covered.
   - Candidates more than 10% below the best eligible score are never selected.
8. Restore original reading order.
9. Trim each line to a complete sentence at or below 280 characters.
10. Return lines with their original page numbers.

This prevents cross-window mixing. A section can never contain a page-57 sentence in a page-1-to-10 summary.

If a window has no usable text, it remains present with an empty `lines` array and the UI reports that no readable text was found for that range.

## 5. Refresh behavior

- Refresh regenerates only the current section.
- It increments `variant`, reruns the selection, and replaces the current section's `lines`.
- It never creates a second saved copy for Previous/Next to visit.
- The seeded tie-break may choose a different but still related sentence from the top eligible band.
- Refresh is disabled while a generation is running and shows a busy state.
- Refresh never changes the PDF page.

## 6. UI behavior

The Summary tab header shows:

- `Document summary`
- `Pages 11-20` for the current section
- `2 of 7` when multiple sections exist

The action row contains three controls:

```
[ P ]  [ Refresh summary ]  [ N ]
```

- `P` moves to the previous section.
- `N` moves to the next section.
- `P` is disabled on the first section.
- `N` is disabled on the last section.
- Refresh is centered between them.
- Each line shows its page-number citation.
- Clicking a citation calls `onGoToPage(page)` and dispatches the existing reveal event.
- Generating, switching ranges, and refreshing do not call `onGoToPage`.
- The summary body scrolls back to the top when the range changes.

When the document has 10 pages or fewer, one section is shown and P/N remain disabled.

## 7. Flashcards and quiz source

`buildQuiz` and `buildFlashcards` currently accept summary lines. They will receive only the current section's lines:

- A quiz generated while viewing pages 11-20 uses related content from that range.
- Flashcards generated while viewing pages 31-40 use that range.
- A user can navigate ranges and generate a new quiz or card set from the selected range.

No AI model is introduced for these tools.

## 8. Persistence and migration

- `getDocumentStudy` accepts both the old `summary` field and the new `summaries` field.
- New writes use `summaries` and `summaryIndex`.
- `updateDocumentStudy` validates section shape, sorts sections, and repairs invalid page ranges.
- `emptyDocumentStudy` starts with no sections and `summaryIndex: 0`.
- Password-protected documents keep the same in-memory-only behavior as other study material.

## 9. Error handling

| Condition | Behavior |
|---|---|
| No readable text in the window | Show "No readable text was found in pages X-Y." |
| No text in the whole document | Existing recognize-text message |
| Storage write failure | Show the existing save error; keep the generated summary in memory |
| Empty selection after filtering | Keep the section with no lines and report the range |
| Gap between sections | Sections are generated from the document page count, not from saved data, so gaps close on regeneration |

## 10. Testing and acceptance

### Unit tests

- Window boundaries for 1, 10, 11, 20, 21, and 100 pages.
- No sentence from outside a window is selected.
- Sentences remain in original reading order.
- Redundancy reduction removes near-duplicate lines.
- Refresh with a new `variant` stays within the top eligible band.
- Legacy `summary` migration groups lines into the correct windows.
- Missing or malformed sections are sanitized.
- More than 10 pages produce multiple sections.
- 10 pages or fewer produce one section.

### Integration tests

- Summary tab shows range labels and P/Refresh/N.
- P/N move ranges without changing the PDF page.
- Refresh updates only the current section.
- Clicking a page citation changes the PDF page.
- Quiz and flashcard generation use the current section.

### Acceptance criteria

- A 25-page document produces sections for 1-10, 11-20, and 21-25.
- A generated summary never mixes pages from different windows.
- The summary reads as one related thread, not scored sentences from unrelated pages.
- Refresh produces a fresh coherent selection for the current window and does not add a history entry.
- P and N navigate ranges, with correct disabled states.
- Generating or refreshing a summary never moves the reader.

## 11. Non-goals

- Model-generated summaries, flashcards, or quizzes.
- Heading-based or semantic window detection.
- Summary version history.
- Cross-document summaries.
- Editing summary lines manually.
