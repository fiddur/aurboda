package net.aurboda.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

class WebPageErrorTest {
    @Test
    fun `no answer names the server and says that the page comes by itself`() {
        assertEquals(
            WebPageErrorText("Can't reach aurboda.net", "Check your connection. The page loads by itself when it is back."),
            webPageErrorText(WebPageError.NoAnswer("aurboda.net", network = null)),
        )
        assertEquals("Can't reach the server", webPageErrorText(WebPageError.NoAnswer(host = null, network = null)).title)
    }

    @Test
    fun `an error answer has its status`() {
        assertEquals(
            WebPageErrorText("aurboda.net answered with an error (502)", "Try again in a while."),
            webPageErrorText(WebPageError.Http("aurboda.net", 502)),
        )
        assertEquals("The server answered with an error (404)", webPageErrorText(WebPageError.Http(host = null, status = 404)).title)
    }
}
