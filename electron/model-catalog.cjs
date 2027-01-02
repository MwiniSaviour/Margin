const GIB = 1024 ** 3;

const MODELS = [
  {
    id: "qwen3-0.6b-q6",
    name: "Qwen3 0.6B",
    minRamBytes: 2 * GIB,
    sizeBytes: 495_107_776,
    sha256: "1c15a88244c9e852516e5ba0e394fc97f2182f1f2757413fb99fe6a9214c033b",
    url: "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q6_K.gguf",
    contextTokens: 4096,
    vision: false,
    license: "Apache-2.0",
    description: "The smallest and lightest; runs on devices with 2 GB of memory.",
    source: "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF",
  },
  {
    id: "qwen3-1.7b-q4",
    name: "Qwen3 1.7B",
    minRamBytes: 4 * GIB,
    sizeBytes: 1_107_409_472,
    sha256: "b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897",
    url: "https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf",
    contextTokens: 8192,
    vision: false,
    license: "Apache-2.0",
    description: "Smallest and fastest; a good starting point on 4 GB of memory.",
    source: "https://huggingface.co/unsloth/Qwen3-1.7B-GGUF",
  },
  {
    id: "qwen3-4b-q4",
    name: "Qwen3 4B",
    minRamBytes: 8 * GIB,
    sizeBytes: 2_497_281_312,
    sha256: "f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a",
    url: "https://huggingface.co/unsloth/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf",
    contextTokens: 12288,
    vision: false,
    license: "Apache-2.0",
    description: "A balance of answer quality and speed on 8 GB of memory.",
    source: "https://huggingface.co/unsloth/Qwen3-4B-GGUF",
  },
  {
    id: "qwen3-8b-q4",
    name: "Qwen3 8B",
    minRamBytes: 16 * GIB,
    sizeBytes: 5_027_784_512,
    sha256: "120307ba529eb2439d6c430d94104dabd578497bc7bfe7e322b5d9933b449bd4",
    url: "https://huggingface.co/unsloth/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf",
    contextTokens: 16384,
    vision: false,
    license: "Apache-2.0",
    description: "The most capable bundled model; needs 16 GB of memory.",
    source: "https://huggingface.co/unsloth/Qwen3-8B-GGUF",
  },
];

function catalog({ installed = [], selected = "" } = {}) {
  const installedIds = installed instanceof Set ? installed : new Set(installed);
  return MODELS.map(model => ({ ...model, installed: installedIds.has(model.id), selected: model.id === selected }));
}

function chooseModel(totalRamBytes) {
  const ram = Number(totalRamBytes);
  if (!Number.isFinite(ram)) return null;
  return [...MODELS].sort((a, b) => b.minRamBytes - a.minRamBytes).find(model => ram >= model.minRamBytes) ?? null;
}

function modelById(id) {
  return MODELS.find(model => model.id === id) ?? null;
}

function validModel(model) {
  return !!model && typeof model.id === "string" && model.id.length > 0 &&
    typeof model.name === "string" && Number.isFinite(model.sizeBytes) && model.sizeBytes > 0 &&
    typeof model.sha256 === "string" && /^[a-f0-9]{64}$/.test(model.sha256) &&
    typeof model.url === "string" && model.url.startsWith("https://huggingface.co/") &&
    Number.isFinite(model.minRamBytes) && model.minRamBytes > 0 &&
    Number.isInteger(model.contextTokens) && model.contextTokens >= 2048;
}

function minimumRamBytes() {
  return MODELS.reduce((smallest, model) => Math.min(smallest, model.minRamBytes), Infinity);
}

module.exports = { catalog, chooseModel, modelById, validModel, minimumRamBytes };