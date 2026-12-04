package com.cleanweb.max

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.VpnService
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

class MainActivity : Activity() {

    private val ui = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private lateinit var stats: TextView
    private lateinit var toggle: Button
    private lateinit var update: Button
    private lateinit var skip: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (24 * resources.displayMetrics.density).toInt()
        status = TextView(this).apply { textSize = 22f; gravity = Gravity.CENTER }
        stats = TextView(this).apply { textSize = 15f; gravity = Gravity.CENTER; setPadding(0, pad / 2, 0, pad) }
        toggle = Button(this).apply { textSize = 18f; setOnClickListener { onToggle() } }
        update = Button(this).apply { text = "Обновить списки рекламы"; setOnClickListener { onUpdate() } }
        val youtube = Button(this).apply {
            text = "▶ Открыть CleanTube"
            textSize = 18f
            setOnClickListener {
                // CleanTube теперь отдельное приложение
                val launch = packageManager.getLaunchIntentForPackage("com.cleanweb.tube")
                if (launch != null) startActivity(launch)
                else android.widget.Toast.makeText(this@MainActivity, "Установите приложение CleanTube (CleanTube.apk)", android.widget.Toast.LENGTH_LONG).show()
            }
        }
        skip = Button(this).apply {
            setOnClickListener { startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        }
        val hint = TextView(this).apply {
            textSize = 13f
            setTextColor(Color.GRAY)
            setPadding(0, pad, 0, 0)
            text = "Блокирует рекламу и трекеры во всех браузерах и приложениях через локальный VPN (DNS-фильтр). " +
                "Трафик никуда не отправляется. Чтобы включалось само: Настройки → Сеть → VPN → CleanWeb DNS → «Постоянный VPN». " +
                "В Chrome отключите «Безопасный DNS», иначе он обходит фильтр.\n\n" +
                "Реклама YouTube идёт с тех же серверов, что и видео, поэтому DNS её не блокирует. Смотрите YouTube в отдельном " +
                "приложении CleanTube (или «Поделиться» → CleanTube в приложении YouTube) — там реклама проматывается сама. " +
                "В Chrome и других браузерах может помочь только автонажатие «Пропустить»: включите " +
                "«Автопропуск рекламы YouTube»: Спец. возможности → Установленные приложения → CleanWeb → Вкл. " +
                "Если переключатель серый: Настройки → Приложения → CleanWeb DNS → ⋮ → «Разрешить ограниченные настройки». " +
                "Полностью без рекламы YouTube в браузере: Firefox + дополнение uBlock Origin."
        }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(pad, pad * 2, pad, pad)
            addView(status); addView(stats); addView(youtube); addView(toggle); addView(update); addView(skip); addView(hint)
        }
        // Android 15+ рисует под системными панелями: отступаем на их высоту
        setContentView(ScrollView(this).apply { fitsSystemWindows = true; addView(column) })
        Blocklist.load(this)
        tick()
    }

    private fun onToggle() {
        if (AdBlockVpnService.running) {
            startService(Intent(this, AdBlockVpnService::class.java).setAction(AdBlockVpnService.ACTION_STOP))
        } else {
            val consent = VpnService.prepare(this)
            if (consent != null) startActivityForResult(consent, 1) else startVpn()
        }
    }

    @Deprecated("Activity API")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 1 && resultCode == RESULT_OK) startVpn()
    }

    private fun startVpn() = startService(Intent(this, AdBlockVpnService::class.java))

    private fun onUpdate() {
        update.isEnabled = false
        update.text = "Скачиваю…"
        Thread {
            val msg = try { "Готово: ${Blocklist.update(this)} доменов" } catch (e: Exception) { "Ошибка: ${e.message}" }
            ui.post {
                update.isEnabled = true
                update.text = "Обновить списки рекламы"
                stats.text = msg // сервис в том же процессе: новый список подхватывается сразу
            }
        }.start()
    }

    private fun tick() {
        val on = AdBlockVpnService.running
        status.text = if (on) "Защита включена" else "Защита выключена"
        status.setTextColor(if (on) Color.rgb(46, 125, 50) else Color.rgb(198, 40, 40))
        toggle.text = if (on) "Выключить" else "Включить"
        skip.text = if (SkipAdService.connected) "Автопропуск YouTube: вкл (пропущено ${SkipAdService.skipped.get()})"
            else "Включить автопропуск рекламы YouTube"
        if (update.isEnabled) {
            stats.text = "Доменов в списке: ${Blocklist.size}\n" +
                "Заблокировано: ${AdBlockVpnService.blocked.get()} из ${AdBlockVpnService.total.get()} запросов"
        }
        ui.postDelayed({ tick() }, 1000)
    }

    override fun onDestroy() {
        ui.removeCallbacksAndMessages(null)
        super.onDestroy()
    }
}
