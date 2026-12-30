package net.aurboda

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AddWhenTest {
  private val minute = 60_000L
  private val now = 1_780_000_000_000L

  @Test
  fun `the button label follows the When choice`() {
    assertEquals("Start timer", addSubmitLabel(AddWhen.Now, submitting = false))
    assertEquals("Starting...", addSubmitLabel(AddWhen.Now, submitting = true))
    assertEquals("Add activity", addSubmitLabel(AddWhen.Earlier, submitting = false))
    assertEquals("Adding...", addSubmitLabel(AddWhen.Earlier, submitting = true))
    assertEquals("Add activity", addSubmitLabel(AddWhen.Moment, submitting = false))
    assertEquals("Adding...", addSubmitLabel(AddWhen.Moment, submitting = true))
  }

  @Test
  fun `the length reads in minutes and hours`() {
    assertEquals("0 min", addLengthLabel(now, now))
    assertEquals("45 min", addLengthLabel(now, now + 45 * minute))
    assertEquals("1 h", addLengthLabel(now, now + 60 * minute))
    assertEquals("1 h 15 min", addLengthLabel(now, now + 75 * minute))
    assertEquals("26 h 1 min", addLengthLabel(now, now + (26 * 60 + 1) * minute))
  }

  @Test
  fun `the length is null when the end is before the start`() {
    assertNull(addLengthLabel(now, now - minute))
  }

  @Test
  fun `the earlier default is an hour`() {
    assertEquals(60 * minute, ADD_EARLIER_DEFAULT_MILLIS)
  }

  @Test
  fun `each When choice sends its own times`() {
    val start = now - 90 * minute
    val end = now - 30 * minute
    val moment = now - 10 * minute
    assertEquals(now to null, addActivityTimes(AddWhen.Now, now, start, end, moment))
    assertEquals(start to end, addActivityTimes(AddWhen.Earlier, now, start, end, moment))
    assertEquals(moment to null, addActivityTimes(AddWhen.Moment, now, start, end, moment))
  }

  @Test
  fun `a picked type gets the mode last used for it, else Starting now`() {
    val stored = mapOf("coffee" to AddWhen.Moment)
    assertEquals(AddWhen.Moment, whenModeFor("coffee", stored, pickedByHand = false, current = AddWhen.Now))
    assertEquals(AddWhen.Now, whenModeFor("run", stored, pickedByHand = false, current = AddWhen.Moment))
  }

  @Test
  fun `a mode chosen by hand is kept when a type is picked`() {
    val stored = mapOf("coffee" to AddWhen.Moment)
    assertEquals(AddWhen.Earlier, whenModeFor("coffee", stored, pickedByHand = true, current = AddWhen.Earlier))
    assertEquals(AddWhen.Earlier, whenModeFor("run", stored, pickedByHand = true, current = AddWhen.Earlier))
  }

  @Test
  fun `the stored modes come back as they were`() {
    val modes = mapOf("coffee" to AddWhen.Moment, "run" to AddWhen.Earlier, "meditation" to AddWhen.Now)
    assertEquals(modes, decodeWhenModes(encodeWhenModes(modes)))
  }

  @Test
  fun `nothing or something else stored gives no modes`() {
    listOf(null, "", "{", "null", "3", "[\"Now\"]").forEach { stored ->
      assertEquals(emptyMap<String, AddWhen>(), decodeWhenModes(stored))
    }
  }

  @Test
  fun `a stored mode that does not exist is left out`() {
    assertEquals(
      mapOf("coffee" to AddWhen.Moment),
      decodeWhenModes("""{"coffee":"Moment","run":"Later","walk":7,"swim":null,"row":{}}"""),
    )
  }

  @Test
  fun `withInProgress marks the data running and keeps what the form had`() {
    assertEquals(buildJsonObject { put("in_progress", true) }, withInProgress(null))
    val data = buildJsonObject { put("mood", 3) }
    assertEquals(
      buildJsonObject {
        put("mood", 3)
        put("in_progress", true)
      },
      withInProgress(data),
    )
  }

  @Test
  fun `in_progress survives the request body though no schema declares it`() {
    val payload = PendingActivityPayload(
      activity_type = "meditation",
      start_time = "2026-11-01T08:00:00Z",
      data = withInProgress(buildJsonObject { put("mood", "3") }),
    )
    val types = listOf(
      ActivityTypeDefinition(
        name = "meditation",
        displayName = "Meditation",
        dataSchema = DataSchemaDefinition(fields =listOf(DataFieldDefinition(name = "mood", type = "number"))),
      ),
    )
    val body = payload.toAddActivityBody(types, "e1")
    assertEquals(JsonPrimitive(true), body.data?.get("in_progress"))
    assertEquals(JsonPrimitive(3), body.data?.get("mood"))
    assertNull(body.endTime)
  }
}
