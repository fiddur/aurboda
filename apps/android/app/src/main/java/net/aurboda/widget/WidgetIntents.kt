package net.aurboda.widget

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import net.aurboda.MainActivity

/** A tap that opens [path] (a site path, or a URL `deepLinkFrom` accepts) as a page in the More tab. */
fun openMorePathIntent(context: Context, appWidgetId: Int, path: String): PendingIntent {
    val intent =
        Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(MainActivity.EXTRA_OPEN_TAB, MainActivity.TAB_MORE)
            putExtra(MainActivity.EXTRA_MORE_PATH, path)
        }
    return PendingIntent.getActivity(
        context,
        appWidgetId,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
}
