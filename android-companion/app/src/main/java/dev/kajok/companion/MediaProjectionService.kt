package dev.kajok.companion

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import java.nio.ByteBuffer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The foreground service that holds one screen capture. Android gives the permission for one use: the projection and
 * its one virtual display are made here once, and a turned phone or another quality only changes their size.
 */
class MediaProjectionService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var encoder: MediaCodecEncoder? = null
    private var audio: AudioCaptureService? = null
    private var shown: CapabilityManager.Screen? = null

    val hasAudio get() = audio != null
    val isHevc get() = encoder?.mime == MediaFormat.MIMETYPE_VIDEO_HEVC

    private val turns = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(id: Int) {}
        override fun onDisplayRemoved(id: Int) {}
        override fun onDisplayChanged(id: Int) {
            if (id == android.view.Display.DEFAULT_DISPLAY && SessionManager.capabilities.screen() != shown) restart()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        SessionManager.init(this)
        val data = intent?.getParcelableExtraCompat(EXTRA_DATA)
        if (intent?.action == ACTION_STOP || data == null) {
            if (projection == null) stopSelf() else end()
            return START_NOT_STICKY
        }
        if (projection != null) return START_NOT_STICKY
        // Android 14: in the foreground, with its type, before the projection is taken
        startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        val manager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val p = manager.getMediaProjection(intent.getIntExtra(EXTRA_CODE, Activity.RESULT_CANCELED), data)
        if (p == null) {
            SessionManager.declined()
            stopSelf()
            return START_NOT_STICKY
        }
        projection = p
        p.registerCallback(object : MediaProjection.Callback() {
            // the user stopped it from the system, or the phone was locked (Android 15)
            override fun onStop() = end("หยุดแชร์หน้าจอบนมือถือแล้ว")
        }, main)
        SessionManager.captureChanged(this)
        (getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).registerDisplayListener(turns, main)
        restart()
        return START_NOT_STICKY
    }

    /** Encoders anew for how the screen is now and what the computer wants now. */
    fun restart() {
        val p = projection ?: return
        val screen = SessionManager.capabilities.screen()
        val want = SessionManager.want
        shown = screen
        val (w, h) = scaled(screen.width, screen.height, want.size)
        val fps = if (want.fps > 0) want.fps.coerceIn(1, 120) else 60
        val bitrate = ((if (want.mbps > 0) want.mbps.coerceIn(0.5, 50.0) else 8.0) * 1e6).toInt()
        val old = encoder
        encoder = null
        var last: Exception? = null
        val mimes = if (want.hevc && SessionManager.capabilities.hevc()) listOf(MediaFormat.MIMETYPE_VIDEO_HEVC, MediaFormat.MIMETYPE_VIDEO_AVC)
        else listOf(MediaFormat.MIMETYPE_VIDEO_AVC)
        send(Protocol.SIZE, ByteBuffer.allocate(5).putShort(screen.width.toShort()).putShort(screen.height.toShort()).put(screen.rotation.toByte()).array())
        for (mime in mimes) {
            val codecFlag = if (mime == MediaFormat.MIMETYPE_VIDEO_HEVC) Protocol.FLAG_HEVC else 0
            try {
                encoder = MediaCodecEncoder(mime, w, h, fps, bitrate, main,
                    config = { SessionManager.transport?.let { t -> if (SessionManager.hostHere) t.send(Protocol.CONFIG, it, codecFlag) } },
                    frame = { data, key, pts -> if (SessionManager.hostHere) SessionManager.transport?.video(data, codecFlag or (if (key) Protocol.FLAG_KEY else 0), pts) },
                    failed = { end("ตัวเข้ารหัสภาพของมือถือหยุดทำงาน $it") })
                break
            } catch (e: Exception) {
                last = e
            }
        }
        val next = encoder
        if (next == null) {
            old?.release()
            end("มือถือเข้ารหัสภาพที่ขนาดนี้ไม่ได้ ${last?.message.orEmpty()}")
            return
        }
        val d = display
        try {
            if (d == null) {
                display = p.createVirtualDisplay("Kajok", w, h, screen.density, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, next.surface, null, main)
            } else {
                d.surface = null
                d.resize(w, h, screen.density)
                d.surface = next.surface
            }
        } catch (e: SecurityException) {
            end("Android ไม่ให้จับภาพหน้าจอ ลองแชร์ใหม่")
            return
        }
        old?.release()
        if (want.audio && audio == null && SessionManager.capabilities.canRecordAudio()) {
            val a = AudioCaptureService(p) { data, pts -> if (SessionManager.hostHere && SessionManager.want.audio) SessionManager.transport?.audio(data, pts) }
            if (a.start()) audio = a
        }
        SessionManager.tell()
    }

    private fun send(kind: Int, data: ByteArray) {
        if (SessionManager.hostHere) SessionManager.transport?.send(kind, data)
    }

    fun keyFrame() {
        encoder?.keyFrame()
    }

    fun end(why: String = "") {
        if (projection == null) return
        val p = projection
        projection = null
        (getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).unregisterDisplayListener(turns)
        audio?.stop()
        audio = null
        display?.release()
        display = null
        encoder?.release()
        encoder = null
        p?.stop()
        SessionManager.captureChanged(null, why)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        end()
        super.onDestroy()
    }

    private fun notification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)!!
        manager.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, MediaProjectionService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(getString(R.string.sharing))
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, getString(R.string.stop), stop).build())
            .build()
    }

    @Suppress("DEPRECATION")
    private fun Intent.getParcelableExtraCompat(name: String): Intent? =
        if (android.os.Build.VERSION.SDK_INT >= 33) getParcelableExtra(name, Intent::class.java) else getParcelableExtra(name)

    companion object {
        const val EXTRA_CODE = "code"
        const val EXTRA_DATA = "data"
        const val ACTION_STOP = "dev.kajok.companion.STOP"
        private const val CHANNEL = "sharing"

        /** The short side as asked (0: the long side at most 1920), never larger than the screen, in steps of 8. */
        fun scaled(width: Int, height: Int, size: Int): Pair<Int, Int> {
            val scale = if (size > 0) min(1.0, size.coerceIn(240, 4320).toDouble() / min(width, height))
            else min(1.0, 1920.0 / max(width, height))
            fun step(v: Int) = max(16, (v * scale / 8).roundToInt() * 8)
            return step(width) to step(height)
        }
    }
}
