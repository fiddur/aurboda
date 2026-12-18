package net.aurboda

import android.content.Context
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.atomic.AtomicInteger

/**
 * A software authenticator in place of Credential Manager's prompt, which an emulator without a
 * signed-in password manager cannot answer: an ES256 key and a `none` attestation for the options'
 * RP ID, with client data for [origin], the origin the backend of the run expects.
 */
class SoftwarePasskeyCreator(private val origin: String) : PasskeyCreator {
  private val calls = AtomicInteger(0)

  val callCount: Int get() = calls.get()

  override suspend fun create(context: Context, requestJson: String): String {
    calls.incrementAndGet()
    val options = JSONObject(requestJson)
    val challenge = options.getString("challenge")
    val rpId = options.getJSONObject("rp").getString("id")

    val generator = KeyPairGenerator.getInstance("EC")
    generator.initialize(ECGenParameterSpec("secp256r1"))
    val publicKey = generator.generateKeyPair().public as ECPublicKey
    val credentialId = ByteArray(16).also { SecureRandom().nextBytes(it) }

    val coseKey = Cbor().apply {
      map(5)
      int(1); int(2)
      int(3); int(-7)
      int(-1); int(1)
      int(-2); bytes(coordinate(publicKey.w.affineX))
      int(-3); bytes(coordinate(publicKey.w.affineY))
    }.toByteArray()

    val authData = ByteArrayOutputStream().apply {
      write(sha256(rpId.toByteArray(Charsets.UTF_8)))
      write(FLAGS_UP_UV_AT)
      write(ByteArray(4))
      write(ByteArray(16))
      write(credentialId.size shr 8)
      write(credentialId.size and 0xff)
      write(credentialId)
      write(coseKey)
    }.toByteArray()

    val attestationObject = Cbor().apply {
      map(3)
      text("fmt"); text("none")
      text("attStmt"); map(0)
      text("authData"); bytes(authData)
    }.toByteArray()

    val clientData = JSONObject()
      .put("type", "webauthn.create")
      .put("challenge", challenge)
      .put("origin", origin)
      .put("crossOrigin", false)
      .toString()

    val id = base64Url(credentialId)
    return JSONObject()
      .put("id", id)
      .put("rawId", id)
      .put("type", "public-key")
      .put("authenticatorAttachment", "platform")
      .put(
        "response",
        JSONObject()
          .put("clientDataJSON", base64Url(clientData.toByteArray(Charsets.UTF_8)))
          .put("attestationObject", base64Url(attestationObject))
          .put("transports", JSONArray().put("internal")),
      )
      .put("clientExtensionResults", JSONObject())
      .toString()
  }

  /** The few CBOR items a `none` attestation needs: small ints, short strings and maps. */
  private class Cbor {
    private val out = ByteArrayOutputStream()

    private fun head(major: Int, length: Int) {
      when {
        length < 24 -> out.write((major shl 5) or length)
        length < 0x100 -> {
          out.write((major shl 5) or 24)
          out.write(length)
        }
        else -> {
          out.write((major shl 5) or 25)
          out.write(length shr 8)
          out.write(length and 0xff)
        }
      }
    }

    fun int(value: Int) = if (value >= 0) head(0, value) else head(1, -1 - value)

    fun bytes(value: ByteArray) {
      head(2, value.size)
      out.write(value)
    }

    fun text(value: String) {
      val encoded = value.toByteArray(Charsets.UTF_8)
      head(3, encoded.size)
      out.write(encoded)
    }

    fun map(size: Int) = head(5, size)

    fun toByteArray(): ByteArray = out.toByteArray()
  }

  private companion object {
    const val FLAGS_UP_UV_AT = 0x45

    fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    /** A P-256 coordinate as 32 bytes, big-endian: without BigInteger's sign byte, left-padded. */
    fun coordinate(value: BigInteger): ByteArray {
      val raw = value.toByteArray().let { if (it.size > 32) it.copyOfRange(it.size - 32, it.size) else it }
      return ByteArray(32 - raw.size) + raw
    }

    fun base64Url(data: ByteArray): String =
      Base64.encodeToString(data, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
  }
}
