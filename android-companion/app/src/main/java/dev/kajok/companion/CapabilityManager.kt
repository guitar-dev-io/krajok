package dev.kajok.companion

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.display.DisplayManager
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.provider.Settings
import android.util.DisplayMetrics
import android.view.Display
import android.view.InputDevice
import org.json.JSONArray
import org.json.JSONObject

/** What this phone is and can do, as it is found out here and now. */
class CapabilityManager(private val context: Context) {
    data class Screen(val width: Int, val height: Int, val rotation: Int, val density: Int)

    fun screen(): Screen {
        val display = (context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplay(Display.DEFAULT_DISPLAY)
        val m = DisplayMetrics()
        @Suppress("DEPRECATION") // the replacement needs a window; this is a service
        display.getRealMetrics(m)
        return Screen(m.widthPixels, m.heightPixels, display.rotation, m.densityDpi)
    }

    fun canRecordAudio() = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun hasEncoder(mime: String) = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { c ->
        c.isEncoder && c.supportedTypes.any { it.equals(mime, ignoreCase = true) }
    }

    fun hevc() = hasEncoder(MediaFormat.MIMETYPE_VIDEO_HEVC)

    /** A touch screen that is not built in: the one that the computer made over the cable (AOA HID). */
    fun externalTouchScreen() = InputDevice.getDeviceIds().any { id ->
        InputDevice.getDevice(id)?.let { !it.isVirtual && it.isExternal && it.supportsSource(InputDevice.SOURCE_TOUCHSCREEN) } == true
    }

    fun hello(): JSONObject {
        val s = screen()
        val name = Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL
        return JSONObject()
            .put("version", Protocol.VERSION)
            .put("name", name)
            .put("maker", Build.MANUFACTURER)
            .put("model", Build.MODEL)
            .put("android", Build.VERSION.RELEASE)
            .put("sdk", Build.VERSION.SDK_INT)
            .put("screen", JSONArray().put(s.width).put(s.height))
            .put("audio", canRecordAudio())
    }
}
