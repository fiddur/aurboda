package net.aurboda.widget

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path

/** Longest bitmap edge we hand to RemoteViews — keeps the parcel well under the binder limit. */
private const val MAX_SPARKLINE_PX = 800

/**
 * Draw a metric's sparkline into a bitmap RemoteViews can show, as the web
 * Sparkline card draws it: a line in [lineColor] over a faint area, with a dot on
 * the newest sample. One sample is a dot alone; none leaves the bitmap empty.
 */
fun drawSparkline(
    widthPx: Int,
    heightPx: Int,
    density: Float,
    points: List<SparkPoint>,
    lineColor: Int,
): Bitmap {
    val w = widthPx.coerceIn(1, MAX_SPARKLINE_PX)
    val h = heightPx.coerceIn(1, MAX_SPARKLINE_PX)
    val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)

    val dotRadius = 3f * density
    val scaled = scaleSparkline(downsampleSpark(points, (w / 2).coerceAtLeast(2)), w.toFloat(), h.toFloat(), dotRadius)
    if (scaled.isEmpty()) return bitmap

    if (scaled.size >= 2) {
        val bottom = h.toFloat() - dotRadius
        val area = Path()
        area.moveTo(scaled.first().x, bottom)
        for (p in scaled) area.lineTo(p.x, p.y)
        area.lineTo(scaled.last().x, bottom)
        area.close()
        val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = (lineColor and 0x00FFFFFF) or (0x26 shl 24)
        }
        canvas.drawPath(area, fill)

        val line = Path()
        line.moveTo(scaled.first().x, scaled.first().y)
        for (p in scaled.drop(1)) line.lineTo(p.x, p.y)
        val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.5f * density
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            color = lineColor
        }
        canvas.drawPath(line, stroke)
    }

    val dot = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = lineColor
    }
    canvas.drawCircle(scaled.last().x, scaled.last().y, dotRadius, dot)
    return bitmap
}
