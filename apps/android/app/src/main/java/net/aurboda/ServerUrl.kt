package net.aurboda

import java.net.URI

/** What a typed server address may be used for; `url` is the normalised address to store and call. */
sealed interface ServerUrlCheck {
    data class Encrypted(val url: String) : ServerUrlCheck

    /** `http://` on this device ([loopback]) or on an address only a private network has. */
    data class LocalUnencrypted(val url: String, val loopback: Boolean) : ServerUrlCheck

    data object PublicUnencrypted : ServerUrlCheck

    data object Invalid : ServerUrlCheck
}

const val PUBLIC_UNENCRYPTED_MESSAGE =
    "This address is not encrypted. Use https://, or an address on your own network."
const val LOCAL_UNENCRYPTED_MESSAGE =
    "Not encrypted: others on this network can read your password and data. Use only on a network you trust."

/**
 * Checks a typed server address without looking anything up. No scheme means `https://`; `http://`
 * is accepted only for a host that is local by its name or address.
 */
fun checkServerUrl(input: String): ServerUrlCheck {
    val typed = input.trim()
    val uri = runCatching { URI(if ("://" in typed) typed else "https://$typed") }.getOrNull()
        ?: return ServerUrlCheck.Invalid
    val scheme = uri.scheme?.lowercase()
    val host = uri.host?.lowercase()
    val authority = uri.rawAuthority?.lowercase()
    if (host.isNullOrEmpty() || authority == null || authority.endsWith(':') || uri.rawUserInfo != null) {
        return ServerUrlCheck.Invalid
    }
    val url = "$scheme://$authority${uri.rawPath.orEmpty().trimEnd('/')}"
    val loopback = isLoopbackHost(host)
    return when {
        scheme == "https" -> ServerUrlCheck.Encrypted(url)
        scheme != "http" -> ServerUrlCheck.Invalid
        loopback || isPrivateHost(host) -> ServerUrlCheck.LocalUnencrypted(url, loopback)
        else -> ServerUrlCheck.PublicUnencrypted
    }
}

/** The address to use for the server, or null when it is refused. */
fun ServerUrlCheck.allowedUrl(): String? = when (this) {
    is ServerUrlCheck.Encrypted -> url
    is ServerUrlCheck.LocalUnencrypted -> url
    ServerUrlCheck.PublicUnencrypted, ServerUrlCheck.Invalid -> null
}

/** What to say under the server address field, or null for nothing. */
fun ServerUrlCheck.message(): String? = when (this) {
    is ServerUrlCheck.LocalUnencrypted -> if (loopback) null else LOCAL_UNENCRYPTED_MESSAGE
    ServerUrlCheck.PublicUnencrypted -> PUBLIC_UNENCRYPTED_MESSAGE
    is ServerUrlCheck.Encrypted, ServerUrlCheck.Invalid -> null
}

private val LOCAL_SUFFIXES = listOf(".local", ".lan", ".internal", ".home.arpa")

// A browser reads a host ending in such a label as an IPv4 address: http://134744072 is 8.8.8.8.
private val NUMERIC_LABEL = Regex("[0-9]+|0x[0-9a-f]*")

private fun isLoopbackHost(host: String): Boolean =
    host == "localhost" ||
        host.endsWith(".localhost") ||
        ipv4Octets(host)?.first() == 127 ||
        isIpv6Loopback(host)

private fun isPrivateHost(host: String): Boolean {
    val octets = ipv4Octets(host)
    return when {
        octets != null -> isPrivateIpv4(octets[0], octets[1])
        host.startsWith("[") -> isPrivateIpv6(host)
        NUMERIC_LABEL.matches(host.substringAfterLast('.')) -> false
        else -> '.' !in host || LOCAL_SUFFIXES.any { host.endsWith(it) }
    }
}

/** Null for a name, and for an octet with a leading zero, which a browser reads as octal. */
private fun ipv4Octets(host: String): List<Int>? {
    val octets = host.split('.').mapNotNull { part ->
        part.toIntOrNull()?.takeIf { it in 0..255 && it.toString() == part }
    }
    return octets.takeIf { it.size == 4 && it.joinToString(".") == host }
}

private fun isPrivateIpv4(first: Int, second: Int): Boolean =
    first == 10 ||
        (first == 172 && second in 16..31) ||
        (first == 192 && second == 168) ||
        (first == 169 && second == 254) ||
        (first == 100 && second in 64..127)

private fun ipv6Groups(host: String): List<String> =
    host.removeSurrounding("[", "]").substringBefore('%').split(':')

/** `::1` in any spelling: every group zero or left out, then a one. The syntax is [URI]'s to check. */
private fun isIpv6Loopback(host: String): Boolean {
    if (!host.startsWith("[")) return false
    val groups = ipv6Groups(host)
    return groups.last().toIntOrNull(16) == 1 &&
        groups.dropLast(1).all { it.isEmpty() || it.toIntOrNull(16) == 0 }
}

/** `fc00::/7` or `fe80::/10`. */
private fun isPrivateIpv6(host: String): Boolean {
    val first = ipv6Groups(host).first().toIntOrNull(16) ?: return false
    return (first and 0xfe00) == 0xfc00 || (first and 0xffc0) == 0xfe80
}
