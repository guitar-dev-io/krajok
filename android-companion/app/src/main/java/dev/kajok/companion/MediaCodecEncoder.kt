package dev.kajok.companion

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.os.Bundle
import android.os.Handler
import android.view.Surface
import java.nio.ByteBuffer

/** The hardware encoder: what is drawn on [surface] comes out as H.264 or H.265, Annex B. */
class MediaCodecEncoder(
    val mime: String,
    width: Int,
    height: Int,
    fps: Int,
    bitrate: Int,
    handler: Handler,
    private val config: (ByteArray) -> Unit,
    private val frame: (ByteArray, Boolean, Long) -> Unit,
    private val failed: (String) -> Unit,
) {
    private val codec = MediaCodec.createEncoderByType(mime)
    val surface: Surface
    @Volatile private var released = false

    init {
        val format = MediaFormat.createVideoFormat(mime, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setFloat(MediaFormat.KEY_MAX_FPS_TO_ENCODER, fps.toFloat())
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 10)
            // a screen that stands still is drawn once: repeat it, so the computer has a picture
            setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000)
            setInteger(MediaFormat.KEY_PRIORITY, 0) // real time
        }
        codec.setCallback(object : MediaCodec.Callback() {
            override fun onInputBufferAvailable(c: MediaCodec, index: Int) {} // the surface is the input

            override fun onOutputBufferAvailable(c: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
                if (released) return
                val buffer: ByteBuffer = c.getOutputBuffer(index) ?: return
                val data = ByteArray(info.size)
                buffer.position(info.offset)
                buffer.get(data)
                c.releaseOutputBuffer(index, false)
                when {
                    info.size == 0 -> {}
                    info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0 -> config(data)
                    else -> frame(data, info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0, info.presentationTimeUs)
                }
            }

            override fun onError(c: MediaCodec, e: MediaCodec.CodecException) {
                if (!released) failed(e.diagnosticInfo)
            }

            override fun onOutputFormatChanged(c: MediaCodec, format: MediaFormat) {}
        }, handler)
        try {
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            surface = codec.createInputSurface()
            codec.start()
        } catch (e: Exception) {
            codec.release()
            throw e
        }
    }

    fun keyFrame() {
        if (released) return
        try {
            codec.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) })
        } catch (e: IllegalStateException) {
            // it failed just now; onError says so
        }
    }

    fun release() {
        if (released) return
        released = true
        try {
            codec.stop()
        } catch (e: IllegalStateException) {
            // failed already
        }
        codec.release()
        surface.release()
    }
}
