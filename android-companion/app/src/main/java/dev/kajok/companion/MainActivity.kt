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
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView

/** One page: what the cable is doing, Start and Stop, and whether the computer may control. */
class MainActivity : Activity() {
    private lateinit var usb: UsbAccessoryManager
    private lateinit var permission: AccessoryPermissionManager
    private lateinit var status: TextView
    private lateinit var start: Button
    private lateinit var stop: Button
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
        for (v in listOf<View>(status, start, stop, control, note)) {
            page.addView(v, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { bottomMargin = pad / 2 })
        }
        setContentView(ScrollView(this).apply { isFillViewport = true; fitsSystemWindows = true; addView(page) })
    }

    override fun onStart() {
        super.onStart()
        SessionManager.changed = ::show
        look()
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
