package com.cleanweb.max

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import java.io.ByteArrayInputStream

/**
 * YouTube без рекламы внутри приложения: WebView + скрипт yt.js (глушит и проматывает рекламу,
 * жмёт «Пропустить», убирает рекламные блоки) + блокировка рекламных доменов из Blocklist.
 * В чужой браузер (Chrome) свой скрипт вставить нельзя — поэтому отдельный просмотрщик.
 */
class YouTubeActivity : Activity() {

    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private var fullscreen: View? = null
    private val script by lazy { assets.open("yt.js").bufferedReader().use { it.readText() } }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Blocklist.load(this)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        web = WebView(this)
        root = FrameLayout(this).apply { fitsSystemWindows = true; addView(web) }
        setContentView(root)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse? {
                val host = req.url.host ?: return null
                return if (Blocklist.isBlocked(host)) WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0))) else null
            }
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val host = req.url.host ?: return false
                if (host.endsWith("youtube.com") || host.endsWith("google.com") || host.endsWith("youtu.be")) return false
                // ссылки рекламодателей и прочие сайты — во внешний браузер
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, req.url)) }
                return true
            }
            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) = inject()
            override fun onPageFinished(view: WebView, url: String?) = inject()
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, newProgress: Int) = inject()
            override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                fullscreen = view
                root.addView(view, ViewGroup.LayoutParams(-1, -1))
                web.visibility = View.GONE
                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            }
            override fun onHideCustomView() {
                fullscreen?.let { root.removeView(it) }
                fullscreen = null
                web.visibility = View.VISIBLE
                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
        if (savedInstanceState != null) web.restoreState(savedInstanceState) else web.loadUrl(startUrl(intent))
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        web.loadUrl(startUrl(intent))
    }

    /** Ссылка из «Открыть с помощью» или «Поделиться» из приложения YouTube. */
    private fun startUrl(i: Intent?): String {
        val raw = i?.dataString ?: i?.getStringExtra(Intent.EXTRA_TEXT)?.let { Regex("https?://\\S+").find(it)?.value }
        val u = raw?.let(Uri::parse) ?: return "https://m.youtube.com/"
        val host = u.host ?: return "https://m.youtube.com/"
        return when {
            host == "youtu.be" -> "https://m.youtube.com/watch?v=" + u.lastPathSegment
            host.endsWith("youtube.com") -> u.buildUpon().authority("m.youtube.com").build().toString()
            else -> "https://m.youtube.com/"
        }
    }

    private fun inject() = web.evaluateJavascript(script, null)

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    @Deprecated("Activity API")
    override fun onBackPressed() {
        when {
            fullscreen != null -> web.webChromeClient?.onHideCustomView()
            web.canGoBack() -> web.goBack()
            else -> @Suppress("DEPRECATION") super.onBackPressed()
        }
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }
}
