package app.studyguide.reader.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LlamaParamsTest {
    @get:Rule
    val folder = TemporaryFolder()

    @Test
    fun contextIsBoundedToPhoneContextWindows() {
        assertEquals(512, LlamaParams.context(512))
        assertEquals(2048, LlamaParams.context(2048))
        assertEquals(32768, LlamaParams.context(32768))
        assertThrows(IllegalArgumentException::class.java) { LlamaParams.context(511) }
        assertThrows(IllegalArgumentException::class.java) { LlamaParams.context(32769) }
    }

    @Test
    fun threadsAreBoundedToBigCoreCount() {
        assertEquals(3, LlamaParams.threads(3))
        assertEquals(4, LlamaParams.threads(4))
        assertThrows(IllegalArgumentException::class.java) { LlamaParams.threads(0) }
        assertThrows(IllegalArgumentException::class.java) { LlamaParams.threads(9) }
    }

    @Test
    fun maxTokensNeverExceedsThePhoneBudget() {
        assertEquals(1, LlamaParams.maxTokens(1))
        assertEquals(2048, LlamaParams.maxTokens(2048))
        assertThrows(IllegalArgumentException::class.java) { LlamaParams.maxTokens(0) }
        assertThrows(IllegalArgumentException::class.java) { LlamaParams.maxTokens(2049) }
    }

    @Test
    fun modelPathMustBeAnExistingGgufFile() {
        assertThrows(IllegalArgumentException::class.java) { LlamaParams.modelPath("") }
        assertThrows(IllegalArgumentException::class.java) { LlamaParams.modelPath("model.litertlm") }
        assertThrows(IllegalArgumentException::class.java) { LlamaParams.modelPath("/no/such/model.gguf") }
        val model = folder.newFile("qwen-Q4_K_M.gguf")
        assertEquals(model.absolutePath, LlamaParams.modelPath("  ${model.absolutePath}  "))
    }

    @Test
    fun promptIsTrimmedAndRequired() {
        assertEquals("hello", LlamaParams.prompt("  hello  "))
        assertThrows(IllegalArgumentException::class.java) { LlamaParams.prompt("   ") }
    }
}
