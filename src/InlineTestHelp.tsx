import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { resolveTransientAsk, sendsQuickMessage, startTransientAsk, type TransientStream } from "./transientAsk";

export interface InlineTestHelpRequest {
  prompt: string;
  document: {
    name: string;
    text: string;
    truncated: boolean;
    recognized: boolean;
  };
}

interface Turn {
  role: "user" | "assistant";
  content: string;
  hidden?: boolean;
  error?: string;
}

interface LastAttempt {
  question: string;
  initial: boolean;
  before: Turn[];
}

/** Only completed question/answer pairs are sent back as follow-up history. */
export function completedTransientTurns(messages: Turn[]): Turn[] {
  const completed: Turn[] = [];
  for (let index = 0; index < messages.length; index++) {
    const turn = messages[index];
    const reply = messages[index + 1];
    if (turn.role === "user" && reply?.role === "assistant" && !reply.error && reply.content.trim()) {
      completed.push(turn, { role: "assistant", content: reply.content });
      index++;
    }
  }
  return completed;
}

export function InlineTestHelp({ request, onClose }: { request: InlineTestHelpRequest; onClose: () => void }) {
  const ai = window.studyGuideDesktop?.ai;
  const [messages, setMessages] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const streamRef = useRef<TransientStream | null>(null);
  const busyRef = useRef(false);
  const requestToken = useRef(0);
  const lastAttemptRef = useRef<LastAttempt | null>(null);
  const initialStarted = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const updateLastAssistant = (update: (turn: Turn) => Turn) => {
    setMessages(list => {
      const next = list.slice();
      const last = next[next.length - 1];
      if (!last || last.role !== "assistant") return list;
      next[next.length - 1] = update(last);
      return next;
    });
  };

  const ask = useCallback(async (
    rawQuestion: string,
    options: { initial?: boolean; before?: Turn[]; retry?: boolean } = {},
  ) => {
    const question = rawQuestion.trim();
    if (!question || streamRef.current || busyRef.current) return;
    const before = options.before ?? (options.initial ? [] : completedTransientTurns(messagesRef.current));
    lastAttemptRef.current = { question, initial: !!options.initial, before };
    const userTurn: Turn = { role: "user", content: question, ...(options.initial ? { hidden: true } : {}) };
    const assistantTurn: Turn = { role: "assistant", content: "" };
    if (!ai) {
      setMessages(list => options.retry
        ? [...before, userTurn, { ...assistantTurn, error: "Ask AI is available in the studyGuide desktop app." }]
        : [...list, userTurn, { ...assistantTurn, error: "Ask AI is available in the studyGuide desktop app." }]);
      return;
    }
    const token = ++requestToken.current;
    busyRef.current = true;
    setBusy(true);
    setInput("");
    setMessages(list => options.retry ? [...before, userTurn, assistantTurn] : [...list, userTurn, assistantTurn]);
    try {
      const target = await resolveTransientAsk(ai, () => requestToken.current === token);
      if (!target || requestToken.current !== token) return;
      const history = before.map(turn => ({ role: turn.role, content: turn.content }));
      const stream = startTransientAsk(ai, {
        provider: target.provider,
        model: target.model,
        baseUrl: target.baseUrl,
        contextTokens: target.contextTokens,
        document: request.document,
        messages: [...history, { role: "user", content: question }],
      }, {
        onDelta: text => {
          if (requestToken.current !== token) return;
          updateLastAssistant(turn => ({ ...turn, content: turn.content + text }));
        },
        onError: message => {
          if (requestToken.current !== token) return;
          streamRef.current = null;
          busyRef.current = false;
          setBusy(false);
          updateLastAssistant(turn => ({ ...turn, error: message }));
        },
        onDone: () => {
          if (requestToken.current !== token) return;
          streamRef.current = null;
          busyRef.current = false;
          setBusy(false);
        },
      });
      streamRef.current = stream;
    } catch (error) {
      if (requestToken.current !== token) return;
      const message = error instanceof Error ? error.message : "Couldn't answer.";
      streamRef.current = null;
      busyRef.current = false;
      setBusy(false);
      updateLastAssistant(turn => ({ ...turn, error: message }));
    }
  }, [ai, request]);

  const stop = useCallback(() => {
    requestToken.current++;
    const stream = streamRef.current;
    streamRef.current = null;
    busyRef.current = false;
    setBusy(false);
    stream?.cancel();
    updateLastAssistant(turn => turn.content ? turn : { ...turn, error: "Stopped." });
  }, []);

  const close = useCallback(() => {
    requestToken.current++;
    const stream = streamRef.current;
    streamRef.current = null;
    busyRef.current = false;
    stream?.cancel();
    onClose();
  }, [onClose]);

  const retry = () => {
    const attempt = lastAttemptRef.current;
    if (!attempt || streamRef.current || busyRef.current) return;
    void ask(attempt.question, { initial: attempt.initial, before: attempt.before, retry: true });
  };

  useEffect(() => {
    if (initialStarted.current) return;
    initialStarted.current = true;
    void ask(request.prompt, { initial: true });
  }, [ask, request.prompt]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  useEffect(() => () => {
    requestToken.current++;
    busyRef.current = false;
    const stream = streamRef.current;
    streamRef.current = null;
    stream?.cancel();
  }, []);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }, [input]);

  return (
    <div className="inline-test-help" role="region" aria-label="Ask AI about this question">
      <header className="inline-test-help-head">
        <span className="inline-test-help-mark" aria-hidden="true"><Icon name="sparkle" size={13} /></span>
        <strong>Ask AI</strong>
        <button type="button" className="inline-test-help-close" aria-label="Close Ask AI" title="Close" onClick={close}>
          <Icon name="close" size={13} />
        </button>
      </header>
      <div ref={bodyRef} className="inline-test-help-body" aria-live="polite">
        {messages.map((turn, index) => {
          if (turn.hidden) return null;
          const thinking = busy && index === messages.length - 1 && turn.role === "assistant" && !turn.content && !turn.error;
          const canRetry = index === messages.length - 1 && turn.role === "assistant" && !!turn.error && !!lastAttemptRef.current;
          return (
            <div key={index} className={`inline-test-help-turn ${turn.role}`}>
              <div className="inline-test-help-bubble">
                {turn.error ? (
                  <>
                    <p className="inline-test-help-error">{turn.error}</p>
                    {canRetry && (
                      <button type="button" className="link small inline-test-help-retry" onClick={retry}>
                        Retry
                      </button>
                    )}
                  </>
                ) : thinking ? (
                  <span className="inline-test-help-thinking" role="status" aria-label="Thinking">Thinking…</span>
                ) : (
                  <p>{turn.content}</p>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <form className="inline-test-help-form" onSubmit={event => { event.preventDefault(); void ask(input); }}>
        <div className="inline-test-help-composer">
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            aria-label="Ask a follow-up about this question"
            placeholder="Ask a follow-up…"
            onChange={event => setInput(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Escape" && !event.defaultPrevented) {
                event.preventDefault();
                close();
                return;
              }
              if (sendsQuickMessage(event.key, event.shiftKey, event.nativeEvent.isComposing)) {
                event.preventDefault();
                void ask(input);
              }
            }}
          />
          {busy ? (
            <button type="button" className="inline-test-help-send stop" aria-label="Stop" title="Stop" onClick={stop}>
              <Icon name="stop" size={14} />
            </button>
          ) : (
            <button type="submit" className="inline-test-help-send" aria-label="Send follow-up" title="Send (Enter)" disabled={!input.trim()}>
              <Icon name="send" size={14} />
            </button>
          )}
        </div>
        <div className="inline-test-help-foot">
          <kbd>Enter</kbd> to send <span aria-hidden="true">·</span> <kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line
        </div>
      </form>
    </div>
  );
}
