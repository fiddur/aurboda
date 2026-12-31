package net.aurboda

import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleCallback
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import net.aurboda.ui.screens.EmbeddedWebScreen
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

private const val PORT = 8099
private const val PAGE_TEXT = "The page itself"

/** Answers every request with [status]; closed, the port refuses connections. */
private class OnePageServer(status: String) : AutoCloseable {
  private val socket = ServerSocket(PORT, 8, InetAddress.getByName("127.0.0.1"))

  init {
    thread(isDaemon = true) {
      while (!socket.isClosed) {
        runCatching {
          socket.accept().use { client ->
            val request = client.getInputStream().bufferedReader()
            do {
              val line = request.readLine()
            } while (!line.isNullOrEmpty())
            val body = "<!doctype html><title>Page</title><p>$PAGE_TEXT, $status</p>"
            client.getOutputStream().write(
              (
                "HTTP/1.1 $status\r\nContent-Type: text/html\r\nContent-Length: ${body.length}\r\n" +
                  "Cache-Control: no-store\r\nConnection: close\r\n\r\n$body"
              ).toByteArray(),
            )
          }
        }
      }
    }
  }

  override fun close() = socket.close()
}

/**
 * The error state of an embedded page in a real WebView, whose callbacks the unit tests only imitate: an error page of
 * the server and the WebView's own one are both covered, and Retry shows the page once there is one. The page comes from
 * the test itself, so it needs no backend.
 */
@RunWith(AndroidJUnit4::class)
class PageErrorTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val screenshotDir =
    InstrumentationRegistry.getArguments().getString("screenshotDir") ?: "/sdcard/Download/aurboda-emulator"

  @OptIn(ExperimentalTestApi::class)
  @get:Rule
  val compose = createEmptyComposeRule(effectsOnTheMainThread())
  private val steps = EmulatorSteps(compose, instrumentation, screenshotDir, prefix = "page-error-")
  private var server: OnePageServer? = null

  /** In every activity: a freshly installed app can be relaunched while the emulator settles, and starts empty then. */
  private val showPage = ActivityLifecycleCallback { activity, stage ->
    if (stage == Stage.CREATED && activity is ComponentActivity) {
      activity.setContent {
        MaterialTheme {
          EmbeddedWebScreen(
            url = "http://127.0.0.1:$PORT/goals?embed=1",
            baseUrl = "http://127.0.0.1:$PORT",
            username = null,
            authToken = null,
          )
        }
      }
    }
  }

  private fun serve(status: String?) {
    server?.close()
    server = status?.let(::OnePageServer)
  }

  @Before
  fun showPageInActivities() =
    instrumentation.runOnMainSync { ActivityLifecycleMonitorRegistry.getInstance().addLifecycleCallback(showPage) }

  @After
  fun stop() {
    instrumentation.runOnMainSync { ActivityLifecycleMonitorRegistry.getInstance().removeLifecycleCallback(showPage) }
    serve(null)
  }

  private fun assertKeepsShowing(error: String) {
    steps.inPage { assertTrue(error, steps.shows(error)) }
    steps.settle()
    steps.inPage { assertTrue("$error, still", steps.shows(error)) }
  }

  private fun retry() = steps.inPage { compose.onNodeWithText("Retry").performClick() }

  @Test
  fun coversErrorsUntilThePageIsThere() {
    serve("502 Bad Gateway")
    ActivityScenario.launch(ComponentActivity::class.java).use {
      assertKeepsShowing("127.0.0.1 answered with an error (502)")
      steps.screenshot("error-answer")

      retry()
      assertKeepsShowing("127.0.0.1 answered with an error (502)")

      serve(null)
      retry()
      assertKeepsShowing("Can't reach 127.0.0.1")
      steps.screenshot("no-answer")

      serve("200 OK")
      retry()
      steps.inPage {
        assertEquals("\"$PAGE_TEXT, 200 OK\"", steps.runInPage("return document.querySelector('p').textContent"))
        assertFalse(steps.shows("Retry"))
      }
      steps.screenshot("page")
    }
  }
}
