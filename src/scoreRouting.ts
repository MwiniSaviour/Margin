export const MAX_SCORE_REQUESTS = 3;

export type ScoreImageSupport = "yes" | "no" | "unknown";
export type ScoreFailureCode =
  | "cancelled" | "unsupported" | "unreadable" | "transient" | "auth"
  | "config" | "missing-model" | "unavailable" | "input" | "render";

export interface ScoreFailure {
  code: ScoreFailureCode;
  message: string;
}

/** A connected scoring target. The first route is always the user's selected target. */
export interface ScoreRoute {
  id: string;
  mode: "local" | "online";
  provider: string;
  model: string;
  label?: string;
  baseUrl?: string;
  bytes?: number;
  contextTokens?: number;
  imageSupport: ScoreImageSupport;
  selected?: boolean;
}

export interface BuildScoreRoutesInput {
  selected: ScoreRoute;
  available: readonly ScoreRoute[];
  selectedAvailable?: boolean;
}

export interface ScorePlanState {
  requestCount: number;
  repaired: boolean;
  rejectedRouteIds: readonly string[];
  usedRouteIds: readonly string[];
}

export type ScoreAttemptStep =
  | { type: "request"; route: ScoreRoute; repair: boolean; rejectRouteIds: string[] }
  | { type: "stop"; next: "auto" | "manual"; rejectRouteIds: string[]; failure: ScoreFailure };

function groupKey(route: ScoreRoute): string {
  return route.mode === "local" ? `local:${route.provider}:${route.baseUrl ?? ""}` : `online:${route.provider}`;
}

export function buildScoreRoutes({ selected, available, selectedAvailable = true }: BuildScoreRoutesInput): ScoreRoute[] {
  const byId = new Map<string, ScoreRoute>();
  for (const route of available) {
    if (route?.id && !byId.has(route.id)) byId.set(route.id, route);
  }
  if (selectedAvailable && selected?.id) byId.set(selected.id, selected);

  const groups = new Map<string, ScoreRoute[]>();
  for (const route of byId.values()) {
    const key = groupKey(route);
    const group = groups.get(key) ?? [];
    group.push(route);
    groups.set(key, group);
  }
  const selectedGroup = groupKey(selected);
  const groupOrder = (mode: "local" | "online") => {
    const keys = [...groups.keys()].filter(key => key.startsWith(`${mode}:`));
    return keys.includes(selectedGroup) ? [selectedGroup, ...keys.filter(key => key !== selectedGroup)] : keys;
  };
  const order = selected.mode === "local"
    ? [...groupOrder("local"), ...groupOrder("online")]
    : groupOrder("online");
  const routes: ScoreRoute[] = [];
  for (const key of order) {
    const group = [...(groups.get(key) ?? [])];
    if (key === selectedGroup && selectedAvailable) {
      group.sort((a, b) => Number(b.id === selected.id) - Number(a.id === selected.id));
    }
    for (const route of group) {
      routes.push({ ...route, selected: key === selectedGroup && route.id === selected.id });
    }
  }
  return routes;
}

function eligible(route: ScoreRoute, index: number, needsImages: boolean): boolean {
  if (!needsImages) return true;
  const isSelected = route.selected ?? index === 0;
  return isSelected ? route.imageSupport !== "no" : route.imageSupport === "yes";
}

function withRejected(state: ScorePlanState, additions: readonly string[]): string[] {
  return [...new Set([...state.rejectedRouteIds, ...additions])];
}

function untried(routes: readonly ScoreRoute[], state: ScorePlanState, rejected: readonly string[], needsImages: boolean): ScoreRoute | null {
  for (const [index, route] of routes.entries()) {
    if (rejected.includes(route.id) || state.usedRouteIds.includes(route.id)) continue;
    if (eligible(route, index, needsImages)) return route;
  }
  return null;
}

function currentRoute(routes: readonly ScoreRoute[], state: ScorePlanState, rejected: readonly string[], needsImages: boolean): ScoreRoute | null {
  const id = state.usedRouteIds.at(-1);
  const index = routes.findIndex(route => route.id === id);
  if (index < 0 || rejected.includes(id!)) return null;
  const route = routes[index];
  return eligible(route, index, needsImages) ? route : null;
}

export function planInitialScoreAttempt(
  routes: readonly ScoreRoute[],
  needsImages: boolean,
  rejectedRouteIds: readonly string[] = [],
): ScoreAttemptStep {
  const rejected = [...new Set(rejectedRouteIds)];
  const route = untried(routes, { requestCount: 0, repaired: false, rejectedRouteIds: rejected, usedRouteIds: [] }, rejected, needsImages);
  if (route) return { type: "request", route, repair: false, rejectRouteIds: rejected };
  return {
    type: "stop",
    next: "manual",
    rejectRouteIds: rejected,
    failure: needsImages
      ? { code: "unsupported", message: "No connected model can mark image answers." }
      : { code: "unavailable", message: "No connected model is available to mark this answer." },
  };
}

export function planNextScoreAttempt({
  routes, needsImages, state, failure,
}: {
  routes: readonly ScoreRoute[];
  needsImages: boolean;
  state: ScorePlanState;
  failure: ScoreFailure;
}): ScoreAttemptStep {
  const stop = (next: "auto" | "manual", rejected: string[], code = failure.code, message = failure.message): ScoreAttemptStep => ({
    type: "stop", next, rejectRouteIds: rejected, failure: { code, message },
  });
  if (failure.code === "input" || failure.code === "render") return stop("manual", [...state.rejectedRouteIds]);
  if (failure.code === "cancelled") {
    return stop(state.requestCount < MAX_SCORE_REQUESTS ? "auto" : "manual", [...state.rejectedRouteIds]);
  }
  if (state.requestCount >= MAX_SCORE_REQUESTS) return stop("manual", [...state.rejectedRouteIds]);

  const current = currentRoute(routes, state, state.rejectedRouteIds, needsImages);
  const rejectsCurrent = failure.code === "unsupported" || failure.code === "auth" || failure.code === "config"
    || failure.code === "missing-model" || failure.code === "unavailable";
  const rejected = withRejected(state, rejectsCurrent && current ? [current.id] : []);

  if (failure.code === "unreadable") {
    const alternative = untried(routes, state, rejected, needsImages);
    if (alternative) return { type: "request", route: alternative, repair: false, rejectRouteIds: rejected };
    if (!state.repaired && current) return { type: "request", route: current, repair: true, rejectRouteIds: rejected };
    return stop("manual", rejected);
  }

  const alternative = untried(routes, state, rejected, needsImages);
  if (alternative) return { type: "request", route: alternative, repair: false, rejectRouteIds: rejected };
  if (rejectsCurrent) return stop("manual", rejected);
  if (failure.code === "transient" && current) {
    return { type: "request", route: current, repair: false, rejectRouteIds: rejected };
  }
  return stop("manual", rejected);
}

export function normalizeScoreFailureCode(raw: unknown): ScoreFailureCode | null {
  if (typeof raw !== "string") return null;
  switch (raw) {
    case "IMAGE_UNSUPPORTED": return "unsupported";
    case "MODEL_NOT_FOUND": return "missing-model";
    case "PROVIDER_AUTH": case "signed_out": return "auth";
    case "PROVIDER_CONFIG": case "usage_limit": return "config";
    case "PROVIDER_UNAVAILABLE": case "runtime_missing": case "LOCAL_UNAVAILABLE": return "unavailable";
    case "PROVIDER_TRANSIENT": case "LOCAL_TRANSIENT": return "transient";
    case "MODEL_UNREADABLE": return "unreadable";
    case "PROVIDER_INPUT_TOO_LARGE": case "INPUT_FAILED": return "input";
    case "RENDER_FAILED": return "render";
    case "cancelled": case "unsupported": case "unreadable": case "transient": case "auth":
    case "config": case "missing-model": case "unavailable": case "input": case "render":
      return raw;
    default: return null;
  }
}
