package dev.kajok.companion

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaFormat
import android.media.projection.MediaProjection

/**
 * The sound that apps play, as Opus, through AudioPlaybackCapture. Apps can refuse to be captured, and then they are
 * silent here. The phone goes on playing it too. Part of [MediaProjectionService], not a service of its own.
 */
class AudioCaptureService(private val projection: MediaProjection, private val out: (ByteArray, Long) -> Unit) {
    @Volatile private var running = false
    private var thread: Thread? = null

    /** False when this phone does not give the sound. The picture goes on without it. */
    @SuppressLint("MissingPermission") // asked for by the activity; a SecurityException ends up here too
    fun start(): Boolean {
        var record: AudioRecord? = null
        var codec: MediaCodec? = null
        try {
            val capture = AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build()
            val pcm = AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
            record = AudioRecord.Builder().setAudioFormat(pcm).setBufferSizeInBytes(FRAME * 8)
                .setAudioPlaybackCaptureConfig(capture).build()
            val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, RATE, 2)
            format.setInteger(MediaFormat.KEY_BIT_RATE, 128_000)
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, FRAME)
            codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
            record.startRecording()
        } catch (e: Exception) {
            record?.release()
            codec?.release()
            return false
        }
        running = true
        thread = Thread({ run(record, codec) }, "audio").also { it.start() }
        return true
    }

    private fun run(record: AudioRecord, codec: MediaCodec) {
        val pcm = ByteArray(FRAME)
        val info = MediaCodec.BufferInfo()
        try {
            while (running) {
                val n = record.read(pcm, 0, pcm.size)
                if (n <= 0) break
                val input = codec.dequeueInputBuffer(10_000)
                if (input >= 0) {
                    codec.getInputBuffer(input)!!.apply { clear(); put(pcm, 0, n) }
                    // the clock that the pictures have too
                    codec.queueInputBuffer(input, 0, n, System.nanoTime() / 1000, 0)
                }
                while (true) {
                    val index = codec.dequeueOutputBuffer(info, 0)
                    if (index < 0) break
                    val buffer = codec.getOutputBuffer(index)!!
                    if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                        val data = ByteArray(info.size)
                        buffer.position(info.offset)
                        buffer.get(data)
                        out(data, info.presentationTimeUs)
                    }
                    codec.releaseOutputBuffer(index, false)
                }
            }
        } catch (e: IllegalStateException) {
            // stopped under its feet
        } finally {
            record.release()
            codec.release()
        }
    }

    fun stop() {
        running = false
        thread?.join(500)
        thread = null
    }

    private companion object {
        const val RATE = 48_000
        const val FRAME = RATE / 50 * 4 // 20 ms, two channels of 16 bits
    }
}
