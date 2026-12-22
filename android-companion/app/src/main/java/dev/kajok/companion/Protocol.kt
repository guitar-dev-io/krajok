package dev.kajok.companion

import java.nio.ByteBuffer

/** The stream over the cable. The same as core/src/aoa/proto.rs; docs/AOA.md says what each kind carries. */
object Protocol {
    const val VERSION = 1
    const val HEADER = 18
    /** What the computer may send: its largest message is the clipboard. */
    const val MAX_FROM_HOST = 1 shl 20

    const val HOST_HELLO = 1
    const val HELLO = 2
    const val STATE = 3
    const val SIZE = 4
    const val CONFIG = 5
    const val VIDEO = 6
    const val AUDIO = 7
    const val ERROR = 8
    const val PING = 9
    const val PONG = 10
    const val KEYFRAME = 11
    const val STOP = 12
    const val CLIPBOARD = 13

    const val FLAG_KEY = 1
    const val FLAG_HEVC = 2

    class Message(val kind: Int, val flags: Int, val pts: Long, val data: ByteArray)

    class Bad(why: String) : Exception(why)

    fun pack(kind: Int, data: ByteArray = ByteArray(0), flags: Int = 0, pts: Long = 0): ByteArray =
        ByteBuffer.allocate(HEADER + data.size)
            .put('K'.code.toByte()).put('J'.code.toByte()).put(VERSION.toByte()).put(kind.toByte()).put(flags.toByte()).put(0)
            .putInt(data.size).putLong(pts).put(data).array()

    /** Puts messages together from the pieces that USB brings. */
    class Reader {
        private var buf = ByteArray(0)

        @Throws(Bad::class)
        fun add(piece: ByteArray, length: Int, each: (Message) -> Unit) {
            buf += piece.copyOf(length)
            var at = 0
            while (buf.size - at >= HEADER) {
                val h = ByteBuffer.wrap(buf, at, HEADER)
                if (h.get() != 'K'.code.toByte() || h.get() != 'J'.code.toByte()) throw Bad("not a header")
                val version = h.get().toInt()
                if (version != VERSION) throw Bad("protocol $version")
                val kind = h.get().toInt()
                val flags = h.get().toInt()
                h.get()
                val n = h.int
                val pts = h.long
                if (n < 0 || n > MAX_FROM_HOST) throw Bad("length $n")
                if (buf.size - at - HEADER < n) break
                each(Message(kind, flags, pts, buf.copyOfRange(at + HEADER, at + HEADER + n)))
                at += HEADER + n
            }
            if (at > 0) buf = buf.copyOfRange(at, buf.size)
        }
    }
}
