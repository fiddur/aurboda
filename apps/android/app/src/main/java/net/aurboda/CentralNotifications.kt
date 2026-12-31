package net.aurboda

import java.time.Duration
import java.time.Instant
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** A button on a server notification (subset of `NotificationAction`). */
@Serializable
data class ServerNotificationAction(
    val key: String,
    val label: String,
)

/** One notification from `GET /notifications` (subset of `Notification`). */
@Serializable
data class ServerNotification(
    val id: String,
    val type: String,
    val title: String,
    val body: String? = null,
    val link: String? = null,
    @SerialName("created_at") val createdAt: String,
    val actions: List<ServerNotificationAction> = emptyList(),
    @SerialName("read_at") val readAt: String? = null,
)

/** A page of `GET /notifications` (subset of `NotificationsResponse`). */
@Serializable
data class ServerNotificationsPage(
    val notifications: List<ServerNotification> = emptyList(),
    @SerialName("unread_count") val unreadCount: Int = 0,
)

/** One row of `GET /notifications/types` (subset of `NotificationTypeSetting`). */
@Serializable
data class NotificationTypeLite(
    val type: String,
    val group: String? = null,
    @SerialName("group_label") val groupLabel: String? = null,
    val push: Boolean = false,
    @SerialName("in_app") val inApp: Boolean = false,
)

/** `GET /notifications/types` (subset of `NotificationTypesResponse`). */
@Serializable
data class NotificationTypesList(
    val types: List<NotificationTypeLite> = emptyList(),
)

data class CentralDecision(
    /** Notifications to show, oldest first. */
    val toNotify: List<ServerNotification>,
    val newHighWater: Instant,
)

/** Someone asked to go on without confirming who they are. The account has three days to stop it. */
private const val CONFIRM_WAIT = "confirm_wait"
private val CONFIRM_WAIT_LASTS = Duration.ofDays(3)

/**
 * An account's first run on this phone ([highWater] null) shows only a [CONFIRM_WAIT] that may still run and records a
 * mark. The query it answers returns every unread push notification, so an empty first answer means anything later is
 * new: the mark then becomes [Instant.EPOCH] rather than staying unset.
 */
fun decideCentralNotifications(
    notifications: List<ServerNotification>,
    highWater: Instant?,
    now: Instant = Instant.now(),
): CentralDecision {
    val dated = notifications.mapNotNull { n -> parsePublishedAt(n.createdAt)?.let { n to it } }
    val maxSeen = dated.maxOfOrNull { it.second }
    val toNotify = dated
        .filter { (n, createdAt) ->
            if (highWater != null) {
                createdAt.isAfter(highWater)
            } else {
                n.type == CONFIRM_WAIT && createdAt.isAfter(now - CONFIRM_WAIT_LASTS)
            }
        }
        .sortedBy { it.second }
        .map { it.first }
    return CentralDecision(toNotify = toNotify, newHighWater = listOfNotNull(highWater, maxSeen).maxOrNull() ?: Instant.EPOCH)
}

/**
 * Of the new ones, oldest first, those one poll shows: the newest [max], and every [CONFIRM_WAIT] before them, since the
 * mark moves past what is left out.
 */
fun notificationsOfOnePoll(toNotify: List<ServerNotification>, max: Int): List<ServerNotification> =
    toNotify.dropLast(max).filter { it.type == CONFIRM_WAIT } + toNotify.takeLast(max)

/** What the shade shows of a server notification, read back from its extras. */
data class ShownNotification(
    val serverId: String,
    val androidId: Int,
    val channelId: String,
    val contentKey: String,
)

/** Everything of a notification that the shade shows, so a revision on the server changes it. */
fun notificationContentKey(n: ServerNotification): String =
    listOf(
        n.title,
        n.body.orEmpty(),
        n.link.orEmpty(),
        n.actions.joinToString("\u0001") { "${it.key}\u0002${it.label}" },
    ).joinToString("\u0000")

data class Repost(val notification: ServerNotification, val androidId: Int, val channelId: String)

data class ReconcileDecision(val cancel: List<Int>, val repost: List<Repost>)

/**
 * Compares what the shade shows with the server's current state of those notifications
 * (`GET /notifications?ids=…`): one read or no longer there is withdrawn, one whose content
 * changed is reposted. Null when the answer holds a notification that was not asked for, which
 * is a server that ignores `ids`: then nothing it left out can be taken as deleted.
 */
fun reconcileShownNotifications(shown: List<ShownNotification>, current: List<ServerNotification>): ReconcileDecision? {
    val asked = shown.map { it.serverId }.toSet()
    if (current.any { it.id !in asked }) return null
    val byId = current.associateBy { it.id }
    val cancel = mutableListOf<Int>()
    val repost = mutableListOf<Repost>()
    for (s in shown) {
        val now = byId[s.serverId]
        when {
            now == null || now.readAt != null -> cancel += s.androidId
            notificationContentKey(now) != s.contentKey -> repost += Repost(now, s.androidId, s.channelId)
        }
    }
    return ReconcileDecision(cancel, repost)
}

/** The legacy post high-water seeds the first central poll, so posts since the last legacy run are not swallowed. */
fun initialCentralHighWater(central: Instant?, legacy: Instant?): Instant? = central ?: legacy

data class DeepLinkTarget(val tab: String, val morePath: String?)

fun notificationTapTarget(link: String?): DeepLinkTarget {
    if (link == null) return DeepLinkTarget(MainActivity.TAB_MORE, "/notifications")
    if (link == "/feed" || link.startsWith("/feed?") || link.startsWith("/feed#")) {
        return DeepLinkTarget(MainActivity.TAB_FEED, null)
    }
    if (link.startsWith("/") && !link.startsWith("//")) return DeepLinkTarget(MainActivity.TAB_MORE, link)
    return DeepLinkTarget(MainActivity.TAB_MORE, "/notifications")
}

data class ChannelSpec(val id: String, val name: String)

val OTHER_NOTIFICATION_CHANNEL = ChannelSpec("notifications_other", "Other")

fun notificationChannelFor(type: String, types: List<NotificationTypeLite>): ChannelSpec {
    val match = types.firstOrNull { it.type == type } ?: return OTHER_NOTIFICATION_CHANNEL
    val group = match.group ?: return OTHER_NOTIFICATION_CHANNEL
    return ChannelSpec("notifications_$group", match.groupLabel ?: group)
}

fun androidNotificationId(serverId: String): Int = serverId.hashCode()

private val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
private val ACTION_KEY_PATTERN = Regex("^[a-z0-9_]{1,64}$")

fun isValidNotificationId(id: String?): Boolean = id != null && UUID_PATTERN.matches(id)

fun isValidActionKey(key: String?): Boolean = key != null && ACTION_KEY_PATTERN.matches(key)

fun badgeText(count: Int): String = if (count > 9) "9+" else count.toString()
