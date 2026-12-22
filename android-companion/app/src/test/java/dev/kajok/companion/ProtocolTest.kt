package dev.kajok.companion

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class ProtocolTest {
    @Test
    fun piecesOfAnySize() {
        val all = Protocol.pack(Protocol.HOST_HELLO, "{}".toByteArray()) + Protocol.pack(Protocol.PING) +
            Protocol.pack(Protocol.CLIPBOARD, ByteArray(40_000) { 7 }, pts = 5)
        for (step in listOf(1, 18, 512, all.size)) {
            val reader = Protocol.Reader()
            val got = mutableListOf<Protocol.Message>()
            all.asList().chunked(step).forEach { reader.add(it.toByteArray(), it.size) { m -> got += m } }
            assertEquals(listOf(Protocol.HOST_HELLO, Protocol.PING, Protocol.CLIPBOARD), got.map { it.kind })
            assertEquals(5L, got[2].pts)
            assertEquals(40_000, got[2].data.size)
        }
    }

    @Test(expected = Protocol.Bad::class)
    fun aHeaderIsChecked() {
        val bytes = Protocol.pack(Protocol.PING)
        bytes[6] = 127 // a length that nothing of the computer has
        Protocol.Reader().add(bytes, bytes.size) {}
    }

    @Test
    fun theHeaderAsTheCoreReadsIt() {
        assertArrayEquals(byteArrayOf(75, 74, 1, 6, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 2, 9),
            Protocol.pack(Protocol.VIDEO, byteArrayOf(9), Protocol.FLAG_KEY, 2))
    }
}
