export type PhoneModelKind = "chat" | "vision" | "stt" | "tts";

export interface PhoneModel {
  path: string;
  name: string;
  kind: PhoneModelKind;
  paramsB: number;
  quant: string;
  bytes: number;
  sha256?: string;
  verified: boolean;
}

const KINDS: PhoneModelKind[] = ["chat", "vision", "stt", "tts"];
const EXTENSIONS = /\.(gguf|litertlm)$/i;
const MODEL_HOSTS = new Set(["huggingface.co", "www.huggingface.co"]);

function validText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

export function parseSidecar(raw: unknown, path: string): PhoneModel | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (!validText(value.name, 200) || !KINDS.includes(value.kind as PhoneModelKind)) return null;
  if (typeof value.paramsB !== "number" || !Number.isFinite(value.paramsB) || value.paramsB <= 0) return null;
  if (!validText(value.quant, 40) || typeof value.bytes !== "number" || !Number.isFinite(value.bytes) || value.bytes <= 0) return null;
  if (value.sha256 !== undefined && (typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256))) return null;
  return {
    path,
    name: value.name,
    kind: value.kind as PhoneModelKind,
    paramsB: value.paramsB,
    quant: value.quant,
    bytes: value.bytes,
    sha256: value.sha256 as string | undefined,
    verified: typeof value.sha256 === "string",
  };
}

export function detectModels(files: { name: string; size: number; path: string }[], sidecars: ({ path: string } & Record<string, unknown>)[]): PhoneModel[] {
  const byPath = new Map(sidecars.map(entry => [entry.path, entry]));
  return files.filter(file => EXTENSIONS.test(file.name)).map(file => {
    const sidecar = byPath.get(file.path);
    if (sidecar) {
      const parsed = parseSidecar(sidecar, file.path);
      if (parsed) return parsed;
    }
    const kind = KINDS.find(candidate => file.name.toLowerCase().startsWith(candidate + "-")) ?? "chat";
    const params = file.name.match(/(\d+(?:\.\d+)?)b/i);
    const quant = file.name.match(/-(Q[0-9A-Za-z_]+)\./i);
    return {
      path: file.path,
      name: file.name.replace(EXTENSIONS, ""),
      kind,
      paramsB: params ? Number(params[1]) : 0,
      quant: quant ? quant[1] : "unknown",
      bytes: file.size,
      verified: false,
    };
  }).filter(model => model.paramsB > 0);
}

const TIERS = [
  { minGb: 12, paramsB: 4, id: "qwen3:4b" },
  { minGb: 8, paramsB: 1.7, id: "qwen3:1.7b" },
  { minGb: 0, paramsB: 0.6, id: "qwen3:0.6b" },
];

export function suggestModels(ramGb: number): { id: string; paramsB: number; kind: PhoneModelKind }[] {
  const tier = TIERS.find(entry => ramGb >= entry.minGb) ?? TIERS[TIERS.length - 1];
  return [
    { id: tier.id, paramsB: tier.paramsB, kind: "chat" },
    { id: "smolvl2:500m", paramsB: 0.5, kind: "vision" },
    { id: "parakeet:0.6b", paramsB: 0.6, kind: "stt" },
    { id: "kokoro:82m", paramsB: 0.082, kind: "tts" },
  ];
}

export interface PhoneDownloadModel {
  id: string;
  name: string;
  url: string;
  sha256: string;
  bytes: number;
  paramsB: number;
  quant: string;
  kind: PhoneModelKind;
}

/** Verified against the Hugging Face LFS metadata for each file. */
export const PHONE_DOWNLOAD_MODELS: PhoneDownloadModel[] = [
  {
    id: "qwen3-0.6b-litert",
    name: "Qwen3 0.6B (official)",
    url: "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/e6687177e00897731e7716267eebd4eba0dde7c2/Qwen3-0.6B.litertlm",
    sha256: "c5f39b4191926786c3e6668b62af4d6eb15248dfc7a5348252a9b406f33f2108",
    bytes: 613_722_264,
    paramsB: 0.6,
    quant: "Q8",
    kind: "chat",
  },
];

export function phoneDownloadModel(id?: string): PhoneDownloadModel {
  return PHONE_DOWNLOAD_MODELS.find(model => model.id === id) ?? PHONE_DOWNLOAD_MODELS[0];
}

export function isAllowedDownloadUrl(input: string): boolean {
  try {
    const url = new URL(input);
    return url.protocol === "https:" && MODEL_HOSTS.has(url.hostname) && !url.username && !url.password;
  } catch { return false; }
}

export function verifyChecksum(actual: string, expected: string): boolean {
  return typeof actual === "string" && typeof expected === "string"
    && /^[a-f0-9]{64}$/.test(expected) && actual === expected;
}
