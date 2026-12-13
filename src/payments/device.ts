import type { DeviceSeat } from "./types";

const DEVICE_KEY = "studyguide:device-id";

export function deviceSeat(): DeviceSeat {
  const doc = typeof document !== "undefined" ? document : null;
  const desktop = typeof window !== "undefined" ? window.studyGuideDesktop : undefined;
  const platform = desktop?.platform ?? "";
  const kind = doc?.documentElement.classList.contains("phone") || platform === "android" || platform === "ios" ? "phone" : "pc";
  let id = "";
  try { id = localStorage.getItem(DEVICE_KEY) ?? ""; } catch {}
  if (!id) {
    id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `device-${Date.now().toString(36)}`;
    try { localStorage.setItem(DEVICE_KEY, id); } catch {}
  }
  return { id, kind };
}
