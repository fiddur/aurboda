package net.aurboda

import kotlinx.serialization.Serializable

/** Whose something kept on this phone is. Made by [accountName], which spells one server's address one way. */
@Serializable
data class AccountName(val server_url: String, val username: String)

fun accountName(serverUrl: String, username: String): AccountName =
  AccountName(server_url = checkServerUrl(serverUrl).allowedUrl() ?: serverUrl, username = username)

/** What the keys of [account]'s own things begin with, in a store that several accounts share. */
internal fun nameOf(account: AccountName): String = "${account.server_url}/${account.username}"

/** The other way round. A user name has no slash. */
internal fun accountOf(name: String): AccountName = AccountName(name.substringBeforeLast('/'), name.substringAfterLast('/'))
