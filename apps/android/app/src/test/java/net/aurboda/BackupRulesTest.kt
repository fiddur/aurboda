package net.aurboda

import org.junit.Assert.assertEquals
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

class BackupRulesTest {
  private fun excludedPrefs(file: String, section: String): List<String> {
    val document = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File("src/main/res/xml/$file"))
    val excludes = (document.getElementsByTagName(section).item(0) as Element).getElementsByTagName("exclude")
    return (0 until excludes.length)
      .map { excludes.item(it) as Element }
      .filter { it.getAttribute("domain") == "sharedpref" }
      .map { it.getAttribute("path") }
      .sorted()
  }

  private val secrets = listOf("ActivityWatchLocalSecrets.xml", "AurbodaSecurePrefs.xml")
  private val secretsAndPendingData =
    (secrets + listOf("PendingDataStore.xml", "PhoneSensors.xml", "activity_timers.xml")).sorted()

  @Test
  fun `a backup on Android 11 and older leaves out the secrets and the data still to upload`() {
    assertEquals(secretsAndPendingData, excludedPrefs("backup_rules.xml", "full-backup-content"))
  }

  @Test
  fun `a cloud backup leaves out the secrets and the data still to upload`() {
    assertEquals(secretsAndPendingData, excludedPrefs("data_extraction_rules.xml", "cloud-backup"))
  }

  @Test
  fun `a device transfer leaves out the secrets and carries the data still to upload`() {
    assertEquals(secrets, excludedPrefs("data_extraction_rules.xml", "device-transfer"))
  }
}
