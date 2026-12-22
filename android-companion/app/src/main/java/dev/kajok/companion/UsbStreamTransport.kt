package dev.kajok.companion

import android.os.ParcelFileDescriptor
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.util.ArrayDeque

/**
 * The two directions of the accessory. What waits to be written is bounded: when the computer takes it too slowly,
 * pictures are left out from there to the next key frame, and sound is left out oldest first. Memory does not grow.
 *
 * It stays open while the cable is in: a read on the accessory does not end when the file is closed.
 */
class UsbStreamTransport(
    private val fd: ParcelFileDescriptor,
    private val received: (Protocol.Message) -> Unit,
    private val lost: () -> Unit,
    private val wantKeyFrame: () -> Unit,
) {
    private class Item(val bytes: ByteArray, val kind: Int)

    private val queue = ArrayDeque<Item>()
    @Suppress("PLATFORM_CLASS_MAPPED_TO_KOTLIN") // for wait and notify
    private val lock = java.lang.Object()
    private var queued = 0
    private var sounds = 0
    private var skipping = false
    @Volatile private var open = true

    private val reader = Thread(::read, "usb-read")
    private val writer = Thread(::write, "usb-write")

    fun start() {
        reader.start()
        writer.start()
    }

    /** Messages that are not pictures or sound: they are small and always go. */
    fun send(kind: Int, data: ByteArray = ByteArray(0), flags: Int = 0) = add(Item(Protocol.pack(kind, data, flags), kind))

    fun video(data: ByteArray, flags: Int, pts: Long) {
        val key = flags and Protocol.FLAG_KEY != 0
        synchronized(lock) {
            if (key) skipping = false
            if (skipping) return
            if (!key && queued > MAX_QUEUED) {
                skipping = true
            } else {
                add(Item(Protocol.pack(Protocol.VIDEO, data, flags, pts), Protocol.VIDEO))
                return
            }
        }
        wantKeyFrame()
    }

    fun audio(data: ByteArray, pts: Long) {
        synchronized(lock) {
            if (sounds >= MAX_SOUNDS) {
                val old = queue.firstOrNull { it.kind == Protocol.AUDIO } ?: return
                queue.remove(old)
                queued -= old.bytes.size
                sounds--
            }
            add(Item(Protocol.pack(Protocol.AUDIO, data, 0, pts), Protocol.AUDIO))
        }
    }

    private fun add(item: Item) {
        synchronized(lock) {
            if (!open) return
            queue.add(item)
            queued += item.bytes.size
            if (item.kind == Protocol.AUDIO) sounds++
            lock.notifyAll()
        }
    }

    private fun take(): Item? = synchronized(lock) {
        while (open && queue.isEmpty()) lock.wait()
        queue.poll()?.also {
            queued -= it.bytes.size
            if (it.kind == Protocol.AUDIO) sounds--
        }
    }

    private fun write() {
        val out = FileOutputStream(fd.fileDescriptor)
        try {
            while (open) {
                val bytes = take()?.bytes ?: continue
                var at = 0
                while (at < bytes.size) {
                    var n = minOf(CHUNK, bytes.size - at)
                    // a transfer that fills its last packet does not end by itself: keep one byte for the next
                    if (n < CHUNK && n % 512 == 0) n -= 1
                    out.write(bytes, at, n)
                    at += n
                }
            }
        } catch (e: IOException) {
            end()
        } catch (e: InterruptedException) {
            // closing
        }
    }

    private fun read() {
        val input = FileInputStream(fd.fileDescriptor)
        val buf = ByteArray(CHUNK) // a smaller one loses the rest of a transfer
        var messages = Protocol.Reader()
        try {
            while (open) {
                val n = input.read(buf)
                if (n < 0) break
                try {
                    messages.add(buf, n, received)
                } catch (e: Protocol.Bad) {
                    messages = Protocol.Reader() // the next transfer starts with a header again
                }
            }
        } catch (e: IOException) {
            // the cable was pulled
        }
        end()
    }

    private fun end() {
        if (!open) return
        close()
        lost()
    }

    fun close() {
        synchronized(lock) {
            if (!open) return
            open = false
            queue.clear()
            queued = 0
            sounds = 0
            lock.notifyAll()
        }
        try {
            fd.close()
        } catch (e: IOException) {
            // gone already
        }
    }

    private companion object {
        const val CHUNK = 16384
        const val MAX_QUEUED = 2 shl 20
        const val MAX_SOUNDS = 25 // half a second
    }
}
