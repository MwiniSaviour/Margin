package app.studyguide.reader.phone

import java.io.File

object LlamaParams {
    const val DEFAULT_CONTEXT = 2048
    const val MIN_CONTEXT = 512
    const val MAX_CONTEXT = 32768
    const val DEFAULT_THREADS = 4
    const val MAX_THREADS = 8
    const val MAX_TOKENS = 2048
    private const val MAX_PROMPT_CHARS = 1_500_000

    fun context(value: Int): Int {
        require(value in MIN_CONTEXT..MAX_CONTEXT) { "Context must be between $MIN_CONTEXT and $MAX_CONTEXT tokens." }
        return value
    }

    fun threads(value: Int): Int {
        require(value in 1..MAX_THREADS) { "Threads must be between 1 and $MAX_THREADS." }
        return value
    }

    fun maxTokens(value: Int): Int {
        require(value in 1..MAX_TOKENS) { "maxTokens must be between 1 and $MAX_TOKENS." }
        return value
    }

    fun modelPath(value: String): String {
        val path = value.trim()
        require(path.isNotEmpty()) { "A GGUF path is required." }
        require(path.endsWith(".gguf", ignoreCase = true)) { "Choose a .gguf model file." }
        require(File(path).isFile) { "The GGUF model could not be found." }
        return path
    }

    fun prompt(value: String): String {
        val text = value.trim()
        require(text.isNotEmpty()) { "A prompt is required." }
        return text.take(MAX_PROMPT_CHARS)
    }
}

class LlamaEngine {
    companion object {
        @Volatile
        var logSink: ((String) -> Unit)? = null

        @JvmStatic
        fun nativeLog(line: String) {
            logSink?.invoke(line)
        }
    }

    interface Callback {
        fun onDelta(text: String)
        fun onDone()
        fun onError(message: String)
    }

    @Volatile
    private var handle: Long = 0L

    @Volatile
    private var modelPath: String = ""

    val isOpen: Boolean
        get() = handle != 0L

    fun isOpenFor(path: String): Boolean = handle != 0L && modelPath == path

    fun open(modelPath: String, nCtx: Int = LlamaParams.DEFAULT_CONTEXT,
             threads: Int = LlamaParams.DEFAULT_THREADS, moeCacheBytes: Long = 0L) {
        close()
        val path = LlamaParams.modelPath(modelPath)
        val context = LlamaParams.context(nCtx)
        val count = LlamaParams.threads(threads)
        require(moeCacheBytes >= 0) { "The expert cache must not be negative." }
        logSink?.invoke("llama open loadLibrary start")
        System.loadLibrary("studyguide_llama_jni")
        logSink?.invoke("llama open nativeOpen start")
        val opened = nativeOpen(path, context, count, moeCacheBytes)
        logSink?.invoke("llama open nativeOpen done handle=$opened")
        check(opened > 0L) { "The GGUF model could not be opened." }
        handle = opened
        this.modelPath = path
    }

    fun formatPrompt(system: String, roles: Array<String>, contents: Array<String>): String? {
        val active = handle
        if (active == 0L) return null
        if (roles.size != contents.size) return null
        return nativeFormatPrompt(active, system, roles, contents)
    }

    fun generate(prompt: String, maxTokens: Int = LlamaParams.MAX_TOKENS, callback: Callback) {
        val active = handle
        check(active != 0L) { "Open a GGUF model first." }
        nativeGenerate(active, LlamaParams.prompt(prompt), LlamaParams.maxTokens(maxTokens), callback)
    }

    fun cancel() {
        val active = handle
        if (active != 0L) nativeCancel(active)
    }

    fun close() {
        val active = handle
        if (active == 0L) return
        handle = 0L
        modelPath = ""
        nativeClose(active)
    }

    private external fun nativeCancel(handle: Long)

    private external fun nativeOpen(modelPath: String, nCtx: Int, threads: Int, moeCacheBytes: Long): Long
    private external fun nativeFormatPrompt(handle: Long, system: String, roles: Array<String>, contents: Array<String>): String?
    private external fun nativeGenerate(handle: Long, prompt: String, maxTokens: Int, callback: Callback)
    private external fun nativeClose(handle: Long)
}
