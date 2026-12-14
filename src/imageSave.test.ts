// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuickDiscuss, IMAGE_INITIAL_PROMPT, QUICK_INITIAL_PROMPT, savedAnswerFromTurns, type QuickPassage, type QuickSavePayload } from "./quickDiscuss";
import { appendVisualNote, imageDiscussionNote, mergeStoredVisualNotes, type VisualNote } from "./visualNotes";
import { createSavedDiscussion, validateSavedDiscussion, type SavedTurn } from "./discussionNotes";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const passage: QuickPassage = {
  text: "",
  page: 4,
  image: {
    dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    mime: "image/png",
    pageNumber: 4,
    region: { left: 0.1, top: 0.2, right: 0.6, bottom: 0.8 },
  },
};
const ANSWER = "The selected region shows a jellyfish.";

type AiEvent = { id: string; type: string; text?: string; message?: string };
let root: Root;
let container: HTMLElement;
let listeners: Set<(event: AiEvent) => void>;
let askedId: string | undefined;
let onSave: ReturnType<typeof vi.fn<(answer: string) => void>>;
let onSaveDiscussion: ReturnType<typeof vi.fn<(saved: QuickSavePayload) => void>>;

beforeEach(() => {
  localStorage.setItem("studyguide:ai-mode", "online");
  localStorage.setItem("studyguide:ai-provider", "gemini");
  localStorage.setItem("studyguide:ai-gemini-mode", "api");
  if (!globalThis.crypto.randomUUID) {
    Object.defineProperty(globalThis.crypto, "randomUUID", { value: () => "test-answer-id", configurable: true });
  }
  listeners = new Set();
  askedId = undefined;
  (window as unknown as { studyGuideDesktop: unknown }).studyGuideDesktop = { ai: {
    onEvent: (fn: (event: AiEvent) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    ask: async ({ id }: { id: string }) => { askedId = id; },
    cancel: async () => {},
    localStatus: async () => [],
    visionDescribe: async () => ({ ok: false }),
  } };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onSave = vi.fn<(answer: string) => void>();
  onSaveDiscussion = vi.fn<(saved: QuickSavePayload) => void>();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  delete (window as unknown as { studyGuideDesktop?: unknown }).studyGuideDesktop;
});

const mount = async () => {
  await act(async () => {
    root.render(createElement(QuickDiscuss, { passage, stageWidth: 900, stageHeight: 700, onClose: () => {}, onSave, onSaveDiscussion }));
  });
};
const emit = async (type: string, extra: Partial<AiEvent> = {}) => {
  await act(async () => { for (const fn of [...listeners]) fn({ id: askedId!, type, ...extra }); });
};
const saveButton = () => container.querySelector<HTMLButtonElement>(".quick-save")!;
const stopButton = () => container.querySelector<HTMLButtonElement>(".quick-send.stop");

describe("saving an image discussion", () => {
  it("enables Save only for a real assistant answer and passes that answer to the callback", async () => {
    await mount();
    expect(askedId).toBeDefined();
    expect(stopButton()).not.toBeNull();
    expect(saveButton()).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    await emit("delta", { text: ANSWER });
    await emit("done");
    expect(saveButton().disabled).toBe(false);
    await act(async () => { saveButton().click(); });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toBe(ANSWER);
    expect(onSave.mock.calls[0][0].length).toBeGreaterThan(0);
  });

  it("keeps Save disabled when the assistant answer ended in an error", async () => {
    await mount();
    await emit("delta", { text: "Partial answer" });
    await emit("error", { message: "The model stopped working." });
    expect(stopButton()).toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(savedAnswerFromTurns([{ role: "assistant", content: "Partial answer", error: "The model stopped working." }])).toBe("");
  });

  it("keeps the image stream alive through notice events and clears busy on done", async () => {
    await mount();
    await emit("notice", { message: "Preparing context / loading model…" });
    expect(stopButton()).not.toBeNull();
    await emit("delta", { text: ANSWER });
    await emit("done");
    expect(saveButton().disabled).toBe(false);
    expect(stopButton()).toBeNull();
    expect(container.querySelector<HTMLButtonElement>(".quick-send:not(.stop)")).not.toBeNull();
  });

  it("appends the image note after existing notes instead of overwriting them", () => {
    const existing: VisualNote[] = [
      { page: 4, text: "Note written by Ask AI", createdAt: 1 },
      { page: 2, text: "Another note written by Ask AI", createdAt: 2 },
    ];
    const note = imageDiscussionNote(ANSWER, { page: passage.page, region: passage.image!.region }, { id: "fixed-id", createdAt: 3 });
    const next = appendVisualNote(existing, note);
    expect(next).toHaveLength(existing.length + 1);
    expect(next.slice(0, existing.length)).toEqual(existing);
    expect(next.at(-1)).toMatchObject({ id: "fixed-id", source: "image-discussion", page: 4, createdAt: 3 });
    expect(next.at(-1)!.text).toContain(ANSWER);
    expect(next.at(-1)!.region).toEqual(passage.image!.region);
    expect(savedAnswerFromTurns([
      { role: "assistant", content: "", error: "No model" },
      { role: "assistant", content: ANSWER },
    ])).toBe(ANSWER);
  });

  it("keeps image notes added elsewhere when Ask AI autosaves its own notes", () => {
    const imageNote = imageDiscussionNote(ANSWER, { page: passage.page, region: passage.image!.region }, { id: "image-note", createdAt: 3 });
    const own: VisualNote[] = [
      { page: 4, text: "Ask AI page description", createdAt: 1 },
      { ...imageNote, text: "Stale copy of the image note" },
    ];
    const stored = [own[0], imageNote];
    const merged = mergeStoredVisualNotes(own, stored);
    expect(merged).toHaveLength(2);
    expect(merged).toContain(own[0]);
    expect(merged.find(note => note.id === "image-note")?.text).toBe(imageNote.text);
    expect(merged.filter(note => note.source === "image-discussion")).toHaveLength(1);
  });

  it("passes the crop and every turn to the discussion store", async () => {
    await mount();
    await emit("delta", { text: ANSWER });
    await emit("done");
    await act(async () => { saveButton().click(); });
    expect(onSaveDiscussion).toHaveBeenCalledTimes(1);
    const saved = onSaveDiscussion.mock.calls[0][0];
    expect(saved.turns).toEqual([
      { role: "user", content: IMAGE_INITIAL_PROMPT },
      { role: "assistant", content: ANSWER },
    ]);
    const record = createSavedDiscussion(saved.passage, saved.turns);
    expect(record.passage.image).toEqual(passage.image);
    expect(validateSavedDiscussion(JSON.parse(JSON.stringify(record)))).toEqual(record);
  });

  it("restores a saved image history without a second auto-ask", async () => {
    const turns: SavedTurn[] = [
      { role: "user", content: IMAGE_INITIAL_PROMPT },
      { role: "assistant", content: ANSWER },
      { role: "user", content: "Is it a jellyfish?" },
      { role: "assistant", content: "Yes." },
    ];
    await act(async () => {
      root.render(createElement(QuickDiscuss, {
        passage, stageWidth: 900, stageHeight: 700, onClose: () => {}, onSave, onSaveDiscussion, initialTurns: turns,
      }));
    });
    expect(askedId).toBeUndefined();
    expect(container.textContent).toContain("Is it a jellyfish?");
    expect(saveButton().disabled).toBe(false);
    await act(async () => { saveButton().click(); });
    expect(onSaveDiscussion.mock.calls[0][0].turns).toEqual(turns);
  });
});
