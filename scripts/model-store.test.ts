import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const store = require("../electron/model-store.cjs");

const bytes = Buffer.from("fake gguf model bytes");
const ampleSpace = 1024 * 1024 * 1024;
const model = {
  id: "tiny-test",
  name: "Tiny test",
  sizeBytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  url: "https://huggingface.co/example/tiny.gguf",
};

const response = (body: Buffer, init = {}) => new Response(body, init);
const partPath = (dir: string) => store.modelPath(dir, model) + ".part";
const partial = (dir: string, length: number) => writeFileSync(partPath(dir), bytes.subarray(0, length));

function streamResponse(chunks: Buffer[], init: { status?: number; headers?: Record<string, string>; error?: unknown; stall?: boolean } = {}) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (init.error) setTimeout(() => controller.error(init.error), 5);
      else if (!init.stall) controller.close();
    },
  }), { status: init.status ?? 200, headers: init.headers });
}

describe("bundled model store", () => {
  it("reports missing, then downloads and verifies a model", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    expect(await store.modelStatus(dir, model)).toMatchObject({ state: "missing" });
    const progress = [];
    const result = await store.downloadModel({
      dir, model, availableBytes: ampleSpace,
      fetch: async () => response(bytes, { status: 200, headers: { "content-length": String(bytes.length) } }),
      onProgress: value => progress.push(value.at),
    });
    expect(result.ok).toBe(true);
    expect(readFileSync(result.path)).toEqual(bytes);
    expect(progress.at(-1)).toBe(bytes.length);
    expect(await store.modelStatus(dir, model)).toMatchObject({ state: "ready", bytes: bytes.length });
  });

  it("rejects a checksum mismatch and leaves no model behind", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    const wrong = Buffer.alloc(bytes.length, 7);
    await expect(store.downloadModel({
      dir, model, availableBytes: ampleSpace,
      fetch: async () => response(wrong, { status: 200, headers: { "content-length": String(wrong.length) } }),
    })).rejects.toThrow(/checksum/i);
    expect(existsSync(store.modelPath(dir, model))).toBe(false);
    expect(existsSync(store.modelPath(dir, model) + ".part")).toBe(false);
  });

  it("refuses a download that does not fit on disk", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    await expect(store.downloadModel({
      dir, model,
      availableBytes: 100,
      fetch: async () => response(bytes, { status: 200 }),
    })).rejects.toThrow(/disk space/i);
  });

  it("removes downloaded and partial files", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    await store.downloadModel({
      dir, model, availableBytes: ampleSpace,
      fetch: async () => response(bytes, { status: 200 }),
    });
    await store.removeModel(dir, model);
    expect(existsSync(store.modelPath(dir, model))).toBe(false);
  });
});

describe("bundled model download recovery", () => {
  it("reports the size of an interrupted partial file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    partial(dir, 7);
    expect(await store.modelStatus(dir, model)).toMatchObject({ state: "missing", partialBytes: 7 });
  });

  it("resumes with a byte range when the server answers 206", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    const cut = 9;
    partial(dir, cut);
    const fetch = vi.fn(async (_url: string, options: any) => {
      expect(options?.headers?.Range).toBe(`bytes=${cut}-`);
      return streamResponse([bytes.subarray(cut)], { status: 206,
        headers: { "content-range": `bytes ${cut}-${bytes.length - 1}/${bytes.length}` } });
    });
    const result = await store.downloadModel({ dir, model, availableBytes: ampleSpace, fetch, backoffMs: 1 });
    expect(readFileSync(result.path)).toEqual(bytes);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(existsSync(partPath(dir))).toBe(false);
  });

  it("restarts from zero when the server ignores the range and answers 200", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    partial(dir, 5);
    const progress: any[] = [];
    const fetch = vi.fn(async (_url: string, options: any) => {
      expect(options?.headers?.Range).toBe("bytes=5-");
      return streamResponse([bytes], { status: 200 });
    });
    await store.downloadModel({ dir, model, availableBytes: ampleSpace, fetch, backoffMs: 1, onProgress: (p: any) => progress.push(p) });
    expect(readFileSync(store.modelPath(dir, model))).toEqual(bytes);
    expect(progress[0]).toMatchObject({ at: 0, phase: "download" });
  });

  it("discards a partial file when a 206 starts at the wrong offset", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    partial(dir, 5);
    let call = 0;
    const fetch = vi.fn(async (_url: string, options: any) => {
      if (++call === 1) {
        expect(options?.headers?.Range).toBe("bytes=5-");
        return streamResponse([bytes.subarray(5)], { status: 206,
          headers: { "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}` } });
      }
      expect(options?.headers?.Range).toBeUndefined();
      return streamResponse([bytes], { status: 200 });
    });
    await store.downloadModel({ dir, model, availableBytes: ampleSpace, fetch, backoffMs: 1 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(readFileSync(store.modelPath(dir, model))).toEqual(bytes);
  });

  it("discards a partial file and restarts after 416 or an oversized part", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    partial(dir, 5);
    let call = 0;
    const fetch416 = vi.fn(async (_url: string, options: any) => {
      if (++call === 1) return streamResponse([], { status: 416 });
      expect(options?.headers?.Range).toBeUndefined();
      return streamResponse([bytes], { status: 200 });
    });
    await store.downloadModel({ dir, model, availableBytes: ampleSpace, fetch: fetch416, backoffMs: 1 });
    expect(readFileSync(store.modelPath(dir, model))).toEqual(bytes);

    const other = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    writeFileSync(partPath(other), Buffer.concat([bytes, bytes]));
    const fetchBig = vi.fn(async (_url: string, options: any) => {
      expect(options?.headers?.Range).toBeUndefined();
      return streamResponse([bytes], { status: 200 });
    });
    await store.downloadModel({ dir: other, model, availableBytes: ampleSpace, fetch: fetchBig, backoffMs: 1 });
    expect(readFileSync(store.modelPath(other, model))).toEqual(bytes);
  });

  it("retries a mid-stream reset and resumes from the bytes already saved", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    const cut = 9;
    const progress: any[] = [];
    let call = 0;
    const fetch = vi.fn(async (_url: string, options: any) => {
      if (++call === 1) {
        return streamResponse([bytes.subarray(0, cut)], { error: Object.assign(new Error("fetch failed"), { code: "ECONNRESET" }) });
      }
      expect(options?.headers?.Range).toBe(`bytes=${cut}-`);
      return streamResponse([bytes.subarray(cut)], { status: 206,
        headers: { "content-range": `bytes ${cut}-${bytes.length - 1}/${bytes.length}` } });
    });
    await store.downloadModel({ dir, model, availableBytes: ampleSpace, fetch, backoffMs: 1, onProgress: (p: any) => progress.push(p) });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(readFileSync(store.modelPath(dir, model))).toEqual(bytes);
    expect(progress.some(p => p.phase === "resume" && p.error)).toBe(true);
  });

  it("retries a stalled download after the per-chunk idle timeout", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    const cut = 9;
    let call = 0;
    const fetch = vi.fn(async (_url: string, options: any) => {
      if (++call === 1) return streamResponse([bytes.subarray(0, cut)], { stall: true });
      expect(options?.headers?.Range).toBe(`bytes=${cut}-`);
      return streamResponse([bytes.subarray(cut)], { status: 206,
        headers: { "content-range": `bytes ${cut}-${bytes.length - 1}/${bytes.length}` } });
    });
    await store.downloadModel({ dir, model, availableBytes: ampleSpace, fetch, backoffMs: 1, idleMs: 20 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(readFileSync(store.modelPath(dir, model))).toEqual(bytes);
  });

  it("cleans the partial file after an HTTP error", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    partial(dir, 5);
    const fetch = vi.fn(async () => streamResponse([], { status: 500 }));
    await expect(store.downloadModel({ dir, model, availableBytes: ampleSpace, fetch, backoffMs: 1 })).rejects.toThrow(/HTTP 500/);
    expect(existsSync(partPath(dir))).toBe(false);
  });

  it("cleans the partial file when the download is cancelled", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "margin-model-"));
    const controller = new AbortController();
    const fetch = vi.fn(async () => streamResponse([bytes.subarray(0, 9)], { stall: true }));
    const pending = store.downloadModel({ dir, model, availableBytes: ampleSpace, fetch, signal: controller.signal, idleMs: 1000, backoffMs: 1 });
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toThrow(/cancel/i);
    expect(existsSync(partPath(dir))).toBe(false);
  });
});