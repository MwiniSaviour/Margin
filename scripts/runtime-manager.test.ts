import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const runtime = require("../electron/runtime-manager.cjs");
const speech = require("../electron/speech.cjs");
const downloader = require("../electron/runtime-download.cjs");

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exitCode = null;
  killed = false;
  kill() { this.killed = true; this.exitCode = 0; this.emit("exit", 0, null); }
}

describe("bundled llama-server runtime", () => {
  it("builds a loopback-only server command with a session token", () => {
    const args = runtime.buildArgs({
      modelPath: "C:/models/model.gguf", port: 43123, token: "secret", contextTokens: 4096,
    });
    expect(args).toEqual(expect.arrayContaining([
      "--host", "127.0.0.1", "--port", "43123", "--model", "C:/models/model.gguf",
      "--ctx-size", "4096", "--api-key", "secret",
    ]));
  });

  it("resolves the packaged binary per platform", () => {
    expect(runtime.binaryPath({ resourcesPath: "C:/app/resources", platform: "win32", arch: "x64" }))
      .toMatch(/llama-server[\\/]win32-x64[\\/]margin-runtime\.exe$/);
    expect(runtime.binaryPath({ resourcesPath: "/app/resources", platform: "darwin", arch: "arm64" }))
      .toMatch(/llama-server[\\/]darwin-arm64[\\/]llama-server$/);
  });

  it("starts a healthy server and stops it cleanly", async () => {
    const child = new FakeChild();
    const spawn = vi.fn(() => child);
    const manager = runtime.createRuntimeManager({
      binaryPath: runtime.binaryPath({ resourcesPath: "/app/resources", platform: "linux", arch: "x64" }),
      modelPath: "/models/model.gguf",
      exists: () => true,
      spawn,
      findPort: async () => 43123,
      token: "token-1",
      fetch: async url => url.endsWith("/health") ? new Response("ok", { status: 200 }) : new Response("{}", { status: 200 }),
      pollMs: 1,
      timeoutMs: 100,
      retryDelayMs: 1,
    });
    await manager.ensureStarted();
    expect(manager.status()).toMatchObject({ state: "ready", baseUrl: "http://127.0.0.1:43123", token: "token-1", contextTokens: 4096 });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][1]).toEqual(expect.arrayContaining(["--port", "43123", "--api-key", "token-1"]));
    await manager.stop();
    expect(child.killed).toBe(true);
    expect(manager.status().state).toBe("stopped");
  });

  it("maps a late spawn ENOENT to a precise error instead of leaking it", async () => {
    const child = new FakeChild();
    const manager = runtime.createRuntimeManager({
      binaryPath: "C:/missing/margin-runtime.exe", modelPath: "/models/model.gguf",
      exists: () => true,
      spawn: () => {
        setTimeout(() => child.emit("error", Object.assign(new Error("spawn margin-runtime.exe ENOENT"), { code: "ENOENT" })), 1);
        return child;
      },
      findPort: async () => 43123, token: "token-1",
      fetch: async () => new Response("no", { status: 500 }),
      pollMs: 1, timeoutMs: 30, retryDelayMs: 1, attempts: 1,
    });
    await expect(manager.ensureStarted()).rejects.toThrow(downloader.MISSING_RUNTIME_ERROR);
    expect(manager.status().error).toBe(downloader.MISSING_RUNTIME_ERROR);
  });

  it("refuses to spawn when the resolved binary is missing", async () => {
    const spawn = vi.fn();
    const manager = runtime.createRuntimeManager({
      binaryPath: "C:/missing/margin-runtime.exe", modelPath: "/models/model.gguf",
      exists: () => false, spawn,
      findPort: async () => 43123, token: "token-1",
      fetch: async () => new Response("no", { status: 500 }),
      pollMs: 1, timeoutMs: 30, retryDelayMs: 1, attempts: 3,
    });
    await expect(manager.ensureStarted()).rejects.toThrow(downloader.MISSING_RUNTIME_ERROR);
    expect(spawn).not.toHaveBeenCalled();
    expect(manager.status().error).toBe(downloader.MISSING_RUNTIME_ERROR);
  });
  it("surfaces the runtime stderr when startup fails", async () => {
    const child = new FakeChild();
    const manager = runtime.createRuntimeManager({
      binaryPath: "/app/llama-server", modelPath: "/models/model.gguf",
      exists: () => true,
      spawn: () => {
        setTimeout(() => { child.stderr.emit("data", "model failed to load"); child.exitCode = 1; child.emit("exit", 1, null); }, 2);
        return child;
      },
      findPort: async () => 43123,
      token: "token-1",
      fetch: async () => new Response("server error", { status: 500 }),
      pollMs: 1, timeoutMs: 30, retryDelayMs: 1, attempts: 1,
    });
    await expect(manager.ensureStarted()).rejects.toThrow(/model failed to load/);
    expect(manager.status().state).toBe("failed");
  });

  it("kills the whole process tree on Windows", () => {
    const spawnSync = vi.fn(() => ({ status: 0 }));
    const child = new FakeChild();
    (child as any).pid = 4321;
    expect(runtime.killProcessTree(child, "win32", spawnSync)).toBe(true);
    expect(spawnSync).toHaveBeenCalledWith("taskkill", ["/PID", "4321", "/T", "/F"], expect.objectContaining({ windowsHide: true }));
    expect(child.killed).toBe(true);
  });

  it("uses a plain signal when the platform is not Windows", () => {
    const spawnSync = vi.fn();
    const child = new FakeChild();
    expect(runtime.killProcessTree(child, "linux", spawnSync)).toBe(false);
    expect(spawnSync).not.toHaveBeenCalled();
    expect(child.killed).toBe(true);
  });

  it("keeps the renamed server binary on Windows but not the other voice binaries", () => {
    expect(speech.binaryName("llama-server", "win32")).toBe("margin-runtime.exe");
    expect(speech.binaryName("llama-mtmd-cli", "win32")).toBe("llama-mtmd-cli.exe");
    expect(speech.binaryName("llama-server", "darwin")).toBe("llama-server");
    expect(speech.binaryPath("C:/app/resources", "llama-server", "win32", "x64"))
      .toMatch(/llama-server[\\/]win32-x64[\\/]margin-runtime\.exe$/);
  });
});

describe("runtime binary recovery", () => {
  const platform = "win32";
  const arch = "x64";

  it("resolves the packaged binary first and then the userData copy", () => {
    const resourcesPath = mkdtempSync(path.join(tmpdir(), "sg-packaged-"));
    const userData = mkdtempSync(path.join(tmpdir(), "sg-userdata-"));
    const packaged = runtime.binaryPath({ resourcesPath, platform, arch });
    mkdirSync(path.dirname(packaged), { recursive: true });
    writeFileSync(packaged, "binary");
    expect(downloader.resolveRuntime({ resourcesPath, userData, platform, arch }))
      .toEqual({ path: packaged, source: "packaged" });

    rmSync(packaged);
    const userBinary = downloader.userDataRuntimePath({ userData, platform, arch });
    mkdirSync(path.dirname(userBinary), { recursive: true });
    writeFileSync(userBinary, "binary");
    expect(downloader.resolveRuntime({ resourcesPath, userData, platform, arch }))
      .toEqual({ path: userBinary, source: "userData" });

    rmSync(userBinary);
    expect(downloader.resolveRuntime({ resourcesPath, userData, platform, arch })).toBeNull();
  });

  it("maps a spawn ENOENT to the precise missing-runtime message", () => {
    const error = downloader.friendlySpawnError(
      Object.assign(new Error("spawn C:/app/margin-runtime.exe ENOENT"), { code: "ENOENT" }));
    expect(error.message).toBe(downloader.MISSING_RUNTIME_ERROR);
    expect(error.message).not.toMatch(/ENOENT|margin-runtime\.exe/);
  });

  it("installs the pinned runtime into userData when neither copy exists", async () => {
    const userData = mkdtempSync(path.join(tmpdir(), "sg-userdata-"));
    const target = downloader.userDataRuntimePath({ userData, platform, arch });
    const download = vi.fn(async () => 3);
    const extract = vi.fn(async ({ target: directory }: { target: string }) => {
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, "margin-runtime.exe"), "binary");
    });
    expect(await downloader.ensureUserDataRuntime({ userData, platform, arch, download, extract }))
      .toEqual({ path: target, source: "downloaded" });
    expect(download).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it("throws the precise error when the userData download cannot be installed", async () => {
    const userData = mkdtempSync(path.join(tmpdir(), "sg-userdata-"));
    const download = vi.fn(async () => { throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }); });
    await expect(downloader.ensureUserDataRuntime({ userData, platform, arch, download }))
      .rejects.toThrow(downloader.MISSING_RUNTIME_ERROR);
  });

  it("fails the build check when the renamed binary is missing unless explicitly skipped", () => {
    const resourcesPath = mkdtempSync(path.join(tmpdir(), "sg-build-"));
    expect(() => downloader.assertBundledRuntime({ resourcesPath, platform, arch }))
      .toThrow(/missing/i);
    expect(() => downloader.assertBundledRuntime({ resourcesPath, platform, arch, skip: true }))
      .not.toThrow();
  });
});

describe("runtime archive fetch", () => {
  it("retries a failed download and rejects a truncated archive", async () => {
    const script = await import("../scripts/fetch-llama-runtime.mjs");
    const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); controller.close(); } });
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("bad", { status: 502 }))
      .mockResolvedValueOnce(new Response(body, { status: 200, headers: { "content-length": "3" } }));
    const save = vi.fn(async () => 3);
    expect(await script.downloadArchive("https://example.invalid/runtime", "C:/tmp/runtime", { fetch, save, backoffMs: 1 })).toBe(3);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(script.archiveSizeError(2, 3)).toMatchObject({ message: expect.stringMatching(/incomplete/i) });
    expect(script.archiveSizeError(3, 3)).toBeNull();
  });
});