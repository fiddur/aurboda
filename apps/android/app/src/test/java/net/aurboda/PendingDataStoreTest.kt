package net.aurboda

import kotlinx.serialization.encodeToString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class PendingDataStoreTest {
    @Test
    fun `a metric queued before units decodes without one`() {
        val stored = """
            [{"id":"e1","data":{"type":"metric","payload":{"metric":"weight","value":72.5,"time":"2026-11-01T08:00:00Z"}},
              "created_at":"2026-11-01T08:00:00Z"}]
        """.trimIndent()
        val payload = (appJson.decodeFromString<List<PendingEntry>>(stored).single().data as PendingPayload.Metric).payload
        assertEquals("weight", payload.metric)
        assertNull(payload.unit)
    }

    @Test
    fun `an activity queued before people and comments decodes without them`() {
        val stored = """
            [{"id":"e0","data":{"type":"activity","payload":{"activity_type":"walk","start_time":"2026-11-01T08:00:00Z",
              "notes":"Along the river"}},"created_at":"2026-11-01T08:00:00Z","fail_count":1,"last_error":"offline"}]
        """.trimIndent()
        val payload = (appJson.decodeFromString<List<PendingEntry>>(stored).single().data as PendingPayload.Activity).payload
        assertEquals("Along the river", payload.notes)
        assertNull(payload.people)
        assertNull(payload.comment)
        assertNull(payload.created_activity_id)
    }

    @Test
    fun `an entry queued before refusals decodes as not refused`() {
        val stored = """
            [{"id":"e4","data":{"type":"metric","payload":{"metric":"weight","value":72.5,"time":"2026-11-01T08:00:00Z"}},
              "created_at":"2026-11-01T08:00:00Z","fail_count":3,"last_error":"Server returned 400 Bad Request"}]
        """.trimIndent()
        assertFalse(appJson.decodeFromString<List<PendingEntry>>(stored).single().refused)
    }

    @Test
    fun `an entry queued before accounts were named decodes without one`() {
        val stored = """
            [{"id":"e6","data":{"type":"metric","payload":{"metric":"weight","value":72.5,"time":"2026-11-01T08:00:00Z"}},
              "created_at":"2026-11-01T08:00:00Z","fail_count":0,"refused":false}]
        """.trimIndent()
        assertNull(appJson.decodeFromString<List<PendingEntry>>(stored).single().account)
    }

    @Test
    fun `other accounts are named with how much waits for them, not with what`() {
        val metric = PendingPayload.Metric(PendingMetricPayload(metric = "weight", value = 72.5, time = "2026-11-01T08:00:00Z"))
        val aliceAtHome = accountName("http://192.168.1.5:8080", "alice")
        val queue = listOf(alice.account, carol.account, aliceAtHome, alice.account)
            .map { PendingEntry(data = metric, created_at = "2026-11-01T08:00:00Z", account = it) }

        assertEquals(
            listOf(WaitingEntries(alice.account, 2), WaitingEntries(aliceAtHome, 1)),
            waitingForOthers(queue, emptyList(), emptyMap(), carol.account),
        )
        val dave = accountName("https://aurboda.example", "dave")
        val erin = accountName("https://aurboda.example", "erin")
        assertEquals(
            listOf(WaitingEntries(alice.account, 3, 40), WaitingEntries(aliceAtHome, 1), WaitingEntries(dave, 1), WaitingEntries(erin, 0, 2)),
            waitingForOthers(
                queue,
                listOf(alice.account, dave, carol.account),
                mapOf(erin to 2, alice.account to 40, carol.account to 7),
                carol.account,
            ),
        )
        assertEquals(
            "2 entries wait for alice on aurboda.example. They can be sent once alice signs in there on this phone.",
            waitingEntriesText(WaitingEntries(alice.account, 2)),
        )
        assertEquals(
            "1 entry waits for alice on http://192.168.1.5:8080. It can be sent once alice signs in there on this phone.",
            waitingEntriesText(WaitingEntries(aliceAtHome, 1)),
        )
        assertEquals(
            "The widget settings of alice on http://192.168.1.5:8080 are still on this phone.",
            waitingEntriesText(WaitingEntries(aliceAtHome, 0)),
        )
        assertEquals(
            "1 entry and 40 sensor readings wait for alice on aurboda.example. They can be sent once alice signs in there on this phone.",
            waitingEntriesText(WaitingEntries(alice.account, 1, 40)),
        )
        assertEquals(
            "1 sensor reading waits for alice on aurboda.example. It can be sent once alice signs in there on this phone.",
            waitingEntriesText(WaitingEntries(alice.account, 0, 1)),
        )
    }

    @Test
    fun `a refused entry survives the queue`() {
        val entry = PendingEntry(
            id = "e5",
            data = PendingPayload.Metric(PendingMetricPayload(metric = "strength_score", value = 3.0, time = "2026-11-01T08:00:00Z")),
            created_at = "2026-11-01T08:00:00Z",
            fail_count = 1,
            last_error = "\"strength_score\" is calculated by Aurboda and cannot be written.",
            refused = true,
            account = alice.account,
        )
        assertEquals(entry, appJson.decodeFromString<List<PendingEntry>>(appJson.encodeToString(listOf(entry))).single())
    }

    @Test
    fun `a sync sends only the entries the server has not refused`() {
        val metric = PendingPayload.Metric(PendingMetricPayload(metric = "weight", value = 72.5, time = "2026-11-01T08:00:00Z"))
        val failed = PendingEntry(id = "a", data = metric, created_at = "2026-11-01T08:00:00Z", fail_count = 2, account = alice.account)
        val refused = PendingEntry(id = "b", data = metric, created_at = "2026-11-01T08:00:00Z", fail_count = 1, refused = true, account = alice.account)
        val fresh = PendingEntry(id = "c", data = metric, created_at = "2026-11-01T08:00:00Z", account = alice.account)
        assertEquals(PendingQueue(toSend = listOf(failed, fresh), refused = 1), pendingQueueOf(listOf(failed, refused, fresh)))
        assertEquals(PendingQueue(toSend = emptyList(), refused = 0), pendingQueueOf(emptyList()))
    }

    @Test
    fun `a failed attempt records the server's verdict on the entry`() {
        val metric = PendingPayload.Metric(PendingMetricPayload(metric = "weight", value = 72.5, time = "2026-11-01T08:00:00Z"))
        val fresh = PendingEntry(id = "a", data = metric, created_at = "2026-11-01T08:00:00Z", account = alice.account)

        val refused = fresh.failedWith("Out of range", 400)
        assertEquals(fresh.copy(fail_count = 1, last_error = "Out of range", refused = true), refused)
        assertEquals(fresh.copy(fail_count = 1, last_error = "offline"), fresh.failedWith("offline", null))

        assertEquals(refused.copy(fail_count = 2), refused.failedWith("offline", null))
        assertEquals(
            refused.copy(fail_count = 2, last_error = "Server returned 500", refused = false),
            refused.failedWith("Server returned 500", 500),
        )
    }

    @Test
    fun `the idle message names the entries left for the user`() {
        assertEquals("No queued entries", idlePendingDataMessage(0))
        assertEquals("1 entry needs attention", idlePendingDataMessage(1))
        assertEquals("2 entries need attention", idlePendingDataMessage(2))
    }

    @Test
    fun `a metric's unit survives the queue`() {
        val entry = PendingEntry(
            id = "e2",
            data = PendingPayload.Metric(PendingMetricPayload(metric = "ldl", value = 120.0, time = "2026-11-01T08:00:00Z", unit = "mg/dL")),
            created_at = "2026-11-01T08:00:00Z",
            account = alice.account,
        )
        val decoded = appJson.decodeFromString<List<PendingEntry>>(appJson.encodeToString(listOf(entry))).single()
        assertEquals(entry, decoded)
    }

    @Test
    fun `a metric without a unit is stored without the key`() {
        val entry = PendingEntry(
            id = "e3",
            data = PendingPayload.Metric(PendingMetricPayload(metric = "weight", value = 72.5, time = "2026-11-01T08:00:00Z")),
            created_at = "2026-11-01T08:00:00Z",
            account = alice.account,
        )
        assertFalse(appJson.encodeToString(listOf(entry)).contains("\"unit\""))
    }

    @Test
    fun `a flush that adopted a catalogue entry marks its in-use list stale`() {
        val activity = { type: String ->
            PendingPayload.Activity(PendingActivityPayload(activity_type = type, start_time = "2026-11-01T08:00:00Z"))
        }
        val metric = { name: String ->
            PendingPayload.Metric(PendingMetricPayload(metric = name, value = 1.0, time = "2026-11-01T08:00:00Z"))
        }
        val types = listOf(ActivityTypeDefinition(name = "sleep", displayName = "Sleep"))
        val typeCatalog = listOf(CatalogActivityType(name = "yoga", displayName = "Yoga"))
        val metricCatalog = listOf(
            CatalogMetric(name = "ldl", displayName = "LDL", unit = "mg/dL", inUse = false),
            CatalogMetric(name = "hdl", displayName = "HDL", unit = "mg/dL", inUse = true),
        )
        assertEquals(
            CatalogAdoptions(activityTypes = true, metrics = true),
            catalogAdoptions(listOf(activity("yoga"), metric("ldl")), types, typeCatalog, metricCatalog),
        )
        assertEquals(
            CatalogAdoptions(activityTypes = false, metrics = false),
            catalogAdoptions(
                listOf(activity("sleep"), activity("custom_thing"), metric("hdl"), metric("weight")),
                types,
                typeCatalog,
                metricCatalog,
            ),
        )
    }
}
