package net.aurboda

import android.util.Log
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.engine.android.Android
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.CancellationException
import net.aurboda.api.models.BaseResponse
import net.aurboda.api.models.LoginBody
import net.aurboda.api.models.LoginNextBody
import net.aurboda.api.models.LoginNextResponse
import net.aurboda.api.models.LoginNextStep
import net.aurboda.api.models.LoginResponse
import net.aurboda.api.models.OidcClient
import net.aurboda.api.models.OidcExchangeBody
import net.aurboda.api.models.OidcLinkCompleteBody
import net.aurboda.api.models.OidcLinkStartBody
import net.aurboda.api.models.OidcLoginResponse
import net.aurboda.api.models.OidcPublicProvider
import net.aurboda.api.models.OidcPublicProvidersResponse
import net.aurboda.api.models.OidcSignupBody
import net.aurboda.api.models.OidcSignupInfoResponse
import net.aurboda.api.models.OidcStartBody
import net.aurboda.api.models.OidcStartResponse
import net.aurboda.api.models.ServerStatusResponse
import net.aurboda.api.models.SessionInfoResponse
import net.aurboda.api.models.SignupMode

private const val TAG = "AuthApi"

sealed class LoginResult {
    /** [addLoginMethod]: the server is turning passwords off and the account has no other way in yet. */
    data class Success(val token: String, val addLoginMethod: Boolean = false) : LoginResult()
    data class Error(val message: String) : LoginResult()
}

internal const val LOGIN_FAILED_MESSAGE = "Login failed"

sealed class OidcStartResult {
    data class Success(val authorizationUrl: String, val verifier: String) : OidcStartResult()

    /** [code] is `no_answer` or `failed` ([requestErrorCode]). */
    data class Error(val message: String, val code: String = "failed") : OidcStartResult()
}

/** How signing in goes on for what was typed in the one sign-in field (`POST /auth/login/next`). */
sealed class LoginNextResult {
    /** Ask for the password; [providers] are the ones linked to the account, to offer beside it. */
    data class Password(val providers: List<OidcPublicProvider>) : LoginNextResult()

    /** Sign in through one of [providers], passing [loginHint] (the email typed) when there is one. */
    data class Provider(val providers: List<OidcPublicProvider>, val loginHint: String?) : LoginNextResult()

    /** An email was typed and no sign-in provider was found for it. */
    data object NoProvider : LoginNextResult()

    /** The server has no password sign-in: a passkey, or an email to find a provider. */
    data object NoPassword : LoginNextResult()

    data class Error(val message: String) : LoginNextResult()
}

internal const val LOGIN_NEXT_FAILED_MESSAGE = "Could not continue; try again"

internal fun loginNextResult(response: LoginNextResponse): LoginNextResult {
    val providers = response.providers.orEmpty()
    return when {
        response.step == LoginNextStep.no_provider -> LoginNextResult.NoProvider
        response.step == LoginNextStep.no_password -> LoginNextResult.NoPassword
        response.step == LoginNextStep.provider && providers.isNotEmpty() ->
            LoginNextResult.Provider(providers, response.loginHint?.takeIf { it.isNotEmpty() })
        else -> LoginNextResult.Password(providers)
    }
}

/** What the login screen needs from `/status`: whether email recovery is offered and whether signup is. */
data class LoginStatus(val emailEnabled: Boolean, val signupMode: SignupMode)

/** The account a session token signs in to, as the server says. */
data class SessionInfo(val username: String, val isAdmin: Boolean)

sealed class OidcExchangeResult {
    data class Success(val username: String, val token: String) : OidcExchangeResult()

    /** [code] is `no_answer` or `failed` ([requestErrorCode]). */
    data class Error(val message: String, val code: String = "failed") : OidcExchangeResult()
}

private const val OIDC_START_FAILED_MESSAGE = "The sign-in could not be started"
private const val OIDC_SIGNUP_FAILED_MESSAGE = "Signup failed"

/**
 * Whether [url] is an http(s) URL. A provider's discovery document is not to be trusted with what
 * the browser opens: anything else (a `javascript:` or `intent:` URL, say) is a failed start.
 */
internal fun isHttpUrl(url: String): Boolean {
    val scheme = runCatching { java.net.URI(url).scheme }.getOrNull()?.lowercase() ?: return false
    return scheme == "https" || scheme == "http"
}

private fun oidcStartResult(response: OidcStartResponse): OidcStartResult {
    val authorizationUrl = response.authorizationUrl
    val verifier = response.verifier
    return when {
        !response.success || authorizationUrl == null || verifier == null ->
            OidcStartResult.Error(response.error ?: OIDC_START_FAILED_MESSAGE)
        !isHttpUrl(authorizationUrl) -> OidcStartResult.Error(OIDC_START_FAILED_MESSAGE)
        else -> OidcStartResult.Success(authorizationUrl = authorizationUrl, verifier = verifier)
    }
}

class AuthApi(private val httpClient: HttpClient) {

    suspend fun login(serverUrl: String, username: String, password: String): LoginResult {
        val loginUrl = "${serverUrl.trimEnd('/')}/api/login"
        Log.d(TAG, "Attempting login to: $loginUrl for user: $username")
        return try {
            val response = httpClient.post(loginUrl) {
                contentType(ContentType.Application.Json)
                setBody(LoginBody(password = password, username = username))
            }
            if (!response.status.isSuccess()) {
                val error = runCatching { response.body<BaseResponse>().error }.getOrNull()
                Log.d(TAG, "Login refused: ${response.status}")
                return LoginResult.Error(error ?: LOGIN_FAILED_MESSAGE)
            }
            val loginResponse = response.body<LoginResponse>()
            Log.d(TAG, "Login successful for user: $username")
            LoginResult.Success(loginResponse.token, addLoginMethod = loginResponse.addLoginMethod == true)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Login failed: ${e.message}", e)
            LoginResult.Error(e.message ?: LOGIN_FAILED_MESSAGE)
        }
    }

    /**
     * The step after the one sign-in field. A server from before identifier-first sign-in has no
     * such route (404): its answer is the password step, as its login screen always was.
     */
    suspend fun loginNext(serverUrl: String, identifier: String): LoginNextResult {
        val url = "${serverUrl.trimEnd('/')}/api/auth/login/next"
        return try {
            val response = httpClient.post(url) {
                contentType(ContentType.Application.Json)
                setBody(LoginNextBody(identifier = identifier))
            }
            when {
                response.status == HttpStatusCode.NotFound -> LoginNextResult.Password(emptyList())
                !response.status.isSuccess() -> {
                    val error = runCatching { response.body<LoginNextResponse>().error }.getOrNull()
                    LoginNextResult.Error(error ?: LOGIN_NEXT_FAILED_MESSAGE)
                }
                else -> loginNextResult(response.body<LoginNextResponse>())
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Login next step failed: ${e.message}", e)
            LoginNextResult.Error(e.message ?: LOGIN_NEXT_FAILED_MESSAGE)
        }
    }

    /**
     * Whether the server sends email, so a lost password or passkey can be recovered by an emailed
     * link, and how it takes signups; null when the check failed (offline, or the server failing),
     * so the caller can try again.
     */
    suspend fun loginStatus(serverUrl: String): LoginStatus? {
        val statusUrl = "${serverUrl.trimEnd('/')}/api/status"
        return try {
            val response = httpClient.get(statusUrl)
            if (!response.status.isSuccess()) return null
            val status = response.body<ServerStatusResponse>()
            LoginStatus(emailEnabled = status.emailEnabled == true, signupMode = status.signupMode)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.d(TAG, "Status check failed: ${e.message}")
            null
        }
    }

    /** Whose [token] this is; null when the server refused it or could not be asked. */
    suspend fun sessionInfo(serverUrl: String, token: String): SessionInfo? {
        val url = "${serverUrl.trimEnd('/')}/api/auth/session"
        return try {
            val response = httpClient.get(url) { header(HttpHeaders.Authorization, "Bearer $token") }
            if (!response.status.isSuccess()) return null
            val info = response.body<SessionInfoResponse>()
            SessionInfo(username = info.username, isAdmin = info.isAdmin)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.d(TAG, "Session check failed: ${e.message}")
            null
        }
    }

    /**
     * The server's enabled sign-in providers: empty from a server without the route, null when
     * they could not be loaded (offline, or the server failing), so the caller can try again.
     */
    suspend fun oidcProviders(serverUrl: String): List<OidcPublicProvider>? {
        val url = "${serverUrl.trimEnd('/')}/api/auth/oidc/providers"
        return try {
            val response = httpClient.get(url)
            when {
                response.status == HttpStatusCode.NotFound -> emptyList()
                !response.status.isSuccess() -> null
                else -> response.body<OidcPublicProvidersResponse>().providers
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.d(TAG, "Sign-in providers unavailable: ${e.message}")
            null
        }
    }

    /**
     * Starts a sign-in the server will send back to the app's scheme rather than to the web;
     * [invitation] carries to a signup on an invite-only server, and [loginHint] (the email the
     * visitor typed) to the provider. With [confirm] a person who is signed in shows who they are: the
     * provider asks again, and the answer never leads to a new account.
     */
    suspend fun oidcStart(
        serverUrl: String,
        providerId: String,
        invitation: String? = null,
        loginHint: String? = null,
        confirm: Boolean = false,
    ): OidcStartResult {
        val url = "${serverUrl.trimEnd('/')}/api/auth/oidc/$providerId/start"
        return try {
            val response = httpClient.post(url) {
                contentType(ContentType.Application.Json)
                setBody(
                    OidcStartBody(
                        client = OidcClient.app,
                        confirm = true.takeIf { confirm },
                        invitation = invitation,
                        loginHint = loginHint,
                    ),
                )
            }.body<OidcStartResponse>()
            oidcStartResult(response)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Sign-in start failed: ${e.message}", e)
            OidcStartResult.Error(e.message ?: OIDC_START_FAILED_MESSAGE, requestErrorCode(e))
        }
    }

    /**
     * Starts linking a provider to the account [token] signs in to, answered at the app's scheme;
     * [loginHint] (the email the user typed) goes to the provider.
     */
    suspend fun oidcLinkStart(
        serverUrl: String,
        token: String,
        providerId: String,
        loginHint: String? = null,
    ): OidcStartResult {
        val url = "${serverUrl.trimEnd('/')}/api/account/oidc/$providerId/link/start"
        return try {
            val response = httpClient.post(url) {
                header(HttpHeaders.Authorization, "Bearer $token")
                contentType(ContentType.Application.Json)
                setBody(OidcLinkStartBody(client = OidcClient.app, loginHint = loginHint))
            }.body<OidcStartResponse>()
            oidcStartResult(response)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Link start failed: ${e.message}", e)
            OidcStartResult.Error(e.message ?: OIDC_START_FAILED_MESSAGE, requestErrorCode(e))
        }
    }

    /**
     * Completes a link with the code the browser brought back and the verifier of its start: null
     * when linked, else the error code the settings page shows (already_linked, expired, failed).
     */
    suspend fun oidcLinkComplete(serverUrl: String, token: String, code: String, verifier: String): String? {
        val url = "${serverUrl.trimEnd('/')}/api/account/oidc/link/complete"
        return try {
            val response = httpClient.post(url) {
                header(HttpHeaders.Authorization, "Bearer $token")
                contentType(ContentType.Application.Json)
                setBody(OidcLinkCompleteBody(code = code, verifier = verifier))
            }
            when (response.status) {
                HttpStatusCode.OK -> null
                HttpStatusCode.Conflict -> "already_linked"
                HttpStatusCode.BadRequest -> "expired"
                else -> "failed"
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Link completion failed: ${e.message}", e)
            "failed"
        }
    }

    /** What the provider said about a new user, for the username step; null when the code is no good or the server could not be asked. */
    suspend fun oidcSignupInfo(serverUrl: String, code: String): OidcSignupInfoResponse? {
        val url = "${serverUrl.trimEnd('/')}/api/auth/oidc/signup-info"
        return try {
            val response = httpClient.get(url) { parameter("code", code) }
            if (!response.status.isSuccess()) return null
            response.body<OidcSignupInfoResponse>()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.d(TAG, "Signup details unavailable: ${e.message}")
            null
        }
    }

    /** Creates the account for the provider identity behind [code] and signs in to it. */
    suspend fun oidcSignup(
        serverUrl: String,
        code: String,
        verifier: String,
        username: String,
        displayName: String?,
    ): OidcExchangeResult {
        val url = "${serverUrl.trimEnd('/')}/api/auth/oidc/signup"
        return try {
            val response = httpClient.post(url) {
                contentType(ContentType.Application.Json)
                setBody(
                    OidcSignupBody(code = code, username = username, verifier = verifier, displayName = displayName),
                )
            }.body<OidcLoginResponse>()
            val signedUpAs = response.username
            val token = response.token
            if (response.success && signedUpAs != null && token != null) {
                OidcExchangeResult.Success(username = signedUpAs, token = token)
            } else {
                OidcExchangeResult.Error(response.error ?: OIDC_SIGNUP_FAILED_MESSAGE)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Provider signup failed: ${e.message}", e)
            OidcExchangeResult.Error(e.message ?: OIDC_SIGNUP_FAILED_MESSAGE, requestErrorCode(e))
        }
    }

    /** Trades the code the browser brought back, with the verifier of its start, for a session. */
    suspend fun oidcExchange(serverUrl: String, code: String, verifier: String): OidcExchangeResult {
        val url = "${serverUrl.trimEnd('/')}/api/auth/oidc/exchange"
        return try {
            val response = httpClient.post(url) {
                contentType(ContentType.Application.Json)
                setBody(OidcExchangeBody(code = code, verifier = verifier))
            }.body<OidcLoginResponse>()
            val username = response.username
            val token = response.token
            if (response.success && username != null && token != null) {
                OidcExchangeResult.Success(username = username, token = token)
            } else {
                OidcExchangeResult.Error(response.error ?: OIDC_NOT_STARTED_MESSAGE)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Sign-in exchange failed: ${e.message}", e)
            OidcExchangeResult.Error(e.message ?: OIDC_NOT_STARTED_MESSAGE, requestErrorCode(e))
        }
    }

    companion object {
        fun create(): AuthApi {
            val client = HttpClient(Android) {
                install(ContentNegotiation) {
                    json(appJson)
                }
            }
            return AuthApi(client)
        }
    }
}
