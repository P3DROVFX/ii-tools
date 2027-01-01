package dev.ii.tools.link

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import java.util.Random
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.thread

class UdpLaneTest {
    private val here = InetAddress.getByName("127.0.0.1")

    /** The PC's `lane_udp.rs`, as little of it as answers the phone. [loses] drops a datagram. */
    private class Pc(private val size: Int, private val largest: Int = 1500, private val loses: (ByteArray, Int) -> Boolean) {
        private val socket = DatagramSocket(0, InetAddress.getByName("127.0.0.1")).apply { soTimeout = 2; receiveBufferSize = 4 shl 20 }
        private val keys = ByteArray(32).also { Random(1).nextBytes(it) }
        val offer: ByteArray = ByteBuffer.allocate(UdpLane.OFFER).putShort(socket.localPort.toShort()).put(keys).array()
        val file = ByteArray(size)
        @Volatile var whole = 0
        @Volatile var chunk = 0
        private val loop = thread(isDaemon = true) { runCatching { run() } }

        fun close() {
            socket.close()
            loop.join()
        }

        private fun crypt(mode: Int, key: Int, number: Long, aad: ByteArray, bytes: ByteArray, at: Int, n: Int): ByteArray =
            Cipher.getInstance("AES/GCM/NoPadding").run {
                val nonce = ByteBuffer.allocate(12).putInt(0).putLong(number).array()
                init(mode, SecretKeySpec(keys, 16 * key, 16, "AES"), GCMParameterSpec(128, nonce))
                updateAAD(aad, 0, 10)
                doFinal(bytes, at, n)
            }

        private fun run() {
            val seen = java.util.BitSet()
            val got = java.util.BitSet()
            var probe = 0
            var end = 0L
            var answers = 0L
            var answeredAt = 0L
            val packet = DatagramPacket(ByteArray(2048), 2048)
            while (true) {
                packet.length = 2048
                val arrived = try {
                    socket.receive(packet)
                    true
                } catch (_: SocketTimeoutException) {
                    false
                }
                val buf = packet.data
                if (arrived && packet.length <= largest && !loses(buf, packet.length)) {
                    val number = ByteBuffer.wrap(buf, 2, 8).long
                    val plain = crypt(Cipher.DECRYPT_MODE, 0, number, buf, buf, 10, packet.length - 10)
                    assertTrue("a packet number came twice", !seen.get(number.toInt()))
                    seen.set(number.toInt())
                    end = maxOf(end, number + 1)
                    if (buf[1].toInt() == 2) probe = maxOf(probe, packet.length) else {
                        val index = ByteBuffer.wrap(plain).int
                        chunk = ByteBuffer.wrap(plain).getShort(4).toInt()
                        System.arraycopy(plain, 6, file, index * chunk, plain.size - 6)
                        got.set(index)
                        whole = got.nextClearBit(0)
                    }
                }
                if (packet.port <= 0 || System.nanoTime() - answeredAt < 2_000_000) continue
                answeredAt = System.nanoTime()
                val base = maxOf(end - 8192, minOf(end, seen.nextClearBit(maxOf(0, end - 8192).toInt()).toLong()))
                val body = ByteBuffer.allocate(30 + 1024).putShort(probe.toShort()).putInt(whole)
                    .putInt(if (chunk == 0) 0 else whole + 20_000).putInt(0).putLong(end).putLong(base)
                for (n in base until end) if (seen.get(n.toInt())) {
                    val i = (n - base).toInt()
                    body.put(30 + i / 8, (body.get(30 + i / 8).toInt() or (0x80 shr i % 8)).toByte())
                }
                answers++
                val head = ByteBuffer.allocate(10).put(0xA8.toByte()).put(3).putLong(answers).array()
                val out = head + crypt(Cipher.ENCRYPT_MODE, 1, answers, head, body.array(), 0, 30 + ((end - base).toInt() + 7) / 8)
                socket.send(DatagramPacket(out, out.size, packet.socketAddress))
            }
        }
    }

    private fun bytes(size: Int) = ByteArray(size).also { Random(7).nextBytes(it) }

    @Test
    fun aFileArrivesWholeThroughLosses() {
        val file = bytes(20_000_123)
        val random = Random(3)
        val pc = Pc(file.size) { _, _ -> random.nextInt(100) < 5 }
        var last = 0L
        val lane = UdpLane(here, file.size.toLong()) { assertTrue(it > last); last = it }
        assertEquals(UdpLane.End.DONE, lane.send(pc.offer, ByteArrayInputStream(file)))
        pc.close()
        assertArrayEquals(file, pc.file)
        assertEquals(file.size.toLong(), last)
    }

    @Test
    fun aNarrowNetworkGetsSmallerDatagrams() {
        val file = bytes(300_000)
        val pc = Pc(file.size, largest = 1300) { _, _ -> false }
        assertEquals(UdpLane.End.DONE, UdpLane(here, file.size.toLong()).send(pc.offer, ByteArrayInputStream(file)))
        pc.close()
        assertEquals(1200 - 32, pc.chunk)
        assertArrayEquals(file, pc.file)
    }

    /** UDP stops half way: what follows on the lane completes the file from what the PC has. */
    @Test
    fun theRestFollowsOnTheLane() {
        val file = bytes(30_000_000)
        var heard = 0
        val pc = Pc(file.size) { _, _ -> ++heard > 9_000 }
        val input = ByteArrayInputStream(file)
        val lane = UdpLane(here, file.size.toLong())
        assertEquals(UdpLane.End.STALLED, lane.send(pc.offer, input))
        assertTrue(lane.reached)
        val out = ByteArrayOutputStream()
        assertEquals(UdpLane.End.DONE, lane.resume(out, input))
        pc.close()
        val from = ByteBuffer.wrap(out.toByteArray()).long.toInt()
        assertTrue("from $from", from > 0 && from <= pc.whole * pc.chunk)
        assertArrayEquals(file.copyOfRange(from, file.size), out.toByteArray().copyOfRange(8, out.size()))
    }

    @Test
    fun aNetworkWithoutUdpLeavesTheWholeFileToTheLane() {
        val file = bytes(2_000_000)
        val pc = Pc(file.size) { _, _ -> true }
        val input = ByteArrayInputStream(file)
        val lane = UdpLane(here, file.size.toLong())
        assertEquals(UdpLane.End.STALLED, lane.send(pc.offer, input))
        assertTrue(!lane.reached)
        val out = ByteArrayOutputStream()
        assertEquals(UdpLane.End.DONE, lane.resume(out, input))
        pc.close()
        assertArrayEquals(ByteArray(8) + file, out.toByteArray())
    }

    @Test
    fun aPhoneWithoutASocketLeavesTheWholeFileToTheLane() {
        val file = bytes(2_000_000)
        val pc = Pc(file.size) { _, _ -> false }
        val input = ByteArrayInputStream(file)
        val lane = UdpLane(here, file.size.toLong(), { throw java.net.SocketException("Too many open files") })
        assertEquals(0, lane.port)
        assertEquals(UdpLane.End.STALLED, lane.send(pc.offer, input))
        val out = ByteArrayOutputStream()
        assertEquals(UdpLane.End.DONE, lane.resume(out, input))
        pc.close()
        assertArrayEquals(ByteArray(8) + file, out.toByteArray())
    }

    @Test
    fun aFileThatEndsEarlySaysSo() {
        val pc = Pc(5_000_000) { _, _ -> false }
        val lane = UdpLane(here, 5_000_000)
        assertEquals(UdpLane.End.READ, lane.send(pc.offer, ByteArrayInputStream(bytes(3_000_000))))
        pc.close()
    }
}
