import { describe, expect, it } from "vitest";
import {
  MAX_SCORE_REQUESTS,
  buildScoreRoutes,
  planInitialScoreAttempt,
  planNextScoreAttempt,
  type ScoreFailure,
  type ScorePlanState,
  type ScoreRoute,
} from "./scoreRouting";

const route = (overrides: Partial<ScoreRoute> = {}): ScoreRoute => ({
  id: "gemini:model-a", mode: "online", provider: "gemini", model: "model-a",
  imageSupport: "yes", ...overrides,
});
const state = (overrides: Partial<ScorePlanState> = {}): ScorePlanState => ({
  requestCount: 1, repaired: false, rejectedRouteIds: [], usedRouteIds: ["gemini:model-a"], ...overrides,
});
const failure = (code: ScoreFailure["code"], message = "Marking failed."): ScoreFailure => ({ code, message });

describe("score route assembly", () => {
  const local = (id: string, baseUrl = "http://127.0.0.1:11434", imageSupport: ScoreRoute["imageSupport"] = "yes") =>
    route({ id, mode: "local", provider: "local", model: id, baseUrl, imageSupport });
  const cloud = (id: string, provider = "gemini", imageSupport: ScoreRoute["imageSupport"] = "yes") =>
    route({ id, provider, model: id, imageSupport });

  it("orders a local start as selected, same endpoint, other local runtimes, then cloud", () => {
    const selected = local("local:selected", "http://127.0.0.1:11434");
    const sameEndpoint = local("local:same", "http://127.0.0.1:11434");
    const otherEndpoint = local("local:other", "http://127.0.0.1:8080");
    const otherRuntime = route({ id: "bundled:model", mode: "local", provider: "bundled", model: "model", imageSupport: "yes" });
    const online = cloud("online:model");
    const routes = buildScoreRoutes({
      selected,
      available: [online, otherEndpoint, sameEndpoint, otherRuntime],
    });
    expect(routes.map(item => item.id)).toEqual([
      selected.id, sameEndpoint.id, otherEndpoint.id, otherRuntime.id, online.id,
    ]);
    expect(routes.map(item => item.selected)).toEqual([true, false, false, false, false]);
  });

  it("orders a cloud start by provider and never falls back to local models", () => {
    const selected = cloud("gemini:selected", "gemini");
    const sameProvider = cloud("gemini:other", "gemini");
    const otherProvider = cloud("openrouter:other", "openrouter");
    const lastProvider = cloud("custom:other", "custom");
    const localRoute = local("local:model");
    const routes = buildScoreRoutes({
      selected,
      available: [localRoute, otherProvider, lastProvider, sameProvider],
    });
    expect(routes.map(item => item.id)).toEqual([
      selected.id, sameProvider.id, otherProvider.id, lastProvider.id,
    ]);
  });

  it("omits an unavailable selected route and does not treat the next route as selected", () => {
    const selected = local("local:selected", "http://127.0.0.1:11434");
    const unknown = local("local:unknown", "http://127.0.0.1:11434", "unknown");
    const vision = cloud("openrouter:vision", "openrouter", "yes");
    const routes = buildScoreRoutes({ selected, available: [unknown, vision], selectedAvailable: false });
    expect(routes.map(item => item.id)).toEqual([unknown.id, vision.id]);
    expect(planInitialScoreAttempt(routes, true)).toMatchObject({ type: "request", route: vision });
  });

  it("keeps each route once and preserves catalog order", () => {
    const selected = cloud("gemini:selected");
    const first = cloud("gemini:first");
    const second = cloud("gemini:second");
    const routes = buildScoreRoutes({
      selected,
      available: [first, first, second, { ...second, label: "duplicate" }],
    });
    expect(routes.map(item => item.id)).toEqual([selected.id, first.id, second.id]);
    expect(routes[2].label).toBeUndefined();
  });
});

describe("score route planning", () => {
  it("starts with the selected route, including an unknown image capability", () => {
    const selected = route({ id: "custom:m", provider: "custom", imageSupport: "unknown" });
    const next = route({ id: "gemini:vision", imageSupport: "yes" });
    const step = planInitialScoreAttempt([selected, next], true);
    expect(step).toMatchObject({ type: "request", route: selected, repair: false });
  });

  it("skips known text-only and unknown automatic candidates for image marking", () => {
    const selected = route({ id: "gemini:text", imageSupport: "no" });
    const unknown = route({ id: "local:m", mode: "local", provider: "local", imageSupport: "unknown" });
    const vision = route({ id: "openrouter:v", provider: "openrouter", imageSupport: "yes" });
    const step = planInitialScoreAttempt([selected, unknown, vision], true);
    expect(step).toMatchObject({ type: "request", route: vision });
  });

  it("stops without a request when no model can mark images", () => {
    const step = planInitialScoreAttempt([route({ imageSupport: "no" })], true);
    expect(step).toEqual({
      type: "stop", next: "manual", rejectRouteIds: [],
      failure: { code: "unsupported", message: "No connected model can mark image answers." },
    });
  });

  it("starts after a persisted rejection without trying the rejected route first", () => {
    const rejected = route({ id: "gemini:rejected" });
    const next = route({ id: "openrouter:vision", provider: "openrouter" });
    expect(planInitialScoreAttempt([rejected, next], true, [rejected.id])).toMatchObject({
      type: "request", route: next, repair: false, rejectRouteIds: [rejected.id],
    });
    expect(planInitialScoreAttempt([rejected], true, [rejected.id])).toEqual({
      type: "stop", next: "manual", rejectRouteIds: [rejected.id],
      failure: { code: "unsupported", message: "No connected model can mark image answers." },
    });
  });

  it("never excludes text-only models for typed marking", () => {
    const selected = route({ imageSupport: "no" });
    expect(planInitialScoreAttempt([selected], false)).toMatchObject({ type: "request", route: selected });
  });
});

describe("score failure policy", () => {
  const first = route();
  const alternative = route({ id: "openrouter:vision", provider: "openrouter" });

  it("tries another capable route first for an unreadable mark, then repairs only as a last resort", () => {
    const withAlternative = planNextScoreAttempt({
      routes: [first, alternative], needsImages: true, state: state(),
      failure: failure("unreadable", "The mark could not be read."),
    });
    expect(withAlternative).toMatchObject({ type: "request", route: alternative, repair: false });

    const repair = planNextScoreAttempt({
      routes: [first], needsImages: true,
      state: state({ requestCount: 1 }), failure: failure("unreadable", "The mark could not be read."),
    });
    expect(repair).toMatchObject({ type: "request", route: first, repair: true });

    const exhausted = planNextScoreAttempt({
      routes: [first], needsImages: true,
      state: state({ requestCount: 2, repaired: true }),
      failure: failure("unreadable", "Still unreadable."),
    });
    expect(exhausted).toEqual({
      type: "stop", next: "manual", rejectRouteIds: [],
      failure: { code: "unreadable", message: "Still unreadable." },
    });
  });

  it("prefers other providers for transient failures and uses the same route only when no alternative remains", () => {
    const withAlternative = planNextScoreAttempt({
      routes: [first, alternative], needsImages: true, state: state(),
      failure: failure("transient", "Rate limited."),
    });
    expect(withAlternative).toMatchObject({ type: "request", route: alternative, repair: false });
    const same = planNextScoreAttempt({
      routes: [first], needsImages: true, state: state(),
      failure: failure("transient", "Timed out."),
    });
    expect(same).toMatchObject({ type: "request", route: first, repair: false });
  });

  it("never sends a retry past the three-request budget", () => {
    const step = planNextScoreAttempt({
      routes: [first], needsImages: true, state: state({ requestCount: MAX_SCORE_REQUESTS }),
      failure: failure("transient", "Still unavailable."),
    });
    expect(step).toMatchObject({ type: "stop", next: "manual", failure: { code: "transient" } });
  });

  it("rejects a route that cannot inspect images and moves to another capable route", () => {
    const step = planNextScoreAttempt({
      routes: [first, alternative], needsImages: true, state: state(),
      failure: failure("unsupported", "The model cannot inspect images."),
    });
    expect(step).toMatchObject({
      type: "request", route: alternative, rejectRouteIds: ["gemini:model-a"],
    });
  });

  it("does not reuse a route after auth, configuration, missing-model or unavailable-endpoint failures", () => {
    for (const code of ["auth", "config", "missing-model", "unavailable"] as const) {
      const skipped = planNextScoreAttempt({
        routes: [first, alternative], needsImages: true, state: state(), failure: failure(code, "Provider rejected it."),
      });
      expect(skipped).toMatchObject({ type: "request", route: alternative, rejectRouteIds: [first.id] });
      const none = planNextScoreAttempt({
        routes: [first], needsImages: true, state: state(), failure: failure(code, "Provider rejected it."),
      });
      expect(none).toMatchObject({ type: "stop", next: "manual", failure: { code } });
    }
  });

  it("stops immediately for input and render failures without trying another model", () => {
    for (const code of ["input", "render"] as const) {
      const step = planNextScoreAttempt({
        routes: [first, alternative], needsImages: true, state: state(), failure: failure(code, "Could not read the page."),
      });
      expect(step).toMatchObject({ type: "stop", next: "manual", failure: { code } });
    }
  });

  it("stops an automatic pass on cancellation without rejecting its route", () => {
    const step = planNextScoreAttempt({
      routes: [first, alternative], needsImages: true, state: state(), failure: failure("cancelled", "Marking was cancelled."),
    });
    expect(step).toMatchObject({ type: "stop", next: "auto", rejectRouteIds: [], failure: { code: "cancelled" } });
  });

  it("does not reuse a route that already failed unsupported when choosing a transient alternative", () => {
    const step = planNextScoreAttempt({
      routes: [first, alternative], needsImages: true,
      state: state({ requestCount: 2, rejectedRouteIds: [first.id], usedRouteIds: [first.id, alternative.id] }),
      failure: failure("transient", "Second route timed out."),
    });
    expect(step).toMatchObject({ type: "request", route: alternative });
  });
});
