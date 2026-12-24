package net.aurboda

import android.content.ComponentName
import android.content.pm.ActivityInfo
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class MainActivityConfigChangesTest {
    private fun handledConfigChanges(): Int {
        val context = ApplicationProvider.getApplicationContext<android.app.Application>()
        return context.packageManager
            .getActivityInfo(ComponentName(context, MainActivity::class.java), 0)
            .configChanges
    }

    @Test
    fun `a rotation does not recreate the activity`() {
        val rotation =
            ActivityInfo.CONFIG_ORIENTATION or
                ActivityInfo.CONFIG_SCREEN_SIZE or
                ActivityInfo.CONFIG_SMALLEST_SCREEN_SIZE or
                ActivityInfo.CONFIG_SCREEN_LAYOUT

        assertEquals(rotation, handledConfigChanges() and rotation)
    }

    @Test
    fun `a light or dark switch rebuilds the activity so embedded pages get the new colour scheme`() {
        assertEquals(0, handledConfigChanges() and ActivityInfo.CONFIG_UI_MODE)
    }
}
