package net.aurboda.ui.screens

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import net.aurboda.AccountName
import net.aurboda.CredentialsManager
import net.aurboda.alice
import net.aurboda.ble.TreadmillAutoLogPrefs
import net.aurboda.ble.TreadmillSessionOutcome
import net.aurboda.carol
import net.aurboda.getPendingEntries
import net.aurboda.installFakeAndroidKeyStore
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class TreadmillNotesTest {
  @get:Rule
  val composeTestRule = createComposeRule()

  private val context: Application = ApplicationProvider.getApplicationContext()

  @Before
  fun setUp() {
    installFakeAndroidKeyStore()
    WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().build())
  }

  private fun note(
    account: AccountName?,
    metres: Double,
    logged: Boolean = false,
  ): TreadmillSessionOutcome {
    val end = System.currentTimeMillis() - 60_000
    return TreadmillSessionOutcome(end - 600_000, end, 600_000, 0, metres, logged, account)
  }

  private fun assertNotes(vararg distances: String) {
    composeTestRule.onAllNodesWithText("Dismiss").assertCountEquals(distances.size)
    distances.forEach { composeTestRule.onNodeWithText(it, substring = true).assertExists() }
  }

  private fun signIn(credentials: CredentialsManager.Credentials) =
    CredentialsManager.saveCredentials(context, credentials.serverUrl, credentials.username, credentials.authToken)

  @Test
  fun `each account sees and logs its own notes`() {
    signIn(carol)
    CredentialsManager.clearCredentials(context)
    val notes = listOf(note(alice.account, 111.0), note(carol.account, 222.0, logged = true), note(carol.account, 333.0))
    TreadmillAutoLogPrefs.saveOutcomes(context, notes)
    var account by mutableStateOf(alice.account)
    composeTestRule.setContent { TreadmillNotes(account) }

    assertNotes("(111 m)")
    composeTestRule.onNodeWithText("Log it").performClick()
    composeTestRule.waitForIdle()
    assertEquals(listOf(alice.account), getPendingEntries(context).map { it.account })

    account = carol.account
    assertNotes(", 222 m", "(333 m)")
  }

  @Test
  fun `a note an older version left is the last account's, at the next sign-in or when the screen opens`() {
    signIn(alice)
    TreadmillAutoLogPrefs.saveOutcomes(context, listOf(note(null, 111.0)))
    signIn(carol)
    TreadmillAutoLogPrefs.saveOutcomes(context, TreadmillAutoLogPrefs.outcomes(context) + note(null, 222.0))
    composeTestRule.setContent { TreadmillNotes(carol.account) }

    assertNotes("(222 m)")
    assertEquals(listOf(alice.account, carol.account), TreadmillAutoLogPrefs.outcomes(context).map { it.account })
  }
}
