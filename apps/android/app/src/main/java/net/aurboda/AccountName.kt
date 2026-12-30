package net.aurboda

import kotlinx.serialization.Serializable

/** Whose something kept on this phone is. Made by [accountName], which spells one server's address one way. */
@Serializable
data class AccountName(val server_url: String, val username: String)

fun accountName(serverUrl: String, username: String): AccountName =
  AccountName(server_url = checkServerUrl(serverUrl).allowedUrl() ?: serverUrl, username = username)
