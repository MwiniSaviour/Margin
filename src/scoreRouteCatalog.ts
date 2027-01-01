import { buildScoreRoutes, type ScoreImageSupport, type ScoreRoute } from "./scoreRouting";

export interface ScoreCatalogModel {
  id: string;
  name?: string;
  contextLength?: number | null;
  inputModalities?: readonly string[];
}

export interface ScoreCatalogLocalModel {
  id: string;
  name?: string;
  bytes?: number;
  contextTokens?: number;
  vision?: boolean;
}

export interface ScoreCatalogLocalRuntime {
  baseUrl: string;
  ok: boolean;
  models: readonly ScoreCatalogLocalModel[];
}

export interface ScoreCatalogBundledModel {
  id: string;
  name?: string;
  sizeBytes?: number;
  contextTokens?: number;
  vision?: boolean;
  installed?: boolean;
}

export interface ScoreCatalogOffline {
  model?: { id: string; name?: string; sizeBytes?: number; contextTokens?: number; vision?: boolean } | null;
  installed?: boolean;
  runtime?: { contextTokens?: number } | null;
}

export interface ScoreRouteCatalogs {
  mode: "online" | "offline";
  askProvider: string;
  selectedModel: string;
  localModel: { id: string; name?: string; baseUrl: string; bytes?: number; contextTokens?: number; vision?: boolean } | null;
  localStatuses: readonly ScoreCatalogLocalRuntime[];
  bundledModels: readonly ScoreCatalogBundledModel[];
  offline: ScoreCatalogOffline | null;
  connected: Partial<Record<string, boolean>>;
  cloudModels: Partial<Record<string, readonly ScoreCatalogModel[]>>;
}

const IMAGE_CLOUD_TRANSPORTS = new Set(["gemini", "openrouter", "custom"]);
const MODEL_REQUIRED = new Set(["gemini", "openrouter", "custom"]);

export function imageSupportFromVision(vision: boolean | undefined): ScoreImageSupport {
  return vision === true ? "yes" : vision === false ? "no" : "unknown";
}

export function imageSupportFromModalities(modalities: readonly string[] | undefined): ScoreImageSupport {
  if (!Array.isArray(modalities)) return "unknown";
  return modalities.some(mode => typeof mode === "string" && mode.toLowerCase() === "image") ? "yes" : "no";
}

export function cloudScoreImageSupport(provider: string, model?: ScoreCatalogModel): ScoreImageSupport {
  if (!IMAGE_CLOUD_TRANSPORTS.has(provider)) return "no";
  if (provider === "gemini") return "yes";
  if (provider === "openrouter") return imageSupportFromModalities(model?.inputModalities);
  return "unknown";
}

function localRoute(runtime: ScoreCatalogLocalRuntime, model: ScoreCatalogLocalModel): ScoreRoute | null {
  if (!runtime.baseUrl || !model.id) return null;
  return {
    id: `local:${runtime.baseUrl}:${model.id}`,
    mode: "local",
    provider: "local",
    model: model.id,
    label: model.name,
    baseUrl: runtime.baseUrl,
    bytes: model.bytes,
    contextTokens: model.contextTokens,
    imageSupport: imageSupportFromVision(model.vision),
  };
}

function bundledRoute(model: ScoreCatalogBundledModel, offline: ScoreCatalogOffline | null): ScoreRoute {
  const selectedOffline = offline?.model?.id === model.id;
  return {
    id: `bundled:${model.id}`,
    mode: "local",
    provider: "bundled",
    model: model.id,
    label: model.name,
    bytes: model.sizeBytes,
    contextTokens: selectedOffline ? offline?.runtime?.contextTokens ?? model.contextTokens : model.contextTokens,
    imageSupport: imageSupportFromVision(model.vision),
  };
}

function cloudRoute(provider: string, model: ScoreCatalogModel): ScoreRoute | null {
  if (MODEL_REQUIRED.has(provider) && !model.id.trim()) return null;
  return {
    id: `${provider}:${model.id || "default"}`,
    mode: "online",
    provider,
    model: model.id,
    label: model.name,
    contextTokens: typeof model.contextLength === "number" && model.contextLength > 0 ? model.contextLength : undefined,
    imageSupport: cloudScoreImageSupport(provider, model),
  };
}

function localRoutes(input: ScoreRouteCatalogs): ScoreRoute[] {
  if (input.mode !== "offline") return [];
  const routes: ScoreRoute[] = [];
  for (const runtime of input.localStatuses) {
    if (!runtime.ok) continue;
    for (const model of runtime.models) {
      const route = localRoute(runtime, model);
      if (route) routes.push(route);
    }
  }
  const bundled = new Map<string, ScoreCatalogBundledModel>();
  for (const model of input.bundledModels) {
    if (!model.id) continue;
    const selected = input.offline?.installed && input.offline.model?.id === model.id;
    if (model.installed || selected) bundled.set(model.id, model);
  }
  if (input.offline?.installed && input.offline.model?.id && !bundled.has(input.offline.model.id)) {
    bundled.set(input.offline.model.id, { ...input.offline.model, installed: true });
  }
  for (const model of bundled.values()) routes.push(bundledRoute(model, input.offline));
  return routes;
}

function cloudRoutes(input: ScoreRouteCatalogs): ScoreRoute[] {
  const routes: ScoreRoute[] = [];
  const providerRoutes = (provider: string, models: readonly ScoreCatalogModel[]) => {
    for (const model of models) {
      const route = cloudRoute(provider, model);
      if (route) routes.push(route);
    }
  };
  if (input.connected.chatgpt) providerRoutes("chatgpt", input.cloudModels.chatgpt ?? []);
  if (input.connected.claude) providerRoutes("claude", input.cloudModels.claude ?? []);
  if (input.connected.agy) {
    const models = input.cloudModels.agy ?? [];
    providerRoutes("agy", models.some(model => !model.id) ? models : [{ id: "", name: "Default model" }, ...models]);
  }
  if (input.connected.gemini) providerRoutes("gemini", input.cloudModels.gemini ?? []);
  if (input.connected.openrouter) providerRoutes("openrouter", input.cloudModels.openrouter ?? []);
  if (input.connected.custom) providerRoutes("custom", input.cloudModels.custom ?? []);
  return routes;
}

function unavailableSelected(mode: "local" | "online", provider: string): ScoreRoute {
  return {
    id: `${provider}:unavailable`,
    mode,
    provider,
    model: "",
    imageSupport: provider === "local" || provider === "bundled" ? "unknown" : cloudScoreImageSupport(provider),
  };
}

export function scoreRoutesFromCatalogs(input: ScoreRouteCatalogs): ScoreRoute[] {
  const local = localRoutes(input);
  const cloud = cloudRoutes(input);
  const available = [...local, ...cloud];

  if (input.mode === "offline" && input.askProvider === "bundled") {
    const selectedId = input.selectedModel;
    const existing = available.find(route => route.provider === "bundled" && route.model === selectedId);
    const selected = existing ?? (selectedId ? bundledRoute({ ...input.offline?.model, id: selectedId }, input.offline) : unavailableSelected("local", "bundled"));
    const selectedAvailable = !!selectedId && input.offline?.installed === true && input.offline.model?.id === selectedId;
    if (selectedAvailable && !existing) available.push(selected);
    return buildScoreRoutes({ selected, available, selectedAvailable });
  }

  if (input.mode === "offline") {
    const model = input.localModel;
    const selectedId = model && model.baseUrl ? `local:${model.baseUrl}:${model.id}` : "";
    const existing = model ? available.find(route => route.id === selectedId) : undefined;
    const selected = existing ?? (model && model.baseUrl ? localRoute({ baseUrl: model.baseUrl, ok: true, models: [model] }, model)! : unavailableSelected("local", "local"));
    return buildScoreRoutes({ selected, available, selectedAvailable: !!existing });
  }

  const provider = input.askProvider;
  const modelId = input.selectedModel;
  const catalogModel = (input.cloudModels[provider] ?? []).find(model => model.id === modelId);
  const selected = cloudRoute(provider, catalogModel ?? { id: modelId })
    ?? { ...unavailableSelected("online", provider), id: `${provider}:${modelId || "default"}`, model: modelId };
  const selectedAvailable = !!input.connected[provider] && (!MODEL_REQUIRED.has(provider) || modelId.trim().length > 0);
  const existing = available.find(route => route.id === selected.id);
  if (selectedAvailable && !existing) available.push(selected);
  return buildScoreRoutes({ selected, available, selectedAvailable });
}
