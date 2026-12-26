package net.aurboda.ui.screens

import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import net.aurboda.LOCAL_UNENCRYPTED_MESSAGE
import net.aurboda.PUBLIC_UNENCRYPTED_MESSAGE
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class AccountScreenTest {

    @get:Rule
    val composeTestRule = createComposeRule()

    private val saved = mutableListOf<String>()

    private fun showAccountAndType(serverUrl: String) {
        composeTestRule.setContent {
            AccountScreen(
                username = "ada",
                serverUrl = "https://aurboda.net",
                onServerUrlChange = { saved += it },
                onLogout = {},
            )
        }
        composeTestRule.onNodeWithText("Server URL").performTextReplacement(serverUrl)
        composeTestRule.waitForIdle()
    }

    @Test
    fun `a public http server cannot be saved`() {
        showAccountAndType("http://example.com")

        composeTestRule.onNodeWithText(PUBLIC_UNENCRYPTED_MESSAGE).assertExists()
        composeTestRule.onNodeWithText("Save & Log Out").assertIsNotEnabled()
    }

    @Test
    fun `an http server on the own network is saved with a warning shown`() {
        showAccountAndType("http://192.168.1.5:3000/")

        composeTestRule.onNodeWithText(LOCAL_UNENCRYPTED_MESSAGE).assertExists()
        composeTestRule.onNodeWithText("Save & Log Out").performScrollTo().performClick()
        composeTestRule.runOnIdle { assertEquals(listOf("http://192.168.1.5:3000"), saved) }
    }

    @Test
    fun `a server typed without a scheme is saved as https`() {
        showAccountAndType("example.com")

        composeTestRule.onNodeWithText("Save & Log Out").performScrollTo().performClick()
        composeTestRule.runOnIdle { assertEquals(listOf("https://example.com"), saved) }
    }
}
