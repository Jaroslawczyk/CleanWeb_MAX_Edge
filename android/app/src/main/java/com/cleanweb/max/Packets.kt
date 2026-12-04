package com.cleanweb.max

import java.nio.ByteBuffer

/** DNS-запрос, вытащенный из IPv4/UDP-пакета, пришедшего в VPN-интерфейс. */
class DnsQuery(
    val srcIp: ByteArray,
    val dstIp: ByteArray,
    val srcPort: Int,
    val dstPort: Int,
    val payload: ByteArray,
    val name: String?,
)

object Packets {
    /** Разбирает IPv4 UDP-пакет на порт 53. Всё остальное — null. */
    fun parse(buf: ByteArray, len: Int): DnsQuery? {
        if (len < 28) return null
        val version = (buf[0].toInt() shr 4) and 0xF
        if (version != 4) return null
        val ihl = (buf[0].toInt() and 0xF) * 4
        if (buf[9].toInt() != 17 || len < ihl + 8) return null // только UDP
        val srcIp = buf.copyOfRange(12, 16)
        val dstIp = buf.copyOfRange(16, 20)
        val srcPort = u16(buf, ihl)
        val dstPort = u16(buf, ihl + 2)
        if (dstPort != 53) return null
        val udpLen = u16(buf, ihl + 4)
        val end = minOf(len, ihl + udpLen)
        if (end <= ihl + 8) return null
        val payload = buf.copyOfRange(ihl + 8, end)
        return DnsQuery(srcIp, dstIp, srcPort, dstPort, payload, qname(payload))
    }

    /** Имя из первого вопроса DNS-сообщения. */
    fun qname(dns: ByteArray): String? {
        if (dns.size < 13) return null
        val sb = StringBuilder()
        var i = 12
        while (i < dns.size) {
            val l = dns[i].toInt() and 0xFF
            if (l == 0) return sb.toString()
            if (l and 0xC0 != 0 || i + 1 + l > dns.size) return null
            if (sb.isNotEmpty()) sb.append('.')
            sb.append(String(dns, i + 1, l, Charsets.US_ASCII))
            i += 1 + l
        }
        return null
    }

    /** Ответ NXDOMAIN на запрос: копия запроса с флагами QR=1, RA=1, RCODE=3. */
    fun nxdomain(query: ByteArray): ByteArray {
        // оставляем заголовок и раздел вопросов, отбрасываем дополнительные записи (EDNS)
        var end = 12
        while (end < query.size && query[end].toInt() != 0) end += 1 + (query[end].toInt() and 0xFF)
        end = minOf(query.size, end + 5) // нулевой байт + QTYPE + QCLASS
        val r = query.copyOf(end)
        r[2] = (0x80 or (query[2].toInt() and 0x01)).toByte() // QR + RD из запроса
        r[3] = 0x83.toByte() // RA + NXDOMAIN
        r[6] = 0; r[7] = 0; r[8] = 0; r[9] = 0; r[10] = 0; r[11] = 0
        return r
    }

    /** Собирает IPv4/UDP-пакет-ответ: от DNS-сервера VPN обратно к приложению. */
    fun response(q: DnsQuery, dns: ByteArray): ByteArray {
        val total = 20 + 8 + dns.size
        val b = ByteBuffer.allocate(total)
        b.put(0x45.toByte()).put(0).putShort(total.toShort())
        b.putShort(0).putShort(0x4000.toShort()) // id, DF
        b.put(64).put(17).putShort(0) // TTL, UDP, checksum (позже)
        b.put(q.dstIp).put(q.srcIp)
        b.putShort(q.dstPort.toShort()).putShort(q.srcPort.toShort())
        b.putShort((8 + dns.size).toShort()).putShort(0) // UDP checksum 0 допустим в IPv4
        b.put(dns)
        val arr = b.array()
        val sum = checksum(arr, 0, 20)
        arr[10] = (sum shr 8).toByte()
        arr[11] = sum.toByte()
        return arr
    }

    private fun checksum(a: ByteArray, off: Int, len: Int): Int {
        var sum = 0
        var i = off
        while (i < off + len) {
            sum += ((a[i].toInt() and 0xFF) shl 8) or (a[i + 1].toInt() and 0xFF)
            i += 2
        }
        while (sum shr 16 != 0) sum = (sum and 0xFFFF) + (sum shr 16)
        return sum.inv() and 0xFFFF
    }

    private fun u16(a: ByteArray, i: Int) = ((a[i].toInt() and 0xFF) shl 8) or (a[i + 1].toInt() and 0xFF)
}
