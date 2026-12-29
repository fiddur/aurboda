package net.aurboda.ui.screens

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The id a page gives a request, to know its answer by. */
internal val REQUEST_ID_RE = Regex("^[A-Za-z0-9_-]{1,64}$")

/** `OIDC_PROVIDER_ID_RE` in packages/api-spec/src/schemas/oidc.ts. */
internal val PROVIDER_ID_RE = Regex("^[a-z][a-z0-9_-]{1,30}$")

/** `EMAIL_MAX_LENGTH` in packages/api-spec/src/schemas/profile.ts: a login hint is the email typed. */
internal const val MAX_LOGIN_HINT_LENGTH = 254

/** The JSON object an embedded page posted, or null unless it came from the main frame of [baseOrigin]. */
internal fun bridgeMessage(
    data: String?,
    sourceOrigin: String,
    isMainFrame: Boolean,
    baseOrigin: String,
): JsonObject? {
    if (!isMainFrame || !sameOrigin(sourceOrigin, baseOrigin) || data == null) return null
    return runCatching { Json.parseToJsonElement(data) }.getOrNull() as? JsonObject
}

internal fun JsonObject.string(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

/** Absent or null is a null field; a value that is not a string of at most [maxLength] fails the request. */
internal sealed class OptionalField {
    data class Value(val value: String?) : OptionalField()

    data object Invalid : OptionalField()
}

internal fun JsonObject.optionalString(key: String, maxLength: Int): OptionalField =
    when (this[key]) {
        null, JsonNull -> OptionalField.Value(null)
        else ->
            string(key)?.takeIf { it.length <= maxLength }?.let { OptionalField.Value(it.trim().ifEmpty { null }) }
                ?: OptionalField.Invalid
    }
