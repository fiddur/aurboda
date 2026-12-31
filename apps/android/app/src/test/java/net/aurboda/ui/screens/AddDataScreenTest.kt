package net.aurboda.ui.screens

import android.app.Application
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import net.aurboda.AccountName
import net.aurboda.CredentialsManager
import net.aurboda.PendingEntry
import net.aurboda.PendingMetricPayload
import net.aurboda.PendingPayload
import net.aurboda.addPendingEntry
import net.aurboda.alice
import net.aurboda.getPendingEntries
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class AddDataScreenTest {
  @get:Rule
  val composeTestRule = createComposeRule()

  /** Nothing listens at the address, so the screen works from what is on the phone. */
  private val signedIn = CredentialsManager.Credentials("http://127.0.0.1:1", "carol", "carol-token")

  private fun queue(metric: String, account: AccountName) = addPendingEntry(
    ApplicationProvider.getApplicationContext<Application>(),
    PendingEntry(
      data = PendingPayload.Metric(PendingMetricPayload(metric = metric, value = 3.1, time = "2026-11-01T08:00:00Z")),
      created_at = "2026-11-01T08:00:00Z",
      account = account,
    ),
  )

  @Test
  fun `only the account's own entries are listed and counted`() {
    queue("weight", alice.account)
    queue("ldl", signedIn.account)

    composeTestRule.setContent { AddDataScreen(credentials = signedIn) }

    composeTestRule.onNodeWithText("Metric: ldl = 3.1").assertExists()
    composeTestRule.onNodeWithText("Metric: weight", substring = true).assertDoesNotExist()
    composeTestRule.onNodeWithText("Pending entries (1)").assertExists()
    composeTestRule.onNodeWithText("1 pending entries waiting to sync").assertExists()
  }

  @Test
  fun `what is added is queued for the account`() {
    composeTestRule.setContent { AddDataScreen(credentials = signedIn) }

    composeTestRule.onNodeWithText("Metric").performClick()
    composeTestRule.onNode(hasText("Metric") and hasSetTextAction()).performClick().performTextInput("weight")
    composeTestRule.onNodeWithText("Weight").performClick()
    composeTestRule.onNodeWithText("Value").performTextInput("72.5")
    composeTestRule.onNode(hasText("Add Metric") and hasClickAction()).performScrollTo().performClick()

    composeTestRule.waitUntil(5_000) {
      getPendingEntries(ApplicationProvider.getApplicationContext()).map { it.account } == listOf(signedIn.account)
    }
  }
}
