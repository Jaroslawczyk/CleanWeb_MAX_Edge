package com.cleanweb.max

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.graphics.Rect
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.atomic.AtomicInteger

/**
 * Служба специальных возможностей: видит кнопку «Пропустить» рекламы YouTube в любом браузере
 * и в приложении YouTube и нажимает её. DNS-фильтр рекламу YouTube убрать не может —
 * она идёт с тех же серверов, что и видео.
 */
class SkipAdService : AccessibilityService() {

    companion object {
        @Volatile var connected = false; private set
        val skipped = AtomicInteger()

        private val SKIP_RE = Regex("^(пропустить|skip|pomiń|überspringen|пропусни)(\\s+(рекламу|ads?|reklam\\w*|werbung))?[\\s›>▶|⏭\\u25B6\\uFE0F]*$", RegexOption.IGNORE_CASE)
        private val AD_MARKERS = listOf("Реклама", "Reklama", "Sponsored", "Werbung", "Ad ·", "Ad •", "Спонсор")
    }

    private var lastScan = 0L
    private var lastClick = 0L

    override fun onServiceConnected() { connected = true }
    override fun onUnbind(intent: android.content.Intent?): Boolean { connected = false; return super.onUnbind(intent) }
    override fun onInterrupt() {}

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val now = SystemClock.uptimeMillis()
        if (now - lastScan < 400 || now - lastClick < 1500) return
        lastScan = now
        // ищем по всем окнам (браузер может быть не «активным» окном), обходим дерево сами:
        // findAccessibilityNodeInfosByText не видит часть узлов веб-страниц в Chrome
        for (w in windows) {
            val root = w.root ?: continue
            var hasAd = false
            val skips = ArrayList<AccessibilityNodeInfo>()
            walk(root, 0) { n ->
                val label = (n.text ?: n.contentDescription)?.toString()?.trim() ?: return@walk
                if (label.length > 80) return@walk
                if (!hasAd && AD_MARKERS.any { label.contains(it) }) hasAd = true
                if (label.length <= 40 && SKIP_RE.matches(label) && n.isVisibleToUser) skips.add(n)
            }
            if (!hasAd) continue
            for (n in skips) {
                if (press(n)) { lastClick = now; skipped.incrementAndGet(); Log.d("CleanWebSkip", "skip pressed: ${n.text ?: n.contentDescription}"); return }
            }
        }
    }

    private var budget = 0
    private fun walk(root: AccessibilityNodeInfo, depth: Int, visit: (AccessibilityNodeInfo) -> Unit) {
        if (depth == 0) budget = 4000
        if (depth > 60 || --budget < 0) return
        visit(root)
        for (i in 0 until root.childCount) walk(root.getChild(i) ?: continue, depth + 1, visit)
    }

    private fun press(node: AccessibilityNodeInfo): Boolean {
        var n: AccessibilityNodeInfo? = node
        repeat(4) {
            val cur = n ?: return@repeat
            if (cur.isClickable && cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true
            n = cur.parent
        }
        // запасной путь: настоящее касание по центру кнопки
        val r = Rect().also(node::getBoundsInScreen)
        if (r.isEmpty) return false
        val path = Path().apply { moveTo(r.exactCenterX(), r.exactCenterY()) }
        return dispatchGesture(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, 60)).build(), null, null)
    }
}
