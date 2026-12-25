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

describe("llama.cpp JNI build", () => {
  const script = () => readFileSync(new URL("../scripts/build-llama-android.sh", import.meta.url), "utf8");
  const cmake = () => readFileSync(new URL("../android/app/src/main/cpp/CMakeLists.txt", import.meta.url), "utf8");
  const toolchain = () => readFileSync(new URL("../scripts/llama-android-toolchain.cmake", import.meta.url), "utf8");
  const jni = () => readFileSync(new URL("../android/app/src/main/cpp/llama_jni.cpp", import.meta.url), "utf8");

  it("pins an exact upstream commit and pulls no third-party AAR", () => {
    const source = script();
    expect(source).toContain("1579b02545274244eb159d204218d8dfab37baf0");
    expect(source).toContain("https://github.com/ggml-org/llama.cpp.git");
    expect(source).toContain("fetch --depth 1 origin \"$PINNED_COMMIT\"");
    expect(source).not.toContain(".aar");
    expect(source).not.toContain("implementation ");
  });

  it("configures every required CMake flag in both the script and the CMake project", () => {
    const flags = ["BUILD_SHARED_LIBS=ON", "GGML_NATIVE=OFF", "GGML_BACKEND_DL=OFF",
      "GGML_CPU_ALL_VARIANTS=OFF", "GGML_OPENMP=OFF", "LLAMA_BUILD_COMMON=OFF",
      "GGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16"];
    for (const flag of flags) {
      expect(script()).toContain(`-D${flag}`);
      const setting = `GGML_CPU_ARM_ARCH "armv8.2-a+dotprod+fp16"`;
      expect(cmake()).toContain(flag.startsWith("GGML_CPU_ARM_ARCH=") ? setting : flag.replace("=", " "));
    }
    expect(script()).toContain("-DANDROID_ABI=arm64-v8a");
    expect(script()).toContain("-DANDROID_STL=c++_shared");
    expect(script()).toContain("-DCMAKE_TOOLCHAIN_FILE=\"$ROOT/scripts/llama-android-toolchain.cmake\"");
    expect(toolchain()).toContain("include(\"${ANDROID_NDK}/build/cmake/android.toolchain.cmake\")");
    expect(script()).toContain("jniLibs/arm64-v8a");
  });

  it("loads GGUF with mmap, q8_0 KV, flash attention and no weight byte array", () => {
    const source = jni();
    expect(source).toContain("llama_model_load_from_file(");
    expect(source).toContain("LLAMA_LOAD_MODE_MMAP");
    expect(source).toContain("GGML_TYPE_Q8_0");
    expect(source).toContain("LLAMA_FLASH_ATTN_TYPE_ENABLED");
    expect(source).toContain("n_threads = threads");
    expect(source).not.toContain("NewByteArray(");
    expect(source).not.toContain("ReadFile");
  });

  it("routes llamaAsk only when a GGUF path is supplied and keeps ask() unchanged", () => {
    const source = pluginSource();
    const block = source.slice(source.indexOf("fun llamaAsk("), source.indexOf("fun cancel(call: PluginCall)"));
    expect(block).toContain("A GGUF model path is required.");
    expect(block).toContain(".endsWith(\".gguf\", true)");
    expect(block).toContain("LlamaEngine.Callback");
    expect(block).toContain("Q4_K_M");
    expect(block).toContain("Runtime.getRuntime().availableProcessors().coerceIn(1, 4)");
    expect(source.slice(source.indexOf("fun ask(call: PluginCall)"), source.indexOf("fun llamaAsk(")))
      .toContain("sessions.ask(found.path");
  });

  it("uses document context and measured decode rate for GGUF/MTP decisions", () => {
    const source = pluginSource();
    const llama = source.slice(source.indexOf("fun llamaAsk("), source.indexOf("fun cancel(call: PluginCall)"));
    expect(llama).toContain("val prompt = templated ?: promptFrom(document, messages)");
    expect(llama).not.toContain("getString(\"question\")");
    const prepare = source.slice(source.indexOf("fun prepare("), source.indexOf("fun ask(modelPath"));
    expect(prepare).toContain("offResult.decodeTokensPerSecond > result.decodeTokensPerSecond");
  });

  it("stages unversioned sonames so release APKs can load the engine", () => {
    const source = script();
    expect(source).toContain("/libllama.so");
    expect(source).toContain("/libggml.so");
    expect(source).toContain("/libggml-base.so");
    expect(source).toContain("data.replace");
    const jni = readFileSync(new URL("../android/app/src/main/jniLibs/arm64-v8a/libstudyguide_llama_jni.so", import.meta.url));
    expect(jni.includes(Buffer.from("libllama.so.\0"))).toBe(false);
    expect(jni.includes(Buffer.from("libllama.so\0"))).toBe(true);
  });

  it("supports cancellation and UTF-8-safe detokenization", () => {
    const source = jni();
    expect(source).toContain("nativeCancel");
    expect(source).toContain("complete_utf8");
    expect(source).toContain("cancel_flag->load()");
    const engine = readFileSync(new URL(
      "../android/app/src/main/java/app/studyguide/reader/phone/LlamaEngine.kt", import.meta.url), "utf8");
    expect(engine).toContain("fun cancel()");
    expect(engine).toContain("nativeCancel(active)");
  });

  it("enables lazy PLE placement and a sized expert cache in JNI", () => {
    const source = jni();
    expect(source).toContain("LLAMA_LAZY_MODE_ON");
    expect(source).toContain("per_layer_token_embd");
    expect(source).toContain("ggml_backend_cpu_buffer_type()");
    expect(source).toContain("moe_cache_size");
    expect(cmake()).toContain("target_link_libraries(studyguide_llama_jni PRIVATE llama ggml)");
  });

  it("keeps the Kotlin parameter validator testable without the native library", () => {
    const engine = readFileSync(new URL(
      "../android/app/src/main/java/app/studyguide/reader/phone/LlamaEngine.kt", import.meta.url), "utf8");
    const test = readFileSync(new URL(
      "../android/app/src/test/java/app/studyguide/reader/phone/LlamaParamsTest.kt", import.meta.url), "utf8");
    expect(engine).toContain("object LlamaParams");
    expect(engine).toContain("System.loadLibrary(\"studyguide_llama_jni\")");
    for (const name of ["context(", "threads(", "maxTokens(", "modelPath(", "prompt("]) {
      expect(engine).toContain(`fun ${name}`);
      expect(test).toContain(`LlamaParams.${name}`);
    }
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

  it("fits the offline exam output budget inside the 4096 token window", () => {
    const source = panelSource();
    expect(source).toContain("export const OFFLINE_EXAM_OUTPUT_TOKENS = 2048");
    expect(source).toContain("export const MIN_EXAM_CONTEXT_TOKENS = 4096");
    expect(source).toContain("Math.max(MIN_EXAM_CONTEXT_TOKENS, reported)");
  });
});

describe("LiteRT prepare freshness and probe diagnostics", () => {
  const manager = () => {
    const source = pluginSource();
    return source.slice(source.indexOf("class ModelSessionManager"), source.indexOf("private fun promptFrom("));
  };
  const status = () => {
    const source = pluginSource();
    return source.slice(source.indexOf("private fun statusObject()"), source.indexOf("private val remoteConnection"));
  };

  it("persists the exact LiteRT dependency version and model SHA on prepare", () => {
    const gradle = readFileSync(new URL("../android/app/build.gradle", import.meta.url), "utf8");
    const version = gradle.match(/litertlm-android:([0-9][0-9.]*)/)?.[1];
    expect(version).toBe("0.20.1");
    const block = manager();
    expect(block).toContain(`RUNTIME_VERSION = "${version}"`);
    expect(block).toContain("putString(\"runtimeVersion:${key(path)}\", RUNTIME_VERSION)");
    expect(block).toContain("putString(\"modelSha:${key(path)}\", sha)");
  });

  it("re-prepares when version, SHA or cache is missing or changed", () => {
    const block = manager();
    expect(block).toContain("fun needsPrepare(");
    expect(block).toContain("getString(\"runtimeVersion:${key(path)}\", null) != RUNTIME_VERSION");
    expect(block).toContain("fun cacheExists(");
    expect(block).toContain("fun prepareIfNeeded(");
    expect(block).toContain("if (!needsPrepare(path))");
    expect(block).toContain("return prepare(path");
  });

  it("reports prepare freshness in status so offlineEnsure can show a busy state", () => {
    const block = status();
    expect(block).toContain("sessions.needsPrepare(chosen.path)");
    expect(block).toContain(".put(\"needsPrepare\", needsPrepare)");
    expect(block).toContain(".put(\"prepared\", chosen != null && (isGguf || !needsPrepare))");
  });

  it("exposes a native offlineEnsure that prepares through the single-thread executor", () => {
    const source = pluginSource();
    const block = source.slice(source.indexOf("fun offlineEnsure(call: PluginCall)"), source.indexOf("fun pickModel(call: PluginCall)"));
    expect(block).toContain("post(call)");
    expect(block).toContain("sessions.prepareIfNeeded(path)");
    expect(block).toContain("statusObject()");
  });

  it("records the probe exception, timeout and backend and reports them in status", () => {
    const block = manager();
    expect(block).toContain("data class ProbeFailure");
    expect(block).toContain("error.message");
    expect(block).toContain("timedOut");
    expect(block).toContain("ProbeResult(false, 0.0, error = errorText(error), backend = candidate)");
    expect(block).toContain("putString(\"probeFailures:${key(path)}\"");
    const report = status();
    for (const field of ["probeFailures", "probeError", "probeTimedOut", "probeBackend"]) {
      expect(report).toContain(`"${field}"`);
    }
  });

  it("bounds LiteRT CPU threads to the measured 2..6 fastest range", () => {
    const block = manager();
    expect(block).toContain("availableProcessors().coerceIn(2, 6)");
    expect(block).not.toContain("coerceIn(3, 4)");
  });

  it("sizes the native engine from each request and reopens when the context changes", () => {
    const block = manager();
    expect(block).toContain("MIN_CONTEXT_TOKENS = 512");
    expect(block).toContain("MAX_CONTEXT_TOKENS = 8192");
    expect(block).toContain("contextTokens: Int = MAX_NUM_TOKENS");
    expect(block).toContain("contextTokens.coerceIn(MIN_CONTEXT_TOKENS, MAX_CONTEXT_TOKENS)");
    expect(block).toContain("activeContextTokens != bounded");
    expect(block).toContain("activeContextTokens = bounded");
    expect(block).toContain(".put(\"maxNumTokens\", MAX_NUM_TOKENS)");
    const prep = status();
    expect(prep).toContain("ModelSessionManager.MAX_NUM_TOKENS");
  });

  it("validates the plugin's optional ask context before handing it to the session", () => {
    const source = pluginSource();
    const block = source.slice(source.indexOf("fun ask(call: PluginCall)"), source.indexOf("fun llamaAsk("));
    expect(block).toContain("call.getInt(\"contextTokens\") ?: ModelSessionManager.MAX_NUM_TOKENS");
    expect(block).toContain("ModelSessionManager.MIN_CONTEXT_TOKENS..ModelSessionManager.MAX_CONTEXT_TOKENS");
    expect(block).toContain("sessions.ask(found.path, prompt, contextTokens, maxOutputTokens)");
  });
});

describe("LiteRT thinking, output budget and crash safety", () => {
  const source = () => pluginSource();
  const between = (start: string, end: string) => {
    const text = source();
    const from = text.indexOf(start);
    expect(from).toBeGreaterThanOrEqual(0);
    const to = text.indexOf(end, from);
    expect(to).toBeGreaterThan(from);
    return text.slice(from, to);
  };

  it("disables thinking in probe, ask and describe so the answer is not hidden behind a plan", () => {
    expect(source()).toContain("import com.google.ai.edge.litertlm.ThinkingConfig");
    const noThink = 'thinkingConfig = ThinkingConfig(enableThinking = false),';
    const probe = between("private fun probe(", "private fun isMemoryError(");
    expect(probe).toContain("ConversationConfig(");
    expect(probe).toContain("maxOutputToken = 32");
    expect(probe).toContain(noThink);
    const ask = between("fun ask(\n", "fun describe(");
    expect(ask).toContain(noThink);
    expect(ask).not.toContain("ConversationConfig()");
    const describe = between("fun describe(", "@Synchronized");
    expect(describe).toContain(noThink);
    expect(describe).not.toContain("ConversationConfig()");
    expect(source()).not.toContain("thinkingTokenBudget");
    expect(source()).not.toContain("extraContext");
  });

  it("reuses a persisted checksum for an unchanged model instead of rehashing it on every status poll", () => {
    const text = source();
    const store = text.slice(text.indexOf("class ModelStore("), text.indexOf("class ModelSessionManager("));
    expect(store).toContain("cachedChecksum(file)");
    expect(store).toContain("file.length()");
    expect(store).toContain("file.lastModified()");
    expect(store).toContain("studyguide-model-digests");
    expect(store).not.toContain("expected.isNotEmpty() && expected == checksum(file)");
  });

  it("serves status and local runtime probes without queueing behind inference or prepare", () => {
    const text = source();
    expect(text).toContain("private val statusExecutor = Executors.newSingleThreadExecutor()");
    expect(text).toContain("fun status(call: PluginCall) = postStatus(call)");
    expect(text).toContain('fun localStatus(call: PluginCall) = postStatus(call)');
    expect(text).toContain("fun models(call: PluginCall) = postStatus(call)");
    expect(text).toContain("fun active(): String = activePath ?: \"\"");
  });

  it("fails accelerator probes quickly instead of stalling startup for 90 seconds", () => {
    expect(source()).toContain("ACCELERATOR_PROBE_TIMEOUT_SECONDS = 12L");
    expect(source()).toContain("CPU_PROBE_TIMEOUT_SECONDS = 25L");
    expect(source()).not.toContain("PROBE_TIMEOUT_SECONDS = 30L");
    const probe = between("private fun probe(", "private fun isMemoryError(");
    expect(probe).toContain('val timeout = if (backend == "cpu") CPU_PROBE_TIMEOUT_SECONDS else ACCELERATOR_PROBE_TIMEOUT_SECONDS');
  });

  it("plumbs a bounded maxOutputTokens from the plugin into the session", () => {
    const plugin = between("fun ask(call: PluginCall)", "fun llamaAsk(");
    expect(plugin).toContain('call.getInt("maxOutputTokens") ?: ModelSessionManager.DEFAULT_MAX_OUTPUT_TOKENS');
    expect(plugin).toContain("coerceIn(ModelSessionManager.MIN_MAX_OUTPUT_TOKENS, ModelSessionManager.MAX_MAX_OUTPUT_TOKENS)");
    expect(plugin).toContain("sessions.ask(found.path, prompt, contextTokens, maxOutputTokens)");
    const manager = between("fun ask(\n", "fun describe(");
    expect(manager).toContain("maxOutputTokens: Int = DEFAULT_MAX_OUTPUT_TOKENS");
    expect(source()).toContain("MIN_MAX_OUTPUT_TOKENS = 32");
    expect(source()).toContain("MAX_MAX_OUTPUT_TOKENS = 4096");
    expect(source()).toContain("DEFAULT_MAX_OUTPUT_TOKENS = 512");
    expect(manager).toContain("(boundedContext - 256).coerceAtLeast(MIN_MAX_OUTPUT_TOKENS)");
    expect(manager).toContain("coerceAtMost");
  });

  it("catches Throwable and recovers the engine on out-of-memory instead of crashing", () => {
    const text = source();
    expect((text.match(/catch \(error: Throwable\)/g) ?? []).length).toBeGreaterThanOrEqual(6);
    expect(text).toContain("error is OutOfMemoryError");
    expect(text).toContain("try { sessions.unload() } catch (_: Throwable) { }");
    const recover = between("private fun recoverFromMemoryError(", "private fun closeQuietly(");
    expect(recover).toContain("if (!isMemoryError(error)) return");
    expect(recover).toContain("engine = null");
    expect(recover).toContain("activePath = null");
    expect(recover).toContain("activeContextTokens = MAX_NUM_TOKENS");
    expect(text).toContain("MEMORY_ERROR");
  });

  it("refuses a large context below the free-memory floor before touching the engine", () => {
    const preflight = between("private fun memoryAvailableBytes(", "private fun open(");
    expect(preflight).toContain("ActivityManager.MemoryInfo()");
    expect(preflight).toContain("info.availMem");
    expect(preflight).toContain("MEMORY_PREFLIGHT_CONTEXT_TOKENS");
    expect(preflight).toContain("if (contextTokens <= MEMORY_PREFLIGHT_CONTEXT_TOKENS) return");
    expect(preflight).toContain("MEMORY_PREFLIGHT_THRESHOLD_BYTES");
    expect(preflight).toContain("throw IllegalStateException(MEMORY_PREFLIGHT_ERROR)");
    const open = between("private fun open(", "fun prepare(");
    expect(open).toContain("checkMemoryForContext(bounded)");
  });

  it("reports measured engine init, decode rate and output tokens in status", () => {
    const status = between("private fun statusObject()", "private val remoteConnection");
    for (const field of ["engineInitMs", "lastDecodeTps", "lastOutputTokens"]) {
      expect(status).toContain(`"${field}"`);
    }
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
