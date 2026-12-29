package net.aurboda.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebLinkTest {

    @Test
    fun `same host is internal`() {
        assertFalse(isExternalLink("https://aurboda.net", "https://aurboda.net/timeline"))
    }

    @Test
    fun `different host is external`() {
        assertTrue(isExternalLink("https://aurboda.net", "https://www.strava.com/activities/1"))
    }

    @Test
    fun `subdomain is external`() {
        assertTrue(isExternalLink("https://aurboda.net", "https://blog.aurboda.net/post"))
    }

    @Test
    fun `non-http scheme is external`() {
        assertTrue(isExternalLink("https://aurboda.net", "mailto:hi@aurboda.net"))
        assertTrue(isExternalLink("https://aurboda.net", "tel:+123456789"))
    }

    @Test
    fun `relative path stays internal`() {
        assertFalse(isExternalLink("https://aurboda.net", "/timeline"))
    }

    @Test
    fun `host comparison ignores case`() {
        assertFalse(isExternalLink("https://Aurboda.net", "https://aurboda.NET/feed"))
    }

    @Test
    fun `same host on another port is external`() {
        assertTrue(isExternalLink("http://192.168.1.5:3000", "http://192.168.1.5:8080/feed"))
        assertTrue(isExternalLink("https://aurboda.net", "https://aurboda.net:8443/feed"))
    }

    @Test
    fun `same host on another scheme is external`() {
        assertTrue(isExternalLink("https://aurboda.net", "http://aurboda.net/feed"))
        assertTrue(isExternalLink("http://nas:8080", "https://nas/feed"))
        assertTrue(isExternalLink("http://nas", "https://nas:8443/feed"))
    }

    @Test
    fun `a redirect from http to https on the default ports stays internal`() {
        assertFalse(isExternalLink("http://nas", "https://nas/feed"))
        assertFalse(isExternalLink("http://nas:80", "https://nas:443/feed"))
    }

    @Test
    fun `the default port matches no port`() {
        assertFalse(isExternalLink("https://aurboda.net", "https://aurboda.net:443/feed"))
        assertFalse(isExternalLink("http://nas:80", "HTTP://nas/feed"))
    }

    @Test
    fun `a link without a scheme takes the server's`() {
        assertFalse(isExternalLink("https://aurboda.net", "//aurboda.net/feed"))
        assertTrue(isExternalLink("https://aurboda.net", "//other.example/feed"))
    }

    @Test
    fun `originOf keeps scheme and host without a port`() {
        assertEquals("https://aurboda.net", originOf("https://aurboda.net/feed?embed=1"))
    }

    @Test
    fun `originOf keeps an explicit port`() {
        assertEquals("http://192.168.1.5:3000", originOf("http://192.168.1.5:3000/feed"))
    }

    @Test
    fun `originOf returns null without a host`() {
        assertNull(originOf("/feed"))
        assertNull(originOf("not a url"))
    }

    @Test
    fun `a page is on its own origin, whatever the case or a default port`() {
        assertTrue(isOnOrigin("https://aurboda.net/feed?embed=1", "https://aurboda.net"))
        assertTrue(isOnOrigin("http://192.168.1.5:3000/feed", "http://192.168.1.5:3000"))
        assertTrue(isOnOrigin("https://aurboda.net/feed", "https://Aurboda.NET"))
        assertTrue(isOnOrigin("https://aurboda.net/feed", "https://aurboda.net:443"))
        assertTrue(isOnOrigin("http://nas/feed", "http://nas:80"))
    }

    @Test
    fun `another host, port or scheme, or a page without an origin, is not on the origin`() {
        for (url in listOf(
            null,
            "https://other.example/feed",
            "https://aurboda.net.other.example/feed",
            "https://aurboda.net:8443/feed",
            "http://aurboda.net/feed",
            "about:blank",
            "data:text/html,hello",
            "not a url",
        )) {
            assertFalse(url, isOnOrigin(url, "https://aurboda.net"))
        }
        assertFalse(isOnOrigin("https://aurboda.net/feed", null))
        assertFalse(isOnOrigin(null, null))
        assertFalse(isOnOrigin("about:blank", "about:blank"))
    }

    @Test
    fun `a page of the server is restorable, unchanged`() {
        for (url in listOf(
            "https://aurboda.net/",
            "https://aurboda.net/strength/sessions/7",
            "https://aurboda.net/chart?metric=steps#top",
            "https://aurboda.net/chart?tokens=1",
            "https://aurboda.net/settings#notifications",
        )) {
            assertEquals(url, restorablePageUrl(url, "https://aurboda.net"))
        }
    }

    @Test
    fun `the server URL as the user typed it matches the page's lower-case host`() {
        assertEquals(
            "https://aurboda.net/goals",
            restorablePageUrl("https://aurboda.net/goals", "https://Aurboda.NET/"),
        )
    }

    @Test
    fun `the same page has the same origin and path, whatever its query and fragment`() {
        for (url in listOf(
            "https://aurboda.net/strength",
            "https://aurboda.net/strength/",
            "https://aurboda.net/strength?embed=1",
            "https://aurboda.net/strength?period=2026-11#top",
            "https://Aurboda.NET/strength?embed=1",
        )) {
            assertTrue(url, isSamePage(url, "https://aurboda.net/strength?embed=1"))
        }
        assertTrue(isSamePage("https://aurboda.net/?embed=1", "https://Aurboda.NET?embed=1"))
    }

    @Test
    fun `another path, origin or an unreadable URL is another page`() {
        for (url in listOf(
            "https://aurboda.net/strength/sessions/7",
            "https://aurboda.net/",
            "https://other.example/strength",
            "http://aurboda.net/strength",
            "https://aurboda.net:8443/strength",
            "not a url",
            "about:blank",
        )) {
            assertFalse(url, isSamePage(url, "https://aurboda.net/strength?embed=1"))
        }
    }

    @Test
    fun `a page of another origin is not restorable`() {
        for (url in listOf(
            null,
            "not a url",
            "about:blank",
            "https://other.example/goals",
            "https://aurboda.net:8443/goals",
            "http://aurboda.net/goals",
        )) {
            assertNull(url, restorablePageUrl(url, "https://aurboda.net"))
        }
    }

    @Test
    fun `sign-in and one-time pages are not restorable`() {
        for (path in listOf(
            "/login",
            "/login/oidc",
            "/signup",
            "/signup/oidc",
            "/settings/oidc-link",
            "/confirm/oidc",
            "/oauth/authorize",
            "/recover",
            "/recover-request",
            "/verify-email",
        )) {
            for (suffix in listOf("", "/", "?embed=1")) {
                val url = "https://aurboda.net$path$suffix"
                assertNull(url, restorablePageUrl(url, "https://aurboda.net"))
            }
        }
    }

    @Test
    fun `a URL with a one-time parameter is not restorable`() {
        for (query in listOf("code=x", "state=y", "metric=steps&token=z", "token")) {
            assertNull(query, restorablePageUrl("https://aurboda.net/chart?$query", "https://aurboda.net"))
        }
    }
}
