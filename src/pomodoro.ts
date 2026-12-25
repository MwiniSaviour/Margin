import { useSyncExternalStore } from "react";
import { readSetting, writeSetting } from "./preferences";

export interface PomodoroSettings {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  sessionsBeforeLongBreak: number;
  autoStartNext: boolean;
  soundId: string;
  volume: number;
}

const KEY = "margin:pomodoro-settings";
const CHANNEL = "margin:pomodoro-changed";

export const DEFAULT_POMODORO_SETTINGS: PomodoroSettings = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  sessionsBeforeLongBreak: 4,
  autoStartNext: true,
  soundId: "chime",
  volume: 0.6,
};

const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value * 100) / 100)) : fallback;

function parse(value: string | null): PomodoroSettings {
  if (!value) return DEFAULT_POMODORO_SETTINGS;
  try {
    const saved = JSON.parse(value) as Partial<PomodoroSettings>;
    return {
      focusMinutes: clamp(saved.focusMinutes, 1, 180, DEFAULT_POMODORO_SETTINGS.focusMinutes),
      shortBreakMinutes: clamp(saved.shortBreakMinutes, 1, 60, DEFAULT_POMODORO_SETTINGS.shortBreakMinutes),
      longBreakMinutes: clamp(saved.longBreakMinutes, 1, 90, DEFAULT_POMODORO_SETTINGS.longBreakMinutes),
      sessionsBeforeLongBreak: clamp(saved.sessionsBeforeLongBreak, 1, 12, DEFAULT_POMODORO_SETTINGS.sessionsBeforeLongBreak),
      autoStartNext: typeof saved.autoStartNext === "boolean" ? saved.autoStartNext : DEFAULT_POMODORO_SETTINGS.autoStartNext,
      soundId: typeof saved.soundId === "string" && saved.soundId.length <= 120 ? saved.soundId : DEFAULT_POMODORO_SETTINGS.soundId,
      volume: clamp(saved.volume, 0, 1, DEFAULT_POMODORO_SETTINGS.volume),
    };
  } catch {
    return DEFAULT_POMODORO_SETTINGS;
  }
}

let cached: PomodoroSettings | null = null;
const listeners = new Set<() => void>();

function snapshot(): PomodoroSettings {
  if (!cached) cached = parse(readSetting(KEY));
  return cached;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY) { cached = null; listener(); }
  };
  const channel = new BroadcastChannel(CHANNEL);
  const onMessage = () => { cached = null; listener(); };
  channel.onmessage = onMessage;
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
    channel.close();
  };
}

export function usePomodoroSettings(): PomodoroSettings {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function readPomodoroSettings(): PomodoroSettings {
  return snapshot();
}

export function savePomodoroSettings(update: Partial<PomodoroSettings>): PomodoroSettings {
  cached = { ...snapshot(), ...update };
  const saved = writeSetting(KEY, JSON.stringify(cached));
  if (!saved) throw new Error("Couldn't save the pomodoro settings. Check available storage.");
  for (const listener of listeners) listener();
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage({});
  channel.close();
  return cached;
}

