package net.aurboda

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.app.Instrumentation
import android.os.ParcelFileDescriptor
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTextReplacement
import org.junit.rules.TestRule
import org.junit.runners.model.Statement

private const val HC_READ_STEPS = "android.permission.health.READ_STEPS"

/**
 * Granted before the activity starts, so no permission dialog covers it. One Health Connect
 * permission is enough for the Sync tab not to ask (and open Health Connect's own screens); on
 * Android 14 they are platform runtime permissions, older images keep the system screen.
 */
fun grantedPermissions(instrumentation: Instrumentation): TestRule = TestRule { base, _ ->
  object : Statement() {
    override fun evaluate() {
      val pkg = instrumentation.targetContext.packageName
      instrumentation.uiAutomation.grantRuntimePermission(pkg, Manifest.permission.POST_NOTIFICATIONS)
      runCatching { instrumentation.uiAutomation.grantRuntimePermission(pkg, HC_READ_STEPS) }
      base.evaluate()
    }
  }
}

/** Signed out before the activity starts, so a test does not depend on what the one before it left. */
fun signedOutAtStart(instrumentation: Instrumentation): TestRule = TestRule { base, _ ->
  object : Statement() {
    override fun evaluate() {
      CredentialsManager.clearCredentials(instrumentation.targetContext)
      base.evaluate()
    }
  }
}

/** The steps the emulator tests share: screenshots, waiting for embedded pages, typing, foreign windows. */
class EmulatorSteps(
  private val compose: ComposeTestRule,
  private val instrumentation: Instrumentation,
  private val screenshotDir: String,
  private val prefix: String = "",
) {
  private var step = 0

  /** Lets an embedded page load: the WebView's work is invisible to Compose's idling. */
  fun settle() {
    compose.waitForIdle()
    Thread.sleep(SETTLE_MS)
  }

  /**
   * The emulator's keyboard can swallow text typed while it connects (seen as an empty password and
   * a disabled Login), so type again until the field holds as many characters as were typed.
   */
  fun enterText(label: String, value: String) {
    repeat(TYPE_ATTEMPTS) {
      compose.onNodeWithText(label).performTextReplacement(value)
      compose.waitForIdle()
      val held = compose.onNodeWithText(label).fetchSemanticsNode().config
        .getOrNull(SemanticsProperties.EditableText)?.text?.length
      if (held == value.length) return
      Thread.sleep(SETTLE_MS / 4)
    }
  }

  /**
   * The Sync tab asks for Health Connect access, which opens the system's screen over the app, and
   * a slow emulator can stack a launcher "isn't responding" dialog on top. Press back until the app
   * is in front on two checks in a row, since the system screen can open after the first one.
   */
  fun dismissForeignWindow() {
    val ui = instrumentation.uiAutomation
    var inFront = 0
    var backs = 0
    repeat(FOREGROUND_CHECKS) {
      if (ui.rootInActiveWindow?.packageName?.toString() == instrumentation.targetContext.packageName) {
        if (++inFront == 2) return
        Thread.sleep(SETTLE_MS / 4)
      } else {
        inFront = 0
        screenshot("other-window")
        // Each back is given time to land: pressing on through a closing window leaves the app.
        if (!answerNotResponding() && backs++ < MAX_BACKS) ui.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
        Thread.sleep(SETTLE_MS)
      }
    }
  }

  /** Taps Wait on a system "isn't responding" dialog, which back does not always close. */
  private fun answerNotResponding(): Boolean {
    val root = instrumentation.uiAutomation.rootInActiveWindow ?: return false
    if (root.findAccessibilityNodeInfosByText("isn't responding").isEmpty()) return false
    var node: AccessibilityNodeInfo? = root.findAccessibilityNodeInfosByText("Wait").firstOrNull()
    while (node != null && !node.isClickable) node = node.parent
    return node?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
  }

  fun screenshot(name: String) {
    step++
    shell("mkdir -p $screenshotDir")
    shell("screencap -p $screenshotDir/$prefix${"%02d".format(step)}-$name.png")
  }

  private fun shell(command: String) {
    ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use {
      it.readBytes()
    }
  }

  companion object {
    const val SETTLE_MS = 4_000L
    private const val TYPE_ATTEMPTS = 3
    private const val FOREGROUND_CHECKS = 8
    private const val MAX_BACKS = 2
  }
}
