package net.aurboda.ui.screens

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import net.aurboda.PasskeyCreateResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WebNativePasskeyTest {
    private val base = "https://aurboda.example"
    private val options = """{"challenge":"abc","rp":{"id":"aurboda.example","name":"Aurboda"}}"""

    private fun message(id: String, optionsJson: String = options): String =
        JsonObject(mapOf("id" to JsonPrimitive(id), "options_json" to JsonPrimitive(optionsJson))).toString()

    private fun request(data: String?, sourceOrigin: String = base, isMainFrame: Boolean = true): NativePasskeyRequest? =
        nativePasskeyRequest(data, sourceOrigin, isMainFrame, base)

    @Test
    fun `reads a request with the options as the server sent them`() {
        assertEquals(NativePasskeyRequest("r-1_A", options), request(message("r-1_A")))
        val uuid = "3f2b7c1e-8a4d-4e5f-9b6a-0c1d2e3f4a5b"
        assertEquals(NativePasskeyRequest(uuid, options), request(message(uuid)))
    }

    @Test
    fun `refuses a message from a sub-frame or another origin`() {
        assertNull(request(message("r1"), isMainFrame = false))
        assertNull(request(message("r1"), sourceOrigin = "https://evil.example"))
        assertNull(request(message("r1"), sourceOrigin = "http://aurboda.example"))
    }

    @Test
    fun `refuses a bad request id`() {
        for (id in listOf("", "a".repeat(65), "r 1", "r/1", "r.1", "<x>")) {
            assertNull(id, request(message(id)))
        }
        assertNull(request("""{"id":7,"options_json":"{}"}"""))
        assertNull(request("""{"options_json":"{}"}"""))
    }

    @Test
    fun `refuses options that are not a JSON object of a sane length`() {
        assertNull(request(message("r1", "not json")))
        assertNull(request(message("r1", "[1,2]")))
        assertNull(request(message("r1", "\"text\"")))
        assertNull(request("""{"id":"r1","options_json":{"challenge":"abc"}}"""))
        assertNull(request("""{"id":"r1"}"""))
        val padded = """{"challenge":"${"a".repeat(16_384)}"}"""
        assertNull(request(message("r1", padded)))
        val longest = """{"c":"${"a".repeat(16_384 - 8)}"}"""
        assertEquals(16_384, longest.length)
        assertEquals(NativePasskeyRequest("r1", longest), request(message("r1", longest)))
    }

    @Test
    fun `refuses anything that is not such an object`() {
        assertNull(request(null))
        assertNull(request("not json"))
        assertNull(request("""["r1","{}"]"""))
    }

    @Test
    fun `answers a created passkey with its response`() {
        val reply = Json.parseToJsonElement(nativePasskeyReply("r1", PasskeyCreateResult.Created("""{"id":"c"}""")))
        assertEquals(
            JsonObject(mapOf("id" to JsonPrimitive("r1"), "response_json" to JsonPrimitive("""{"id":"c"}"""))),
            reply,
        )
    }

    @Test
    fun `answers a failure with its code, message and help link`() {
        val reply = Json.parseToJsonElement(
            nativePasskeyReply("r1", PasskeyCreateResult.Failed("failed", "No \"luck\"\nhere", "https://x.test/h")),
        ).jsonObject
        assertEquals(JsonPrimitive("r1"), reply["id"])
        assertEquals(
            JsonObject(
                mapOf(
                    "code" to JsonPrimitive("failed"),
                    "message" to JsonPrimitive("No \"luck\"\nhere"),
                    "help_url" to JsonPrimitive("https://x.test/h"),
                ),
            ),
            reply["error"],
        )
    }

    @Test
    fun `a failure without a help link has none`() {
        val reply = Json.parseToJsonElement(
            nativePasskeyReply("r1", PasskeyCreateResult.Failed("busy", PASSKEY_BUSY_MESSAGE)),
        ).jsonObject
        assertEquals(
            JsonObject(mapOf("code" to JsonPrimitive("busy"), "message" to JsonPrimitive(PASSKEY_BUSY_MESSAGE))),
            reply["error"],
        )
    }

    @Test
    fun `the object name matches the one the web app posts to`() {
        assertEquals("AurbodaPasskey", NATIVE_PASSKEY_BRIDGE)
    }
}
