package dev.kajok.companion

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView

/** One page: what the cable is doing, Start and Stop, whether the computer may control, and the way to Android's own QR pairing. */
class MainActivity : Activity() {
    private lateinit var usb: UsbAccessoryManager
    private lateinit var permission: AccessoryPermissionManager
    private lateinit var status: TextView
    private lateinit var start: Button
    private lateinit var stop: Button
    private lateinit var wireless: TextView
    private lateinit var wirelessOpen: Button
    private var refused = false

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        SessionManager.init(this)
        usb = UsbAccessoryManager(this)
        permission = AccessoryPermissionManager(applicationContext)
        val pad = (24 * resources.displayMetrics.density).toInt()
        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(pad, pad, pad, pad)
        }
        status = TextView(this).apply { textSize = 18f }
        start = Button(this).apply { setText(R.string.start); setOnClickListener { askPermissions() } }
        stop = Button(this).apply { setText(R.string.stop); setOnClickListener { SessionManager.capture?.end("หยุดแชร์หน้าจอบนมือถือแล้ว") } }
        val control = Switch(this).apply {
            setText(R.string.control)
            isChecked = SessionManager.control
            setOnCheckedChangeListener { _, on -> SessionManager.control = on }
        }
        val note = TextView(this).apply { setText(R.string.control_note); alpha = 0.7f }
        val wirelessTitle = TextView(this).apply { setText(R.string.wireless_title); textSize = 18f; setPadding(0, pad, 0, 0) }
        wireless = TextView(this).apply { alpha = 0.7f }
        wirelessOpen = Button(this).apply { setOnClickListener { openWireless() } }
        for (v in listOf<View>(status, start, stop, control, note, wirelessTitle, wireless, wirelessOpen)) {
            page.addView(v, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { bottomMargin = pad / 2 })
        }
        setContentView(ScrollView(this).apply { isFillViewport = true; fitsSystemWindows = true; addView(page) })
    }

    override fun onStart() {
        super.onStart()
        SessionManager.changed = ::show
        look()
        showWireless()
    }

    override fun onStop() {
        SessionManager.changed = null
        super.onStop()
    }

    override fun onDestroy() {
        permission.close()
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        refused = false
        look()
    }

    /** Opens the cable when there is one, asking for it first where Android wants that. */
    private fun look() {
        val a = usb.attached()
        if (a != null && SessionManager.transport == null) {
            if (permission.granted(a)) SessionManager.attach(a, usb)
            else if (!refused) permission.request(a) { ok -> refused = !ok; if (ok) SessionManager.attach(a, usb); show() }
        }
        show()
    }

    private fun show() {
        val phase = SessionManager.phase
        status.setText(when (phase) {
            SessionManager.Phase.NO_CABLE -> if (usb.attached() == null) R.string.no_cable else R.string.permission
            SessionManager.Phase.CABLE -> R.string.waiting_computer
            SessionManager.Phase.ASKED -> R.string.ready
            SessionManager.Phase.SHARING -> R.string.sharing
        })
        start.visibility = if (phase == SessionManager.Phase.ASKED) View.VISIBLE else View.GONE
        stop.visibility = if (phase == SessionManager.Phase.SHARING) View.VISIBLE else View.GONE
    }

    /** Kajok on the computer shows the QR; the scanner is Android's own, in Wireless debugging (Android 11 and later). */
    private enum class Wireless { TOO_OLD, NO_DEVELOPER, OFF, ON }

    private fun wirelessState(): Wireless {
        if (Build.VERSION.SDK_INT < 30) return Wireless.TOO_OLD
        val global = { key: String -> try { Settings.Global.getInt(contentResolver, key, 0) } catch (_: Exception) { -1 } }
        if (global(Settings.Global.DEVELOPMENT_SETTINGS_ENABLED) == 0) return Wireless.NO_DEVELOPER
        // "adb_wifi_enabled" is not a public key; where Android does not tell, the steps for off are right anyway
        return if (global("adb_wifi_enabled") == 1) Wireless.ON else Wireless.OFF
    }

    private fun showWireless() {
        val state = wirelessState()
        wireless.setText(when (state) {
            Wireless.TOO_OLD -> R.string.wireless_too_old
            Wireless.NO_DEVELOPER -> R.string.wireless_no_developer
            Wireless.OFF -> R.string.wireless_off
            Wireless.ON -> R.string.wireless_on
        })
        wirelessOpen.setText(if (state == Wireless.NO_DEVELOPER) R.string.wireless_open_about else R.string.wireless_open)
        wirelessOpen.visibility = if (state == Wireless.TOO_OLD) View.GONE else View.VISIBLE
    }

    /** Developer options, where Wireless debugging is; About phone while those are hidden (tap Build number 7 times). */
    private fun openWireless() {
        val action = if (wirelessState() == Wireless.NO_DEVELOPER) Settings.ACTION_DEVICE_INFO_SETTINGS else Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS
        for (a in listOf(action, Settings.ACTION_SETTINGS)) {
            try { return startActivity(Intent(a)) } catch (_: Exception) {}
        }
    }

    /** The notification and, where the computer wants the sound, recording; then the capture itself. */
    private fun askPermissions() {
        val want = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= 33) want += Manifest.permission.POST_NOTIFICATIONS
        if (SessionManager.want.audio) want += Manifest.permission.RECORD_AUDIO
        want.removeAll { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
        if (want.isEmpty()) askCapture() else requestPermissions(want.toTypedArray(), PERMISSIONS)
    }

    // refused ones are done without: no sound, or no notification in the shade
    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        if (code == PERMISSIONS) askCapture()
    }

    /** Android asks the user every time; the answer is used once. */
    private fun askCapture() {
        val manager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        // the whole screen: places on the picture have to be places on the screen
        val intent = if (Build.VERSION.SDK_INT >= 34) manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        else manager.createScreenCaptureIntent()
        @Suppress("DEPRECATION")
        startActivityForResult(intent, CAPTURE)
    }

    @Deprecated("Activity without libraries")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        if (code != CAPTURE) return
        if (result != RESULT_OK || data == null) return SessionManager.declined()
        startForegroundService(Intent(this, MediaProjectionService::class.java)
            .putExtra(MediaProjectionService.EXTRA_CODE, result)
            .putExtra(MediaProjectionService.EXTRA_DATA, data))
    }

    private companion object {
        const val CAPTURE = 1
        const val PERMISSIONS = 2
    }
}
