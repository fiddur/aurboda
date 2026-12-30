package net.aurboda.ui.screens

import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ApplicationProvider
import net.aurboda.LOCAL_UNENCRYPTED_MESSAGE
import net.aurboda.PUBLIC_UNENCRYPTED_MESSAGE
import net.aurboda.PendingEntry
import net.aurboda.PendingMetricPayload
import net.aurboda.PendingPayload
import net.aurboda.WaitingEntries
import net.aurboda.accountName
import net.aurboda.addPendingEntry
import net.aurboda.getPendingEntries
import net.aurboda.waitingEntriesText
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

    private fun queueFor(serverUrl: String, username: String) = addPendingEntry(
        ApplicationProvider.getApplicationContext(),
        PendingEntry(
            data = PendingPayload.Metric(PendingMetricPayload(metric = "weight", value = 72.5, time = "2026-11-01T08:00:00Z")),
            created_at = "2026-11-01T08:00:00Z",
            account = accountName(serverUrl, username),
        ),
    )

    private fun waitingText(serverUrl: String, username: String) =
        waitingEntriesText(WaitingEntries(accountName(serverUrl, username), 1))

    @Test
    fun `what waits for another account is counted, and deleted only when asked twice`() {
        queueFor("https://aurboda.net", "ada")
        queueFor("https://aurboda.net", "alice")
        showAccountAndType("https://aurboda.net")

        composeTestRule.onNodeWithText(waitingText("https://aurboda.net", "alice")).assertExists()
        composeTestRule.onNodeWithText("weight", substring = true).assertDoesNotExist()
        composeTestRule.onNodeWithText("Move to this account").assertDoesNotExist()

        composeTestRule.onNodeWithText("Delete").performScrollTo().performClick()
        composeTestRule.onNodeWithText("Cancel").performClick()
        composeTestRule.runOnIdle { assertEquals(listOf("ada", "alice"), queuedFor()) }

        composeTestRule.onNodeWithText("Delete").performScrollTo().performClick()
        composeTestRule.onAllNodesWithText("Delete").onLast().performClick()
        composeTestRule.onNodeWithText(waitingText("https://aurboda.net", "alice")).assertDoesNotExist()
        composeTestRule.runOnIdle { assertEquals(listOf("ada"), queuedFor()) }
    }

    @Test
    fun `what was queued at the server's old address can be moved`() {
        queueFor("http://192.168.1.5:8080", "ada")
        showAccountAndType("https://aurboda.net")

        composeTestRule.onNodeWithText("Move to this account").performScrollTo().performClick()

        composeTestRule.onNodeWithText("Move to this account").assertDoesNotExist()
        composeTestRule.runOnIdle {
            assertEquals(1, getPendingEntries(ApplicationProvider.getApplicationContext(), accountName("https://aurboda.net", "ada")).size)
        }
    }

    private fun queuedFor() =
        getPendingEntries(ApplicationProvider.getApplicationContext<android.app.Application>()).map { it.account?.username }
}
