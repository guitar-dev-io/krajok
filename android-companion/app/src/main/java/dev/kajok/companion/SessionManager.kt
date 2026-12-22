package dev.kajok.companion

import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.input.InputManager
import android.hardware.usb.UsbAccessory
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import org.json.JSONObject

/**
 * One cable and what goes over it. The cable lasts as long as it is plugged in; the screen capture from the user's
 * "Start sharing" until Stop, the computer's goodbye (and a short wait for it to come back), or the cable.
 * All of it happens on the main thread; only pictures and sound go straight to the transport.
 */
@SuppressLint("StaticFieldLeak") // holds the application context only
object SessionManager {
    enum class Phase { NO_CABLE, CABLE, ASKED, SHARING }

    /** What the computer asked the picture to be. Zeros: the phone chooses. */
    data class Want(val size: Int = 0, val fps: Int = 0, val mbps: Double = 0.0, val hevc: Boolean = false, val audio: Boolean = false)

    private val main = Handler(Looper.getMainLooper())
    private lateinit var context: Context
    lateinit var capabilities: CapabilityManager
        private set

    @Volatile var transport: UsbStreamTransport? = null
        private set
    var want = Want()
        private set
    /** True while the computer listens. */
    @Volatile var hostHere = false
        private set
    private var asked = false
    private var heard = 0L
    var capture: MediaProjectionService? = null
        private set
    var changed: (() -> Unit)? = null

    val phase: Phase
        get() = when {
            transport == null -> Phase.NO_CABLE
            capture != null -> Phase.SHARING
            asked -> Phase.ASKED
            else -> Phase.CABLE
        }

    /** The user's own switch: without it the computer only sees. */
    var control: Boolean
        get() = context.getSharedPreferences("kajok", Context.MODE_PRIVATE).getBoolean("control", false)
        set(on) {
            context.getSharedPreferences("kajok", Context.MODE_PRIVATE).edit().putBoolean("control", on).apply()
            tell()
        }

    fun init(c: Context) {
        if (::context.isInitialized) return
        context = c.applicationContext
        capabilities = CapabilityManager(context)
        val detached = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) = cableOut()
        }
        val filter = IntentFilter(UsbManager.ACTION_USB_ACCESSORY_DETACHED)
        if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(detached, filter, Context.RECEIVER_EXPORTED)
        else context.registerReceiver(detached, filter)
        (context.getSystemService(Context.INPUT_SERVICE) as InputManager).registerInputDeviceListener(object : InputManager.InputDeviceListener {
            override fun onInputDeviceAdded(id: Int) = tell()
            override fun onInputDeviceRemoved(id: Int) = tell()
            override fun onInputDeviceChanged(id: Int) = tell()
        }, main)
    }

    fun attach(a: UsbAccessory, usb: UsbAccessoryManager) {
        if (transport != null) return
        val fd = usb.open(a) ?: return
        lateinit var t: UsbStreamTransport
        t = UsbStreamTransport(fd,
            received = { m -> main.post { if (transport === t) received(m) } },
            lost = { main.post { if (transport === t) cableOut() } },
            wantKeyFrame = { main.post { capture?.keyFrame() } })
        transport = t
        t.start()
        changed?.invoke()
    }

    private fun received(m: Protocol.Message) {
        heard = SystemClock.elapsedRealtime()
        when (m.kind) {
            Protocol.HOST_HELLO -> hello(m.data)
            Protocol.PING -> transport?.send(Protocol.PONG)
            Protocol.KEYFRAME -> capture?.keyFrame()
            Protocol.STOP -> goodbye()
            Protocol.CLIPBOARD -> if (hostHere && control && capture != null) {
                val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                clipboard.setPrimaryClip(ClipData.newPlainText("Kajok", String(m.data, Charsets.UTF_8)))
            }
        }
    }

    private fun hello(data: ByteArray) {
        val s = try {
            JSONObject(String(data, Charsets.UTF_8)).optJSONObject("stream") ?: JSONObject()
        } catch (e: org.json.JSONException) {
            return
        }
        val now = Want(s.optInt("size"), s.optInt("fps"), s.optDouble("mbps", 0.0), s.optBoolean("hevc"), s.optBoolean("audio"))
        // the computer says hello until it is answered: only the first counts
        if (hostHere && now == want) return
        want = now
        hostHere = true
        main.removeCallbacks(giveUp)
        main.removeCallbacks(watch)
        main.postDelayed(watch, 1000)
        transport?.send(Protocol.HELLO, capabilities.hello().toString().toByteArray())
        val running = capture
        if (running == null) {
            asked = true
            tell()
        } else {
            // the computer came back, or wants another quality: the same capture goes on
            tell()
            running.restart()
        }
        changed?.invoke()
    }

    /** A computer that stops pinging is gone, although the cable is in. */
    private val watch = object : Runnable {
        override fun run() {
            if (!hostHere) return
            if (SystemClock.elapsedRealtime() - heard > 6000) goodbye() else main.postDelayed(this, 1000)
        }
    }

    /** Nothing is sent from now on. The capture waits a little, for a computer that only reconnects. */
    private fun goodbye() {
        hostHere = false
        asked = false
        main.removeCallbacks(watch)
        main.removeCallbacks(giveUp)
        if (capture != null) main.postDelayed(giveUp, 10_000)
        changed?.invoke()
    }

    private val giveUp = Runnable { capture?.end() }

    private fun cableOut() {
        transport?.close()
        transport = null
        hostHere = false
        asked = false
        main.removeCallbacks(watch)
        main.removeCallbacks(giveUp)
        capture?.end()
        changed?.invoke()
    }

    /** The service started or ended its capture. */
    fun captureChanged(now: MediaProjectionService?, why: String = "") {
        capture = now
        if (now == null) {
            asked = false
            main.removeCallbacks(giveUp)
        }
        tell(why)
        changed?.invoke()
    }

    /** The user did not allow the capture. */
    fun declined() {
        asked = false
        tell("ไม่ได้อนุญาตให้จับภาพหน้าจอบนมือถือ", stopped = true)
        changed?.invoke()
    }

    /** Sends how things stand. */
    fun tell(why: String = "", stopped: Boolean = false) {
        if (!hostHere) return
        val c = capture
        val state = JSONObject()
            .put("capture", if (c != null) "running" else if (asked && !stopped) "waiting" else "stopped")
            .put("control", control)
            .put("audio", c?.hasAudio == true)
            .put("hevc", c?.isHevc == true)
            .put("touch", capabilities.externalTouchScreen())
            .put("message", why)
        transport?.send(Protocol.STATE, state.toString().toByteArray())
    }
}
