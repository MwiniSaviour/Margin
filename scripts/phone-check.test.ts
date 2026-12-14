import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pluginSource = () => readFileSync(new URL(
  "../android/app/src/main/java/app/studyguide/reader/phone/StudyGuideAiPlugin.kt", import.meta.url), "utf8");

describe("native phone runtime guards", () => {
  it("disconnects a remote answer synchronously on cancel", () => {
    const source = pluginSource();
    const block = source.slice(source.indexOf("fun cancel(call: PluginCall)"));
    expect(block.slice(0, block.indexOf("post(call)"))).toContain("getAndSet(null)?.disconnect()");
  });

  it("streams imported model checksums without loading the file into a byte array", () => {
    expect(pluginSource()).not.toContain("temp.readBytes()");
  });

  it("does not report a model prepared when the CPU probe produced no text", () => {
    const source = pluginSource();
    const prepare = source.slice(source.indexOf("fun prepare("), source.indexOf("private fun askRemote("));
    expect(prepare).not.toContain("candidate == \"cpu\"");
    expect(prepare).toContain("return JSObject().put(\"ok\", false)");
  });

  it("keeps an imported model's display name instead of renaming it", () => {
    const source = pluginSource();
    const block = source.slice(source.indexOf("fun onPickModelResult("), source.indexOf("@PluginMethod\n    fun remove"));
    expect(block).toContain("OpenableColumns.DISPLAY_NAME");
    expect(block).not.toContain("imported-${System.currentTimeMillis()}");
  });

  it("matches model extensions case-insensitively", () => {
    const source = pluginSource();
    const block = source.slice(source.indexOf("fun list()"), source.indexOf("fun remove("));
    expect(block).toContain("lowercase()");
  });

  it("honors the size cap when browsing Hugging Face models", () => {
    const source = pluginSource();
    expect(source.slice(source.indexOf("fun hfSearch("), source.indexOf("fun hfModel("))).toContain("getDouble(\"maxBytes\")");
  });

  it("sizes HF search results from per-model blob lookups, not search siblings", () => {
    const source = pluginSource();
    const block = source.slice(source.indexOf("fun hfSearch("), source.indexOf("fun hfModel("));
    expect(block).toContain("/api/models/$id?blobs=true");
    expect(block).not.toContain("item.optJSONArray(\"siblings\")");
  });

  it("counts failed per-model HF lookups instead of hiding them", () => {
    const source = pluginSource();
    const block = source.slice(source.indexOf("fun hfSearch("), source.indexOf("fun hfModel("));
    expect(block).toContain("failedLookups++");
    expect(block).toContain(".put(\"failedLookups\", failedLookups)");
  });

  it("probes GPU then NPU then CPU with bound threads and gates speculative decoding", () => {
    const source = pluginSource();
    const prepare = source.slice(source.indexOf("fun prepare("), source.indexOf("private fun askRemote("));
    expect(prepare).toContain("listOf(\"gpu\", \"npu\", \"cpu\")");
    expect(prepare).toContain("SpeculativeDecodingMode.ADAPTIVE");
    expect(source).toContain("Backend.CPU(cpuThreads, cpuThreads)");
    expect(source).not.toContain("Backend.CPU()");
    expect(source).toContain("hasSpeculativeDecodingSupport()");
    const mode = source.slice(source.indexOf("private fun speculativeMode("), source.indexOf("private fun buildEngine("));
    expect(mode).toContain("backend == \"cpu\"");
    expect(mode).toContain("SpeculativeDecodingMode.OFF");
    expect(mode).toContain("SpeculativeDecodingMode.ADAPTIVE");
    expect(source).toContain("putString(\"speculative:${key(path)}\", \"off\")");
  });
});

describe("models panel", () => {
  const panelSource = () => readFileSync(new URL("../src/AiPanel.tsx", import.meta.url), "utf8");

  it("offers Local and Cloud tabs and keeps provider keys in the panel", () => {
    const source = panelSource();
    expect(source).toContain(">Local</button>");
    expect(source).toContain(">Cloud</button>");
    expect(source).toContain("aria-label=\"API key\"");
    expect(source).toContain("aria-label=\"Endpoint address\"");
  });

  it("has no phone import or local settings buttons left in the setup card", () => {
    const source = panelSource();
    expect(source).not.toContain("Add a model from this phone");
    expect(source).not.toContain("Add from phone");
    expect(source).not.toContain(">Local settings</button>");
    expect(source).toContain(">Change</button>");
  });
});

describe("phone verification command", () => {
  it("runs the phone AI suite and the Kotlin compiler", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const command = pkg.scripts["phone:check"] as string | undefined;
    expect(command).toBeDefined();
    expect(command).toContain("vitest run src/mobileAi.test.ts");
    expect(command).toContain("compileDebugKotlin");
  });
});
