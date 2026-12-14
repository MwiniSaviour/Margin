import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Icon } from "./icons";
import { savedGeminiMode, savedLocalEndpoints, savedLocalModel, savedMode, savedProvider, savedVisionModel, type AiMode, type AiProvider } from "./ai";
import { readSetting } from "./preferences";
import { buildImageDocumentText, buildTextPassageDocumentText, type ImageSelection } from "./imageSelection";
import { serializeRange, type SavedPassage, type SavedTurn } from "./discussionNotes";
import "./imageAssistant.css";
import { visionFailedMessage, visionUnavailableMessage } from "./visionSuggestion";
import { clipboardImages, imagesFromFiles } from "./noteImages";
import { imageFiles, registerImageDropTarget } from "./imageDropTarget";

export interface QuickPassage {
  text: string;
  page: number;
  markId?: string;
  /** The selected passage in stage coordinates, used to place the panel beside it. */
  anchor?: { left: number; right: number; top: number; bottom: number };
  /** The selected image region, when the question is about part of a page image. */
  image?: ImageSelection;
  /** Extracted text of the page the image is on. */
  pageText?: string;
  /** Short `[Page N]` excerpts of the readable pages beside the selected page. */
  surroundingText?: string;
  pageTruncated?: boolean;
  pageRecognized?: boolean;
  /** Live selection captured when the chat opens; restored before the passage is highlighted. */
  range?: Range;
}

export interface QuickTurn { role: "user" | "assistant"; content: string; error?: string }

export interface QuickSavePayload {
  answer: string;
  turns: SavedTurn[];
  passage: SavedPassage;
}

/** Turns keep their order and any failure, so a reopened chat shows what actually happened. */
export function toSavedTurns(turns: QuickTurn[]): SavedTurn[] {
  return turns
    .filter(turn => turn.content.trim() || turn.error)
    .map(turn => ({ role: turn.role, content: turn.content || turn.error || "", ...(turn.error ? { error: true } : {}) }));
}

/** A passage is stored as plain, JSON-safe data; the live Range becomes node paths. */
export function savedPassageFrom(passage: QuickPassage): SavedPassage {
  const { range, image, ...rest } = passage;
  return {
    ...rest,
    ...(image ? { image: { dataUrl: image.dataUrl, mime: image.mime, pageNumber: image.pageNumber, region: image.region } } : {}),
    ...(range ? { range: serializeRange(range) } : {}),
  };
}

export function savedAnswerFromTurns(turns: QuickTurn[]): string {
  return turns
    .filter(turn => turn.role === "assistant" && !turn.error && turn.content.trim())
    .map(turn => turn.content)
    .join("\n\n")
    .trim()
    .slice(0, 2000);
}

export const QUICK_INITIAL_PROMPT = "Explain the selected text in plain words, using the surrounding passage for context.";
export const IMAGE_INITIAL_PROMPT = "Describe the selected image region, not the whole page, and explain what it means in this passage.";
const LEGACY_QUICK_OPENING = "Explain this passage in plain words.";
const LEGACY_IMAGE_OPENING = "Describe the selected image region, not the whole page, and explain what it shows.";
const MAX_IMAGE_DATA_URL = 8_000_000;

/** Only these online providers can inspect the crop itself; everything else uses a local VLM description. */
export function canAskWithImage(mode: AiMode, provider: AiProvider | "local" | "agy"): boolean {
  return mode === "online" && (provider === "gemini" || provider === "openrouter" || provider === "custom");
}

export function buildQuickMessages(passage: QuickPassage, turns: QuickTurn[] = []) {
  const first = passage.image
    ? { role: "user" as const, content: `${IMAGE_INITIAL_PROMPT}\n[Page ${passage.page} — selected image region]` }
    : { role: "user" as const, content: `${QUICK_INITIAL_PROMPT}\n[Selected text - page ${passage.page}]\n${passage.text}` };
  const history = turns
    .filter(turn => turn.content.trim() && !turn.error)
    .map(turn => ({ role: turn.role, content: turn.content }));
  // Restored chats already asked the opening question; adding it again sends the same prompt twice.
  const openings = passage.image
    ? [IMAGE_INITIAL_PROMPT, LEGACY_IMAGE_OPENING]
    : [QUICK_INITIAL_PROMPT, LEGACY_QUICK_OPENING];
  const alreadyAsked = history.some(turn => turn.role === "user"
    && openings.some(opening => turn.content.startsWith(opening)));
  return alreadyAsked ? history : [first, ...history];
}

/** Finds a local model that can look at images, preferring the one chosen in Settings. */
async function findLocalVisionModel(ai: StudyGuideAi) {
  try {
    const statuses = await ai.localStatus(savedLocalEndpoints());
    const models = statuses
      .filter(status => status.ok)
      .flatMap(status => status.models.map(model => ({ ...model, baseUrl: status.baseUrl })));
    const preferred = savedVisionModel();
    return models.find(model => preferred && model.id === preferred)
      ?? models.find(model => /vl|vision|smolvl|llava|qwen2-vl|moondream/i.test(`${model.id} ${model.name}`))
      ?? null;
  } catch {
    return null;
  }
}

/** Enter sends. Shift+Enter keeps the newline, and an IME composition never sends. */
export function sendsQuickMessage(key: string, shiftKey: boolean, isComposing: boolean) {
  return key === "Enter" && !shiftKey && !isComposing;
}

export interface QuickPlacement {
  side: "right" | "bottom";
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  maxHeight: number;
  pointer: { edge: "left" | "top"; offset: number };
}

const EDGE = 12;
const GAP = 14;
const PANEL_WIDTH = 384;
const MIN_SIDE_WIDTH = 300;
const MIN_HEIGHT = 200;
const BOTTOM_RESERVE = 64;
const MAX_HEIGHT = 620;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * Opens the discussion to the right of the selection with its top near the passage.
 * When the page leaves no room beside it, the panel sits at the bottom-right,
 * above the reader's page controls, with its tip aimed back at the passage.
 */
export function placeQuickDiscuss(
  anchor: { left: number; right: number; top: number; bottom: number },
  bounds: { width: number; height: number },
  panelWidth = PANEL_WIDTH,
): QuickPlacement {
  const width = Math.max(0, Math.min(panelWidth, bounds.width - EDGE * 2));
  const pointerX = (anchor.left + anchor.right) / 2;
  const pointerY = (anchor.top + anchor.bottom) / 2;
  const rightRoom = Math.max(0, bounds.width - anchor.right - GAP - EDGE);

  if (rightRoom >= Math.min(width, MIN_SIDE_WIDTH)) {
    const sideWidth = Math.min(width, rightRoom);
    const top = clamp(anchor.top - 24, EDGE, Math.max(EDGE, bounds.height - EDGE - MIN_HEIGHT));
    const maxHeight = Math.min(MAX_HEIGHT, Math.max(0, bounds.height - top - EDGE));
    return {
      side: "right",
      left: anchor.right + GAP,
      top,
      width: sideWidth,
      maxHeight,
      pointer: { edge: "left", offset: clamp(pointerY - top, 26, Math.max(26, maxHeight - 26)) },
    };
  }

  const left = Math.max(EDGE, bounds.width - width - EDGE);
  const bottom = Math.min(BOTTOM_RESERVE, Math.max(EDGE, bounds.height - EDGE));
  return {
    side: "bottom",
    left,
    bottom,
    width,
    maxHeight: Math.min(MAX_HEIGHT, Math.max(0, bounds.height - bottom - EDGE)),
    pointer: { edge: "top", offset: clamp(pointerX - left, 26, Math.max(26, width - 26)) },
  };
}

export function QuickDiscuss({ passage, stageWidth, stageHeight, onClose, onSave, onSaveDiscussion, initialTurns }: {
  passage: QuickPassage;
  stageWidth: number;
  stageHeight: number;
  onClose: () => void;
  onSave?: (answer: string) => void;
  onSaveDiscussion?: (saved: QuickSavePayload) => void;
  initialTurns?: SavedTurn[];
}) {
  const ai = window.studyGuideDesktop?.ai;
  const [messages, setMessages] = useState<QuickTurn[]>(() => (initialTurns ?? []).map(turn => ({
    role: turn.role, content: turn.content, ...(turn.error ? { error: "Couldn't answer." } : {}),
  })));
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [imageNote, setImageNote] = useState("");
  const [followUpImage, setFollowUpImage] = useState<ImageSelection | null>(null);
  const messagesRef = useRef<QuickTurn[]>([]);
  const busyRef = useRef<string | null>(null);
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const attachImages = async (files: File[]) => {
    const images = await imagesFromFiles(files);
    if (!images.length) return;
    setFollowUpImage({ dataUrl: images[0], mime: "image/png", pageNumber: passage.page, region: { left: 0, top: 0, right: 1, bottom: 1 } });
  };
  const attachImagesRef = useRef(attachImages);
  attachImagesRef.current = attachImages;
  useEffect(() => registerImageDropTarget(questionRef.current, files => attachImagesRef.current(files)), []);
  const imageEvents = {
    onPaste: (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const files = clipboardImages(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      void attachImages(files);
    },
    onDrop: (event: React.DragEvent<HTMLTextAreaElement>) => {
      const files = imageFiles(event.dataTransfer.files);
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      void attachImages(files);
    },
    onDragOver: (event: React.DragEvent<HTMLTextAreaElement>) => { event.preventDefault(); event.stopPropagation(); },
  };

  const placement = placeQuickDiscuss(
    passage.anchor ?? {
      left: Math.max(EDGE, stageWidth - PANEL_WIDTH),
      right: Math.max(EDGE, stageWidth - EDGE),
      top: Math.max(EDGE, stageHeight - 96),
      bottom: Math.max(EDGE, stageHeight - 72),
    },
    { width: Math.max(stageWidth, 320), height: Math.max(stageHeight, 360) },
  );

  useEffect(() => { messagesRef.current = messages; }, [messages]);

  useEffect(() => {
    if (!passage.image) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [passage.image, onClose]);

  useEffect(() => {
    if (!ai) return;
    return ai.onEvent(event => {
      if (event.type !== "delta" && event.type !== "done" && event.type !== "error") return;
      if (event.id !== busyRef.current) return;
      setMessages(list => {
        const next = list.slice();
        const last = next[next.length - 1];
        if (!last || last.role !== "assistant") return list;
        if (event.type === "delta") {
          next[next.length - 1] = { ...last, content: last.content + (event.text ?? "") };
        }
        if (event.type === "error") next[next.length - 1] = { ...last, error: event.message || "Couldn't answer." };
        return next;
      });
      if (event.type === "done" || event.type === "error") {
        busyRef.current = null;
        setBusy(false);
      }
    });
  }, [ai]);

  useEffect(() => () => {
    const id = busyRef.current;
    busyRef.current = null;
    if (id) void ai?.cancel(id);
  }, [ai]);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    const el = questionRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  }, [input]);

  const ask = useCallback(async (question: string, initial = false) => {
    if (!ai) {
      setMessages([{ role: "assistant", content: "", error: "Ask AI is available in the studyGuide desktop app." }]);
      return;
    }
    if (!question.trim() || busyRef.current) return;
    const id = crypto.randomUUID();
    busyRef.current = id;
    setBusy(true);
    const history = initial ? [] : messagesRef.current.filter(turn => turn.content.trim() && !turn.error);
    const nextHistory: QuickTurn[] = [...history, { role: "user", content: question.trim() }];
    setMessages(list => initial
      ? [{ role: "user", content: question.trim() }, { role: "assistant", content: "" }]
      : [...list, { role: "user", content: question.trim() }, { role: "assistant", content: "" }]);
    setInput("");
    const activeImage = passage.image ?? followUpImage;
    setFollowUpImage(null);
    try {
      const mode = savedMode();
      let provider: "local" | "agy" | AiProvider;
      let model = "";
      let baseUrl: string | undefined;
      let contextTokens: number | undefined;
      if (mode === "offline") {
        const statuses = await ai.localStatus(savedLocalEndpoints());
        if (busyRef.current !== id) return;
        const available = statuses.filter(status => status.ok)
          .flatMap(status => status.models.map(modelInfo => ({ ...modelInfo, baseUrl: status.baseUrl })));
        const saved = savedLocalModel();
        const found = (saved && available.find(entry => entry.id === saved.id && entry.baseUrl === saved.baseUrl))
          ?? available[0];
        if (!found) throw new Error("No local model is available.");
        provider = "local";
        model = found.id;
        baseUrl = found.baseUrl;
        contextTokens = found.contextTokens;
      } else {
        const saved = savedProvider();
        provider = saved === "gemini" && savedGeminiMode() === "agy" ? "agy" : saved;
        model = readSetting(`studyguide:ai-model:${provider}`) ?? "";
      }
      const imageTooLarge = !!activeImage && activeImage.dataUrl.length >= MAX_IMAGE_DATA_URL;
      const withImage = canAskWithImage(mode, provider) && !imageTooLarge;
      let image: string | undefined;
      let description: string | null = null;
      let requestDocument: { name: string; text: string; truncated: boolean; recognized: boolean };
      if (activeImage) {
        if (withImage) {
          image = activeImage.dataUrl;
          setImageNote("The selected area is attached to the question.");
        } else {
          setImageNote(imageTooLarge
            ? "The selected area is too large to send; the answer uses a local description when available."
            : "Looking at the selected image…");
          const vlm = await findLocalVisionModel(ai);
          if (busyRef.current !== id) return;
          if (vlm) {
            try {
              const seen = await ai.visionDescribe({ baseUrl: vlm.baseUrl, model: vlm.id, image: activeImage.dataUrl,
                bytes: vlm.bytes, question: `Describe the selected region of page ${passage.page} in two or three sentences.` });
              if (busyRef.current !== id) return;
              if (seen.ok && seen.text?.trim()) {
                description = seen.text.trim();
                setImageNote("A local vision model described the selected area.");
              } else {
                setImageNote(visionFailedMessage());
              }
            } catch {
              setImageNote(visionFailedMessage());
            }
          } else {
            setImageNote(visionUnavailableMessage());
          }
        }
        requestDocument = { name: `Image region p. ${passage.page}`,
          text: buildImageDocumentText({ pageNumber: activeImage.pageNumber, region: activeImage.region, pageText: passage.pageText,
            surroundingText: passage.surroundingText, description, imageAttached: withImage }),
          truncated: passage.pageTruncated ?? false, recognized: passage.pageRecognized ?? false };
      } else {
        requestDocument = { name: `Quick discussion p. ${passage.page}`,
          text: buildTextPassageDocumentText({ pageNumber: passage.page, text: passage.text,
            pageText: passage.pageText, surroundingText: passage.surroundingText }),
          truncated: passage.pageTruncated ?? false, recognized: passage.pageRecognized ?? false };
      }
      await ai.ask({ id, provider, model, baseUrl, image, contextTokens,
        document: { ...requestDocument, localCompact: mode === "offline" },
        messages: buildQuickMessages(passage, initial ? [] : nextHistory) });
    } catch (error) {
      setMessages(list => {
        const next = list.slice();
        next[next.length - 1] = { role: "assistant", content: "", error: error instanceof Error ? error.message : "Couldn't answer." };
        return next;
      });
      busyRef.current = null;
      setBusy(false);
    }
  }, [ai, passage, followUpImage]);

  useEffect(() => { if (!initialTurns) void ask(passage.image ? IMAGE_INITIAL_PROMPT : QUICK_INITIAL_PROMPT, true); }, []);

  const stop = () => {
    const id = busyRef.current;
    busyRef.current = null;
    setBusy(false);
    if (id) void ai?.cancel(id);
  };

  const savedAnswer = savedAnswerFromTurns(messages);
  const quote = passage.text.replace(/\s+/g, " ").trim();

  return <div className="quick-discuss" data-side={placement.side} data-pointer={placement.pointer.edge}
    role="dialog" aria-label={passage.image ? "Image discussion" : "Quick discussion"}
    style={{ left: placement.left, width: placement.width, maxHeight: placement.maxHeight,
      ...(placement.top !== undefined ? { top: placement.top } : {}),
      ...(placement.bottom !== undefined ? { bottom: placement.bottom } : {}),
      "--quick-pointer": `${placement.pointer.offset}px` } as CSSProperties}>
    <header className="quick-discuss-head">
      <span className="quick-discuss-mark" aria-hidden="true"><Icon name="sparkle" size={14} /></span>
      <div className="quick-discuss-heading">
        <strong>{passage.image ? "Image discussion" : "Quick discussion"}</strong>
        <span>Page {passage.page}</span>
      </div>
      <button className="quick-discuss-close" aria-label="Close discussion" title="Close" onClick={onClose}>
        <Icon name="close" size={14} />
      </button>
    </header>
    {passage.image ? (
      <div className="quick-discuss-image">
        <img src={passage.image.dataUrl} alt={`Selected area of page ${passage.page}`} />
        <div className="quick-discuss-image-meta">
          <span>Selected area · page {passage.page}</span>
          {imageNote && <small aria-live="polite">{imageNote}</small>}
        </div>
      </div>
    ) : (
      <div className="quick-discuss-quote" title={quote}>
        <span>{quote.length > 190 ? `${quote.slice(0, 190)}…` : quote}</span>
      </div>
    )}
    <div ref={bodyRef} className="quick-discuss-body" aria-live="polite">
      {messages.length === 0 && <div className="quick-discuss-empty">{passage.image ? "Looking at the selected image…" : "Reading the passage…"}</div>}
      {messages.map((turn, index) => {
        const thinking = busy && index === messages.length - 1 && turn.role === "assistant" && !turn.content && !turn.error;
        return <div key={index} className={`quick-turn ${turn.role}`}>
          {turn.role === "assistant" && <span className="quick-turn-mark" aria-hidden="true"><Icon name="sparkle" size={11} /></span>}
          <div className="quick-bubble">
            {turn.error ? <p className="quick-error">{turn.error}</p>
              : thinking ? <span className="quick-thinking" aria-label="Answering"><i /><i /><i /></span>
                : <p>{turn.content}</p>}
          </div>
        </div>;
      })}
    </div>
    <form className="quick-discuss-form" onSubmit={event => { event.preventDefault(); void ask(input); }}>
      <div className="quick-composer">
        {followUpImage && (
          <div className="image-attachment-chip">
            <Icon name="note" size={13} /> Image attached
            <button type="button" aria-label="Remove attached image" title="Remove attached image" onClick={() => setFollowUpImage(null)}>×</button>
          </div>
        )}
        <textarea ref={questionRef} rows={1} value={input} aria-label="Ask a follow-up" placeholder="Ask a follow-up…"
          onChange={event => setInput(event.target.value)}
          {...imageEvents}
          onKeyDown={event => {
            if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); return; }
            if (sendsQuickMessage(event.key, event.shiftKey, event.nativeEvent.isComposing)) {
              event.preventDefault();
              void ask(input);
            }
          }} />
        {busy
          ? <button className="quick-send stop" type="button" title="Stop" aria-label="Stop" onClick={stop}><Icon name="stop" size={14} /></button>
          : <button className="quick-send" type="submit" disabled={!input.trim()} title="Ask (Enter)" aria-label="Ask"><Icon name="send" size={15} /></button>}
      </div>
      <div className="quick-discuss-foot">
        <span className="quick-hint"><kbd>Enter</kbd> to send <span aria-hidden="true">·</span> <kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line</span>
        {(onSave || onSaveDiscussion) && <button className="quick-save" type="button" disabled={!savedAnswer}
          onClick={() => {
            const savedPassage = savedPassageFrom({ ...passage, image: passage.image ?? followUpImage ?? undefined });
            onSaveDiscussion?.({ answer: savedAnswer, turns: toSavedTurns(messages), passage: savedPassage });
            onSave?.(savedAnswer);
          }}>
          <Icon name="note" size={12} /> Save note
        </button>}
      </div>
    </form>
  </div>;
}
