package dev.ii.tools.link

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.NetworkInterface
import java.nio.ByteBuffer
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.LockSupport
import java.util.concurrent.locks.ReentrantLock
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.withLock

/**
 * A file's bytes to the PC as UDP datagrams (docs/fast-lane-udp.md), the PC's `lane_udp.rs`
 * at the other end.
 *
 * TCP takes a lost packet for a full network and slows down, and holds everything behind it
 * until it comes again. Here each datagram carries a numbered chunk that the PC can put in
 * place whatever the order; its answers say which arrived, only the missing ones go again,
 * and the pace ([Pace]) follows what the PC confirms per second, not the losses.
 *
 * Every datagram is AES-128-GCM sealed with a key of this file only, sent over the lane's TLS.
 * No Android classes: the same code runs in the JVM tests.
 */
internal class UdpLane(
    host: InetAddress,
    private val size: Long,
    openSocket: () -> DatagramSocket = ::DatagramSocket,
    private val onProgress: (Long) -> Unit = {},
) {
    enum class End {
        /** The PC has every byte. */
        DONE,

        /** UDP does not get through, or no longer does: [resume] sends the rest on the lane. */
        STALLED,

        /** The file could not be read. */
        READ,

        /** [stop] was called. */
        STOPPED,
    }

    companion object {
        private const val MAGIC = 0xA8.toByte()
        private const val T_DATA: Byte = 1
        private const val T_PROBE: Byte = 2
        private const val T_ACK: Byte = 3
        private const val HEADER = 10
        private const val TAG = 16
        private const val CHUNK_HEADER = 6

        /** What the PC sends on the lane: its port, the key for our datagrams, the one for its answers. */
        const val OFFER = 2 + 16 + 16

        /** Largest datagram first: Ethernet's and Wi-Fi's 1500 less IP and UDP, then Tailscale's 1280. */
        private val SIZES_4 = intArrayOf(1472, 1200)
        private val SIZES_6 = intArrayOf(1452, 1200)

        /** Chunks kept until the PC has them (up to ~12 MiB), a power of two. */
        private const val WINDOW = 8192

        /** Packets remembered until answered, a power of two. */
        private const val PACKETS = 2 * WINDOW

        /** How far behind the newest the PC's answers can confirm a packet (its `HISTORY`). */
        private const val HISTORY = 8192L

        /** A packet this many behind one that arrived, and sent that much earlier, is lost. */
        private const val REORDER = 24L

        /** Packets sealed and sent per turn: between turns the answers get their say. */
        private const val BATCH = 16

        private const val PROBE_NS = 700_000_000L
        private const val STALL_NS = 2_000_000_000L
        private const val PROGRESS_BYTES = 1L shl 20

        private const val FREE: Byte = 0
        private const val IN_FLIGHT: Byte = 1
        private const val SETTLED: Byte = 2
    }

    /** Null when the system gives none: the lane, already open by then, carries the whole file. */
    private val socket = runCatching(openSocket).getOrNull()?.apply { runCatching { sendBufferSize = 2 shl 20 } }
    private val sizes = (if (host.address.size == 4) SIZES_4 else SIZES_6).clone()
    private val address = host

    /** Where the PC is to send its answers, 0 without a socket. */
    val port: Int get() = socket?.localPort ?: 0

    private lateinit var dataKey: SecretKeySpec
    private lateinit var ackKey: SecretKeySpec

    // All below is guarded by [lock]; [changed] wakes whoever waits for any of it.
    private val lock = ReentrantLock()
    private val changed = lock.newCondition()
    private var end: End? = null

    private var chunk = 0
    private var total = 0
    private lateinit var window: ByteArray
    private var filled = 0
    private var next = 0
    /** Chunks from the start that the PC confirmed: their room in [window] is free. */
    private var whole = 0
    private var room = 0
    private val again = IntArray(PACKETS)
    private var againHead = 0
    private var againTail = 0

    private var nextPacket = 0L
    /** The oldest packet not settled yet. */
    private var oldest = 0L
    private var inFlight = 0
    private val state = ByteArray(PACKETS)
    private val carries = IntArray(PACKETS)
    private val sentAt = LongArray(PACKETS)
    private val confirmedThen = LongArray(PACKETS)
    private val confirmedAtThen = LongArray(PACKETS)
    private val sentAtThen = LongArray(PACKETS)
    private val arrived = java.util.BitSet(WINDOW)
    private var confirmed = 0L
    private var confirmedAt = 0L
    /** When the last packet confirmed had been sent. */
    private var confirmedSentAt = 0L
    private var lastSentAt = 0L
    private var lastNews = 0L
    private var probedAt = 0L
    private var lastAnswer = 0L
    private var lastHeard = 0L
    private var probeHeard = 0
    private val pace = Pace()

    private var resent = 0L
    private var sent = 0L

    /** Whether the PC heard any datagram of ours, and we its answer. */
    val reached: Boolean get() = lock.withLock { probeHeard > 0 }

    /** For the log: packets sent, the share of them sent again, and the pace reached. */
    fun summary(): String = lock.withLock {
        val again = if (sent > 0) 100.0 * resent / sent else 0.0
        "$sent packets of $chunk B, %.2f%% again, %.0f Mbit/s, rtt %.1f ms".format(java.util.Locale.ROOT, again, pace.bandwidth * 8e3, pace.minRtt / 1e6)
    }

    /**
     * Sends the file: [offer] is what the PC sent on the lane. [input] is read in order, once,
     * and is where the unread rest still is if the answer is [End.STALLED].
     */
    fun send(offer: ByteArray, input: InputStream): End {
        val socket = socket
        val pcPort = ByteBuffer.wrap(offer).short.toInt() and 0xFFFF
        if (socket == null || pcPort == 0) {
            close()
            return finish(End.STALLED)
        }
        dataKey = SecretKeySpec(offer, 2, 16, "AES")
        ackKey = SecretKeySpec(offer, 18, 16, "AES")
        val threads = mutableListOf<Thread>()
        try {
            socket.connect(address, pcPort)
            // Our own network's limit (a VPN's): over it the kernel would send each in two pieces.
            val mtu = runCatching { NetworkInterface.getByInetAddress(socket.localAddress).mtu }.getOrDefault(0)
            if (mtu in 1280..1499) sizes[0] -= 1500 - mtu
            threads += spawn("answers", ::answers)
            val datagram = probe()
            if (datagram == 0) return finish(End.STALLED)
            lock.withLock {
                chunk = datagram - HEADER - TAG - CHUNK_HEADER
                val chunks = (size + chunk - 1) / chunk
                if (chunks > Int.MAX_VALUE) return finish(End.STALLED)
                total = chunks.toInt()
                room = minOf(total, WINDOW)
                window = ByteArray(minOf(WINDOW, total) * chunk)
                // The probes measured nothing about the file's pace: count from here.
                val now = System.nanoTime()
                lastNews = now
                lastHeard = now
                changed.signalAll()
            }
            // One is enough, and faster than two: they only got in each other's way at the socket.
            threads += spawn("send", ::sendLoop)
            fill(input)
            lock.withLock {
                while (end == null) changed.await()
                return end!!
            }
        } catch (_: Exception) {
            // Whatever UDP lacks here, the lane can still carry the file.
            return finish(End.STALLED)
        } finally {
            finish(End.STOPPED) // only if nothing ended it before
            socket.close()
            threads.forEach { it.interrupt() }
            threads.forEach { it.join() }
        }
    }

    /** For a lane that broke before [send], which closes the socket itself. */
    fun close() {
        socket?.close()
    }

    /** Ends [send] from another thread: the PC closed the lane. */
    fun stop() {
        finish(End.STOPPED)
    }

    /** After [End.STALLED]: from which byte, and the rest of the file, on the lane itself. */
    fun resume(out: OutputStream, input: InputStream): End {
        val from = whole.toLong() * chunk
        out.write(ByteBuffer.allocate(8).putLong(from).array())
        // Read already and not confirmed: still in the window.
        for (index in whole until filled) out.write(window, index % WINDOW * chunk, length(index))
        var at = minOf(filled.toLong() * chunk, size)
        val block = ByteArray(1 shl 20)
        while (at < size) {
            val n = readFully(input, block, 0, minOf(block.size.toLong(), size - at).toInt()) ?: return End.READ
            out.write(block, 0, n)
            at += n
            onProgress(at)
        }
        out.flush()
        return End.DONE
    }

    private fun finish(with: End): End = lock.withLock {
        val first = end ?: with
        end = first
        changed.signalAll()
        first
    }

    private fun spawn(name: String, body: () -> Unit) = Thread({
        try {
            body()
        } catch (_: InterruptedException) {
        } catch (_: Exception) {
            finish(End.STALLED)
        }
    }, "lane-udp-$name").apply { isDaemon = true; start() }

    private fun length(index: Int): Int = minOf(chunk.toLong(), size - index.toLong() * chunk).toInt()

    // ── The road ──────────────────────────────────────────────────────────

    /** The largest datagram that reaches the PC, 0 if none does. */
    private fun probe(): Int {
        val sealer = Sealer()
        val start = System.nanoTime()
        var smallHeard = 0L
        while (true) {
            for (bytes in sizes) {
                val number = lock.withLock { nextPacket++ }
                val packet = sealer.seal(T_PROBE, number, bytes - HEADER - TAG)
                // Too large for this network's own MTU: the next size will do.
                runCatching { socket?.send(packet) }
            }
            lock.withLock {
                if (end == null && probeHeard < sizes[0]) changed.await(15, TimeUnit.MILLISECONDS)
                val now = System.nanoTime()
                if (end != null) return 0
                if (probeHeard >= sizes[0]) return sizes[0].also { settleProbes() }
                if (probeHeard >= sizes.last()) {
                    if (smallHeard == 0L) smallHeard = now
                    // The large one had several more chances and never arrived.
                    if (now - smallHeard > PROBE_NS / 7) return sizes.last().also { settleProbes() }
                }
                if (now - start > PROBE_NS) return 0
            }
        }
    }

    private fun settleProbes() {
        oldest = nextPacket
    }

    /** One cipher and its buffers, for one thread. */
    private inner class Sealer {
        private val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        private val nonce = ByteArray(12)
        val plain = ByteArray(sizes[0])
        private val bytes = ByteArray(sizes[0])
        private val packet = DatagramPacket(bytes, bytes.size)

        fun seal(type: Byte, number: Long, length: Int): DatagramPacket {
            bytes[0] = MAGIC
            bytes[1] = type
            for (i in 0..7) {
                val b = (number shr (56 - 8 * i)).toByte()
                bytes[2 + i] = b
                nonce[4 + i] = b
            }
            // A number is never used twice under this key: each resend takes a new one.
            cipher.init(Cipher.ENCRYPT_MODE, dataKey, GCMParameterSpec(8 * TAG, nonce))
            cipher.updateAAD(bytes, 0, HEADER)
            val n = cipher.doFinal(plain, 0, length, bytes, HEADER)
            packet.length = HEADER + n
            return packet
        }
    }

    // ── Out ───────────────────────────────────────────────────────────────

    private fun readFully(input: InputStream, into: ByteArray, at: Int, want: Int): Int? {
        var got = 0
        while (got < want) {
            val n = runCatching { input.read(into, at + got, want - got) }.getOrElse { return null }
            if (n <= 0) return null
            got += n
        }
        return got
    }

    /** Reads ahead of the senders, as far as the window goes. */
    private fun fill(input: InputStream) {
        while (true) {
            var from = 0
            var count = 0
            lock.withLock {
                while (end == null && filled < total && filled - whole >= WINDOW) changed.await()
                if (end != null || filled == total) return
                from = filled
                // Up to 256 KiB a read, and never past the window's end.
                count = minOf(WINDOW - (filled - whole), total - filled, WINDOW - filled % WINDOW, (256 shl 10) / chunk)
            }
            val bytes = (minOf(size, (from + count).toLong() * chunk) - from.toLong() * chunk).toInt()
            if (readFully(input, window, from % WINDOW * chunk, bytes) == null) {
                finish(End.READ)
                return
            }
            lock.withLock {
                filled = from + count
                changed.signalAll()
            }
        }
    }

    private fun sendLoop() {
        val sealer = Sealer()
        val numbers = LongArray(BATCH)
        val chunks = IntArray(BATCH)
        while (true) {
            var count = 0
            var sleep = 0L
            lock.withLock {
                val now = System.nanoTime()
                if (end != null) return
                // The PC speaks up now and then even with nothing new to confirm.
                if (now - lastHeard > STALL_NS || (inFlight > 0 && now - lastNews > STALL_NS)) {
                    finish(End.STALLED)
                    return
                }
                // Nothing answered for a while: the last packets may be lost with none behind
                // them to show it. The oldest missing chunk goes again, whatever the window.
                val probe = inFlight > 0 && now - maxOf(lastSentAt, lastNews, probedAt) > pace.probeAfter()
                val allowed = if (probe) 1 else minOf(BATCH, pace.window(chunk) - inFlight)
                val wait = pace.next - now
                if (probe) {
                    probedAt = now
                    if (!arrived.get(whole % WINDOW) && whole < next) {
                        take(whole, now, numbers, chunks, count++)
                        resent++
                    }
                } else if (wait <= 0) {
                    while (count < allowed && nextPacket - oldest < PACKETS) {
                        val index = pick() ?: break
                        take(index, now, numbers, chunks, count++)
                    }
                }
                if (count > 0) {
                    pace.sent(now, count * (chunk + HEADER + TAG + CHUNK_HEADER))
                } else if (wait in 1..2_000_000 && allowed > 0 && hasWork()) {
                    sleep = wait
                } else {
                    pace.idle = !hasWork()
                    changed.await(2, TimeUnit.MILLISECONDS)
                }
            }
            if (sleep > 0) LockSupport.parkNanos(sleep)
            for (i in 0 until count) {
                val index = chunks[i]
                val plain = sealer.plain
                plain[0] = (index shr 24).toByte()
                plain[1] = (index shr 16).toByte()
                plain[2] = (index shr 8).toByte()
                plain[3] = index.toByte()
                plain[4] = (chunk shr 8).toByte()
                plain[5] = chunk.toByte()
                val n = length(index)
                // The chunk's room can only be given to another once the PC has the chunk, and
                // then it drops any more of it: a late copy can never land in the file.
                System.arraycopy(window, index % WINDOW * chunk, plain, CHUNK_HEADER, n)
                val packet = sealer.seal(T_DATA, numbers[i], CHUNK_HEADER + n)
                // A full queue or a network that is gone for now: missing, like any lost packet.
                runCatching { socket?.send(packet) }
            }
        }
    }

    private fun hasWork(): Boolean = againHead != againTail || next < minOf(filled, room)

    /** The next chunk to send: the missing ones before new ones. */
    private fun pick(): Int? {
        while (againHead != againTail) {
            val index = again[againHead++ % PACKETS]
            if (index >= whole && !arrived.get(index % WINDOW)) {
                resent++
                return index
            }
        }
        return if (next < minOf(filled, room)) next++ else null
    }

    private fun take(index: Int, now: Long, numbers: LongArray, chunks: IntArray, at: Int) {
        val number = nextPacket++
        val slot = (number % PACKETS).toInt()
        if (inFlight == 0) {
            // Idle until now: the time without anything to confirm is not the network's.
            confirmedAt = now
            confirmedSentAt = now
            lastNews = now
        }
        state[slot] = IN_FLIGHT
        carries[slot] = index
        sentAt[slot] = now
        confirmedThen[slot] = confirmed
        confirmedAtThen[slot] = confirmedAt
        sentAtThen[slot] = confirmedSentAt
        inFlight++
        sent++
        lastSentAt = now
        numbers[at] = number
        chunks[at] = index
    }

    // ── Back ──────────────────────────────────────────────────────────────

    private fun answers() {
        val socket = socket ?: return
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val buf = ByteArray(2048)
        val packet = DatagramPacket(buf, buf.size)
        val plain = ByteArray(2048)
        val nonce = ByteArray(12)
        var reported = 0L
        while (true) {
            packet.length = buf.size
            try {
                socket.receive(packet)
            } catch (_: IOException) {
                if (socket.isClosed || lock.withLock { end != null }) return
                // "Port unreachable": the PC's side is not there yet, or no more.
                Thread.sleep(5)
                continue
            }
            val n = packet.length
            if (n < HEADER + TAG || buf[0] != MAGIC || buf[1] != T_ACK) continue
            System.arraycopy(buf, 2, nonce, 4, 8)
            val length = try {
                cipher.init(Cipher.DECRYPT_MODE, ackKey, GCMParameterSpec(8 * TAG, nonce))
                cipher.updateAAD(buf, 0, HEADER)
                cipher.doFinal(buf, HEADER, n - HEADER, plain, 0)
            } catch (_: java.security.GeneralSecurityException) {
                continue // not ours, or damaged
            }
            if (length < 30) continue
            val number = ByteBuffer.wrap(buf, 2, 8).long
            val bytes = lock.withLock {
                answered(number, ByteBuffer.wrap(plain, 0, length))
                minOf(whole.toLong() * chunk, size)
            }
            if (bytes - reported >= PROGRESS_BYTES || (bytes == size && reported != size)) {
                reported = bytes
                onProgress(bytes)
            }
        }
    }

    private fun answered(number: Long, answer: ByteBuffer) {
        val now = System.nanoTime()
        // Each answer says all the ones before it did: an overtaken one has nothing to add.
        if (number <= lastAnswer) return
        lastAnswer = number
        lastHeard = now
        val heard = answer.short.toInt() and 0xFFFF
        if (heard > probeHeard) {
            probeHeard = heard
            changed.signalAll()
        }
        val pcWhole = answer.int
        val pcRoom = answer.int
        val delay = (answer.int.toLong() and 0xFFFFFFFFL) * 1000
        val newest = answer.long
        val base = answer.long
        val bits = answer.position()
        if (total == 0) return
        // Before the first chunk the PC does not know the file's chunks: the window is the limit.
        room = if (pcRoom == 0) minOf(total, WINDOW) else minOf(pcRoom, total)

        fun has(p: Long): Boolean {
            if (p >= newest || p < newest - HISTORY) return false
            if (p < base) return true
            val bit = (p - base).toInt()
            return answer.get(bits + bit / 8).toInt() shr (7 - bit % 8) and 1 == 1
        }

        var acked = 0
        var last = -1L
        val top = minOf(newest, nextPacket)
        var p = oldest
        while (p < top) {
            val slot = (p % PACKETS).toInt()
            if (state[slot] == IN_FLIGHT && has(p)) {
                state[slot] = SETTLED
                inFlight--
                acked++
                last = p
                val index = carries[slot]
                if (index >= whole) arrived.set(index % WINDOW)
            }
            p++
        }
        if (last >= 0) {
            val slot = (last % PACKETS).toInt()
            confirmed += acked
            // The rate over the time this packet was out, by the slower of the two clocks.
            val span = maxOf(now - confirmedAtThen[slot], sentAt[slot] - sentAtThen[slot], 1)
            val rtt = if (last == newest - 1) now - sentAt[slot] - delay else 0L
            pace.confirmed(now, (confirmed - confirmedThen[slot]) * (chunk + HEADER + TAG + CHUNK_HEADER), span, rtt, acked, inFlight, chunk)
            confirmedAt = now
            confirmedSentAt = sentAt[slot]

            // Sent well before one that arrived, and still missing: lost.
            val cutoff = sentAt[slot] - pace.reorderWindow()
            val late = sentAt[slot] - pace.lateAfter()
            var lost = 0
            p = oldest
            while (p < last) {
                val s = (p % PACKETS).toInt()
                if (state[s] == IN_FLIGHT && ((p < last - REORDER && sentAt[s] <= cutoff) || sentAt[s] <= late || p < newest - HISTORY)) {
                    state[s] = SETTLED
                    inFlight--
                    lost++
                    val index = carries[s]
                    if (index >= pcWhole && !arrived.get(index % WINDOW)) again[againTail++ % PACKETS] = index
                }
                p++
            }
            pace.lost(lost)
        }
        while (oldest < nextPacket && state[(oldest % PACKETS).toInt()] != IN_FLIGHT) {
            state[(oldest % PACKETS).toInt()] = FREE
            oldest++
        }
        if (pcWhole > whole) {
            for (index in whole until minOf(pcWhole, next)) arrived.clear(index % WINDOW)
            whole = minOf(pcWhole, next)
        }
        if (acked > 0) lastNews = now
        if (whole == total) finish(End.DONE)
        changed.signalAll()
    }
}

/**
 * How fast to send, after BBR: as fast as the PC confirms, trying a little more now and then.
 * Losses alone do not slow it, which is what sets it apart from TCP's usual CUBIC on Wi-Fi.
 * Bytes and nanoseconds; the lane's lock guards it.
 */
internal class Pace {
    /** Bytes per nanosecond: the most the PC confirmed over the last [ROUNDS] rounds. */
    var bandwidth = START
        private set
    var minRtt = 0L
        private set

    /** When the next packet may go. */
    var next = 0L
        private set

    /** The file or the PC held the senders back: a low rate then says nothing of the network. */
    var idle = false

    private var gain = STARTUP
    private var starting = true
    private var draining = false
    private val best = DoubleArray(ROUNDS)
    private var round = 0
    private var roundEnds = 0L
    private var rtt = 0L
    private var minRttAt = 0L
    private var plateau = 0.0
    private var flat = 0
    private var ackedInRound = 0
    private var lostInRound = 0

    fun sent(now: Long, bytes: Int) {
        // Behind by up to a burst (a thread that slept too long) is made up for, more is not.
        next = maxOf(next, now - BURST_NS) + (bytes / (bandwidth * gain)).toLong()
    }

    /** Packets that may be out at once: two round trips' worth, and what an answer covers. */
    fun window(chunk: Int): Int {
        val trip = (if (minRtt > 0) minRtt else FIRST_RTT) + ANSWER_NS
        val factor = if (starting) STARTUP else 2.0
        return (bandwidth * trip * factor / chunk).toInt().coerceAtLeast(32)
    }

    fun reorderWindow(): Long = minRtt / 4

    /** Sent this long before one that arrived: lost, however few were sent in between. */
    fun lateAfter(): Long = maxOf(rtt, minRtt) * 5 / 4 + ANSWER_NS

    fun probeAfter(): Long = 2 * maxOf(rtt, minRtt) + PROBE_SLACK_NS

    fun confirmed(now: Long, bytes: Long, span: Long, sample: Long, acked: Int, inFlight: Int, chunk: Int) {
        if (sample > 0) {
            rtt = if (rtt == 0L) sample else (7 * rtt + sample) / 8
            if (minRtt == 0L || sample <= minRtt || now - minRttAt > MIN_RTT_NS) {
                minRtt = sample
                minRttAt = now
            }
        }
        ackedInRound += acked
        val rate = bytes.toDouble() / span
        val slot = round % ROUNDS
        // Two answers that arrive together would show a rate no network has.
        if (span >= MIN_SPAN_NS && rate > best[slot] && (!idle || rate > bandwidth)) best[slot] = rate
        idle = false
        val most = best.max()
        if (most > 0 && (!starting || most > bandwidth)) bandwidth = maxOf(most, FLOOR)
        if (draining && inFlight * chunk <= bandwidth * (minRtt + ANSWER_NS)) {
            draining = false
            gain = 1.0
        }
        if (now >= roundEnds) newRound(now)
    }

    fun lost(packets: Int) {
        lostInRound += packets
    }

    private fun newRound(now: Long) {
        val lossy = lostInRound > (ackedInRound + lostInRound) * STARTUP_LOSS
        ackedInRound = 0
        lostInRound = 0
        roundEnds = now + maxOf(rtt, ROUND_NS)
        if (starting) {
            if (bandwidth > plateau * 1.25) {
                plateau = bandwidth
                flat = 0
            } else {
                flat++
            }
            if (flat >= 3 || lossy) {
                starting = false
                draining = true
                gain = 0.5
            }
        } else if (!draining) {
            // One round in eight asks for more, the next gives back the queue it made. So does
            // any other that finds one: packets waiting longer do not arrive any faster.
            gain = when {
                round % 8 == 0 -> 1.25
                round % 8 == 1 -> 0.8
                rtt > minRtt + QUEUE_NS -> 0.9
                else -> 1.0
            }
        }
        round++
        best[round % ROUNDS] = 0.0
    }

    private companion object {
        /** 200 Mbit/s to begin with. */
        const val START = 0.025
        /** Never below 1 Mbit/s. */
        const val FLOOR = 0.000125
        const val STARTUP = 2.5
        const val STARTUP_LOSS = 0.2
        const val ROUNDS = 12
        const val ROUND_NS = 20_000_000L
        const val FIRST_RTT = 10_000_000L
        /** The PC answers every 2 ms, and Wi-Fi hands over what it has in bursts. */
        const val ANSWER_NS = 5_000_000L
        const val BURST_NS = 2_000_000L
        const val QUEUE_NS = 3_000_000L
        const val MIN_SPAN_NS = 500_000L
        const val MIN_RTT_NS = 10_000_000_000L
        const val PROBE_SLACK_NS = 15_000_000L
    }
}
