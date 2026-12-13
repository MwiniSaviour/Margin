import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const catalog = require("../electron/model-catalog.cjs");

describe("offline model catalog", () => {
  it("selects the largest model that fits total system RAM", () => {
    const gb = 1024 ** 3;
    expect(catalog.chooseModel(1 * gb)).toBeNull();
    expect(catalog.chooseModel(2 * gb).id).toBe("qwen3-0.6b-q6");
    expect(catalog.chooseModel(3 * gb).id).toBe("qwen3-0.6b-q6");
    expect(catalog.chooseModel(4 * gb).id).toBe("qwen3-1.7b-q4");
    expect(catalog.chooseModel(8 * gb).id).toBe("qwen3-4b-q4");
    expect(catalog.chooseModel(16 * gb).id).toBe("qwen3-8b-q4");
    expect(catalog.chooseModel(64 * gb).id).toBe("qwen3-8b-q4");
  });

  it("pins every ship-eligible model to a URL, size, and checksum", () => {
    const models = catalog.catalog();
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect(catalog.validModel(model)).toBe(true);
      expect(model.sizeBytes).toBeGreaterThan(0);
      expect(model.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(model.url).toMatch(/^https:\/\/huggingface\.co\//);
    }
  });

  it("looks up models by id and rejects malformed entries", () => {
    expect(catalog.modelById("qwen3-0.6b-q6")?.name).toBe("Qwen3 0.6B");
    expect(catalog.modelById("qwen3-1.7b-q4")?.name).toBe("Qwen3 1.7B");
    expect(catalog.modelById("missing")).toBeNull();
    expect(catalog.validModel({ id: "bad", name: "Bad", sizeBytes: 0, sha256: "nope", url: "http://x" })).toBe(false);
  });

  it("publishes the minimum memory needed for any built-in model", () => {
    expect(catalog.minimumRamBytes()).toBe(2 * 1024 ** 3);
  });

  it("reports installed and selected flags for the model drawer", () => {
    const models = catalog.catalog({ installed: new Set(["qwen3-4b-q4"]), selected: "qwen3-4b-q4" });
    const chosen = models.find(model => model.id === "qwen3-4b-q4");
    const other = models.find(model => model.id === "qwen3-1.7b-q4");
    expect(chosen).toMatchObject({ installed: true, selected: true });
    expect(typeof chosen.description).toBe("string");
    expect(chosen.description.length).toBeGreaterThan(0);
    expect(other).toMatchObject({ installed: false, selected: false });
  });

  it("defaults installed and selected flags to false", () => {
    for (const model of catalog.catalog()) {
      expect(model.installed).toBe(false);
      expect(model.selected).toBe(false);
    }
  });
});