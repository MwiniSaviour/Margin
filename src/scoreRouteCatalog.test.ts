import { describe, expect, it } from "vitest";
import { cloudScoreImageSupport, scoreRoutesFromCatalogs, type ScoreRouteCatalogs } from "./scoreRouteCatalog";
import { planInitialScoreAttempt } from "./scoreRouting";

function catalogs(overrides: Partial<ScoreRouteCatalogs> = {}): ScoreRouteCatalogs {
  return {
    mode: "offline",
    askProvider: "local",
    selectedModel: "selected",
    localModel: { id: "selected", name: "Selected", baseUrl: "http://127.0.0.1:11434", bytes: 100, contextTokens: 8192, vision: true },
    localStatuses: [],
    bundledModels: [],
    offline: null,
    connected: {},
    cloudModels: {},
    ...overrides,
  };
}

describe("score route capability metadata", () => {
  it("uses provider transport and model metadata without guessing from names", () => {
    expect(cloudScoreImageSupport("chatgpt")).toBe("no");
    expect(cloudScoreImageSupport("claude")).toBe("no");
    expect(cloudScoreImageSupport("agy")).toBe("no");
    expect(cloudScoreImageSupport("gemini")).toBe("yes");
    expect(cloudScoreImageSupport("custom")).toBe("unknown");
    expect(cloudScoreImageSupport("openrouter")).toBe("unknown");
    expect(cloudScoreImageSupport("openrouter", { id: "m", inputModalities: ["text", "image"] })).toBe("yes");
    expect(cloudScoreImageSupport("openrouter", { id: "m", inputModalities: ["text"] })).toBe("no");
  });
});

describe("building score routes from catalogs", () => {
  const visionLocal = { id: "vision", name: "Vision", bytes: 100, contextTokens: 8192, vision: true };
  const textLocal = { id: "text", name: "Text", bytes: 100, contextTokens: 8192, vision: false };
  const unknownLocal = { id: "unknown", name: "Unknown", bytes: 100, contextTokens: 8192 };

  it("orders local, other local runtimes, bundled, then cloud routes and preserves capabilities", () => {
    const routes = scoreRoutesFromCatalogs(catalogs({
      localStatuses: [
        { baseUrl: "http://127.0.0.1:11434", ok: true, models: [{ id: "selected", name: "Selected", bytes: 100, contextTokens: 8192, vision: true }, visionLocal, textLocal, unknownLocal] },
        { baseUrl: "http://127.0.0.1:8080", ok: true, models: [{ ...visionLocal, id: "other" }] },
        { baseUrl: "phone", ok: true, models: [{ ...visionLocal, id: "phone-vl" }] },
      ],
      bundledModels: [{ id: "bundled", name: "Bundled", sizeBytes: 100, contextTokens: 4096, vision: false, installed: true }],
      connected: { gemini: true, openrouter: true },
      cloudModels: {
        gemini: [{ id: "gemini-2.5-flash", name: "Flash" }],
        openrouter: [{ id: "router/vl", name: "Router VL", inputModalities: ["text", "image"] }],
      },
    }));
    expect(routes.map(route => route.id)).toEqual([
      "local:http://127.0.0.1:11434:selected",
      "local:http://127.0.0.1:11434:vision",
      "local:http://127.0.0.1:11434:text",
      "local:http://127.0.0.1:11434:unknown",
      "local:http://127.0.0.1:8080:other",
      "local:phone:phone-vl",
      "bundled:bundled",
      "gemini:gemini-2.5-flash",
      "openrouter:router/vl",
    ]);
    expect(routes[0].imageSupport).toBe("yes");
    expect(routes[3].imageSupport).toBe("unknown");
    expect(routes[6].imageSupport).toBe("no");
    expect(routes[7].imageSupport).toBe("yes");
    expect(routes[8].imageSupport).toBe("yes");
    expect(routes.filter(route => route.selected).map(route => route.id)).toEqual(["local:http://127.0.0.1:11434:selected"]);
  });

  it("keeps cloud starts cloud-only and moves the selected provider first", () => {
    const routes = scoreRoutesFromCatalogs(catalogs({
      mode: "online",
      askProvider: "openrouter",
      selectedModel: "router/vl",
      localModel: null,
      localStatuses: [{ baseUrl: "http://127.0.0.1:11434", ok: true, models: [visionLocal] }],
      connected: { gemini: true, openrouter: true, chatgpt: true },
      cloudModels: {
        chatgpt: [{ id: "gpt", name: "GPT" }],
        gemini: [{ id: "gemini-2.5-flash", name: "Flash" }],
        openrouter: [
          { id: "other", name: "Other", inputModalities: ["text"] },
          { id: "router/vl", name: "Router VL", inputModalities: ["text", "image"] },
        ],
      },
    }));
    expect(routes.map(route => route.id)).toEqual([
      "openrouter:router/vl",
      "openrouter:other",
      "chatgpt:gpt",
      "gemini:gemini-2.5-flash",
    ]);
    expect(routes.map(route => route.imageSupport)).toEqual(["yes", "no", "no", "yes"]);
  });

  it("allows an unknown selected route one image attempt but skips unknown fallbacks", () => {
    const routes = scoreRoutesFromCatalogs(catalogs({
      mode: "online",
      askProvider: "openrouter",
      selectedModel: "manual-model",
      localModel: null,
      connected: { openrouter: true },
      cloudModels: { openrouter: [{ id: "manual-model", name: "Manual" }] },
    }));
    expect(routes[0].id).toBe("openrouter:manual-model");
    expect(routes[0].selected).toBe(true);
    expect(routes[0].imageSupport).toBe("unknown");
    expect(planInitialScoreAttempt(routes, true)).toMatchObject({ type: "request", route: routes[0] });
  });

  it("uses the bundled runtime context and keeps bundled routes local", () => {
    const routes = scoreRoutesFromCatalogs(catalogs({
      askProvider: "bundled",
      selectedModel: "qwen3",
      localModel: null,
      offline: {
        installed: true,
        model: { id: "qwen3", name: "Qwen3", sizeBytes: 100, contextTokens: 4096, vision: false },
        runtime: { contextTokens: 2048 },
      },
      bundledModels: [
        { id: "qwen3", name: "Qwen3", sizeBytes: 100, contextTokens: 4096, vision: false, installed: true },
        { id: "qwen3-small", name: "Small", sizeBytes: 50, contextTokens: 4096, vision: false, installed: true },
      ],
      connected: { gemini: true },
      cloudModels: { gemini: [{ id: "gemini-2.5-flash", name: "Flash" }] },
    }));
    expect(routes.map(route => route.id)).toEqual(["bundled:qwen3", "bundled:qwen3-small", "gemini:gemini-2.5-flash"]);
    expect(routes[0]).toMatchObject({ selected: true, provider: "bundled", contextTokens: 2048, imageSupport: "no" });
  });

  it("skips an unavailable selected local route and will not mark another unknown route as selected", () => {
    const routes = scoreRoutesFromCatalogs(catalogs({
      askProvider: "local",
      selectedModel: "selected",
      localModel: null,
      localStatuses: [{ baseUrl: "http://127.0.0.1:8080", ok: true, models: [unknownLocal] }],
      connected: { gemini: true },
      cloudModels: { gemini: [{ id: "gemini-2.5-flash", name: "Flash" }] },
    }));
    expect(routes.find(route => route.id.includes("unknown"))?.selected).toBe(false);
    expect(planInitialScoreAttempt(routes, true)).toMatchObject({ type: "request", route: { id: "gemini:gemini-2.5-flash" } });
  });
});
