package net.aurboda.ui.screens

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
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

    @Test
    fun `the bridge script quotes the payload as a JSON string`() {
        val json = nativeAuthJson("alice", "fake-token", isAdmin = true)
        assertEquals(
            "window.AurbodaNative={getAuth:function(){return ${JSONObject.quote(json)};}};",
            authBridgeScript(json),
        )
    }

    @Test
    fun `the refresh script re-defines the bridge only when asked, and dispatches the exact event`() {
        val json = nativeAuthJson("alice", "fake-token", isAdmin = true)
        val dispatch = "window.dispatchEvent(new Event('aurboda-native-auth'));"
        assertEquals(authBridgeScript(json) + dispatch, authRefreshScript(json, reassignBridge = true))
        assertEquals(dispatch, authRefreshScript(json, reassignBridge = false))
        assertTrue(authRefreshScript(json, reassignBridge = true).contains(JSONObject.quote(json)))
    }
}
