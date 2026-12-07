package net.aurboda.ui.screens

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class NativeAuthJsonTest {

    @Test
    fun `carries the user and token, and is_admin when known`() {
        val json = JSONObject(nativeAuthJson("alice", "fake-token", isAdmin = true))
        assertEquals("alice", json.getString("user"))
        assertEquals("fake-token", json.getString("token"))
        assertEquals(true, json.getBoolean("is_admin"))

        assertEquals(false, JSONObject(nativeAuthJson("alice", "fake-token", isAdmin = false)).getBoolean("is_admin"))
    }

    @Test
    fun `leaves is_admin out while it is unknown`() {
        assertFalse(JSONObject(nativeAuthJson("alice", "fake-token", isAdmin = null)).has("is_admin"))
    }
}
