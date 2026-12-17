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
