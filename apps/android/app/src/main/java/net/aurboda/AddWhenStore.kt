package net.aurboda

import android.content.Context

object AddWhenStore {
    private const val PREFS_NAME = "AddWhen"
    private const val MODES_KEY = "modes"

    fun load(context: Context): Map<String, AddWhen> =
        decodeWhenModes(
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(MODES_KEY, null),
        )

    fun remember(context: Context, type: String, mode: AddWhen) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(MODES_KEY, encodeWhenModes(load(context) + (type to mode)))
            .apply()
    }

    fun clear(context: Context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply()
    }
}
