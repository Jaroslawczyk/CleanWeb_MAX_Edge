package com.cleanweb.max

import android.content.Context
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/** Набор рекламных доменов: встроенный список (из правил расширения) + скачанный hosts-файл. */
object Blocklist {
    private const val HOSTS_URL = "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts"
    private const val HOSTS_FILE = "hosts.txt"

    @Volatile
    private var domains: Set<String> = emptySet()

    val size: Int get() = domains.size

    fun load(context: Context) {
        val set = HashSet<String>(200_000)
        context.assets.open("blocklist.txt").bufferedReader().useLines { lines ->
            lines.forEach { addLine(set, it) }
        }
        val hosts = File(context.filesDir, HOSTS_FILE)
        if (hosts.exists()) hosts.bufferedReader().useLines { lines -> lines.forEach { addLine(set, it) } }
        domains = set
    }

    /** Скачивает свежий hosts-список. Вызывать не из UI-потока. */
    fun update(context: Context): Int {
        val conn = URL(HOSTS_URL).openConnection() as HttpURLConnection
        conn.connectTimeout = 15_000
        conn.readTimeout = 30_000
        try {
            if (conn.responseCode != 200) error("HTTP ${conn.responseCode}")
            val tmp = File(context.filesDir, "$HOSTS_FILE.tmp")
            conn.inputStream.use { input -> tmp.outputStream().use { input.copyTo(it) } }
            tmp.renameTo(File(context.filesDir, HOSTS_FILE))
        } finally {
            conn.disconnect()
        }
        load(context)
        return size
    }

    /** Домен заблокирован, если в списке он сам или любой родительский домен. */
    fun isBlocked(name: String): Boolean {
        var d = name.lowercase().trimEnd('.')
        val set = domains
        while (true) {
            if (d in set) return true
            val dot = d.indexOf('.')
            if (dot < 0) return false
            d = d.substring(dot + 1)
            if (d.indexOf('.') < 0) return false // не блокируем целые зоны вроде "com"
        }
    }

    private fun addLine(set: MutableSet<String>, raw: String) {
        val line = raw.substringBefore('#').trim()
        if (line.isEmpty()) return
        val parts = line.split(Regex("\\s+"))
        // форматы: "domain" или hosts "0.0.0.0 domain"
        val domain = (if (parts.size >= 2) parts[1] else parts[0]).lowercase()
        if (domain == "localhost" || domain == "0.0.0.0" || domain.endsWith(".localdomain") || '.' !in domain) return
        set.add(domain)
    }
}
