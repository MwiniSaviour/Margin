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

  it("honors the size cap when browsing Hugging Face models", () => {
    const source = pluginSource();
    expect(source.slice(source.indexOf("fun hfSearch("), source.indexOf("fun hfModel("))).toContain("getDouble(\"maxBytes\")");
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
