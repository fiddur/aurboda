package net.aurboda

sealed class HandbackDecision {
    data class Accept(val username: String, val isAdmin: Boolean) : HandbackDecision()
    data class Reject(val reason: String) : HandbackDecision()
}

/**
 * Whether to keep a token an embedded page handed back: only one the server accepts, and, while
 * signed in as [signedInAs], only one for that same account, so a page cannot switch the app into
 * another account. [signedInAs] null: logged out, any verified account is taken.
 */
suspend fun verifyHandedBackToken(
    authApi: AuthApi,
    serverUrl: String,
    token: String,
    signedInAs: String?,
): HandbackDecision {
    val info = authApi.sessionInfo(serverUrl, token)
        ?: return HandbackDecision.Reject("The server did not accept the token")
    if (signedInAs != null && info.username != signedInAs) {
        return HandbackDecision.Reject("The token is for another account")
    }
    return HandbackDecision.Accept(username = info.username, isAdmin = info.isAdmin)
}

/**
 * Stores a token a signed-in page handed back once the server has confirmed it. When the stored
 * credentials changed while the check was out, it is checked again against the new ones: a renewed
 * token must give way to it, since the page's action may have ended that one, while a sign-out or a
 * later token must not.
 *
 * @return why the token was refused, or null when it was stored or nobody is signed in any more.
 */
suspend fun takeHandedBackToken(
    authApi: AuthApi,
    token: String,
    credentials: () -> CredentialsManager.Credentials?,
    store: (CredentialsManager.Credentials, HandbackDecision.Accept) -> Unit,
): String? {
    while (true) {
        val signedIn = credentials() ?: return null
        if (signedIn.authToken == token) return null
        when (val decision = verifyHandedBackToken(authApi, signedIn.serverUrl, token, signedInAs = signedIn.username)) {
            is HandbackDecision.Reject -> return decision.reason
            is HandbackDecision.Accept ->
                if (credentials() == signedIn) {
                    store(signedIn, decision)
                    return null
                }
        }
    }
}
