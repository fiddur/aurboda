package net.aurboda.widget

import net.aurboda.api.models.Challenge
import net.aurboda.api.models.ChallengeAggregation
import net.aurboda.api.models.ChallengeEffectiveBucketSize
import net.aurboda.api.models.ChallengeBucketSize
import net.aurboda.api.models.ChallengeParticipation
import net.aurboda.api.models.ChallengeSourceType
import net.aurboda.api.models.ChallengeSpecOutput
import net.aurboda.api.models.ChallengeStanding
import net.aurboda.api.models.ChartDataBucket
import net.aurboda.api.models.DiscoveredChallenge
import net.aurboda.api.models.ShareVisibility
import net.aurboda.parseChallengeUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class ChallengeWidgetModelTest {
    private val spec =
        ChallengeSpecOutput(
            aggregation = ChallengeAggregation.sum,
            bucketSize = ChallengeBucketSize.auto,
            pattern = "steps",
            sourceType = ChallengeSourceType.metric,
            unit = "steps",
        )

    private fun hosted(name: String, url: String) =
        Challenge(
            createdAt = "2026-07-30T00:00:00.000Z",
            endTs = "2026-08-31T22:00:00.000Z",
            id = "c-$name",
            name = name,
            shareUrl = url,
            slug = name,
            spec = spec,
            startTs = "2026-07-31T22:00:00.000Z",
            timezone = "Europe/Stockholm",
            updatedAt = "2026-07-30T00:00:00.000Z",
            visibility = ShareVisibility.public,
        )

    private fun joined(name: String, url: String, status: ChallengeParticipation.Status = ChallengeParticipation.Status.active) =
        ChallengeParticipation(
            challengeUrl = url,
            createdAt = "2026-07-30T00:00:00.000Z",
            endTs = "2026-08-31T22:00:00.000Z",
            hostIdentity = "https://other.example/u/host",
            id = "p-$name",
            name = name,
            spec = spec,
            startTs = "2026-07-31T22:00:00.000Z",
            status = status,
            timezone = "Europe/Stockholm",
        )

    private fun standing(
        name: String,
        identity: String,
        buckets: List<Pair<String, Double>>,
        status: ChallengeStanding.Status = ChallengeStanding.Status.active,
        joinOrder: Int? = null,
    ) = ChallengeStanding(
        buckets = buckets.map { (start, v) -> ChartDataBucket(bucketStart = start, value = v) },
        displayName = name,
        identityBaseUrl = identity,
        joinOrder = joinOrder,
        lastUpdated = null,
        stale = false,
        status = status,
        total = buckets.sumOf { it.second },
    )

    @Test
    fun `parseChallengeUrl splits base, username and slug`() {
        val parsed = parseChallengeUrl("https://aurboda.net/u/fiddur/august-steppers")
        assertEquals("https://aurboda.net", parsed?.base)
        assertEquals("fiddur", parsed?.username)
        assertEquals("august-steppers", parsed?.slug)
    }

    @Test
    fun `parseChallengeUrl keeps an instance sub-path and ignores a trailing slash`() {
        val parsed = parseChallengeUrl("https://host.example/aurboda/u/anna/walk/")
        assertEquals("https://host.example/aurboda", parsed?.base)
        assertEquals("anna", parsed?.username)
        assertEquals("walk", parsed?.slug)
    }

    @Test
    fun `parseChallengeUrl rejects non-challenge URLs`() {
        assertNull(parseChallengeUrl("https://aurboda.net/challenges"))
        assertNull(parseChallengeUrl("https://aurboda.net/u/fiddur"))
        assertNull(parseChallengeUrl("/u/fiddur/slug"))
    }

    @Test
    fun `challengeDeepLinkPath is site-relative on the own instance and absolute elsewhere`() {
        assertEquals(
            "/u/fiddur/august-steppers",
            challengeDeepLinkPath("https://aurboda.net/", "https://aurboda.net/u/fiddur/august-steppers"),
        )
        assertEquals(
            "https://other.example/u/anna/walk",
            challengeDeepLinkPath("https://aurboda.net", "https://other.example/u/anna/walk"),
        )
        // Signed out: still an absolute link rather than a wrong relative one.
        assertEquals("https://aurboda.net/u/fiddur/x", challengeDeepLinkPath(null, "https://aurboda.net/u/fiddur/x"))
    }

    @Test
    fun `challengeJoinConfirmPath is the own instance's join page, asking for a click first`() {
        assertEquals(
            "/challenges/join?challenge=https%3A%2F%2Fother.example%2Fu%2Fanna%2Fwalk&confirm=1",
            challengeJoinConfirmPath("https://other.example/u/anna/walk"),
        )
        // The whole share URL is one query value, its own query and spaces included.
        assertEquals(
            "/challenges/join?challenge=https%3A%2F%2Fother.example%2Fu%2Fanna%2Fa%20b%3Fx%3D1%26y%3D2&confirm=1",
            challengeJoinConfirmPath("https://other.example/u/anna/a b?x=1&y=2"),
        )
    }

    @Test
    fun `challengePicks lists hosted first, then active joined only`() {
        val picks =
            challengePicks(
                hosted = listOf(hosted("mine", "https://aurboda.net/u/me/mine")),
                joined =
                    listOf(
                        joined("theirs", "https://other.example/u/anna/theirs"),
                        joined("left", "https://other.example/u/anna/left", ChallengeParticipation.Status.withdrawn),
                    ),
            )
        assertEquals(listOf("mine", "theirs"), picks.map { it.name })
        assertEquals(listOf(true, false), picks.map { it.hosted })
        assertEquals("steps · sum", picks[0].detail)
    }

    @Test
    fun `a pick's summary carries the unit, window and zone the widget renders with`() {
        val pick = challengePicks(listOf(hosted("mine", "https://aurboda.net/u/me/mine")), emptyList()).single()
        val s = pick.summary()
        assertEquals("mine", s.name)
        assertEquals("steps", s.unit)
        assertEquals(ChallengeAggregation.sum, s.aggregation)
        assertEquals("Europe/Stockholm", s.timezone)
        assertEquals(parseInstantMillis("2026-07-31T22:00:00.000Z"), s.startMillis)
        assertEquals(parseInstantMillis("2026-08-31T22:00:00.000Z"), s.endMillis)
    }

    private fun pick(name: String, startTs: String, endTs: String, url: String = "https://aurboda.net/u/me/$name") =
        challengePicks(listOf(hosted(name, url).copy(startTs = startTs, endTs = endTs)), emptyList()).single()

    private val ongoing = pick("ongoing", "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z")
    private val ongoingEndsSooner = pick("sooner", "2026-08-15T00:00:00Z", "2026-09-15T00:00:00Z")
    private val upcoming = pick("upcoming", "2026-10-05T00:00:00Z", "2026-11-01T00:00:00Z")
    private val upcomingLater = pick("later", "2026-11-05T00:00:00Z", "2026-12-01T00:00:00Z")
    private val over = pick("over", "2026-08-01T00:00:00Z", "2026-09-01T00:00:00Z")
    private val now = parseInstantMillis("2026-09-07T12:00:00Z")

    @Test
    fun `nextChallengePick prefers the running challenge ending soonest, then the soonest upcoming`() {
        assertEquals("sooner", nextChallengePick(listOf(upcoming, ongoing, ongoingEndsSooner, over), now)?.name)
        assertEquals("ongoing", nextChallengePick(listOf(upcomingLater, ongoing, upcoming), now)?.name)
        assertEquals("upcoming", nextChallengePick(listOf(upcomingLater, upcoming, over), now)?.name)
        assertNull(nextChallengePick(listOf(over), now))
        assertNull(nextChallengePick(emptyList(), now))
    }

    @Test
    fun `widgetTarget keeps a running, upcoming or freshly finished challenge`() {
        val picks = listOf(ongoing, upcoming, over)
        assertEquals(WidgetTarget.Keep(ongoing), widgetTarget(ongoing.url, picks, now))
        assertEquals(WidgetTarget.Keep(upcoming), widgetTarget("${upcoming.url}/", picks, now))
        // Ended 2026-09-01T00:00Z: 23 hours later the result banner is still up.
        val dayAfterEnd = parseInstantMillis("2026-09-01T23:00:00Z")
        assertEquals(WidgetTarget.Keep(over), widgetTarget(over.url, picks, dayAfterEnd))
    }

    @Test
    fun `widgetTarget moves a widget on a day after its challenge ended, and at once when the challenge is gone`() {
        assertEquals(WidgetTarget.Advance(ongoing), widgetTarget(over.url, listOf(ongoing, upcoming, over), now))
        assertEquals(WidgetTarget.Advance(upcoming), widgetTarget(over.url, listOf(upcoming, over), now))
        assertEquals(WidgetTarget.Advance(ongoing), widgetTarget("https://aurboda.net/u/me/deleted", listOf(ongoing), now))
        // Own challenge joined too: the same URL appears twice and must not count as "another" challenge.
        val joinedTwin = challengePicks(emptyList(), listOf(joined("over", over.url).copy(startTs = over.startTs, endTs = over.endTs))).single()
        assertEquals(WidgetTarget.Suggest(over), widgetTarget(over.url, listOf(over, joinedTwin), now))
    }

    @Test
    fun `widgetTarget asks for a suggestion when nothing of the user's own is open`() {
        assertEquals(WidgetTarget.Suggest(over), widgetTarget(over.url, listOf(over), now))
        assertEquals(WidgetTarget.Suggest(null), widgetTarget("https://aurboda.net/u/me/deleted", listOf(over), now))
        assertEquals(WidgetTarget.Suggest(null), widgetTarget("https://aurboda.net/u/me/deleted", emptyList(), now))
    }

    @Test
    fun `a suggestion names the host the way people know them`() {
        val base =
            DiscoveredChallenge(
                endTs = "2026-10-01T00:00:00Z",
                hostActorUri = "https://peer.example/users/alice",
                hostDisplayName = "Alice",
                hostHandle = "@alice@peer.example",
                hostIdentity = "https://peer.example/u/alice",
                name = "October steps",
                shareUrl = "https://peer.example/u/alice/oct",
                spec = spec,
                startTs = "2026-09-01T00:00:00Z",
                status = DiscoveredChallenge.Status.ongoing,
                timezone = "Europe/Stockholm",
            )
        assertEquals("@alice@peer.example", discoveredHostLabel(base))
        assertEquals("Alice", discoveredHostLabel(base.copy(hostHandle = null)))
        assertEquals("https://peer.example/u/alice", discoveredHostLabel(base.copy(hostHandle = null, hostDisplayName = null)))
        assertEquals("October steps\nby Alice\n\nTap to see and join", challengeSuggestionText("October steps", "Alice"))
    }

    @Test
    fun `inferBucketMillis is the smallest gap between bucket starts, defaulting to a day`() {
        val daily =
            standing(
                "a",
                "https://x/u/a",
                listOf("2026-08-01T00:00:00Z" to 1.0, "2026-08-03T00:00:00Z" to 1.0, "2026-08-02T00:00:00Z" to 1.0),
            )
        assertEquals(DAY_MILLIS, inferBucketMillis(listOf(daily)))
        val hourly = standing("b", "https://x/u/b", listOf("2026-08-01T00:00:00Z" to 1.0, "2026-08-01T01:00:00Z" to 1.0))
        assertEquals(60L * 60 * 1000, inferBucketMillis(listOf(daily, hourly)))
        assertEquals(DAY_MILLIS, inferBucketMillis(listOf(standing("c", "https://x/u/c", listOf("2026-08-01T00:00:00Z" to 5.0)))))
        assertEquals(DAY_MILLIS, inferBucketMillis(emptyList()))
    }

    @Test
    fun `cumulativeSeries starts at zero on the start line and accumulates at bucket ends`() {
        val start = parseInstantMillis("2026-07-31T22:00:00Z")
        val s =
            standing(
                "a",
                "https://x/u/a",
                listOf("2026-08-02T00:00:00Z" to 3000.0, "2026-08-01T00:00:00Z" to 5000.0),
            )
        val series = cumulativeSeries(s, 0xFF123456.toInt(), start) { it + DAY_MILLIS }
        assertEquals(0xFF123456.toInt(), series.color)
        assertEquals(listOf(0.0, 5000.0, 8000.0), series.points.map { it.value })
        assertEquals(start, series.points[0].timeMillis)
        assertEquals(parseInstantMillis("2026-08-02T00:00:00Z"), series.points[1].timeMillis)
        assertEquals(parseInstantMillis("2026-08-03T00:00:00Z"), series.points[2].timeMillis)
    }

    @Test
    fun `cumulativeSeries plots the running best for a max challenge`() {
        val start = parseInstantMillis("2026-07-31T22:00:00Z")
        val s =
            standing(
                "a",
                "https://x/u/a",
                listOf("2026-08-01T00:00:00Z" to 30.0, "2026-08-02T00:00:00Z" to 25.0, "2026-08-03T00:00:00Z" to 34.0),
            )
        val series = cumulativeSeries(s, 0xFF123456.toInt(), start, bestBucket = true) { it + DAY_MILLIS }
        assertEquals(listOf(0.0, 30.0, 30.0, 34.0), series.points.map { it.value })
    }

    @Test
    fun `bucketEndAt uses the host's bucket size in the challenge zone, inference only without one`() {
        val tz = "Europe/Stockholm"
        val midnight = parseInstantMillis("2026-10-24T22:00:00Z") // Oct 25 00:00 CEST, the DST fall-back day
        assertEquals(parseInstantMillis("2026-10-24T22:05:00Z"), bucketEndAt(midnight, ChallengeEffectiveBucketSize._5m, tz, 1))
        assertEquals(parseInstantMillis("2026-10-24T22:15:00Z"), bucketEndAt(midnight, ChallengeEffectiveBucketSize._15m, tz, 1))
        assertEquals(parseInstantMillis("2026-10-24T23:00:00Z"), bucketEndAt(midnight, ChallengeEffectiveBucketSize._1h, tz, 1))
        // A 25-hour day: the next local midnight is 23:00Z.
        assertEquals(parseInstantMillis("2026-10-25T23:00:00Z"), bucketEndAt(midnight, ChallengeEffectiveBucketSize._1d, tz, 1))
        assertEquals(parseInstantMillis("2026-10-31T23:00:00Z"), bucketEndAt(midnight, ChallengeEffectiveBucketSize._1w, tz, 1))
        val sep1 = parseInstantMillis("2026-08-31T22:00:00Z")
        assertEquals(parseInstantMillis("2026-09-30T22:00:00Z"), bucketEndAt(sep1, ChallengeEffectiveBucketSize._1M, tz, 1))
        assertEquals(midnight + 4242, bucketEndAt(midnight, null, tz, 4242))
        // An unknown zone falls back to the device zone rather than crashing the widget.
        assertTrue(bucketEndAt(midnight, ChallengeEffectiveBucketSize._1d, "Mars/Olympus", 1) > midnight)
    }

    @Test
    fun `bucketEndFunction infers from the data only when the host sent no bucket size`() {
        val hourly = standing("b", "https://x/u/b", listOf("2026-08-01T00:00:00Z" to 1.0, "2026-08-01T01:00:00Z" to 1.0))
        val start = parseInstantMillis("2026-08-01T00:00:00Z")
        assertEquals(start + 60L * 60 * 1000, bucketEndFunction(null, "UTC", listOf(hourly))(start))
        assertEquals(start + DAY_MILLIS, bucketEndFunction(ChallengeEffectiveBucketSize._1d, "UTC", listOf(hourly))(start))
    }

    @Test
    fun `leaderboard ranks active members with the web palette and marks the signed-in user`() {
        val rows =
            leaderboard(
                listOf(
                    standing("delvoriah", "https://aurboda.net/u/delvoriah", listOf("2026-08-01T00:00:00Z" to 138989.0)),
                    standing("fiddur", "https://aurboda.net/u/fiddur/", listOf("2026-08-01T00:00:00Z" to 120055.0)),
                    standing("gone", "https://aurboda.net/u/gone", emptyList(), ChallengeStanding.Status.withdrawn),
                ),
                myIdentityUrl("https://aurboda.net/", "fiddur"),
            )
        assertEquals(listOf(1, 2), rows.map { it.rank })
        assertEquals(listOf(CHALLENGE_MEMBER_COLORS[0], CHALLENGE_MEMBER_COLORS[1]), rows.map { it.color })
        assertEquals(listOf(false, true), rows.map { it.isMe })
        // Grouping separator is locale-specific; the digits and the fact that it is grouped are not.
        val formatted = formatChallengeTotal(rows[0].total)
        assertEquals("138989", formatted.filter { it.isDigit() })
        assertTrue(formatted.length > 6)
    }

    @Test
    fun `member colours match the web palette, lightened for the second round, then cycle`() {
        val firstRound = (0 until 8).map { challengeMemberColor(it) }
        assertEquals(CHALLENGE_MEMBER_COLORS.toList(), firstRound)
        assertEquals(8, firstRound.toSet().size)
        assertEquals(0xFF75C0C6.toInt(), challengeMemberColor(8))
        assertEquals(0xFFF9C060.toInt(), challengeMemberColor(9))
        assertEquals(0xFFC2995E.toInt(), challengeMemberColor(15))
        assertEquals(16, (0 until 16).map { challengeMemberColor(it) }.toSet().size)
        assertEquals(CHALLENGE_MEMBER_COLORS[0], challengeMemberColor(16))
        assertEquals(challengeMemberColor(8), challengeMemberColor(24))
    }

    @Test
    fun `visibleRows keeps the top rows but swaps the user in when they would be cut`() {
        val rows =
            (1..6).map { i ->
                LeaderboardRow(rank = i, name = "m$i", color = challengeMemberColor(i - 1), total = 100.0 - i, isMe = i == 5)
            }
        assertEquals(listOf(1, 2, 5), visibleRows(rows, 3).map { it.rank })
        assertEquals(listOf(1, 2, 3, 4, 5), visibleRows(rows, 5).map { it.rank })
        assertEquals((1..6).toList(), visibleRows(rows, 10).map { it.rank })
        assertTrue(visibleRows(rows, 0).isEmpty())
        val nobodyIsMe = rows.map { it.copy(isMe = false) }
        assertEquals(listOf(1, 2, 3), visibleRows(nobodyIsMe, 3).map { it.rank })
    }

    @Test
    fun `a substituted me row keeps its rank on a narrow widget, marked as skipped`() {
        val rows = (1..6).map { LeaderboardRow(rank = it, name = "m$it", color = 0, total = (10 - it).toDouble(), isMe = it == 5) }
        val cut = visibleRows(rows, 3) // 1, 2, me(5)
        assertTrue(hasSubstitutedMeRow(cut, rows))
        assertFalse(hasSubstitutedMeRow(visibleRows(rows, 6), rows))
        assertFalse(hasSubstitutedMeRow(emptyList(), rows))
        // Ranks hidden (2×2): only the pulled-up row shows one, with the gap marker.
        assertEquals(listOf(null, null, "…5"), cut.map { rankCellText(it, showRank = false, ended = false, substituted = true) })
        // Ranks shown: plain numbers (medals once over), no marker needed.
        assertEquals(listOf("1", "2", "5"), cut.map { rankCellText(it, showRank = true, ended = false, substituted = true) })
        assertEquals(listOf("🏆", "🥈", "5"), cut.map { rankCellText(it, showRank = true, ended = true, substituted = true) })
        // A contiguous top list on a narrow widget hides every rank, the me row's included.
        val meOnTop = visibleRows(rows.map { it.copy(isMe = it.rank == 2) }, 3)
        assertEquals(listOf(null, null, null), meOnTop.map { rankCellText(it, showRank = false, ended = false, substituted = false) })
    }

    @Test
    fun `planChallengeWidgetLayout gives a 2x2 cell two rows and a small chart, and grows with height`() {
        val small = planChallengeWidgetLayout(widthDp = 110f, heightDp = 110f, memberCount = 5)
        assertEquals(2, small.rowCount)
        assertTrue(small.chartHeightDp >= ChallengeWidgetGeometry.MIN_CHART)
        assertEquals(110 - 2 * ChallengeWidgetGeometry.PADDING, small.chartWidthDp)
        assertFalse(small.showRank)

        val tall = planChallengeWidgetLayout(widthDp = 110f, heightDp = 250f, memberCount = 5)
        assertEquals(5, tall.rowCount)
        assertTrue(tall.chartHeightDp > small.chartHeightDp)

        // Never more rows than members; the spare height goes to the chart.
        val two = planChallengeWidgetLayout(widthDp = 250f, heightDp = 250f, memberCount = 2)
        assertEquals(2, two.rowCount)
        assertTrue(two.chartHeightDp > tall.chartHeightDp)
        assertTrue(two.showRank)

        // At least one row when there is anyone to show, even if it squeezes the chart.
        assertEquals(1, planChallengeWidgetLayout(widthDp = 110f, heightDp = 70f, memberCount = 3).rowCount)
        assertEquals(0, planChallengeWidgetLayout(widthDp = 110f, heightDp = 110f, memberCount = 0).rowCount)
    }

    @Test
    fun `challengeMetaLine describes where the challenge is in its window`() {
        val start = parseInstantMillis("2026-07-31T22:00:00Z")
        val end = parseInstantMillis("2026-08-31T22:00:00Z")
        assertEquals("steps · 14 days left", challengeMetaLine("steps", start, end, parseInstantMillis("2026-08-18T10:00:00Z")))
        assertEquals("steps · last day", challengeMetaLine("steps", start, end, parseInstantMillis("2026-08-31T10:00:00Z")))
        assertEquals("steps · ended", challengeMetaLine("steps", start, end, end))
        assertEquals("steps · starts in 3 days", challengeMetaLine("steps", start, end, parseInstantMillis("2026-07-29T10:00:00Z")))
        assertEquals("steps · starts tomorrow", challengeMetaLine("steps", start, end, parseInstantMillis("2026-07-31T10:00:00Z")))
    }

    @Test
    fun `challengeDateRange renders the inclusive window in the challenge timezone`() {
        // Midnight Stockholm = 22:00Z the day before; the exclusive end steps back to Aug 31.
        assertEquals("Aug 1 – Aug 31", challengeDateRange("2026-07-31T22:00:00Z", "2026-08-31T22:00:00Z", "Europe/Stockholm", Locale.ENGLISH))
        assertEquals("Jul 31 – Aug 31", challengeDateRange("2026-07-31T22:00:00Z", "2026-08-31T22:00:00Z", "UTC", Locale.ENGLISH))
        // An unknown zone must not throw.
        assertFalse(challengeDateRange("2026-07-31T22:00:00Z", "2026-08-31T22:00:00Z", "Not/AZone", Locale.ENGLISH).isEmpty())
    }

    private fun row(rank: Int, name: String, total: Double, isMe: Boolean = false) =
        LeaderboardRow(rank = rank, name = name, color = challengeMemberColor(rank - 1), total = total, isMe = isMe)

    @Test
    fun `leaderboard colours a member by its joining order, and by position from a host that sends none`() {
        val byJoinOrder =
            leaderboard(
                listOf(
                    standing("a", "https://x/u/a", listOf("2026-08-01T00:00:00Z" to 300.0), joinOrder = 2),
                    standing("b", "https://x/u/b", listOf("2026-08-01T00:00:00Z" to 200.0), joinOrder = 0),
                    standing("c", "https://x/u/c", listOf("2026-08-01T00:00:00Z" to 100.0), joinOrder = 1),
                ),
                null,
            )
        assertEquals(
            listOf(challengeMemberColor(2), challengeMemberColor(0), challengeMemberColor(1)),
            byJoinOrder.map { it.color },
        )
        val byPosition =
            leaderboard(
                listOf(
                    standing("a", "https://x/u/a", listOf("2026-08-01T00:00:00Z" to 300.0)),
                    standing("b", "https://x/u/b", listOf("2026-08-01T00:00:00Z" to 200.0)),
                ),
                null,
            )
        assertEquals(listOf(challengeMemberColor(0), challengeMemberColor(1)), byPosition.map { it.color })
    }

    @Test
    fun `leaderboard shares a rank on equal totals and skips the next one`() {
        val rows =
            leaderboard(
                listOf(
                    standing("a", "https://x/u/a", listOf("2026-08-01T00:00:00Z" to 100.0)),
                    standing("b", "https://x/u/b", listOf("2026-08-01T00:00:00Z" to 100.0)),
                    standing("c", "https://x/u/c", listOf("2026-08-01T00:00:00Z" to 90.0)),
                ),
                null,
            )
        assertEquals(listOf(1, 1, 3), rows.map { it.rank })
    }

    private val improvementSpec =
        spec.copy(aggregation = ChallengeAggregation.pct_change, pattern = "strength_score", unit = "%")

    private fun improvement(name: String, baseline: Double?, total: Double) =
        standing(name, "https://x/u/$name", emptyList()).copy(baseline = baseline, total = total)

    @Test
    fun `an improvement challenge says so instead of a bare percent sign`() {
        val pick =
            challengePicks(
                listOf(hosted("mine", "https://aurboda.net/u/me/mine").copy(spec = improvementSpec)),
                emptyList(),
            ).single()
        assertEquals("improvement (%)", pick.detail)
        assertEquals("improvement", challengeUnitLabel(pick.unit, pick.aggregation))
        assertEquals("steps", challengeUnitLabel("steps", ChallengeAggregation.sum))
    }

    @Test
    fun `formatPercentChange writes a sign and at most one decimal, as the web does`() {
        assertEquals("+14.2%", formatPercentChange(14.24))
        assertEquals("+10%", formatPercentChange(10.0))
        assertEquals("−3.1%", formatPercentChange(-3.1))
        assertEquals("0%", formatPercentChange(0.0))
        assertEquals("0%", formatPercentChange(-0.04))
    }

    @Test
    fun `an improvement without a start value has no total and ranks last, also behind one below zero`() {
        val rows =
            leaderboard(
                listOf(
                    improvement("a", 62.0, 14.24),
                    improvement("b", 60.0, 0.0),
                    improvement("c", 80.0, -3.1),
                    improvement("d", null, 0.0),
                    improvement("e", null, 0.0),
                ),
                null,
                ChallengeAggregation.pct_change,
            )
        assertEquals(listOf(1, 2, 3, 4, 4), rows.map { it.rank })
        assertEquals(
            listOf("+14.2%", "0%", "−3.1%", "—", "—"),
            rows.map { challengeTotalText(it, ChallengeAggregation.pct_change) },
        )
        assertEquals(listOf("🏆", "2", "3", "4", "4"), rows.map { rankLabel(it.rank, ended = true, total = it.total) })
    }

    @Test
    fun `the result of an improvement is in percent, and gives no place to a member without one`() {
        val standings = listOf(improvement("alice", 62.0, 14.24), improvement("bo", 60.0, -2.0), improvement("cy", null, 0.0))
        fun bannerFor(name: String): ChallengeResultBanner? {
            val rows = leaderboard(standings, "https://x/u/$name", ChallengeAggregation.pct_change)
            return challengeResultBanner(rows, ended = true, unit = "%", aggregation = ChallengeAggregation.pct_change)
        }
        assertEquals(ChallengeResultBanner("🏆", "You won!", "+14.2%"), bannerFor("alice"))
        assertEquals(ChallengeResultBanner("🏆", "alice won", "+14.2% · you finished #2"), bannerFor("bo"))
        assertEquals(ChallengeResultBanner("🏆", "alice won", "+14.2%"), bannerFor("cy"))
    }

    @Test
    fun `an assessment shows the points gained, and a dash without a start value`() {
        val change = ChallengeAggregation.change
        val pointsSpec = spec.copy(aggregation = change, pattern = "scorecard", unit = "points")
        val pick =
            challengePicks(
                listOf(hosted("mine", "https://aurboda.net/u/me/mine").copy(spec = pointsSpec)),
                emptyList(),
            ).single()
        assertEquals("points gained", pick.detail)
        assertEquals("points", challengeUnitLabel(pick.unit, pick.aggregation))

        val standings = listOf(improvement("alice", 62.0, 4.24), improvement("bo", 60.0, -2.0), improvement("cy", null, 0.0))
        val rows = leaderboard(standings, "https://x/u/alice", change)
        assertEquals(listOf(1, 2, 3), rows.map { it.rank })
        assertEquals(listOf("+4.2", "−2", "—"), rows.map { challengeTotalText(it, change) })
        assertEquals(
            ChallengeResultBanner("🏆", "You won!", "+4.2 points"),
            challengeResultBanner(rows, ended = true, unit = "points", aggregation = change),
        )
    }

    @Test
    fun `raceRange starts at zero, and below it only when a line does`() {
        fun series(vararg values: Double) = RaceSeries(0, values.mapIndexed { i, v -> RacePoint(i.toLong(), v) })
        assertEquals(RaceRange(0.0, 1.0), raceRange(emptyList()))
        assertEquals(RaceRange(0.0, 1.0), raceRange(listOf(series(0.0, 0.0))))
        val above = raceRange(listOf(series(0.0, 100.0), series(0.0, 40.0)))
        assertEquals(0.0, above.min, 1e-9)
        assertEquals(105.0, above.max, 1e-9)
        val both = raceRange(listOf(series(0.0, 10.0), series(0.0, -4.0)))
        assertEquals(-4.2, both.min, 1e-9)
        assertEquals(10.5, both.max, 1e-9)
        val below = raceRange(listOf(series(0.0, -4.0)))
        assertEquals(-4.2, below.min, 1e-9)
        assertEquals(0.0, below.max, 1e-9)
    }

    @Test
    fun `rankLabel medals the podium only once the challenge has ended, and only members who scored`() {
        assertEquals("1", rankLabel(1, ended = false, total = 10.0))
        assertEquals("🏆", rankLabel(1, ended = true, total = 10.0))
        assertEquals("🥈", rankLabel(2, ended = true, total = 10.0))
        assertEquals("🥉", rankLabel(3, ended = true, total = 10.0))
        assertEquals("4", rankLabel(4, ended = true, total = 10.0))
        assertEquals("2", rankLabel(2, ended = true, total = 0.0))
    }

    @Test
    fun `challengeResultBanner never medals a zero total`() {
        val banner = challengeResultBanner(listOf(row(1, "alice", 100.0), row(2, "me", 0.0, isMe = true)), true, "steps")!!
        assertEquals("🏆", banner.emoji)
        assertEquals("alice won", banner.headline)
        assertEquals("100 steps · you finished #2", banner.detail)
    }

    @Test
    fun `challengeResultBanner is absent while running or when nobody scored`() {
        val rows = listOf(row(1, "alice", 100.0), row(2, "me", 50.0, isMe = true))
        assertNull(challengeResultBanner(rows, ended = false, unit = "steps"))
        assertNull(challengeResultBanner(listOf(row(1, "a", 0.0)), ended = true, unit = "steps"))
        assertNull(challengeResultBanner(emptyList(), ended = true, unit = "steps"))
    }

    @Test
    fun `challengeResultBanner celebrates the signed-in winner with a big trophy`() {
        val banner = challengeResultBanner(listOf(row(1, "me", 138989.0, isMe = true), row(2, "alice", 100.0)), true, "steps")!!
        assertEquals("🏆", banner.emoji)
        assertEquals("You won!", banner.headline)
        assertEquals("138989", banner.detail.filter { it.isDigit() })
        assertTrue(banner.detail.endsWith("steps"))
    }

    @Test
    fun `challengeResultBanner shows a medal and names the winner for 2nd and 3rd`() {
        val rows = listOf(row(1, "alice", 300.0), row(2, "me", 200.0, isMe = true), row(3, "carol", 100.0))
        val second = challengeResultBanner(rows, true, "km")!!
        assertEquals("🥈", second.emoji)
        assertEquals("You came 2nd", second.headline)
        assertEquals("🏆 alice · 300 km", second.detail)
        val third = challengeResultBanner(rows.map { it.copy(isMe = it.rank == 3) }, true, "km")!!
        assertEquals("🥉", third.emoji)
        assertEquals("You came 3rd", third.headline)
        assertEquals("🏆 alice · 300 km", third.detail)
    }

    @Test
    fun `challengeResultBanner names the winner and your place off the podium, or just the winner for a viewer`() {
        val rows = listOf(row(1, "alice", 300.0), row(2, "b", 200.0), row(3, "c", 100.0), row(4, "me", 10.0, isMe = true))
        val fourth = challengeResultBanner(rows, true, "steps")!!
        assertEquals("🏆", fourth.emoji)
        assertEquals("alice won", fourth.headline)
        assertEquals("300 steps · you finished #4", fourth.detail)
        val viewer = challengeResultBanner(rows.map { it.copy(isMe = false) }, true, "steps")!!
        assertEquals("alice won", viewer.headline)
        assertEquals("300 steps", viewer.detail)
    }

    @Test
    fun `challengeResultBanner handles a tie for the win`() {
        val rows = listOf(row(1, "alice", 300.0), row(1, "me", 300.0, isMe = true), row(3, "c", 100.0))
        val tie = challengeResultBanner(rows, true, "steps")!!
        assertEquals("🏆", tie.emoji)
        assertEquals("You tied for the win!", tie.headline)
        assertEquals("with alice · 300 steps", tie.detail)
        val viewer = challengeResultBanner(rows.map { it.copy(isMe = false) }, true, "steps")!!
        assertEquals("alice and me won", viewer.headline)
    }

    @Test
    fun `planChallengeWidgetLayout with a result banner drops the chart on a 2x2 cell but keeps it when tall`() {
        val small = planChallengeWidgetLayout(widthDp = 110f, heightDp = 110f, memberCount = 5, showResult = true)
        assertFalse(small.showChart)
        assertEquals(2, small.rowCount)

        val tall = planChallengeWidgetLayout(widthDp = 110f, heightDp = 250f, memberCount = 5, showResult = true)
        assertTrue(tall.showChart)
        assertEquals(5, tall.rowCount)
        assertTrue(tall.chartHeightDp >= ChallengeWidgetGeometry.MIN_CHART)

        // Without a banner the chart always stays.
        assertTrue(planChallengeWidgetLayout(widthDp = 110f, heightDp = 110f, memberCount = 5).showChart)
    }

    @Test
    fun `the meta line begins with when kept standings are from`() {
        assertEquals("updated 22:10 · steps · ended", challengeMetaLine("steps", 0, DAY_MILLIS, 2 * DAY_MILLIS, "updated 22:10"))
    }
}
