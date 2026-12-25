// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildQuickMessages, canAskWithImage, placeQuickDiscuss, QuickDiscuss, QUICK_INITIAL_PROMPT,
  sendsQuickMessage, type QuickPassage, type QuickSavePayload,
} from "./quickDiscuss";
import { restoreRange, serializeRange, type SavedRangeData } from "./discussionNotes";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("passage discussion", () => {
  const passage = { text: "A cell is the smallest unit of life.", page: 3 };

  it("starts with a context-aware explanation request", () => {
    const messages = buildQuickMessages(passage, []);
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toContain("[Selected text - page 3]");
    expect(messages[0].content).toMatch(/surrounding passage/i);
  });

  it("does not repeat the old opening question in saved chats", () => {
    const messages = buildQuickMessages(passage, [
      { role: "user", content: "Explain this passage in plain words.\n[Page 3]\nA cell is the smallest unit of life." },
      { role: "assistant", content: "It is the basic unit." },
    ]);
    expect(messages).toHaveLength(2);
  });

  it("keeps the assistant replies and follow-up clarifications in order", () => {
    const messages = buildQuickMessages(passage, [
      { role: "assistant", content: "A cell is the basic building block." },
      { role: "user", content: "What about tissue?" },
    ]);
    expect(messages.at(-2)).toMatchObject({ role: "assistant", content: "A cell is the basic building block." });
    expect(messages.at(-1)).toMatchObject({ role: "user", content: "What about tissue?" });
  });

  it("drops failed or empty assistant turns", () => {
    const messages = buildQuickMessages(passage, [
      { role: "assistant", content: "", error: "No model" },
      { role: "assistant", content: "Useful answer" },
    ]);
    expect(messages).toHaveLength(2);
    expect(messages.at(-1)).toEqual({ role: "assistant", content: "Useful answer" });
  });

  it("sends on Enter but keeps Shift+Enter and IME composition for the text", () => {
    expect(sendsQuickMessage("Enter", false, false)).toBe(true);
    expect(sendsQuickMessage("Enter", true, false)).toBe(false);
    expect(sendsQuickMessage("Enter", false, true)).toBe(false);
    expect(sendsQuickMessage("a", false, false)).toBe(false);
  });
});

describe("image-capable providers", () => {
  it("sends the crop only to online providers that can inspect images", () => {
    for (const provider of ["gemini", "openrouter", "custom"] as const) {
      expect(canAskWithImage("online", provider)).toBe(true);
    }
  });

  it("keeps local and unsupported online providers on the text/vision-description path", () => {
    for (const provider of ["local", "chatgpt", "claude", "agy"] as const) {
      expect(canAskWithImage("online", provider)).toBe(false);
    }
    expect(canAskWithImage("offline", "gemini")).toBe(false);
  });
});

describe("placing the discussion", () => {
  const bounds = { width: 900, height: 700 };

  it("opens to the right with its top beside the selection", () => {
    const placed = placeQuickDiscuss({ left: 430, right: 470, top: 180, bottom: 204 }, bounds);
    expect(placed.side).toBe("right");
    expect(placed.left).toBe(484);
    expect(placed.top).toBe(156);
    expect(placed.width).toBe(384);
    expect(placed.pointer).toEqual({ edge: "left", offset: 36 });
  });

  it("falls back to the bottom-right, above the page controls", () => {
    const placed = placeQuickDiscuss({ left: 700, right: 860, top: 180, bottom: 204 }, bounds);
    expect(placed.side).toBe("bottom");
    expect(placed.left).toBe(504);
    expect(placed.bottom).toBe(64);
    expect(placed.pointer).toEqual({ edge: "top", offset: 276 });
  });

  it("keeps the tip on the passage when the selection is near the bottom", () => {
    const placed = placeQuickDiscuss({ left: 430, right: 470, top: 610, bottom: 634 }, bounds);
    expect(placed.side).toBe("right");
    expect(placed.top).toBe(488);
    expect(placed.maxHeight).toBe(200);
    expect(placed.pointer).toEqual({ edge: "left", offset: 134 });
  });

  it("clamps the pointer inside the panel at the stage edge", () => {
    const placed = placeQuickDiscuss({ left: 890, right: 900, top: 220, bottom: 246 }, bounds);
    expect(placed.pointer.edge).toBe("top");
    expect(placed.pointer.offset).toBe(placed.width - 26);
    expect(placed.left + placed.width).toBeLessThanOrEqual(bounds.width - 12);
  });

  it("shrinks to fit a narrow stage and stays above the page controls", () => {
    const placed = placeQuickDiscuss({ left: 160, right: 200, top: 180, bottom: 204 }, { width: 340, height: 700 });
    expect(placed.side).toBe("bottom");
    expect(placed.width).toBe(316);
    expect(placed.bottom).toBe(64);
  });
});

describe("saving a restored text discussion", () => {
  const textPassage: QuickPassage = { text: "A cell is the smallest unit of life.", page: 3 };
  type AiEvent = { id: string; type: string; text?: string; message?: string };
  let root: Root;
  let container: HTMLElement;
  let listeners: Set<(event: AiEvent) => void>;
  let askedId: string | undefined;
  let asks: { id: string; model?: string; baseUrl?: string; messages?: { role: string; content: string }[] }[];
  let onSaveDiscussion: ReturnType<typeof vi.fn<(saved: QuickSavePayload) => void>>;
  let onSave: ReturnType<typeof vi.fn<(answer: string) => void>>;

  beforeEach(() => {
    localStorage.setItem("studyguide:ai-mode", "online");
    localStorage.setItem("studyguide:ai-provider", "gemini");
    localStorage.setItem("studyguide:ai-gemini-mode", "api");
    if (!globalThis.crypto.randomUUID) {
      Object.defineProperty(globalThis.crypto, "randomUUID", { value: () => "test-answer-id", configurable: true });
    }
    listeners = new Set();
    askedId = undefined;
    asks = [];
    (window as unknown as { studyGuideDesktop: unknown }).studyGuideDesktop = { ai: {
      onEvent: (fn: (event: AiEvent) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
      ask: async (request: { id: string; messages?: { role: string; content: string }[] }) => {
        askedId = request.id;
        asks.push(request);
      },
      cancel: async () => {},
      localStatus: async () => [],
      visionDescribe: async () => ({ ok: false }),
    } };
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    onSaveDiscussion = vi.fn<(saved: QuickSavePayload) => void>();
    onSave = vi.fn<(answer: string) => void>();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    delete (window as unknown as { studyGuideDesktop?: unknown }).studyGuideDesktop;
  });

  const mount = async (props: { passage?: QuickPassage; initialTurns?: QuickSavePayload["turns"] } = {}) => {
    await act(async () => {
      root.render(createElement(QuickDiscuss, {
        passage: props.passage ?? textPassage, stageWidth: 900, stageHeight: 700, onClose: () => {},
        onSaveDiscussion, onSave, ...(props.initialTurns ? { initialTurns: props.initialTurns } : {}),
      }));
    });
  };
  const emit = async (type: string, extra: Partial<AiEvent> = {}) => {
    await act(async () => { for (const fn of [...listeners]) fn({ id: askedId!, type, ...extra }); });
  };
  const saveButton = () => container.querySelector<HTMLButtonElement>(".quick-save")!;
  const stopButton = () => container.querySelector<HTMLButtonElement>(".quick-send.stop");

  it("auto-asks a new discussion without restoring turns", async () => {
    await mount();
    expect(askedId).toBeDefined();
    expect(asks).toHaveLength(1);
    expect(asks[0].messages?.[0].content).toContain(QUICK_INITIAL_PROMPT);
    expect(stopButton()).not.toBeNull();
  });

  it("uses and prepares the built-in phone runtime when Ollama is not available", async () => {
    localStorage.setItem("studyguide:ai-mode", "offline");
    const ensure = vi.fn(async () => ({ ok: true }));
    Object.assign((window as unknown as { studyGuideDesktop: { ai: object } }).studyGuideDesktop.ai, {
      localStatus: async () => [{ kind: "llama-server", baseUrl: "phone", ok: true,
        models: [{ id: "models/qwen.litertlm", name: "Qwen", bytes: 500, source: "phone" }] }],
      offlineEnsure: ensure,
    });
    await act(async () => {
      container.remove();
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      root.render(createElement(QuickDiscuss, {
        passage: textPassage, stageWidth: 900, stageHeight: 700, onClose: () => {},
        onSaveDiscussion, onSave,
      }));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(ensure).toHaveBeenCalledOnce();
    expect(asks).toHaveLength(1);
    expect(asks[0].model).toBe("models/qwen.litertlm");
    expect(asks[0].baseUrl).toBe("phone");
  });

  it("passes every turn and the passage to onSaveDiscussion", async () => {
    await mount();
    await emit("delta", { text: "It is the basic building block." });
    await emit("done");
    expect(saveButton().disabled).toBe(false);
    await act(async () => { saveButton().click(); });
    expect(onSaveDiscussion).toHaveBeenCalledTimes(1);
    const saved = onSaveDiscussion.mock.calls[0][0];
    expect(saved.answer).toBe("It is the basic building block.");
    expect(saved.turns).toEqual([
      { role: "user", content: QUICK_INITIAL_PROMPT },
      { role: "assistant", content: "It is the basic building block." },
    ]);
    expect(saved.passage).toMatchObject({ text: textPassage.text, page: 3 });
    expect(onSave).toHaveBeenCalledWith("It is the basic building block.");
  });

  it("serializes the selection range with the saved passage", async () => {
    document.body.innerHTML = "<div><span>cell biology</span></div>";
    const node = document.querySelector("span")!.firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 4);
    await mount({ passage: { ...textPassage, range } });
    await emit("delta", { text: "An answer" });
    await emit("done");
    await act(async () => { saveButton().click(); });
    expect(onSaveDiscussion.mock.calls[0][0].passage.range).toMatchObject({ startPath: expect.any(Array), text: "cell" });
  });

  it("saves a selection that was restored from a saved range", async () => {
    document.body.innerHTML = '<div class="textLayer"><span>cell biology</span></div>';
    const node = document.querySelector("span")!.firstChild!;
    const live = document.createRange();
    live.setStart(node, 0);
    live.setEnd(node, 4);
    const stored = JSON.parse(JSON.stringify(serializeRange(live)));
    const restored = restoreRange(stored);
    expect(restored?.toString()).toBe("cell");
    await mount({ passage: { ...textPassage, range: restored! } });
    await emit("delta", { text: "An answer" });
    await emit("done");
    await act(async () => { saveButton().click(); });
    const saved = onSaveDiscussion.mock.calls[0][0];
    expect(restoreRange(saved.passage.range as SavedRangeData)?.toString()).toBe("cell");
  });

  it("shows restored turns without asking the initial question again", async () => {
    await mount({ initialTurns: [
      { role: "user", content: QUICK_INITIAL_PROMPT },
      { role: "assistant", content: "Earlier answer" },
    ] });
    expect(asks).toHaveLength(0);
    expect(askedId).toBeUndefined();
    expect(container.textContent).toContain("Earlier answer");
    expect(saveButton().disabled).toBe(false);
  });

  it("ignores notice events so a streamed answer completes and Save enables", async () => {
    await mount();
    await emit("notice", { message: "Preparing context / loading model…" });
    expect(stopButton()).not.toBeNull();
    await emit("delta", { text: "It is the basic building block." });
    await emit("done");
    expect(container.textContent).toContain("It is the basic building block.");
    expect(saveButton().disabled).toBe(false);
    expect(stopButton()).toBeNull();
    expect(container.querySelector<HTMLButtonElement>(".quick-send:not(.stop)")).not.toBeNull();
  });

  it("clears busy on error and keeps Save disabled for the failed answer", async () => {
    await mount();
    await emit("notice", { message: "Preparing context / loading model…" });
    await emit("delta", { text: "Partial answer" });
    await emit("error", { message: "The model stopped working." });
    expect(stopButton()).toBeNull();
    expect(container.textContent).toContain("The model stopped working.");
    expect(saveButton().disabled).toBe(true);
  });

  it("keeps one synthetic prompt when history already contains the initial question", () => {
    const messages = buildQuickMessages(textPassage, [
      { role: "user", content: QUICK_INITIAL_PROMPT },
      { role: "assistant", content: "Earlier answer" },
      { role: "user", content: "What about tissue?" },
    ]);
    expect(messages.filter(message => message.content.startsWith("Explain the selected text"))).toHaveLength(1);
    expect(messages.at(-1)).toMatchObject({ role: "user", content: "What about tissue?" });
  });
});