package net.aurboda

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.test.runTest
import net.aurboda.api.models.OidcPreset
import net.aurboda.api.models.SignupMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// Robolectric only for android.util.Log.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class AuthApiOidcTest {
    private data class Seen(val url: String, val body: String?, val method: String, val authorization: String?)

    private fun authApi(status: HttpStatusCode, body: String, seen: MutableList<Seen>): AuthApi =
        AuthApi(
            HttpClient(
                MockEngine { request ->
                    seen += Seen(
                        request.url.toString(),
                        (request.body as? TextContent)?.text?.replace(Regex("\\s"), ""),
                        request.method.value,
                        request.headers[HttpHeaders.Authorization],
                    )
                    respond(content = body, status = status, headers = headersOf(HttpHeaders.ContentType, "application/json"))
                },
            ) { install(ContentNegotiation) { json(appJson) } },
        )

    @Test
    fun `oidcProviders lists the server's providers`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"providers":[{"id":"google","display_name":"Google","preset":"google","allow_signup":false},
               {"id":"work","display_name":"Work SSO","preset":null,"allow_signup":true}]}""",
            seen,
        )
        val providers = api.oidcProviders("https://aurboda.example/")
        assertEquals("https://aurboda.example/api/auth/oidc/providers", seen.single().url)
        assertEquals(listOf("google", "work"), providers!!.map { it.id })
        assertEquals(OidcPreset.google, providers[0].preset)
        assertEquals(null, providers[1].preset)
    }

    @Test
    fun `oidcProviders is empty for a server without the route`() = runTest {
        val api = authApi(HttpStatusCode.NotFound, """{"error":"Not found"}""", mutableListOf())
        assertEquals(emptyList<Any>(), api.oidcProviders("https://old.example"))
    }

    @Test
    fun `oidcProviders is null when the server fails`() = runTest {
        val api = authApi(HttpStatusCode.ServiceUnavailable, """{"error":"Unavailable"}""", mutableListOf())
        assertNull(api.oidcProviders("https://aurboda.example"))
    }

    @Test
    fun `oidcProviders is null when the server cannot be reached`() = runTest {
        val api = AuthApi(
            HttpClient(MockEngine { throw java.io.IOException("offline") }) {
                install(ContentNegotiation) { json(appJson) }
            },
        )
        assertNull(api.oidcProviders("https://aurboda.example"))
    }

    @Test
    fun `loginNext posts the identifier and reads the password step with the linked providers`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"step":"password","providers":[{"id":"work","display_name":"Work SSO","preset":null,"allow_signup":false}]}""",
            seen,
        )
        val result = api.loginNext("https://aurboda.example/", "ada")
        assertEquals("https://aurboda.example/api/auth/login/next", seen.single().url)
        assertEquals("""{"identifier":"ada"}""", seen.single().body)
        assertEquals(listOf("work"), (result as LoginNextResult.Password).providers.map { it.id })
    }

    @Test
    fun `loginNext reads a found provider with the hint, and no_provider`() = runTest {
        val found = authApi(
            HttpStatusCode.OK,
            """{"success":true,"step":"provider","login_hint":"ada@example.org",
               "providers":[{"id":"dyn-1","display_name":"idp.example.org","preset":null,"allow_signup":true}]}""",
            mutableListOf(),
        ).loginNext("https://aurboda.example", "ada@example.org")
        assertEquals("ada@example.org", (found as LoginNextResult.Provider).loginHint)
        assertEquals(listOf("dyn-1"), found.providers.map { it.id })

        val none = authApi(HttpStatusCode.OK, """{"success":true,"step":"no_provider"}""", mutableListOf())
            .loginNext("https://aurboda.example", "ada@example.org")
        assertEquals(LoginNextResult.NoProvider, none)
    }

    @Test
    fun `loginNext reads no_password`() = runTest {
        val api = authApi(HttpStatusCode.OK, """{"success":true,"step":"no_password"}""", mutableListOf())
        assertEquals(LoginNextResult.NoPassword, api.loginNext("https://aurboda.example", "ada"))
    }

    @Test
    fun `login reads the token, and whether to add another way in`() = runTest {
        val seen = mutableListOf<Seen>()
        val plain = authApi(HttpStatusCode.OK, """{"token":"t1","is_admin":false}""", seen)
            .login("https://aurboda.example/", "ada", "secret")
        assertEquals(LoginResult.Success("t1", addLoginMethod = false), plain)
        assertEquals("https://aurboda.example/api/login", seen.single().url)

        val asked = authApi(HttpStatusCode.OK, """{"token":"t2","add_login_method":true}""", mutableListOf())
            .login("https://aurboda.example", "ada", "secret")
        assertEquals(LoginResult.Success("t2", addLoginMethod = true), asked)
    }

    @Test
    fun `login passes the server's sentence on for a refusal`() = runTest {
        val sentence =
            "Password sign-in is turned off on this server. Sign in with your passkey or your sign-in provider."
        val refused = authApi(HttpStatusCode.Forbidden, """{"success":false,"error":"$sentence"}""", mutableListOf())
            .login("https://aurboda.example", "ada", "secret")
        assertEquals(LoginResult.Error(sentence), refused)

        val bare = authApi(HttpStatusCode.Unauthorized, "{}", mutableListOf())
            .login("https://aurboda.example", "ada", "wrong")
        assertEquals(LoginResult.Error(LOGIN_FAILED_MESSAGE), bare)
    }

    @Test
    fun `loginNext on a server without the route is the password step`() = runTest {
        val api = authApi(HttpStatusCode.NotFound, """{"error":"Not found"}""", mutableListOf())
        assertEquals(LoginNextResult.Password(emptyList()), api.loginNext("https://old.example", "ada"))
    }

    @Test
    fun `loginNext reports the server's error, or a failure to reach it`() = runTest {
        val limited = authApi(
            HttpStatusCode.TooManyRequests,
            """{"success":false,"error":"Too many requests. Try again in 5 seconds."}""",
            mutableListOf(),
        )
        assertEquals(
            LoginNextResult.Error("Too many requests. Try again in 5 seconds."),
            limited.loginNext("https://aurboda.example", "ada"),
        )
        val offline = AuthApi(
            HttpClient(MockEngine { throw java.io.IOException("offline") }) {
                install(ContentNegotiation) { json(appJson) }
            },
        )
        assertTrue(offline.loginNext("https://aurboda.example", "ada") is LoginNextResult.Error)
    }

    @Test
    fun `loginStatus reads email and signup from the server's status`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"signup_allowed":true,"signup_mode":"invite_only","email_enabled":true}""",
            seen,
        )
        assertEquals(
            LoginStatus(emailEnabled = true, signupMode = SignupMode.invite_only),
            api.loginStatus("https://aurboda.example/"),
        )
        assertEquals("https://aurboda.example/api/status", seen.single().url)
    }

    @Test
    fun `loginStatus has no email for a server that does not say`() = runTest {
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"signup_allowed":false,"signup_mode":"closed"}""",
            mutableListOf(),
        )
        assertEquals(
            LoginStatus(emailEnabled = false, signupMode = SignupMode.closed),
            api.loginStatus("https://aurboda.example"),
        )
    }

    @Test
    fun `loginStatus is null when the server fails`() = runTest {
        val api = authApi(HttpStatusCode.ServiceUnavailable, """{"error":"Unavailable"}""", mutableListOf())
        assertNull(api.loginStatus("https://aurboda.example"))
    }

    @Test
    fun `loginStatus is null when the server cannot be reached`() = runTest {
        val api = AuthApi(
            HttpClient(MockEngine { throw java.io.IOException("offline") }) {
                install(ContentNegotiation) { json(appJson) }
            },
        )
        assertNull(api.loginStatus("https://aurboda.example"))
    }

    @Test
    fun `sessionInfo asks the server whose token it is`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"username":"alice","is_admin":true}""",
            seen,
        )
        assertEquals(SessionInfo(username = "alice", isAdmin = true), api.sessionInfo("https://aurboda.example/", "new-token"))
        assertEquals("https://aurboda.example/api/auth/session", seen.single().url)
        assertEquals("GET", seen.single().method)
        assertEquals("Bearer new-token", seen.single().authorization)
    }

    @Test
    fun `sessionInfo is null for a refused token`() = runTest {
        val api = authApi(HttpStatusCode.Unauthorized, """{"error":"Unauthorized","success":false}""", mutableListOf())
        assertNull(api.sessionInfo("https://aurboda.example", "old-token"))
    }

    @Test
    fun `sessionInfo is null when the server cannot be reached`() = runTest {
        val api = AuthApi(
            HttpClient(MockEngine { throw java.io.IOException("offline") }) {
                install(ContentNegotiation) { json(appJson) }
            },
        )
        assertNull(api.sessionInfo("https://aurboda.example", "new-token"))
    }

    @Test
    fun `oidcStart asks for an app flow and returns the URL and the verifier`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"authorization_url":"https://accounts.google.com/auth?state=s","verifier":"v"}""",
            seen,
        )
        val result = api.oidcStart("https://aurboda.example", "google")
        assertEquals("https://aurboda.example/api/auth/oidc/google/start", seen.single().url)
        assertTrue(seen.single().body.orEmpty().contains("\"client\":\"app\""))
        assertEquals(OidcStartResult.Success("https://accounts.google.com/auth?state=s", "v"), result)
    }

    @Test
    fun `oidcStart passes the server's error on`() = runTest {
        val api = authApi(
            HttpStatusCode.NotFound,
            """{"success":false,"error":"Unknown sign-in provider"}""",
            mutableListOf(),
        )
        assertEquals(OidcStartResult.Error("Unknown sign-in provider"), api.oidcStart("https://a.example", "gone"))
    }

    @Test
    fun `a server that does not answer, or has only a proxy's page or half an answer, is told apart from its errors`() = runTest {
        fun answering(engine: MockEngine) = AuthApi(HttpClient(engine) { install(ContentNegotiation) { json(appJson) } })
        val silent = listOf(
            answering(MockEngine { throw java.io.IOException("offline") }),
            answering(MockEngine { respond("<h1>Bad gateway</h1>", HttpStatusCode.BadGateway, headersOf(HttpHeaders.ContentType, "text/html")) }),
            authApi(HttpStatusCode.OK, """{"succ""", mutableListOf()),
        )
        for (api in silent) {
            val server = "https://a.example"
            assertEquals("no_answer", (api.oidcStart(server, "google", confirm = true) as OidcStartResult.Error).code)
            assertEquals("no_answer", (api.oidcLinkStart(server, "token", "google") as OidcStartResult.Error).code)
            assertEquals("no_answer", (api.oidcExchange(server, "c", "v") as OidcExchangeResult.Error).code)
            assertEquals("no_answer", (api.oidcSignup(server, "c", "v", "ada", null) as OidcExchangeResult.Error).code)
        }
    }

    @Test
    fun `oidcExchange sends the code with the verifier and returns the session`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"token":"tok","is_admin":false,"username":"ada"}""",
            seen,
        )
        val result = api.oidcExchange("https://aurboda.example", "the-code", "the-verifier")
        assertEquals("https://aurboda.example/api/auth/oidc/exchange", seen.single().url)
        val body = seen.single().body.orEmpty()
        assertTrue(body.contains("\"code\":\"the-code\""))
        assertTrue(body.contains("\"verifier\":\"the-verifier\""))
        assertEquals(OidcExchangeResult.Success(username = "ada", token = "tok"), result)
    }

    @Test
    fun `oidcExchange passes a refused code's error on`() = runTest {
        val api = authApi(
            HttpStatusCode.BadRequest,
            """{"success":false,"error":"This sign-in has expired or was used already; start again"}""",
            mutableListOf(),
        )
        assertEquals(
            OidcExchangeResult.Error("This sign-in has expired or was used already; start again"),
            api.oidcExchange("https://aurboda.example", "c", "v"),
        )
    }

    @Test
    fun `oidcStart sends the invitation when there is one`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"authorization_url":"https://accounts.google.com/auth?state=s","verifier":"v"}""",
            seen,
        )
        api.oidcStart("https://aurboda.example", "google", invitation = "inv-1")
        api.oidcStart("https://aurboda.example", "google")
        assertTrue(seen[0].body.orEmpty().contains("\"invitation\":\"inv-1\""))
        assertFalse(seen[1].body.orEmpty().contains("invitation"))
    }

    @Test
    fun `oidcStart says so when it is to confirm who is there, and only then`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"authorization_url":"https://accounts.google.com/auth?state=s","verifier":"v"}""",
            seen,
        )
        api.oidcStart("https://aurboda.example", "google", loginHint = "ada@example.org", confirm = true)
        api.oidcStart("https://aurboda.example", "google")
        assertEquals("""{"client":"app","confirm":true,"login_hint":"ada@example.org"}""", seen[0].body)
        assertEquals("""{"client":"app"}""", seen[1].body)
    }

    @Test
    fun `oidcLinkStart asks for an app link with the session token`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"authorization_url":"https://accounts.google.com/auth?state=s","verifier":"v"}""",
            seen,
        )
        val result = api.oidcLinkStart("https://aurboda.example/", "tok", "google")
        assertEquals("https://aurboda.example/api/account/oidc/google/link/start", seen.single().url)
        assertEquals("POST", seen.single().method)
        assertEquals("Bearer tok", seen.single().authorization)
        assertEquals("""{"client":"app"}""", seen.single().body)
        assertEquals(OidcStartResult.Success("https://accounts.google.com/auth?state=s", "v"), result)
    }

    @Test
    fun `oidcLinkStart sends the typed email as login_hint`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"authorization_url":"https://idp.example.org/auth?state=s","verifier":"v"}""",
            seen,
        )
        api.oidcLinkStart("https://aurboda.example", "tok", "dyn-1", loginHint = "ada@example.org")
        assertEquals("""{"client":"app","login_hint":"ada@example.org"}""", seen.single().body)
    }

    @Test
    fun `oidcStart sends the typed email as login_hint`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"authorization_url":"https://idp.example.org/auth?state=s","verifier":"v"}""",
            seen,
        )
        api.oidcStart("https://aurboda.example", "dyn-1", loginHint = "ada@example.org")
        assertTrue(seen.single().body.orEmpty().contains("\"login_hint\":\"ada@example.org\""))
    }

    @Test
    fun `a start whose authorization URL is not http(s) fails`() = runTest {
        for (url in listOf("javascript:alert(document.cookie)", "intent://x#Intent;end", "data:text/html,x")) {
            val api = authApi(
                HttpStatusCode.OK,
                """{"success":true,"authorization_url":"$url","verifier":"v"}""",
                mutableListOf(),
            )
            assertTrue(url, api.oidcStart("https://aurboda.example", "dyn-1") is OidcStartResult.Error)
            assertTrue(url, api.oidcLinkStart("https://aurboda.example", "tok", "dyn-1") is OidcStartResult.Error)
        }
    }

    @Test
    fun `isHttpUrl takes http and https only`() {
        assertTrue(isHttpUrl("https://idp.example/auth?x=1"))
        assertTrue(isHttpUrl("http://localhost:8080/auth"))
        assertTrue(isHttpUrl("HTTPS://idp.example/"))
        assertFalse(isHttpUrl("javascript:alert(1)"))
        assertFalse(isHttpUrl("/relative"))
        assertFalse(isHttpUrl("not a url"))
        assertFalse(isHttpUrl(""))
    }

    @Test
    fun `oidcLinkStart passes the server's error on`() = runTest {
        val api = authApi(HttpStatusCode.NotFound, """{"success":false,"error":"Unknown sign-in provider"}""", mutableListOf())
        assertEquals(
            OidcStartResult.Error("Unknown sign-in provider"),
            api.oidcLinkStart("https://aurboda.example", "tok", "gone"),
        )
    }

    @Test
    fun `oidcLinkComplete sends the code and verifier with the session token`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(HttpStatusCode.OK, """{"success":true}""", seen)
        assertNull(api.oidcLinkComplete("https://aurboda.example", "tok", "the-code", "the-verifier"))
        assertEquals("https://aurboda.example/api/account/oidc/link/complete", seen.single().url)
        assertEquals("Bearer tok", seen.single().authorization)
        val body = seen.single().body.orEmpty()
        assertTrue(body.contains("\"code\":\"the-code\""))
        assertTrue(body.contains("\"verifier\":\"the-verifier\""))
    }

    @Test
    fun `oidcLinkComplete maps a refusal to the settings page's error code`() = runTest {
        val cases =
            listOf(
                HttpStatusCode.BadRequest to "expired",
                HttpStatusCode.Conflict to "already_linked",
                HttpStatusCode.InternalServerError to "failed",
            )
        for ((status, code) in cases) {
            val api = authApi(status, """{"success":false,"error":"no"}""", mutableListOf())
            assertEquals(status.toString(), code, api.oidcLinkComplete("https://aurboda.example", "tok", "c", "v"))
        }
        val offline = AuthApi(
            HttpClient(MockEngine { throw java.io.IOException("offline") }) {
                install(ContentNegotiation) { json(appJson) }
            },
        )
        assertEquals("failed", offline.oidcLinkComplete("https://aurboda.example", "tok", "c", "v"))
    }

    @Test
    fun `oidcSignupInfo sends the code and reads the details`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"provider_display_name":"Google","email":"ada@example.com",
               "display_name":"Ada","suggested_username":"ada"}""",
            seen,
        )
        val info = api.oidcSignupInfo("https://aurboda.example", "the-code")!!
        assertEquals("https://aurboda.example/api/auth/oidc/signup-info?code=the-code", seen.single().url)
        assertEquals("GET", seen.single().method)
        assertEquals("Google", info.providerDisplayName)
        assertEquals("ada@example.com", info.email)
        assertEquals("Ada", info.displayName)
        assertEquals("ada", info.suggestedUsername)
    }

    @Test
    fun `oidcSignupInfo is null for an expired code`() = runTest {
        val api = authApi(HttpStatusCode.BadRequest, """{"success":false,"error":"expired"}""", mutableListOf())
        assertNull(api.oidcSignupInfo("https://aurboda.example", "old"))
    }

    @Test
    fun `oidcSignup sends the code, verifier and username and returns the session`() = runTest {
        val seen = mutableListOf<Seen>()
        val api = authApi(
            HttpStatusCode.OK,
            """{"success":true,"token":"tok","is_admin":false,"username":"ada"}""",
            seen,
        )
        val result = api.oidcSignup("https://aurboda.example", "the-code", "the-verifier", "ada", "Ada")
        assertEquals("https://aurboda.example/api/auth/oidc/signup", seen.single().url)
        val body = seen.single().body.orEmpty()
        assertTrue(body.contains("\"code\":\"the-code\""))
        assertTrue(body.contains("\"verifier\":\"the-verifier\""))
        assertTrue(body.contains("\"username\":\"ada\""))
        assertTrue(body.contains("\"display_name\":\"Ada\""))
        assertEquals(OidcExchangeResult.Success(username = "ada", token = "tok"), result)
    }

    @Test
    fun `oidcSignup passes a refusal's error on`() = runTest {
        val api = authApi(HttpStatusCode.Conflict, """{"success":false,"error":"Username already exists"}""", mutableListOf())
        assertEquals(
            OidcExchangeResult.Error("Username already exists"),
            api.oidcSignup("https://aurboda.example", "c", "v", "taken", null),
        )
    }
}
