package app.studyguide.reader.phone

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.ExperimentalApi
import com.google.ai.edge.litertlm.ExperimentalFlags
import com.google.ai.edge.litertlm.LlmCapability
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.ModelInfo
import com.google.ai.edge.litertlm.SpeculativeDecodingConfig
import com.google.ai.edge.litertlm.SpeculativeDecodingMode
import com.google.ai.edge.litertlm.ThinkingConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

data class PhoneModelInfo(
    val path: String,
    val name: String,
    val kind: String,
    val paramsB: Double,
    val quant: String,
    val bytes: Long,
    val sha256: String?,
    val verified: Boolean,
) {
    fun toJson(): JSObject {
        val json = JSObject()
        json.put("path", path)
        json.put("name", name)
        json.put("kind", kind)
        json.put("paramsB", paramsB)
        json.put("quant", quant)
        json.put("bytes", bytes)
        json.put("source", "phone")
        if (sha256 != null) json.put("sha256", sha256)
        json.put("verified", verified)
        return json
    }
}

class ModelStore(private val context: Context) {
    private val directory: File
        get() = File(context.filesDir, "models").apply { mkdirs() }

    private val digestPrefs by lazy {
        context.applicationContext.getSharedPreferences("studyguide-model-digests", Context.MODE_PRIVATE)
    }

    private fun digestKey(file: File) = "digest:${file.name}"

    fun checksumOf(path: String): String = cachedChecksum(File(path))

    private fun cachedChecksum(file: File): String {
        val size = file.length()
        val modified = file.lastModified()
        val cached = digestPrefs.getString(digestKey(file), null)
        if (cached != null) {
            try {
                val json = JSONObject(cached)
                val sha = json.optString("sha256", "")
                if (sha.length == 64 && json.optLong("size", -1) == size && json.optLong("modified", -1) == modified) return sha
            } catch (_: Exception) { }
        }
        val digest = try { checksum(file) } catch (_: Throwable) { return "" }
        digestPrefs.edit().putString(digestKey(file), JSONObject()
            .put("sha256", digest).put("size", size).put("modified", modified).toString()).apply()
        return digest
    }

    fun rememberDigest(path: String, sha256: String) {
        val file = File(path)
        digestPrefs.edit().putString(digestKey(file), JSONObject()
            .put("sha256", sha256).put("size", file.length()).put("modified", file.lastModified()).toString()).apply()
    }

    private fun checksum(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    @Synchronized
    fun list(): List<PhoneModelInfo> {
        val sidecars = HashMap<String, JSONObject>()
        directory.listFiles { file -> file.extension == "json" }?.forEach { file ->
            try {
                val json = JSONObject(file.readText())
                sidecars[file.nameWithoutExtension] = json
            } catch (_: Exception) { }
        }
        return directory.listFiles { file -> file.extension.lowercase().let { it == "gguf" || it == "litertlm" } }
            ?.map { file ->
                val sidecar = sidecars[file.name]
                if (sidecar != null) {
                    val expected = sidecar.optString("sha256", "")
                    val verified = expected.isNotEmpty() && expected == cachedChecksum(file)
                    PhoneModelInfo(file.absolutePath,
                        sidecar.optString("name", file.nameWithoutExtension),
                        sidecar.optString("kind", "chat"),
                        sidecar.optDouble("paramsB", 0.0),
                        sidecar.optString("quant", "unknown"),
                        file.length(),
                        expected.ifEmpty { null },
                        verified)
                } else {
                    val params = Regex("(\\d+(?:\\.\\d+)?)b", RegexOption.IGNORE_CASE).find(file.name)?.groupValues?.get(1)?.toDoubleOrNull() ?: 0.0
                    PhoneModelInfo(file.absolutePath, file.nameWithoutExtension, "chat", params, "unknown", file.length(), null, false)
                }
            }?.map { if (it.paramsB <= 0) it.copy(paramsB = 0.6) else it }
                ?.sortedBy { it.kind } ?: emptyList()
    }

    @Synchronized
    fun remove(path: String): Boolean {
        val model = File(path)
        if (!model.exists() || model.parentFile != directory) return false
        File(directory, model.name + ".json").delete()
        digestPrefs.edit().remove(digestKey(model)).apply()
        return model.delete()
    }

    @Synchronized
    fun download(url: String, name: String, kind: String, paramsB: Double, quant: String, expectedSha256: String, onProgress: (Int) -> Unit): PhoneModelInfo {
        if (!(url.startsWith("https://huggingface.co/") || url.startsWith("https://www.huggingface.co/"))) {
            throw IllegalArgumentException("Only Hugging Face model downloads are allowed.")
        }
        if (!Regex("^[a-f0-9]{64}$").matches(expectedSha256)) throw IllegalArgumentException("Invalid checksum.")
        val file = File(directory, "$name-${expectedSha256.take(12)}.litertlm")
        val temp = File(file.absolutePath + ".part")
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = true
        connection.connectTimeout = 20_000
        connection.readTimeout = 30_000
        val total = connection.contentLength
        val digest = MessageDigest.getInstance("SHA-256")
        var received = 0L
        connection.inputStream.use { input ->
            FileOutputStream(temp).use { output ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    output.write(buffer, 0, count)
                    digest.update(buffer, 0, count)
                    received += count
                    if (total > 0) onProgress(((received * 100) / total).toInt().coerceIn(0, 100))
                }
            }
        }
        val actual = digest.digest().joinToString("") { "%02x".format(it) }
        if (actual != expectedSha256) {
            temp.delete()
            throw IllegalStateException("Download checksum did not match. The file was removed.")
        }
        if (!temp.renameTo(file)) {
            temp.delete()
            throw IllegalStateException("Could not save the model.")
        }
        val sidecar = JSONObject()
            .put("name", name).put("kind", kind).put("paramsB", paramsB)
            .put("quant", quant).put("sha256", expectedSha256)
        File(directory, file.name + ".json").writeText(sidecar.toString())
        rememberDigest(file.absolutePath, expectedSha256)
        return PhoneModelInfo(file.absolutePath, name, kind, paramsB, quant, file.length(), expectedSha256, true)
    }
}

class ModelSessionManager(private val context: Context, private val store: ModelStore) {
    companion object {
        const val MAX_NUM_TOKENS = 2048
        const val MIN_CONTEXT_TOKENS = 512
        const val MAX_CONTEXT_TOKENS = 8192
        const val RUNTIME_VERSION = "0.20.1"
        const val ACCELERATOR_PROBE_TIMEOUT_SECONDS = 12L
        const val CPU_PROBE_TIMEOUT_SECONDS = 25L
        const val MIN_MAX_OUTPUT_TOKENS = 32
        const val MAX_MAX_OUTPUT_TOKENS = 4096
        const val DEFAULT_MAX_OUTPUT_TOKENS = 512
        const val MEMORY_PREFLIGHT_CONTEXT_TOKENS = 2048
        const val MEMORY_PREFLIGHT_THRESHOLD_BYTES = 1_400_000_000L
        const val MEMORY_ERROR = "The phone ran out of memory while loading the model. Close other apps and try again."
        const val MEMORY_PREFLIGHT_ERROR = "Not enough free memory for a larger paper. Close other apps and try again."
    }

    var logger: ((String) -> Unit)? = null

    private fun log(line: String) { logger?.invoke(line) }

    private val engineLock = Any()
    private val prefs = context.getSharedPreferences("studyguide-litert", Context.MODE_PRIVATE)
    private var engine: Engine? = null
    @Volatile private var activePath: String? = null
    private var activeBackend = "cpu"
    private var activeContextTokens = MAX_NUM_TOKENS
    private val turn = AtomicReference<Conversation?>(null)

    @Volatile private var engineInitMillis: Long = 0
    @Volatile private var lastDecodeTps: Double = 0.0
    @Volatile private var lastOutputTokens: Int = 0

    private fun key(path: String) = File(path).nameWithoutExtension.take(40)

    private fun cacheDir(path: String, backend: String): File {
        val dir = File(File(context.cacheDir, "litert"), "${key(path)}-$backend")
        dir.mkdirs()
        return dir
    }

    private val cpuThreads: Int
        get() = Runtime.getRuntime().availableProcessors().coerceIn(2, 6)

    // Accelerators are opt-in: a bad GPU/NPU driver aborts the process inside LiteRT,
    // which no try/catch can recover from, so the default path stays on the CPU.
    private fun acceleratorsAllowed() = prefs.getBoolean("allowAccelerators", false)

    private fun backend(path: String): String =
        if (!acceleratorsAllowed()) "cpu" else prefs.getString("backend:${key(path)}", "cpu") ?: "cpu"

    fun decodeTokensPerSecond(path: String): Double? =
        prefs.getFloat("decodeTps:${key(path)}", 0f).takeIf { it > 0 }?.toDouble()

    fun timeToFirstTokenSeconds(path: String): Double? =
        prefs.getFloat("ttft:${key(path)}", 0f).takeIf { it > 0 }?.toDouble()

    fun engineInitMs(): Long = engineInitMillis

    fun lastDecodeTokensPerSecond(): Double = lastDecodeTps

    fun lastOutputTokenCount(): Int = lastOutputTokens

    private fun backendObject(name: String) = when (name) {
        "gpu" -> Backend.GPU()
        "npu" -> Backend.NPU()
        else -> Backend.CPU(cpuThreads, cpuThreads)
    }

    fun prepared(path: String) = prefs.getBoolean("prepared:${key(path)}", false)

    private fun cacheExists(path: String, backend: String): Boolean =
        File(File(context.cacheDir, "litert"), "${key(path)}-$backend").exists()

    private fun modelSha(path: String): String =
        store.list().firstOrNull { it.path == path }?.sha256?.takeIf { it.isNotEmpty() }
            ?: try { store.checksumOf(path) } catch (_: Exception) { "" }

    fun needsPrepare(path: String): Boolean {
        if (!prepared(path)) return true
        if (prefs.getString("runtimeVersion:${key(path)}", null) != RUNTIME_VERSION) return true
        val installedSha = store.list().firstOrNull { it.path == path }?.sha256
        if (!installedSha.isNullOrEmpty() && prefs.getString("modelSha:${key(path)}", null) != installedSha) return true
        return !cacheExists(path, backend(path))
    }

    fun prepareIfNeeded(path: String): JSObject {
        if (!needsPrepare(path)) return JSObject().put("ok", true).put("prepared", true).put("skipped", true)
        return prepare(path)
    }

    fun backendName(path: String) = backend(path)

    data class ProbeFailure(val backend: String, val error: String?, val timedOut: Boolean)

    fun probeFailures(path: String): List<ProbeFailure> {
        val raw = prefs.getString("probeFailures:${key(path)}", null) ?: return emptyList()
        return try {
            val array = JSONArray(raw)
            (0 until array.length()).map { index ->
                val entry = array.getJSONObject(index)
                ProbeFailure(
                    entry.optString("backend", "cpu"),
                    entry.optString("error", "").takeIf { it.isNotEmpty() },
                    entry.optBoolean("timedOut", false),
                )
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun bundleHasDrafter(path: String): Boolean = try {
        val info = ModelInfo.from(path)
        try { (info as? LlmCapability)?.hasSpeculativeDecodingSupport() == true } finally { info.close() }
    } catch (_: Exception) {
        false
    }

    private fun speculativeMode(path: String, backend: String): SpeculativeDecodingMode {
        if (backend == "cpu") return SpeculativeDecodingMode.OFF
        if (prefs.getString("speculative:${key(path)}", "auto") == "off") return SpeculativeDecodingMode.OFF
        return if (bundleHasDrafter(path)) SpeculativeDecodingMode.ADAPTIVE else SpeculativeDecodingMode.OFF
    }

    @OptIn(ExperimentalApi::class)
    private fun buildEngine(
        path: String,
        backend: String,
        vision: Boolean,
        mode: SpeculativeDecodingMode,
        contextTokens: Int = MAX_NUM_TOKENS,
    ): Engine {
        ExperimentalFlags.enableBenchmark = true
        val config = EngineConfig(
            path,
            backendObject(backend),
            if (vision) backendObject(backend) else null,
            null,
            contextTokens.coerceIn(MIN_CONTEXT_TOKENS, MAX_CONTEXT_TOKENS),
            null,
            cacheDir(path, backend).absolutePath,
            null,
            SpeculativeDecodingConfig(mode),
        )
        log("litert init start backend=$backend vision=$vision mode=$mode ctx=$contextTokens path=$path")
        val started = System.nanoTime()
        val created = Engine(config)
        try {
            created.initialize()
        } catch (error: Throwable) {
            log("litert init failed ${error.message}")
            closeQuietly(created)
            throw error
        }
        engineInitMillis = (System.nanoTime() - started) / 1_000_000
        log("litert init done backend=$backend ms=$engineInitMillis")
        return created
    }

    private data class EngineHandle(val engine: Engine, val mode: SpeculativeDecodingMode)

    private fun buildWithFallback(
        path: String,
        backend: String,
        vision: Boolean,
        mode: SpeculativeDecodingMode,
        contextTokens: Int = MAX_NUM_TOKENS,
    ): EngineHandle {
        if (mode == SpeculativeDecodingMode.ADAPTIVE) {
            try {
                return EngineHandle(buildEngine(path, backend, vision, mode, contextTokens), mode)
            } catch (error: Throwable) {
                if (isMemoryError(error)) throw error
                prefs.edit().putString("speculative:${key(path)}", "off").apply()
            }
        }
        return EngineHandle(buildEngine(path, backend, vision, SpeculativeDecodingMode.OFF, contextTokens), SpeculativeDecodingMode.OFF)
    }

    private data class ProbeResult(
        val answered: Boolean,
        val tokensPerSecond: Double,
        val decodeTokensPerSecond: Double = 0.0,
        val timeToFirstTokenSeconds: Double = 0.0,
        val error: String? = null,
        val timedOut: Boolean = false,
        val backend: String = "cpu",
    )

    @OptIn(ExperimentalApi::class)
    private fun probe(current: Engine, backend: String): ProbeResult = try {
        log("litert probe start backend=$backend")
        val conversation = current.createConversation(ConversationConfig(
            maxOutputToken = 32,
            thinkingConfig = ThinkingConfig(enableThinking = false),
        ))
        val latch = CountDownLatch(1)
        val sawText = AtomicBoolean(false)
        var callbackError: String? = null
        var chunks = 0
        val start = System.nanoTime()
        conversation.sendMessageAsync(Message.Companion.user("Reply with OK."), object : MessageCallback {
            override fun onMessage(message: Message) {
                if (message.toString().isNotBlank()) { sawText.set(true); chunks++ }
            }
            override fun onDone() { latch.countDown() }
            override fun onError(error: Throwable) {
                callbackError = error.message ?: "The probe failed."
                latch.countDown()
            }
        })
        val timeout = if (backend == "cpu") CPU_PROBE_TIMEOUT_SECONDS else ACCELERATOR_PROBE_TIMEOUT_SECONDS
        val done = latch.await(timeout, TimeUnit.SECONDS)
        val seconds = (System.nanoTime() - start) / 1_000_000_000.0
        val rate = if (chunks > 0 && seconds > 0) chunks / seconds else 0.0
        val benchmark = try { conversation.getBenchmarkInfo() } catch (_: Exception) { null }
        val decodeRate = benchmark?.lastDecodeTokensPerSecond?.takeIf { it > 0 && !it.isNaN() && !it.isInfinite() } ?: 0.0
        val firstToken = benchmark?.timeToFirstTokenInSecond?.takeIf { it > 0 && !it.isNaN() && !it.isInfinite() } ?: 0.0
        conversation.close()
        val failure = when {
            !done -> "The probe did not finish in time."
            callbackError != null -> callbackError
            !sawText.get() -> "The probe produced no text."
            else -> null
        }
        ProbeResult(done && sawText.get(), rate, decodeRate, firstToken, failure, !done, backend)
    } catch (error: Throwable) {
        recoverFromMemoryError(error)
        ProbeResult(false, 0.0, error = errorText(error), backend = backend)
    }

    private fun isMemoryError(error: Throwable): Boolean = error is OutOfMemoryError

    private fun errorText(error: Throwable): String =
        if (isMemoryError(error)) MEMORY_ERROR else error.message ?: "Phone inference failed."

    private fun recoverFromMemoryError(error: Throwable) {
        if (!isMemoryError(error)) return
        synchronized(engineLock) {
            try { turn.getAndSet(null)?.close() } catch (_: Throwable) { }
            closeQuietly(engine)
            engine = null
            activePath = null
            activeContextTokens = MAX_NUM_TOKENS
        }
    }

    private fun closeQuietly(engine: Engine?) {
        try { engine?.close() } catch (_: Throwable) { }
    }

    private fun memoryAvailableBytes(): Long {
        val info = ActivityManager.MemoryInfo()
        (context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager)?.getMemoryInfo(info)
        return info.availMem
    }

    private fun checkMemoryForContext(contextTokens: Int) {
        if (contextTokens <= MEMORY_PREFLIGHT_CONTEXT_TOKENS) return
        if (memoryAvailableBytes() < MEMORY_PREFLIGHT_THRESHOLD_BYTES) {
            throw IllegalStateException(MEMORY_PREFLIGHT_ERROR)
        }
    }

    private fun open(path: String, vision: Boolean = false, contextTokens: Int = MAX_NUM_TOKENS): Engine = synchronized(engineLock) {
        val chosen = backend(path)
        val bounded = contextTokens.coerceIn(MIN_CONTEXT_TOKENS, MAX_CONTEXT_TOKENS)
        log("litert open path=$path backend=$chosen vision=$vision ctx=$bounded active=$activePath/$activeBackend")
        checkMemoryForContext(bounded)
        if (activePath != path || activeBackend != chosen || activeContextTokens != bounded || engine == null) {
            try {
                turn.get()?.close()
                turn.set(null)
                closeQuietly(engine)
                engine = null
                val handle = buildWithFallback(path, chosen, vision, speculativeMode(path, chosen), bounded)
                engine = handle.engine
                activePath = path
                activeBackend = chosen
                activeContextTokens = bounded
                log("litert open ready backend=$chosen")
            } catch (error: Throwable) {
                log("litert open failed ${error.message}")
                recoverFromMemoryError(error)
                throw error
            }
        }
        engine!!
    }

    fun prepare(path: String, requested: String = "auto"): JSObject {
        val candidates = when (requested) {
            "gpu" -> if (acceleratorsAllowed()) listOf("gpu", "cpu") else listOf("cpu")
            "npu" -> if (acceleratorsAllowed()) listOf("npu", "cpu") else listOf("cpu")
            "cpu" -> listOf("cpu")
            else -> if (acceleratorsAllowed()) listOf("gpu", "npu", "cpu") else listOf("cpu")
        }
        val failures = JSONArray()
        val sha = modelSha(path)
        var memoryFailure: String? = null
        for (candidate in candidates) {
            val opened = mutableListOf<Engine>()
            var chosenMode = SpeculativeDecodingMode.OFF
            var result = ProbeResult(false, 0.0, backend = candidate)
            try {
                val desired = speculativeMode(path, candidate)
                var handle = buildWithFallback(path, candidate, false, desired).also { opened.add(it.engine) }
                result = probe(handle.engine, candidate)
                if (result.error == MEMORY_ERROR) {
                    memoryFailure = MEMORY_ERROR
                    break
                }
                if (desired == SpeculativeDecodingMode.ADAPTIVE && handle.mode == SpeculativeDecodingMode.ADAPTIVE) {
                    val off = buildWithFallback(path, candidate, false, SpeculativeDecodingMode.OFF).also { opened.add(it.engine) }
                    val offResult = probe(off.engine, candidate)
                    val measuredRegression = if (result.decodeTokensPerSecond > 0 && offResult.decodeTokensPerSecond > 0) {
                        offResult.decodeTokensPerSecond > result.decodeTokensPerSecond
                    } else {
                        offResult.tokensPerSecond > result.tokensPerSecond
                    }
                    if (!result.answered || measuredRegression) {
                        handle = off
                        result = offResult
                    }
                }
                chosenMode = handle.mode
            } catch (error: Throwable) {
                recoverFromMemoryError(error)
                result = ProbeResult(false, 0.0, error = errorText(error), backend = candidate)
                if (isMemoryError(error)) {
                    memoryFailure = MEMORY_ERROR
                    break
                }
            } finally {
                opened.distinct().forEach { closeQuietly(it) }
            }
            if (!result.answered) {
                failures.put(JSONObject().put("backend", result.backend)
                    .put("error", result.error ?: "")
                    .put("timedOut", result.timedOut))
            }
            if (result.answered) {
                synchronized(engineLock) {
                    turn.get()?.close()
                    turn.set(null)
                    closeQuietly(engine)
                    engine = null
                    activePath = null
                    activeContextTokens = MAX_NUM_TOKENS
                }
                prefs.edit()
                    .putString("backend:${key(path)}", candidate)
                    .putString("speculative:${key(path)}", if (chosenMode == SpeculativeDecodingMode.ADAPTIVE) "auto" else "off")
                    .putBoolean("prepared:${key(path)}", true)
                    .putString("runtimeVersion:${key(path)}", RUNTIME_VERSION)
                    .putString("modelSha:${key(path)}", sha)
                    .putFloat("decodeTps:${key(path)}", result.decodeTokensPerSecond.toFloat())
                    .putFloat("ttft:${key(path)}", result.timeToFirstTokenSeconds.toFloat())
                    .putString("probeFailures:${key(path)}", failures.toString())
                    .apply()
                candidates.filter { it != candidate }.forEach { File(File(context.cacheDir, "litert"), "${key(path)}-$it").deleteRecursively() }
                return JSObject().put("ok", true).put("backend", candidate).put("prepared", true)
                    .put("speculative", chosenMode.name.lowercase())
                    .put("maxNumTokens", MAX_NUM_TOKENS)
            }
        }
        prefs.edit().putString("probeFailures:${key(path)}", failures.toString()).apply()
        return JSObject().put("ok", false).put("error", memoryFailure ?: "The model could not be prepared on this phone.")
    }

    @OptIn(ExperimentalApi::class)
    private fun captureBenchmark(conversation: Conversation) {
        try {
            val benchmark = conversation.getBenchmarkInfo()
            val tps = benchmark.lastDecodeTokensPerSecond
            if (tps > 0 && !tps.isNaN() && !tps.isInfinite()) lastDecodeTps = tps
            val tokens = benchmark.lastDecodeTokenCount
            if (tokens > 0) lastOutputTokens = tokens
        } catch (_: Throwable) { }
    }

    @OptIn(ExperimentalApi::class)
    fun ask(
        modelPath: String,
        prompt: String,
        contextTokens: Int = MAX_NUM_TOKENS,
        maxOutputTokens: Int = DEFAULT_MAX_OUTPUT_TOKENS,
        emit: (String, Boolean) -> Unit,
    ) {
        val boundedContext = contextTokens.coerceIn(MIN_CONTEXT_TOKENS, MAX_CONTEXT_TOKENS)
        val boundedOutput = maxOutputTokens
            .coerceIn(MIN_MAX_OUTPUT_TOKENS, MAX_MAX_OUTPUT_TOKENS)
            .coerceAtMost((boundedContext - 256).coerceAtLeast(MIN_MAX_OUTPUT_TOKENS))
        try {
            log("litert ask open")
            val opened = open(modelPath, false, boundedContext)
            log("litert ask engine ready")
            val conversation = opened.createConversation(ConversationConfig(
                maxOutputToken = boundedOutput,
                thinkingConfig = ThinkingConfig(enableThinking = false),
            ))
            log("litert ask conversation ready")
            turn.set(conversation)
            conversation.sendMessageAsync(Message.Companion.user(prompt), object : MessageCallback {
                private var first = true
                override fun onMessage(message: Message) {
                    val text = message.toString()
                    if (first && text.isNotEmpty()) { first = false; log("litert first token ${text.length} chars") }
                    if (text.isNotEmpty()) emit(text, false)
                }
                override fun onDone() {
                    log("litert done")
                    captureBenchmark(conversation)
                    emit("", true)
                    turn.compareAndSet(conversation, null)
                    conversation.close()
                }
                override fun onError(error: Throwable) {
                    log("litert callback error ${error.message}")
                    recoverFromMemoryError(error)
                    emit("error: ${errorText(error)}", true)
                    turn.compareAndSet(conversation, null)
                    conversation.close()
                }
            })
            log("litert send returned")
        } catch (error: Throwable) {
            log("litert ask failed ${error.message}")
            recoverFromMemoryError(error)
            emit("error: ${errorText(error)}", true)
        }
    }

    fun describe(modelPath: String, imagePath: String, prompt: String, emit: (String, Boolean) -> Unit) {
        try {
            val conversation = open(modelPath, true).createConversation(ConversationConfig(
                maxOutputToken = DEFAULT_MAX_OUTPUT_TOKENS,
                thinkingConfig = ThinkingConfig(enableThinking = false),
            ))
            turn.set(conversation)
            val contents = Contents.of(Content.ImageFile(imagePath), Content.Text(prompt))
            conversation.sendMessageAsync(Message.Companion.user(contents), object : MessageCallback {
                override fun onMessage(message: Message) {
                    val text = message.toString()
                    if (text.isNotEmpty()) emit(text, false)
                }
                override fun onDone() { emit("", true); turn.compareAndSet(conversation, null); conversation.close() }
                override fun onError(error: Throwable) {
                    recoverFromMemoryError(error)
                    emit("error: ${errorText(error)}", true)
                    turn.compareAndSet(conversation, null)
                    conversation.close()
                }
            })
        } catch (error: Throwable) {
            recoverFromMemoryError(error)
            emit("error: ${errorText(error)}", true)
        }
    }

    @Synchronized
    fun cancel() {
        turn.get()?.close()
        turn.set(null)
    }

    fun unload() = synchronized(engineLock) {
        turn.get()?.close()
        turn.set(null)
        engine?.close()
        engine = null
        activePath = null
        activeContextTokens = MAX_NUM_TOKENS
    }

    fun models() = store.list()

    fun active(): String = activePath ?: ""
}

private fun quantFromName(name: String): String =
    Regex("-((?:Q[0-9A-Za-z_]+)|(?:int[0-9]+))", RegexOption.IGNORE_CASE)
        .find(name)?.groupValues?.getOrNull(1) ?: "unknown"

private fun systemPrompt(document: JSONObject, modelName: String): String {
    val text = document.optString("text", "")
    val thinking = if (modelName.contains("qwen3", ignoreCase = true)) "\n\n/no_think" else ""
    return "You are the reading assistant in studyGuide. Answer the latest question from the document " +
        "in plain language, using only what the document says. Keep the answer short and clear.\n\n" +
        "[Document ${document.optString("name", "document")}]\n${text.take(1_500_000)}$thinking"
}

private fun chatPrompt(modelName: String, document: JSONObject, messages: JSArray, llama: LlamaEngine): String? {
    val roles = ArrayList<String>()
    val contents = ArrayList<String>()
    for (i in 0 until messages.length()) {
        val message = messages.optJSONObject(i) ?: continue
        val role = message.optString("role", "user")
        if (role != "user" && role != "assistant") continue
        val content = message.optString("content", "")
        if (content.isEmpty()) continue
        roles.add(role)
        contents.add(content)
    }
    if (roles.isEmpty()) return null
    return llama.formatPrompt(systemPrompt(document, modelName), roles.toTypedArray(), contents.toTypedArray())
}

private fun promptFrom(document: JSONObject, messages: JSArray): String {
    val text = document.optString("text", "")
    val history = StringBuilder()
    for (i in 0 until messages.length()) {
        val message = messages.optJSONObject(i) ?: continue
        history.append(message.optString("role", "user")).append(": ").append(message.optString("content", "")).append('\n')
    }
    return "You are the reading assistant in studyGuide. Answer the latest question from the document.\n\n" +
        "[Document ${document.optString("name", "document")}]\n${text.take(1_500_000)}\n\n$history"
}

@CapacitorPlugin(name = "StudyGuideAi", permissions = [
    Permission(alias = "microphone", strings = [Manifest.permission.RECORD_AUDIO]),
])
class StudyGuideAiPlugin : Plugin() {
    companion object {
        private const val MAX_INCOMING_BYTES = 64 * 1024 * 1024

        private data class IncomingFile(val name: String, val mime: String, val data: ByteArray)

        @Volatile
        private var pendingIncoming: IncomingFile? = null

        @JvmStatic
        fun queueIncoming(context: Context, uri: Uri) {
            val pool = Executors.newSingleThreadExecutor()
            pool.execute {
                try {
                    val resolver = context.contentResolver
                    var name = "document"
                    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                        if (cursor.moveToFirst()) {
                            val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            if (index >= 0) name = cursor.getString(index) ?: name
                        }
                    }
                    val mime = resolver.getType(uri) ?: "application/octet-stream"
                    val output = ByteArrayOutputStream()
                    resolver.openInputStream(uri)?.use { input ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            if (output.size() + count > MAX_INCOMING_BYTES) throw IllegalArgumentException("File is too large to open.")
                            output.write(buffer, 0, count)
                        }
                    } ?: throw IllegalArgumentException("The file could not be read.")
                    pendingIncoming = IncomingFile(name, mime, output.toByteArray())
                } catch (_: Exception) {
                }
            }
            pool.shutdown()
        }

        private fun takeIncoming(): JSObject? {
            val incoming = pendingIncoming ?: return null
            pendingIncoming = null
            val json = JSObject()
            json.put("name", incoming.name)
            json.put("mime", incoming.mime)
            json.put("data", android.util.Base64.encodeToString(incoming.data, android.util.Base64.NO_WRAP))
            return json
        }
    }

    private val executor = Executors.newSingleThreadExecutor()
    private val statusExecutor = Executors.newSingleThreadExecutor()
    private val store by lazy { ModelStore(context.applicationContext) }
    private val sessions by lazy {
        ModelSessionManager(context.applicationContext, store).also { manager ->
            manager.logger = { line -> llamaLog(line) }
        }
    }
    private val llama by lazy {
        LlamaEngine.logSink = { line -> llamaLog(line) }
        LlamaEngine()
    }
    private val selectionPrefs by lazy {
        context.getSharedPreferences("studyguide-selected-model", Context.MODE_PRIVATE)
    }

    private fun selectedModelPath(): String = selectionPrefs.getString("path", "") ?: ""
    private var textToSpeech: TextToSpeech? = null
    private var recognizer: SpeechRecognizer? = null
    private val readingReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action != ReadingService.ACTION_PROGRESS) return
            val event = JSObject().put("id", "reading").put("type", "reading")
                .put("index", intent.getIntExtra("index", 0))
                .put("page", intent.getIntExtra("page", 1))
                .put("playing", intent.getBooleanExtra("playing", false))
            val wordStart = intent.getIntExtra("wordStart", -1)
            val wordEnd = intent.getIntExtra("wordEnd", -1)
            if (wordStart >= 0 && wordEnd > wordStart) {
                event.put("wordStart", wordStart).put("wordEnd", wordEnd)
            }
            notifyListeners("aiEvent", event, true)
        }
    }

    override fun load() {
        super.load()
        val filter = IntentFilter(ReadingService.ACTION_PROGRESS)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.registerReceiver(readingReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            context.registerReceiver(readingReceiver, filter)
        }
    }

    override fun handleOnDestroy() {
        try { context.unregisterReceiver(readingReceiver) } catch (_: Exception) { }
        executor.execute { synchronized(llama) { llama.close() } }
        recognizer?.destroy()
        recognizer = null
        textToSpeech?.shutdown()
        textToSpeech = null
        super.handleOnDestroy()
    }

    private fun post(call: PluginCall, block: () -> JSObject) = postOn(executor, call, block)

    private fun postStatus(call: PluginCall, block: () -> JSObject) = postOn(statusExecutor, call, block)

    private fun postOn(target: java.util.concurrent.ExecutorService, call: PluginCall, block: () -> JSObject) {
        target.execute {
            try {
                val result = block()
                activity?.runOnUiThread { call.resolve(result) }
            } catch (error: Throwable) {
                val outOfMemory = error is OutOfMemoryError
                if (outOfMemory) {
                    try { sessions.unload() } catch (_: Throwable) { }
                }
                val message = if (outOfMemory) ModelSessionManager.MEMORY_ERROR else error.message ?: "Phone inference failed."
                activity?.runOnUiThread { call.reject(message) }
            }
        }
    }

    private fun emit(id: String, type: String, text: String = "", message: String = "") {
        val event = JSObject().put("id", id).put("type", type)
        if (text.isNotEmpty()) event.put("text", text)
        if (message.isNotEmpty()) event.put("message", message)
        activity?.runOnUiThread { notifyListeners("aiEvent", event, true) }
    }

    private val debugLogLock = Any()
    private var debugLogUri: Uri? = null

    private fun llamaLog(line: String) {
        if (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE == 0) return
        synchronized(debugLogLock) {
            try {
                val resolver = context.contentResolver
                var target = debugLogUri
                    ?: context.getSharedPreferences("studyguide-llama-debug", Context.MODE_PRIVATE)
                        .getString("uri", null)?.let(Uri::parse)
                if (target == null) {
                    val values = ContentValues().apply {
                        put(MediaStore.MediaColumns.DISPLAY_NAME, "studyGuide-llama.log")
                        put(MediaStore.MediaColumns.MIME_TYPE, "text/plain")
                        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    }
                    target = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    if (target != null) {
                        debugLogUri = target
                        context.getSharedPreferences("studyguide-llama-debug", Context.MODE_PRIVATE)
                            .edit().putString("uri", target.toString()).apply()
                    }
                }
                val uri = target ?: return
                resolver.openOutputStream(uri, "wa")?.use { output ->
                    val stamp = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", java.util.Locale.US)
                        .format(java.util.Date())
                    output.write("$stamp $line\n".toByteArray(Charsets.UTF_8))
                }
            } catch (_: Throwable) { }
        }
    }

    private fun statusObject(): JSObject {
        val models = JSArray()
        val installed = sessions.models()
        installed.forEach { models.put(it.toJson()) }
        val info = ActivityManager.MemoryInfo()
        (context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager)?.getMemoryInfo(info)
        val available = info.availMem
        val selected = selectedModelPath()
        val chosen = installed.firstOrNull { it.path == selected }
            ?: installed.firstOrNull { it.path.endsWith(".gguf", ignoreCase = true) }
            ?: installed.firstOrNull { it.path == sessions.active() }
            ?: installed.firstOrNull()
        val isGguf = chosen?.path?.endsWith(".gguf", ignoreCase = true) == true
        val fits = chosen == null || chosen.bytes + 400L * 1024 * 1024 <= available
        val needsPrepare = chosen != null && !isGguf && sessions.needsPrepare(chosen.path)
        val status = JSObject()
            .put("models", models)
            .put("active", chosen?.path ?: "")
            .put("prepared", chosen != null && (isGguf || !needsPrepare))
            .put("needsPrepare", needsPrepare)
            .put("backend", if (isGguf) "llama.cpp" else chosen?.let { sessions.backendName(it.path) } ?: "cpu")
            .put("maxNumTokens", ModelSessionManager.MAX_NUM_TOKENS)
            .put("budget", JSObject().put("ok", fits).put("availableBytes", available))
        sessions.engineInitMs().takeIf { it > 0 }?.let { status.put("engineInitMs", it) }
        sessions.lastDecodeTokensPerSecond().takeIf { it > 0 && !it.isNaN() && !it.isInfinite() }?.let { status.put("lastDecodeTps", it) }
        sessions.lastOutputTokenCount().takeIf { it > 0 }?.let { status.put("lastOutputTokens", it) }
        if (chosen != null) {
            sessions.decodeTokensPerSecond(chosen.path)?.let { status.put("decodeTokensPerSecond", it) }
            sessions.timeToFirstTokenSeconds(chosen.path)?.let { status.put("timeToFirstTokenSeconds", it) }
            val failures = sessions.probeFailures(chosen.path)
            val probe = JSArray()
            failures.forEach { failure ->
                probe.put(JSObject().put("backend", failure.backend)
                    .put("error", failure.error ?: "")
                    .put("timedOut", failure.timedOut))
            }
            status.put("probeFailures", probe)
            failures.lastOrNull()?.let { failure ->
                status.put("probeBackend", failure.backend)
                    .put("probeError", failure.error ?: "")
                    .put("probeTimedOut", failure.timedOut)
            }
        }
        return status
    }

    private val remoteConnection = AtomicReference<HttpURLConnection?>(null)

    private fun loopbackBaseUrl(value: String?): String? {
        val url = value ?: return null
        if (url == "phone") return url
        return try {
            val uri = URI(url)
            val host = uri.host
            if (uri.scheme != "http" || (host != "127.0.0.1" && host != "localhost")) return null
            val path = uri.path ?: ""
            if (!(path.isEmpty() || path == "/") || !uri.query.isNullOrEmpty()
                || !uri.fragment.isNullOrEmpty() || !uri.userInfo.isNullOrEmpty()) return null
            val port = if (uri.port > 0) uri.port else 80
            "http://$host:$port"
        } catch (_: Exception) {
            null
        }
    }

    private fun probeRemote(endpoints: JSArray?): JSArray {
        val result = JSArray()
        if (endpoints == null) return result
        for (i in 0 until endpoints.length()) {
            val entry = endpoints.optJSONObject(i) ?: continue
            val baseUrl = loopbackBaseUrl(entry.optString("baseUrl")) ?: continue
            if (baseUrl == "phone") continue
            val status = JSObject().put("kind", "ollama").put("baseUrl", baseUrl)
            try {
                val connection = URL("$baseUrl/api/tags").openConnection() as HttpURLConnection
                connection.connectTimeout = 1500
                connection.readTimeout = 1500
                if (connection.responseCode != 200) {
                    status.put("ok", false).put("models", JSArray())
                        .put("error", "Local runtime returned HTTP ${connection.responseCode}.")
                    result.put(status)
                    continue
                }
                val names = JSArray()
                connection.inputStream.use { stream ->
                    val tags = JSONObject(stream.bufferedReader().use { it.readText() }).optJSONArray("models") ?: JSONArray()
                    for (j in 0 until tags.length()) {
                        val name = tags.optJSONObject(j)?.optString("name") ?: continue
                        if (name.isNotEmpty()) names.put(JSObject().put("id", name).put("name", name)
                            .put("bytes", 0).put("source", "ollama"))
                    }
                }
                status.put("ok", true).put("models", names)
            } catch (error: Exception) {
                status.put("ok", false).put("models", JSArray())
                    .put("error", error.message ?: "Local runtime is not reachable.")
            }
            result.put(status)
        }
        return result
    }

    private fun askRemote(id: String, baseUrl: String, model: String, prompt: String) {
        val body = JSONObject()
            .put("model", model)
            .put("stream", true)
            .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", prompt)))
        val connection = URL("$baseUrl/api/chat").openConnection() as HttpURLConnection
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.connectTimeout = 5000
        connection.readTimeout = 60_000
        connection.setRequestProperty("Content-Type", "application/json")
        remoteConnection.set(connection)
        try {
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            BufferedReader(InputStreamReader(connection.inputStream, Charsets.UTF_8)).use { reader ->
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isBlank()) continue
                    val chunk = JSONObject(line)
                    val text = chunk.optJSONObject("message")?.optString("content") ?: ""
                    if (text.isNotEmpty()) emit(id, "delta", text)
                    if (chunk.optBoolean("done")) {
                        emit(id, "done")
                        return
                    }
                }
            }
            emit(id, "done")
        } finally {
            remoteConnection.compareAndSet(connection, null)
            try { connection.disconnect() } catch (_: Exception) { }
        }
    }

    @PluginMethod
    fun status(call: PluginCall) = postStatus(call) { statusObject() }

    @PluginMethod
    fun takeIncomingFile(call: PluginCall) {
        call.resolve(takeIncoming() ?: JSObject())
    }

    @PluginMethod
    fun localStatus(call: PluginCall) = postStatus(call) { statusObject().put("remote", probeRemote(call.getArray("endpoints"))) }

    @PluginMethod
    fun models(call: PluginCall) = postStatus(call) { statusObject() }

    private fun hfGet(path: String): String {
        val connection = URL("https://huggingface.co$path").openConnection() as HttpURLConnection
        connection.connectTimeout = 10_000
        connection.readTimeout = 15_000
        val code = connection.responseCode
        if (code != 200) throw IllegalStateException("Hugging Face returned HTTP $code.")
        return connection.inputStream.use { it.bufferedReader().use { reader -> reader.readText() } }
    }

    @PluginMethod
    fun hfSearch(call: PluginCall) = post(call) {
        val query = call.getString("query")?.trim()?.take(100)
            ?: throw IllegalArgumentException("A search term is required.")
        val maxBytes = call.getDouble("maxBytes")?.toLong() ?: Long.MAX_VALUE
        val encoded = URLEncoder.encode(query, "UTF-8")
        val results = JSONArray(hfGet("/api/models?search=$encoded&filter=litertlm&limit=12&sort=downloads"))
        val models = JSArray()
        val idPattern = Regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
        val shaPattern = Regex("^[a-f0-9]{64}$")
        var lookups = 0
        var failedLookups = 0
        for (i in 0 until results.length()) {
            if (lookups >= 8) break
            val item = results.optJSONObject(i) ?: continue
            val id = item.optString("id", "")
            if (id.isBlank() || !idPattern.matches(id)) continue
            lookups++
            val detail = try {
                JSONObject(hfGet("/api/models/$id?blobs=true"))
            } catch (error: Exception) {
                failedLookups++
                continue
            }
            val siblings = detail.optJSONArray("siblings") ?: continue
            var size = 0L
            for (j in 0 until siblings.length()) {
                val file = siblings.optJSONObject(j) ?: continue
                val name = file.optString("rfilename", "")
                if (!(name.endsWith(".litertlm") || name.endsWith(".gguf"))) continue
                val lfs = file.optJSONObject("lfs") ?: continue
                if (!shaPattern.matches(lfs.optString("sha256", ""))) continue
                val candidate = lfs.optLong("size", 0)
                if (candidate in 1..maxBytes) {
                    size = candidate
                    break
                }
            }
            if (size == 0L) continue
            models.put(JSObject().put("id", id).put("downloads", item.optInt("downloads", 0))
                .put("size", size).put("ollamaCompatible", false))
        }
        JSObject().put("ok", true).put("models", models).put("failedLookups", failedLookups)
    }

    @PluginMethod
    fun hfModel(call: PluginCall) = post(call) {
        val id = call.getString("id")?.trim()
            ?: throw IllegalArgumentException("A model id is required.")
        if (!Regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$").matches(id)) {
            throw IllegalArgumentException("Invalid model id.")
        }
        val siblings = JSONObject(hfGet("/api/models/$id?blobs=true")).optJSONArray("siblings") ?: JSONArray()
        var file: JSONObject? = null
        var fileName = ""
        for (i in 0 until siblings.length()) {
            val entry = siblings.optJSONObject(i) ?: continue
            val name = entry.optString("rfilename", "")
            if (!(name.endsWith(".litertlm") || name.endsWith(".gguf"))) continue
            val sha = entry.optJSONObject("lfs")?.optString("sha256", "") ?: ""
            if (!Regex("^[a-f0-9]{64}$").matches(sha)) continue
            file = entry
            fileName = name
            break
        }
        if (file == null) throw IllegalStateException("No LiteRT model file was found in this repository.")
        val lfs = file.getJSONObject("lfs")
        val params = Regex("(\\d+(?:\\.\\d+)?)b", RegexOption.IGNORE_CASE)
            .find(fileName)?.groupValues?.get(1)?.toDoubleOrNull() ?: 0.6
        val quant = quantFromName(fileName)
        JSObject().put("ok", true).put("url", "https://huggingface.co/$id/resolve/main/$fileName")
            .put("sha256", lfs.getString("sha256")).put("bytes", lfs.optLong("size", 0))
            .put("paramsB", params).put("quant", quant).put("name", fileName.substringBeforeLast('.'))
    }

    @PluginMethod
    fun download(call: PluginCall) = post(call) {
        val info = store.download(
            call.getString("url") ?: throw IllegalArgumentException("A model URL is required."),
            call.getString("name") ?: throw IllegalArgumentException("A model name is required."),
            call.getString("kind") ?: "chat",
            (call.getDouble("paramsB")
                ?: Regex("(\\d+(?:\\.\\d+)?)b", RegexOption.IGNORE_CASE)
                    .find(call.getString("name") ?: "")?.groupValues?.get(1)?.toDoubleOrNull()
                ?: throw IllegalArgumentException("A model size is required.")),
            call.getString("quant") ?: "unknown",
            call.getString("sha256") ?: throw IllegalArgumentException("A checksum is required."),
        ) { percent -> activity?.runOnUiThread { notifyListeners("downloadProgress", JSObject().put("percent", percent), true) } }
        val prepared = if (info.path.endsWith(".gguf", ignoreCase = true)) true
            else sessions.prepare(info.path).optBoolean("ok", false)
        statusObject().put("downloaded", info.toJson()).put("prepared", prepared)
    }

    @PluginMethod
    fun prepare(call: PluginCall) = post(call) {
        val path = call.getString("path") ?: throw IllegalArgumentException("A model path is required.")
        if (path.endsWith(".gguf", ignoreCase = true)) {
            JSObject().put("ok", true).put("prepared", true).put("backend", "llama.cpp")
        } else {
            sessions.prepare(path, call.getString("backend") ?: "auto")
        }
    }

    @PluginMethod
    fun selectModel(call: PluginCall) = postStatus(call) {
        val path = call.getString("path") ?: throw IllegalArgumentException("A model path is required.")
        llamaLog("select requested path=$path models=${sessions.models().map { it.path }}")
        val found = sessions.models().firstOrNull { it.path == path }
            ?: throw IllegalArgumentException("That model is not on this device.")
        selectionPrefs.edit().putString("path", found.path).apply()
        llamaLog("select wrote=${selectedModelPath()}")
        statusObject()
    }

    @PluginMethod
    fun offlineEnsure(call: PluginCall) = post(call) {
        val path = call.getString("path")?.takeIf { it.isNotEmpty() }
            ?: selectedModelPath().takeIf { it.isNotEmpty() }
            ?: sessions.models().firstOrNull { it.path.endsWith(".gguf", ignoreCase = true) }?.path
            ?: sessions.models().firstOrNull()?.path
            ?: throw IllegalArgumentException("Download a model in Models to use Ask AI offline.")
        llamaLog("ensure path=$path selected=${selectedModelPath()} models=${sessions.models().map { it.path }}")
        if (sessions.models().none { it.path == path }) {
            throw IllegalArgumentException("That model is not on this device.")
        }
        if (path.endsWith(".gguf", ignoreCase = true)) {
            synchronized(llama) {
                if (!llama.isOpenFor(path)) {
                    llamaLog("ensure gguf open start $path")
                    llama.open(path, ModelSessionManager.MAX_NUM_TOKENS,
                        Runtime.getRuntime().availableProcessors().coerceIn(1, 4), 0L)
                    llamaLog("ensure gguf open done")
                }
            }
            statusObject()
        } else {
            val prepared = sessions.prepareIfNeeded(path)
            if (prepared.optBoolean("ok") == false) {
                throw IllegalStateException(prepared.optString("error", "The model could not be prepared on this phone."))
            }
            statusObject()
        }
    }

    @PluginMethod
    fun pickModel(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }
        startActivityForResult(call, intent, "onPickModelResult")
    }

    @ActivityCallback
    fun onPickModelResult(call: PluginCall, result: androidx.activity.result.ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK) {
            activity?.runOnUiThread { call.reject("No model was selected.") }
            return
        }
        val data = result.data
        val uris = ArrayList<Uri>()
        data?.clipData?.let { clip ->
            for (index in 0 until clip.itemCount) uris.add(clip.getItemAt(index).uri)
        }
        val single = data?.data
        if (single != null && uris.none { it == single }) uris.add(single)
        if (uris.isEmpty()) {
            activity?.runOnUiThread { call.reject("No model was selected.") }
            return
        }
        executor.execute {
            llamaLog("import start count=${uris.size}")
            val imported = JSArray()
            val errors = ArrayList<String>()
            var prepared = false
            for (uri in uris) {
                try {
                    try { context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
                    catch (_: SecurityException) { }
                    var display = "model.gguf"
                    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                        if (cursor.moveToFirst()) {
                            val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            if (index >= 0) display = cursor.getString(index) ?: display
                        }
                    }
                    val name = display.substringAfterLast('/').replace(Regex("[^A-Za-z0-9._-]"), "_").take(120)
                    if (!(name.endsWith(".gguf", true) || name.endsWith(".litertlm", true))) {
                        throw IllegalArgumentException("Choose a .gguf or .litertlm model file.")
                    }
                    llamaLog("import copy start $name")
                    val folder = File(context.filesDir, "models").apply { mkdirs() }
                    val target = File(folder, name)
                    val temp = File(target.absolutePath + ".part")
                    val input = context.contentResolver.openInputStream(uri)
                        ?: throw IllegalStateException("The selected file could not be opened.")
                    val digest = MessageDigest.getInstance("SHA-256")
                    input.use { source -> FileOutputStream(temp).use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val count = source.read(buffer)
                            if (count < 0) break
                            output.write(buffer, 0, count)
                            digest.update(buffer, 0, count)
                        }
                    } }
                    val sha = digest.digest().joinToString("") { "%02x".format(it) }
                    llamaLog("import copy done $name bytes=${temp.length()}")
                    if (!temp.renameTo(target)) { temp.delete(); throw IllegalStateException("Could not save the model.") }
                    val paramsB = Regex("(\\d+(?:\\.\\d+)?)b", RegexOption.IGNORE_CASE)
                        .find(name)?.groupValues?.get(1)?.toDoubleOrNull() ?: 0.6
                    val sidecar = JSONObject().put("name", name.substringBeforeLast('.')).put("kind", "chat")
                        .put("paramsB", paramsB).put("quant", quantFromName(name)).put("sha256", sha)
                    File(target.absolutePath + ".json").writeText(sidecar.toString())
                    store.rememberDigest(target.absolutePath, sha)
                    // Loading is deferred until the model is selected: a LiteRT prepare here
                    // can abort the process before the import finishes.
                    llamaLog("import model ready $name")
                    sessions.models().firstOrNull { it.path == target.absolutePath }?.let { imported.put(it.toJson()) }
                } catch (error: Throwable) {
                    llamaLog("import failed ${error.message}")
                    errors.add("${uri.lastPathSegment ?: "model"}: ${error.message ?: "could not import"}")
                }
            }
            llamaLog("import done models=${imported.length()} errors=${errors.size}")
            if (imported.length() == 0) {
                activity?.runOnUiThread { call.reject(errors.firstOrNull() ?: "The model could not be imported.") }
            } else {
                activity?.runOnUiThread {
                    llamaLog("import resolve")
                    call.resolve(statusObject().put("imported", imported).put("prepared", prepared)
                        .put("errors", errors.joinToString("; ")))
                }
            }
        }
    }

    @PluginMethod
    fun remove(call: PluginCall) = post(call) {
        val path = call.getString("path") ?: throw IllegalArgumentException("A model path is required.")
        JSObject().put("ok", store.remove(path))
    }

    @PluginMethod
    fun ask(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("An id is required."); return }
        val model = call.getString("model") ?: run { call.reject("Choose a model first."); return }
        val remote = loopbackBaseUrl(call.getString("baseUrl"))
        llamaLog("ask model=$model remote=${remote ?: "phone"}")
        if (remote != null && remote != "phone") {
            val document = call.getObject("document") ?: JSObject()
            val messages = call.getArray("messages") ?: JSArray()
            val prompt = promptFrom(document, messages)
            call.resolve(JSObject().put("ok", true))
            executor.execute {
                try { askRemote(id, remote, model, prompt) }
                catch (error: Exception) { emit(id, "error", message = error.message ?: "Local runtime failed.") }
            }
            return
        }
        val found = sessions.models().find { it.path == model || it.name == model }
            ?: run { call.reject("That model is not on this device."); return }
        val contextTokens = call.getInt("contextTokens") ?: ModelSessionManager.MAX_NUM_TOKENS
        if (contextTokens !in ModelSessionManager.MIN_CONTEXT_TOKENS..ModelSessionManager.MAX_CONTEXT_TOKENS) {
            call.reject("Context must be between ${ModelSessionManager.MIN_CONTEXT_TOKENS} and ${ModelSessionManager.MAX_CONTEXT_TOKENS} tokens.")
            return
        }
        val maxOutputTokens = (call.getInt("maxOutputTokens") ?: ModelSessionManager.DEFAULT_MAX_OUTPUT_TOKENS)
            .coerceIn(ModelSessionManager.MIN_MAX_OUTPUT_TOKENS, ModelSessionManager.MAX_MAX_OUTPUT_TOKENS)
        val document = call.getObject("document") ?: JSObject()
        val messages = call.getArray("messages") ?: JSArray()
        val isQwen3 = found.name.contains("qwen3", true) || found.path.contains("qwen3", true)
        val prompt = promptFrom(document, messages) + if (isQwen3) "\n\n/no_think" else ""
        executor.execute {
            try {
                llamaLog("litert start path=${found.path} ctx=$contextTokens max=$maxOutputTokens")
                call.resolve(JSObject().put("ok", true))
                sessions.ask(found.path, prompt, contextTokens, maxOutputTokens) { text, done ->
                    when {
                        !done -> emit(id, "delta", text)
                        text.startsWith("error: ") -> emit(id, "error", message = text.removePrefix("error: "))
                        else -> emit(id, "done")
                    }
                }
            } catch (error: Throwable) {
                val message = if (error is OutOfMemoryError) ModelSessionManager.MEMORY_ERROR else error.message ?: "Inference failed."
                emit(id, "error", message = message)
            }
        }
    }

    @PluginMethod
    fun llamaAsk(call: PluginCall) {
        val id = call.getString("id") ?: run { call.reject("An id is required."); return }
        val ggufPath = call.getString("ggufPath")
            ?: run { call.reject("A GGUF model path is required."); return }
        val installed = sessions.models().find { it.path == ggufPath }
        if (installed == null || !ggufPath.endsWith(".gguf", true)) {
            call.reject("Choose an imported GGUF model first."); return
        }
        val quant = installed.quant.trimStart('-')
        if (quant != "unknown" && !quant.equals("Q4_K_M", true)) {
            call.reject("The llama.cpp engine expects a Q4_K_M GGUF model."); return
        }
        val document = call.getObject("document") ?: JSObject()
        val messages = call.getArray("messages") ?: JSArray()
        val nCtx = (call.getInt("nCtx") ?: 2048).coerceAtMost(ModelSessionManager.MAX_NUM_TOKENS)
        val threads = call.getInt("threads") ?: Runtime.getRuntime().availableProcessors().coerceIn(1, 4)
        val maxTokens = (call.getInt("maxTokens") ?: LlamaParams.MAX_TOKENS)
            .coerceIn(1, LlamaParams.MAX_TOKENS)
        val moeCacheBytes = call.getLong("moeCacheBytes") ?: 0L
        llamaLog("llamaAsk path=$ggufPath name=${installed.name} quant=$quant ctx=$nCtx threads=$threads max=$maxTokens")
        executor.execute {
            var resolved = false
            try {
                synchronized(llama) {
                    if (!llama.isOpenFor(ggufPath)) {
                        llamaLog("open start")
                        llama.open(ggufPath, nCtx, threads, moeCacheBytes)
                        llamaLog("open done")
                    }
                    val templated = try { chatPrompt(installed.name, document, messages, llama) }
                    catch (error: Throwable) { llamaLog("template failed ${error.message}"); null }
                    val prompt = templated ?: promptFrom(document, messages)
                    llamaLog("prompt chars=${prompt.length} templated=${templated != null}")
                    call.resolve(JSObject().put("ok", true).put("engine", "llama.cpp"))
                    resolved = true
                    llama.generate(prompt, maxTokens, object : LlamaEngine.Callback {
                        private var first = true
                        override fun onDelta(text: String) {
                            if (first) { first = false; llamaLog("first delta ${text.length} chars") }
                            emit(id, "delta", text)
                        }
                        override fun onDone() { llamaLog("done"); emit(id, "done") }
                        override fun onError(message: String) { llamaLog("native error $message"); emit(id, "error", message = message) }
                    })
                    llamaLog("generate returned")
                }
            } catch (error: Throwable) {
                val message = if (error is OutOfMemoryError) ModelSessionManager.MEMORY_ERROR
                    else error.message ?: "llama.cpp inference failed."
                llamaLog("error $message")
                if (!resolved) activity?.runOnUiThread { call.reject(message) }
                emit(id, "error", message = message)
            }
        }
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        try { remoteConnection.getAndSet(null)?.disconnect() } catch (_: Exception) { }
        if (llama.isOpen) llama.cancel()
        post(call) { sessions.cancel(); JSObject().put("ok", true) }
    }

    @PluginMethod
    fun unload(call: PluginCall) = post(call) {
        synchronized(llama) { llama.close() }
        sessions.unload()
        JSObject().put("ok", true)
    }

    @PluginMethod
    fun visionDescribe(call: PluginCall) {
        val model = call.getString("model") ?: run { call.reject("Choose a vision model first."); return }
        val image = call.getString("image") ?: run { call.reject("A page image is required."); return }
        val found = sessions.models().find { it.path == model || it.name == model }
            ?: run { call.reject("That model is not on this device."); return }
        val bytes = try {
            android.util.Base64.decode(image.substringAfter("base64,"), android.util.Base64.DEFAULT)
        } catch (error: Exception) {
            call.reject("Could not read the page image."); return
        }
        val temp = File(context.cacheDir, "vision-${System.currentTimeMillis()}.jpg")
        executor.execute {
            try {
                temp.writeBytes(bytes)
                val text = StringBuilder()
                sessions.describe(found.path, temp.absolutePath, "Describe this page's charts, figures and tables in at most 200 characters.") { chunk, done ->
                    if (chunk.startsWith("error:")) text.append(chunk) else text.append(chunk)
                    if (done) {
                        val answer = text.toString().trim().removePrefix("error:").take(200)
                        activity?.runOnUiThread {
                            if (text.startsWith("error:")) call.reject(answer)
                            else call.resolve(JSObject().put("ok", true).put("text", answer))
                        }
                    }
                }
            } catch (error: Throwable) {
                if (error is OutOfMemoryError) {
                    try { sessions.unload() } catch (_: Throwable) { }
                    activity?.runOnUiThread { call.reject(ModelSessionManager.MEMORY_ERROR) }
                } else {
                    activity?.runOnUiThread { call.reject(error.message ?: "Vision failed.") }
                }
            } finally {
                temp.delete()
            }
        }
    }

    @PluginMethod
    fun startReading(call: PluginCall) {
        val array = call.getArray("chunks") ?: run { call.reject("Reading text is required."); return }
        val chunks = ArrayList<String>()
        val pages = ArrayList<Int>()
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            val text = item.optString("text", "").trim()
            if (text.isEmpty()) continue
            chunks.add(text)
            pages.add(item.optInt("page", 1).coerceAtLeast(1))
        }
        if (chunks.isEmpty()) { call.reject("This document has no readable text."); return }
        val payload = JSONArray()
        for (i in chunks.indices) payload.put(JSONObject().put("text", chunks[i]).put("page", pages[i]))
        val file = File(context.cacheDir, "reading-${System.nanoTime()}.json")
        try {
            file.writeText(payload.toString())
        } catch (error: Exception) {
            call.reject("Could not prepare the reading text."); return
        }
        val intent = Intent(context, ReadingService::class.java).setAction(ReadingService.ACTION_START)
            .putExtra(ReadingService.EXTRA_FILE, file.absolutePath)
            .putExtra(ReadingService.EXTRA_START, call.getInt("start", 0) ?: 0)
            .putExtra(ReadingService.EXTRA_RATE, (call.getDouble("rate") ?: 1.0).toFloat())
            .putExtra(ReadingService.EXTRA_TITLE, call.getString("title") ?: "studyGuide")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            activity?.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 41)
        }
        try {
            context.startForegroundService(intent)
            call.resolve(JSObject().put("ok", true))
        } catch (error: Exception) {
            call.reject(error.message ?: "Could not start reading.")
        }
    }

    private fun readingAction(call: PluginCall, action: String) {
        try {
            context.startService(Intent(context, ReadingService::class.java).setAction(action))
            call.resolve(JSObject().put("ok", true))
        } catch (error: Exception) {
            call.reject(error.message ?: "Could not control reading.")
        }
    }

    @PluginMethod
    fun pauseReading(call: PluginCall) {
        if (!ReadingService.running) {
            call.resolve(JSObject().put("ok", false))
            return
        }
        readingAction(call, ReadingService.ACTION_PAUSE)
    }

    @PluginMethod
    fun resumeReading(call: PluginCall) {
        if (!ReadingService.running) {
            call.resolve(JSObject().put("ok", false))
            return
        }
        readingAction(call, ReadingService.ACTION_RESUME)
    }

    @PluginMethod
    fun stopReading(call: PluginCall) {
        if (!ReadingService.running) {
            call.resolve(JSObject().put("ok", false))
            return
        }
        readingAction(call, ReadingService.ACTION_STOP)
    }

    @PluginMethod
    fun setReadingRate(call: PluginCall) {
        if (!ReadingService.running) {
            call.resolve(JSObject().put("ok", false))
            return
        }
        val rate = (call.getDouble("rate") ?: 1.0).toFloat()
        try {
            context.startService(Intent(context, ReadingService::class.java)
                .setAction(ReadingService.ACTION_RATE)
                .putExtra(ReadingService.EXTRA_RATE, rate.coerceIn(0.5f, 3f)))
            call.resolve(JSObject().put("ok", true))
        } catch (error: Exception) {
            call.reject(error.message ?: "Could not change the reading speed.")
        }
    }

    @PluginMethod
    fun speak(call: PluginCall) = speech(call)

    @PluginMethod
    fun stopSpeech(call: PluginCall) {
        textToSpeech?.stop()
        if (ReadingService.running) {
            context.startService(Intent(context, ReadingService::class.java).setAction(ReadingService.ACTION_STOP))
        }
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun speech(call: PluginCall) {
        val text = call.getString("text") ?: run { call.reject("Text to speak is required."); return }
        val speak = textToSpeech ?: TextToSpeech(context.applicationContext) { status ->
            if (status != TextToSpeech.SUCCESS) activity?.runOnUiThread { call.reject("Speech is unavailable.") }
        }.also { textToSpeech = it }
        speak.language = Locale.getDefault()
        speak.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), "studyguide-read")
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun listen(call: PluginCall) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermission")
            return
        }
        startListening(call)
    }

    @PermissionCallback
    fun microphonePermission(call: PluginCall) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            startListening(call)
        } else {
            call.reject("Microphone permission is needed for voice input.")
        }
    }

    private fun startListening(call: PluginCall) {
        activity?.runOnUiThread {
            if (!SpeechRecognizer.isRecognitionAvailable(context)) {
                call.reject("Speech recognition isn't available on this device.")
                return@runOnUiThread
            }
            recognizer?.destroy()
            recognizer = null
            val helper = SpeechRecognizer.createSpeechRecognizer(context.applicationContext)
            recognizer = helper
            helper.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onError(error: Int) {
                    if (recognizer === helper) recognizer = null
                    call.reject("Speech recognition failed ($error).")
                    helper.destroy()
                }
                override fun onResults(results: Bundle?) {
                    val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                    if (recognizer === helper) recognizer = null
                    call.resolve(JSObject().put("ok", true).put("text", text))
                    helper.destroy()
                }
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            helper.startListening(intent)
        }
    }
}
