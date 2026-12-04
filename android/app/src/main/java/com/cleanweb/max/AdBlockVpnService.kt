package com.cleanweb.max

import android.content.Intent
import android.net.VpnService
import android.os.ParcelFileDescriptor
import android.util.Log
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Локальный VPN, через который идут ТОЛЬКО DNS-запросы (маршрут на один фиктивный адрес DNS-сервера).
 * Рекламные домены получают NXDOMAIN, остальные запросы пересылаются на настоящий DNS.
 * Работает для всех браузеров и приложений; трафик сайтов в VPN не заходит.
 */
class AdBlockVpnService : VpnService() {

    companion object {
        const val ACTION_STOP = "com.cleanweb.max.STOP"
        private const val TAG = "CleanWebVpn"
        private const val VPN_ADDR = "10.111.222.1"
        private const val VPN_DNS = "10.111.222.2"
        private val UPSTREAM = listOf("1.1.1.1", "8.8.8.8")

        @Volatile var running = false; private set
        val blocked = AtomicInteger()
        val total = AtomicInteger()
    }

    private var tun: ParcelFileDescriptor? = null
    private var worker: Thread? = null
    private val pool = Executors.newFixedThreadPool(8)

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopVpn()
            stopSelf()
            return START_NOT_STICKY
        }
        if (!running) startVpn()
        return START_STICKY
    }

    private fun startVpn() {
        Blocklist.load(this)
        val pfd = Builder()
            .setSession("CleanWeb MAX")
            .addAddress(VPN_ADDR, 32)
            .addDnsServer(VPN_DNS)
            .addRoute(VPN_DNS, 32)
            .setBlocking(true)
            .also { runCatching { it.addDisallowedApplication(packageName) } }
            .establish() ?: return
        tun = pfd
        running = true
        worker = Thread({ loop(pfd) }, "dns-loop").also { it.start() }
    }

    private fun loop(pfd: ParcelFileDescriptor) {
        val input = FileInputStream(pfd.fileDescriptor)
        val output = FileOutputStream(pfd.fileDescriptor)
        val buf = ByteArray(32767)
        while (running) {
            val n = try { input.read(buf) } catch (e: Exception) { break }
            if (n <= 0) continue
            val q = Packets.parse(buf, n) ?: continue
            total.incrementAndGet()
            val name = q.name
            if (name != null && Blocklist.isBlocked(name)) {
                blocked.incrementAndGet()
                write(output, Packets.response(q, Packets.nxdomain(q.payload)))
            } else {
                pool.execute { forward(q, output) }
            }
        }
    }

    private fun forward(q: DnsQuery, output: FileOutputStream) {
        for (server in UPSTREAM) {
            try {
                DatagramSocket().use { s ->
                    protect(s) // сокет идёт мимо VPN, иначе петля
                    s.soTimeout = 4000
                    s.send(DatagramPacket(q.payload, q.payload.size, InetAddress.getByName(server), 53))
                    val rb = ByteArray(4096)
                    val rp = DatagramPacket(rb, rb.size)
                    s.receive(rp)
                    write(output, Packets.response(q, rb.copyOf(rp.length)))
                }
                return
            } catch (e: Exception) {
                Log.w(TAG, "upstream $server failed: ${e.message}")
            }
        }
    }

    private fun write(output: FileOutputStream, packet: ByteArray) {
        synchronized(output) {
            try { output.write(packet) } catch (_: Exception) {}
        }
    }

    private fun stopVpn() {
        running = false
        worker?.interrupt()
        runCatching { tun?.close() }
        tun = null
    }

    override fun onRevoke() {
        stopVpn()
        super.onRevoke()
    }

    override fun onDestroy() {
        stopVpn()
        pool.shutdownNow()
        super.onDestroy()
    }
}
