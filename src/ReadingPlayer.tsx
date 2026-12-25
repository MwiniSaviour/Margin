import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { documentText } from "./documentText";
import { Icon } from "./icons";
import type { PDFDocumentProxy } from "./pdf";
import { readSetting, writeSetting } from "./preferences";
import { clearReadingHighlight, highlightReadingWord, wordAt, wordsWithOffsets } from "./readingHighlight";
import { formatClock, readingPosition } from "./readingPosition";
import { readingChunks, selectVoiceModels, type ReadingChunk } from "./voiceModels";

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
const DEFAULT_VOICE_KEY = "margin:default-voice";
const HIGHLIGHT_KEY = "margin:read-highlight";
const WAVE = Array.from({ length: 52 }, (_, index) => {
  const middle = 1 - Math.abs(index - 25.5) / 25.5;
  const ripple = Math.sin(index * 1.18) * 0.14 + Math.sin(index * 0.47 + 1.3) * 0.1;
  return Math.min(1, Math.max(0.16, 0.16 + middle * 0.62 + ripple));
});

interface ReadingState {
  chunks: ReadingChunk[];
  index: number;
  playing: boolean;
  rate: number;
  voice: string;
}

export function ReadingPlayer({ pdf, name, page, numPages, onGoToPage }: {
  pdf: PDFDocumentProxy;
  name: string;
  page: number;
  numPages: number;
  onGoToPage: (page: number) => void;
}) {
  const ai = window.marginDesktop?.ai;
  const native = typeof ai?.startReading === "function";
  const speechAvailable = typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined";
  const [active, setActive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [index, setIndex] = useState(0);
  const [rate, setRate] = useState(1);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voice, setVoice] = useState("");
  const [defaultVoice, setDefaultVoice] = useState(() => readSetting(DEFAULT_VOICE_KEY) ?? "");
  const [follow, setFollow] = useState(() => readSetting(HIGHLIGHT_KEY) === "1");
  const [notice, setNotice] = useState("");
  const state = useRef<ReadingState>({ chunks: [], index: 0, playing: false, rate: 1, voice: "" });
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  const alive = useRef(true);
  const followRef = useRef(follow);
  const followTimer = useRef<number | null>(null);
  const wordFrame = useRef<number | null>(null);
  const pendingWord = useRef<{ page: number; text: string } | null>(null);
  const lastChar = useRef(0);
  const lastNativeIndex = useRef(-1);
  const shownPage = useRef(page);

  useEffect(() => { followRef.current = follow; }, [follow]);
  useEffect(() => { shownPage.current = page; }, [page]);

  const goToPage = useCallback((value: number) => {
    if (!Number.isFinite(value) || value === shownPage.current) return;
    shownPage.current = value;
    onGoToPage(value);
  }, [onGoToPage]);

  const clearFollowTimer = () => {
    if (followTimer.current !== null) {
      window.clearTimeout(followTimer.current);
      followTimer.current = null;
    }
    if (wordFrame.current !== null) {
      cancelAnimationFrame(wordFrame.current);
      wordFrame.current = null;
    }
    pendingWord.current = null;
  };

  const flushWord = () => {
    if (wordFrame.current !== null) {
      cancelAnimationFrame(wordFrame.current);
      wordFrame.current = null;
    }
    const next = pendingWord.current;
    pendingWord.current = null;
    if (next && followRef.current) highlightReadingWord(next.page, next.text);
  };

  const queueWord = (pageValue: number, text: string) => {
    pendingWord.current = { page: pageValue, text };
    if (wordFrame.current === null) {
      wordFrame.current = requestAnimationFrame(() => {
        wordFrame.current = null;
        flushWord();
      });
    }
  };

  const highlightWord = (chunk: ReadingChunk, charIndex: number) => {
    if (!followRef.current) return;
    const word = wordAt(chunk.text, charIndex);
    if (word) highlightReadingWord(chunk.page, word.text);
  };

  const startWordFallback = (chunk: ReadingChunk | undefined, from = 0) => {
    clearFollowTimer();
    if (!chunk || !followRef.current || !alive.current) return;
    const words = wordsWithOffsets(chunk.text);
    let word = words.findIndex(item => item.end > from);
    if (word < 0) return;
    highlightReadingWord(chunk.page, words[word].text);
    word += 1;
    const next = () => {
      if (!alive.current || !followRef.current || !state.current.playing) return;
      const item = words[word];
      if (!item) return;
      highlightReadingWord(chunk.page, item.text);
      word += 1;
      followTimer.current = window.setTimeout(next, Math.max(140, Math.min(900, item.text.length * 58 / state.current.rate)));
    };
    if (word < words.length) followTimer.current = window.setTimeout(next, 380);
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearFollowTimer();
      clearReadingHighlight();
    };
  }, []);

  useEffect(() => {
    if (native || typeof speechSynthesis === "undefined") return;
    const load = () => setVoices(speechSynthesis.getVoices());
    load();
    speechSynthesis.addEventListener?.("voiceschanged", load);
    return () => {
      speechSynthesis.removeEventListener?.("voiceschanged", load);
      speechSynthesis.cancel();
    };
  }, [native]);

  useEffect(() => {
    if (!native || !ai?.onEvent) return;
    return ai.onEvent(event => {
      if (event.id !== "reading") return;
      const chunk = typeof event.index === "number" ? state.current.chunks[event.index] : undefined;
      const hasWord = typeof event.wordStart === "number" && typeof event.wordEnd === "number" && !!chunk && event.wordEnd > event.wordStart;
      if (hasWord) {
        clearFollowTimer();
        lastChar.current = event.wordStart!;
        if (followRef.current) queueWord(chunk.page, chunk.text.slice(event.wordStart!, event.wordEnd!));
      }
      if (typeof event.index === "number" && event.index !== lastNativeIndex.current) {
        flushWord();
        lastNativeIndex.current = event.index;
      }
      if (typeof event.index === "number") setIndex(event.index);
      if (typeof event.playing === "boolean") setPlaying(event.playing);
      if (typeof event.page === "number") goToPage(event.page);
      if (event.playing === false && typeof event.index === "number" && event.index >= state.current.chunks.length) {
        clearFollowTimer();
        clearReadingHighlight();
        setActive(false);
        setIndex(0);
        update({ playing: false, index: 0 });
      }
    });
  }, [native, ai, goToPage]);

  const update = (patch: Partial<ReadingState>) => {
    state.current = { ...state.current, ...patch };
  };

  useEffect(() => {
    if (native || voice || !voices.length) return;
    const saved = defaultVoice ? voices.find(item => item.name === defaultVoice) : undefined;
    const quality = selectVoiceModels((navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 8).tts.id;
    const preferred = quality === "kokoro:82m"
      ? voices.find(item => /natural|neural|enhanced|premium|google/i.test(item.name))
      : undefined;
    const chosen = saved ?? preferred ?? voices.find(item => item.default) ?? voices[0];
    setVoice(chosen.name);
    update({ voice: chosen.name });
  }, [native, voice, voices, defaultVoice]);

  const speak = (start: number) => {
    if (!speechAvailable) {
      setNotice("Reading aloud isn't available in this app.");
      return;
    }
    const current = state.current;
    if (!alive.current || start >= current.chunks.length) {
      update({ playing: false });
      setPlaying(false);
      setActive(false);
      return;
    }
    const chunk = current.chunks[start];
    update({ index: start, playing: true });
    setIndex(start);
    setPlaying(true);
    goToPage(chunk.page);
    clearFollowTimer();
    lastChar.current = 0;
    if (followRef.current) highlightWord(chunk, 0);
    const utterance_ = new SpeechSynthesisUtterance(chunk.text);
    utterance_.rate = current.rate;
    utterance_.lang = navigator.language || "en-US";
    const chosen = speechSynthesis.getVoices().find(item => item.name === current.voice);
    if (chosen) utterance_.voice = chosen;
    utterance_.onboundary = event => {
      if (utterance.current !== utterance_) return;
      clearFollowTimer();
      lastChar.current = event.charIndex ?? 0;
      const word = wordAt(chunk.text, lastChar.current);
      if (word && followRef.current) queueWord(chunk.page, word.text);
    };
    utterance_.onend = () => {
      clearFollowTimer();
      if (utterance.current === utterance_ && state.current.playing) speak(start + 1);
    };
    utterance_.onerror = () => {
      clearFollowTimer();
      if (utterance.current !== utterance_) return;
      if (state.current.playing) {
        setNotice("Speech stopped on this device.");
        update({ playing: false });
        setPlaying(false);
      }
    };
    utterance.current = utterance_;
    speechSynthesis.speak(utterance_);
  };

  const load = async () => {
    setNotice("");
    try {
      const extracted = await documentText(pdf);
      const chunks = readingChunks(extracted.text);
      if (!chunks.length) {
        setNotice("This document has no readable text.");
        return false;
      }
      update({ chunks, rate, voice });
      return true;
    } catch {
      setNotice("This document's text couldn't be read.");
      return false;
    }
  };

  const startNative = async (start: number, chunks: ReadingChunk[]) => {
    try {
      const result = await ai!.startReading!({ chunks, start, rate, title: name });
      if (!result?.ok) {
        setNotice(result?.error || "This device could not start reading.");
        return false;
      }
      update({ playing: true, index: start });
      setPlaying(true);
      lastNativeIndex.current = start;
      lastChar.current = 0;
      return true;
    } catch {
      setNotice("This device could not start reading.");
      return false;
    }
  };

  const begin = async (restart = false) => {
    if (!state.current.chunks.length || restart) {
      if (!await load()) return;
    }
    const current = state.current;
    const first = current.index || 0;
    const start = current.chunks[first]
      ? current.chunks.findIndex(chunk => chunk.page >= page)
      : 0;
    const indexToPlay = start < 0 ? 0 : restart ? Math.max(0, start) : first;
    setActive(true);
    state.current.index = indexToPlay;
    if (native) {
      if (!await startNative(indexToPlay, current.chunks)) setActive(false);
    } else {
      speak(indexToPlay);
    }
  };

  const toggle = async () => {
    if (!active) { await begin(true); return; }
    if (playing) {
      clearFollowTimer();
      try {
        if (native) await ai?.pauseReading?.();
        else if (speechAvailable) speechSynthesis.pause();
      } catch {
        setNotice("Reading could not be paused.");
      }
      update({ playing: false });
      setPlaying(false);
      return;
    }
    if (native) {
      let resumed = false;
      try {
        resumed = !!(await ai?.resumeReading?.())?.ok;
      } catch {
        resumed = false;
      }
      if (!resumed) { await begin(); return; }
    } else if (speechAvailable && speechSynthesis.paused) {
      speechSynthesis.resume();
    } else {
      speak(state.current.index);
      return;
    }
    update({ playing: true });
    setPlaying(true);
    if (!native && followRef.current) startWordFallback(state.current.chunks[state.current.index], lastChar.current);
  };

  const stop = async () => {
    try {
      if (native) await ai?.stopReading?.();
      else if (speechAvailable) speechSynthesis.cancel();
    } catch {
      setNotice("Reading could not be stopped.");
    }
    clearFollowTimer();
    clearReadingHighlight();
    utterance.current = null;
    lastChar.current = 0;
    lastNativeIndex.current = -1;
    update({ playing: false, index: 0 });
    setPlaying(false);
    setIndex(0);
    setActive(false);
    setNotice("");
  };

  const jump = (delta: number) => {
    const chunks = state.current.chunks;
    if (!chunks.length) return;
    const currentPage = chunks[state.current.index]?.page ?? page;
    const target = Math.min(numPages, Math.max(1, currentPage + delta));
    const next = chunks.findIndex(chunk => chunk.page === target);
    if (next < 0) return;
    state.current.index = next;
    setIndex(next);
    goToPage(target);
    if (state.current.playing) {
      if (native) void startNative(next, chunks);
      else if (speechAvailable) { speechSynthesis.cancel(); speak(next); }
    } else if (followRef.current) {
      clearFollowTimer();
      highlightWord(chunks[next], 0);
    }
  };

  const changeRate = (value: number) => {
    setRate(value);
    update({ rate: value });
    if (native) {
      const pending = ai?.setReadingRate?.(value);
      if (pending) void pending.catch(() => setNotice("The reading speed could not be changed."));
    } else if (speechAvailable && state.current.playing) {
      speechSynthesis.cancel();
      speak(state.current.index);
    }
  };

  const changeVoice = (value: string) => {
    setVoice(value);
    update({ voice: value });
    if (!native && speechAvailable && state.current.playing) {
      speechSynthesis.cancel();
      speak(state.current.index);
    }
  };

  const toggleDefaultVoice = () => {
    if (!voice) return;
    const next = voice === defaultVoice ? "" : voice;
    if (!writeSetting(DEFAULT_VOICE_KEY, next)) {
      setNotice("The default voice couldn't be saved.");
      return;
    }
    setDefaultVoice(next);
  };

  const toggleFollow = () => {
    const next = !follow;
    setFollow(next);
    followRef.current = next;
    if (!writeSetting(HIGHLIGHT_KEY, next ? "1" : "")) setNotice("The follow-along setting couldn't be saved.");
    if (!next) {
      clearFollowTimer();
      clearReadingHighlight();
      return;
    }
    const chunk = state.current.chunks[state.current.index];
    if (!chunk || !active) return;
    if (!native && state.current.playing) startWordFallback(chunk, lastChar.current);
    else highlightWord(chunk, 0);
  };

  const chunks = state.current.chunks;
  const position = useMemo(() => readingPosition(chunks, index, rate), [chunks, index, rate]);
  const progress = Math.min(1, Math.max(0, position.fraction));
  const currentPage = chunks[index]?.page ?? page;
  const isDefaultVoice = !!voice && voice === defaultVoice;

  return (
    <>
      <button
        className={`pill-btn reader-trigger ${active ? "active" : ""}`}
        onClick={() => void toggle()}
        title={active && playing ? "Pause reading" : "Read aloud"}
        aria-label={active && playing ? "Pause reading" : "Read aloud"}
      >
        <Icon name={active && playing ? "pause" : "play"} size={16} />
      </button>
      {active && (
        <div className="reader-player" role="region" aria-label="Read aloud">
          <div className="reader-head">
            <div className="reader-meta">
              {native ? (
                <span className="reader-voice-static">Device voice</span>
              ) : (
                <label className="reader-voice-field">
                  <select value={voice} onChange={event => changeVoice(event.target.value)} aria-label="Reading voice">
                    <option value="">System voice</option>
                    {voices.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
                  </select>
                  <Icon name="chevronDown" size={13} />
                </label>
              )}
              <span className="reader-document" title={name}>{name}</span>
            </div>
            <div className="reader-actions">
              <button
                className={`reader-follow ${follow ? "active" : ""}`}
                onClick={toggleFollow}
                aria-pressed={follow}
                title={follow ? "Stop highlighting the spoken words" : "Highlight the spoken words"}
                aria-label={follow ? "Stop highlighting the spoken words" : "Highlight the spoken words"}
              >
                <Icon name="highlight" size={16} />
              </button>
              <button
                className={`reader-heart ${isDefaultVoice ? "active" : ""}`}
                onClick={toggleDefaultVoice}
                disabled={native || !voice}
                aria-pressed={isDefaultVoice}
                title={native ? "This device manages its reading voice" : isDefaultVoice ? "Remove as default voice" : "Use as default voice"}
                aria-label={native ? "This device manages its reading voice" : isDefaultVoice ? "Remove as default voice" : "Use as default voice"}
              >
                <Icon name="heart" size={18} />
              </button>
            </div>
          </div>

          <div className="reader-wave" aria-hidden="true">
            {WAVE.map((height, bar) => (
              <span
                key={bar}
                className={bar / WAVE.length < progress ? "played" : ""}
                style={{ height: `${height * 100}%` }}
              />
            ))}
          </div>

          <div className="reader-timeline">
            <div
              className="reader-track"
              role="progressbar"
              aria-label="Reading progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
            >
              <span className="reader-track-fill" style={{ width: `${progress * 100}%` }} />
              <span className="reader-track-knob" style={{ left: `${progress * 100}%` }} />
            </div>
            <div className="reader-times">
              <span>{formatClock(position.elapsed)}</span>
              <span>{formatClock(position.total)}</span>
            </div>
          </div>

          <div className="reader-controls">
            <label className="reader-speed" title="Reading speed">
              <Icon name="gauge" size={16} />
              <select value={rate} onChange={event => changeRate(Number(event.target.value))} aria-label="Reading speed">
                {RATES.map(value => <option key={value} value={value}>{value}x</option>)}
              </select>
            </label>
            <span className="reader-skip">
              <span className="reader-page-badge" aria-hidden="true">{currentPage}</span>
              <button
                className="reader-control"
                onClick={() => jump(-1)}
                disabled={currentPage <= 1}
                title="Previous page"
                aria-label={`Previous page (page ${currentPage} of ${numPages})`}
              >
                <Icon name="skipBack" size={17} />
              </button>
            </span>
            <button className="reader-play" onClick={() => void toggle()} title={playing ? "Pause" : "Play"} aria-label={playing ? "Pause" : "Play"}>
              <Icon name={playing ? "pause" : "play"} size={20} />
            </button>
            <button
              className="reader-control"
              onClick={() => jump(1)}
              disabled={currentPage >= numPages}
              title="Next page"
              aria-label={`Next page (page ${currentPage} of ${numPages})`}
            >
              <Icon name="skipForward" size={17} />
            </button>
            <button className="reader-control reader-stop" onClick={() => void stop()} title="Stop reading" aria-label="Stop reading">
              <Icon name="stop" size={16} />
            </button>
          </div>
          {notice && <p className="reader-notice" role="status">{notice}</p>}
        </div>
      )}
    </>
  );
}
