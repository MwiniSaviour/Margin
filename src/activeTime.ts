export const IDLE_CUTOFF_MS = 2 * 60_000;

export interface ActiveTimer {
  lastTickAt: number;
  lastActiveAt: number;
  totalMs: number;
}

export function createActiveTimer(now: number): ActiveTimer {
  return { lastTickAt: now, lastActiveAt: now, totalMs: 0 };
}

/** Call for pointer, key, scroll, touch, page-turn, or focus activity. */
export function markActiveTime(timer: ActiveTimer, now: number, idleCutoffMs = IDLE_CUTOFF_MS) {
  // Returning after an idle gap must not count the gap as study time.
  if (now - timer.lastActiveAt > idleCutoffMs) timer.lastTickAt = now;
  timer.lastActiveAt = now;
}

/** Count only the slice that was both active and within the idle cutoff. */
export function accrueActiveTime(
  timer: ActiveTimer,
  now: number,
  active: boolean,
  idleCutoffMs = IDLE_CUTOFF_MS,
): number {
  if (now <= timer.lastTickAt) return 0;
  const from = timer.lastTickAt;
  const to = active ? Math.min(now, timer.lastActiveAt + idleCutoffMs) : from;
  const added = Math.max(0, to - from);
  timer.totalMs += added;
  timer.lastTickAt = now;
  return added;
}
