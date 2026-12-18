package net.aurboda.widget

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF

/** Longest bitmap edge we hand to RemoteViews — keeps the parcel well under the binder limit. */
private const val MAX_STRIP_PX = 800

/**
 * Draw the night's stage strip — one coloured segment per stage, placed along
 * the night as on the web Last night card — over a faint track with rounded
 * ends, into a bitmap RemoteViews can show.
 */
fun drawSleepStagesStrip(widthPx: Int, heightPx: Int, density: Float, segments: List<StripSegment>): Bitmap {
    val w = widthPx.coerceIn(1, MAX_STRIP_PX)
    val h = heightPx.coerceIn(1, MAX_STRIP_PX)
    val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)

    val radius = 3f * density
    val bounds = RectF(0f, 0f, w.toFloat(), h.toFloat())
    val clip = Path().apply { addRoundRect(bounds, radius, radius, Path.Direction.CW) }
    canvas.clipPath(clip)

    val track = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(0x26, 0xFF, 0xFF, 0xFF) }
    canvas.drawRect(bounds, track)

    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    for (s in segments) {
        val left = (s.left * w).toFloat()
        // At least a pixel, so a short awakening still shows.
        val right = maxOf(left + 1f, ((s.left + s.width) * w).toFloat())
        paint.color = s.color
        canvas.drawRect(left, 0f, right, h.toFloat(), paint)
    }
    return bitmap
}
