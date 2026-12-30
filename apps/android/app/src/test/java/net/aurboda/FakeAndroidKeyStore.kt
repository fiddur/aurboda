package net.aurboda

import android.security.keystore.KeyGenParameterSpec
import androidx.security.crypto.MasterKey
import java.io.InputStream
import java.io.OutputStream
import java.security.Key
import java.security.KeyStore
import java.security.KeyStoreSpi
import java.security.Provider
import java.security.SecureRandom
import java.security.Security
import java.security.cert.Certificate
import java.security.spec.AlgorithmParameterSpec
import java.util.Date
import java.util.Enumeration
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.KeyGenerator
import javax.crypto.KeyGeneratorSpi
import javax.crypto.SecretKey

private const val NAME = "AndroidKeyStore"

private val aesKeys = ConcurrentHashMap<String, SecretKey>()

/** Robolectric has no Android Keystore. With this one, which holds AES keys in memory, [CredentialsManager] works in a unit test. */
fun installFakeAndroidKeyStore() {
  if (Security.getProvider(NAME) == null) Security.addProvider(FakeAndroidKeyStore())
}

/** What the encrypted store holds can no longer be read. */
fun loseMasterKey() = KeyStore.getInstance(NAME).apply { load(null) }.deleteEntry(MasterKey.DEFAULT_MASTER_KEY_ALIAS)

@Suppress("DEPRECATION")
private class FakeAndroidKeyStore : Provider(NAME, 1.0, "AES keys in memory") {
  init {
    put("KeyStore.$NAME", InMemoryKeyStore::class.java.name)
    put("KeyGenerator.AES", InMemoryKeyGenerator::class.java.name)
  }
}

class InMemoryKeyGenerator : KeyGeneratorSpi() {
  private var alias = ""

  override fun engineInit(params: AlgorithmParameterSpec, random: SecureRandom?) {
    alias = (params as KeyGenParameterSpec).keystoreAlias
  }

  override fun engineInit(random: SecureRandom?) = Unit

  override fun engineInit(keysize: Int, random: SecureRandom?) = Unit

  override fun engineGenerateKey(): SecretKey =
    KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also { aesKeys[alias] = it }
}

class InMemoryKeyStore : KeyStoreSpi() {
  override fun engineLoad(stream: InputStream?, password: CharArray?) = Unit

  override fun engineGetKey(alias: String, password: CharArray?): Key? = aesKeys[alias]

  override fun engineContainsAlias(alias: String) = aesKeys.containsKey(alias)

  override fun engineIsKeyEntry(alias: String) = aesKeys.containsKey(alias)

  override fun engineDeleteEntry(alias: String) {
    aesKeys.remove(alias)
  }

  override fun engineAliases(): Enumeration<String> = aesKeys.keys()

  override fun engineSize() = aesKeys.size

  override fun engineIsCertificateEntry(alias: String) = false

  override fun engineGetCertificate(alias: String): Certificate? = null

  override fun engineGetCertificateChain(alias: String): Array<Certificate>? = null

  override fun engineGetCertificateAlias(cert: Certificate): String? = null

  override fun engineGetCreationDate(alias: String): Date? = null

  override fun engineStore(stream: OutputStream?, password: CharArray?) = Unit

  override fun engineSetKeyEntry(alias: String, key: Key, password: CharArray?, chain: Array<Certificate>?) = Unit

  override fun engineSetKeyEntry(alias: String, key: ByteArray, chain: Array<Certificate>?) = Unit

  override fun engineSetCertificateEntry(alias: String, cert: Certificate) = Unit
}
