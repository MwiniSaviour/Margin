import { describe, expect, it } from "vitest";
import { detectModels, isAllowedDownloadUrl, parseSidecar, phoneDownloadModel, PHONE_DOWNLOAD_MODELS, suggestModels, verifyChecksum } from "./phoneModels";

const SHA = "a".repeat(64);

describe("phone download catalog", () => {
  it("pins every downloadable model to a verified Hugging Face file", () => {
    expect(PHONE_DOWNLOAD_MODELS.length).toBeGreaterThan(0);
    for (const model of PHONE_DOWNLOAD_MODELS) {
      expect(isAllowedDownloadUrl(model.url)).toBe(true);
      expect(model.url).toMatch(/\/resolve\/[a-f0-9]{40}\//);
      expect(model.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(model.bytes).toBeGreaterThan(0);
      expect(model.paramsB).toBeGreaterThan(0);
    }
  });

  it("falls back to the smallest model for an unknown id", () => {
    expect(phoneDownloadModel("missing").id).toBe(PHONE_DOWNLOAD_MODELS[0].id);
  });

  it("pins the official litert-community Qwen3-0.6B bundle", () => {
    const model = phoneDownloadModel("qwen3-0.6b-litert");
    expect(model.url).toBe(
      "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/e6687177e00897731e7716267eebd4eba0dde7c2/Qwen3-0.6B.litertlm",
    );
    expect(model.sha256).toBe("c5f39b4191926786c3e6668b62af4d6eb15248dfc7a5348252a9b406f33f2108");
    expect(model.bytes).toBe(613_722_264);
    expect(model.quant).toBe("Q8");
  });
});

describe("phone model detection", () => {
  it("reads a verified sidecar", () => {
    const model = parseSidecar({ name: "Gemma 3n E2B", kind: "chat", paramsB: 2, quant: "Q4", sha256: SHA, bytes: 2_000_000_000 }, "/data/gemma.litertlm");
    expect(model).toMatchObject({ name: "Gemma 3n E2B", kind: "chat", verified: true, path: "/data/gemma.litertlm" });
  });

  it("marks a file without a sidecar as unverified", () => {
    const models = detectModels([
      { name: "chat-qwen3-1.7b-Q4_K_M.gguf", size: 1_400_000_000, path: "/data/chat.gguf" },
      { name: "notes.txt", size: 20, path: "/data/notes.txt" },
    ], []);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ kind: "chat", paramsB: 1.7, quant: "Q4_K_M", verified: false });
  });

  it("prefers sidecar data over the filename", () => {
    const models = detectModels([{ name: "chat-qwen3-1.7b-Q4_K_M.gguf", size: 10, path: "/data/a.gguf" }],
      [{ path: "/data/a.gguf", name: "Named model", kind: "vision", paramsB: 0.5, quant: "Q4", sha256: SHA, bytes: 10 }]);
    expect(models[0]).toMatchObject({ name: "Named model", kind: "vision", verified: true });
  });
});

describe("phone model suggestions", () => {
  it("sizes the default chat model to device memory", () => {
    expect(suggestModels(4)[0].paramsB).toBe(0.6);
    expect(suggestModels(8)[0].paramsB).toBe(1.7);
    expect(suggestModels(12)[0].paramsB).toBe(4);
  });
});

describe("phone downloads", () => {
  it("allows only https downloads from known model hosts", () => {
    expect(isAllowedDownloadUrl("https://huggingface.co/google/model/resolve/main/model.litertlm")).toBe(true);
    expect(isAllowedDownloadUrl("http://huggingface.co/model")).toBe(false);
    expect(isAllowedDownloadUrl("https://example.com/model")).toBe(false);
  });

  it("accepts only exact checksum matches", () => {
    expect(verifyChecksum(SHA, SHA)).toBe(true);
    expect(verifyChecksum(SHA.toUpperCase(), SHA)).toBe(false);
    expect(verifyChecksum("", "")).toBe(false);
  });
});
