package net.aurboda

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class ActivityWatchAckTest {
  @Test fun requiresCompletedImport() {
    val failed = AurbodaAwSyncResult("error", 0, "phone", "database unavailable")
    assertEquals("database unavailable", AurbodaAwSyncResponse(true, failed).rejection())
    assertNotNull(AurbodaAwSyncResponse(true).rejection())
    assertNotNull(AurbodaAwSyncResponse(false).rejection())
    assertNull(AurbodaAwSyncResponse(true, failed.copy(status = "success", error = null)).rejection())
  }
}
