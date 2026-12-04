package com.cleanweb.tube

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import android.app.AlertDialog
import android.graphics.Color
import android.view.Gravity
import com.cleanweb.max.Blocklist
import java.io.ByteArrayInputStream

/**
 * YouTube без рекламы внутри приложения: WebView + скрипт yt.js (глушит и проматывает рекламу,
 * жмёт «Пропустить», убирает рекламные блоки) + блокировка рекламных доменов из Blocklist.
 * В чужой браузер (Chrome) свой скрипт вставить нельзя — поэтому отдельный просмотрщик.
 */
class TubeActivity : Activity() {

    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private var fullscreen: View? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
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
        // вход в аккаунт = cookie сайта: принимаем и сохраняем на диск (см. onPause)
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        // страница сообщает, играет ли видео: пока играет — экран не гаснет (WebView сам этого не делает)
        web.addJavascriptInterface(object {
            @JavascriptInterface
            fun setPlaying(playing: Boolean) = runOnUiThread {
                if (playing) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
            @JavascriptInterface
            fun download(url: String) = runOnUiThread { askDownload(url) }
        }, "CleanWebAndroid")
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
                fullscreenCallback = callback
                root.addView(view, ViewGroup.LayoutParams(-1, -1))
                web.visibility = View.GONE
                setVideoFullscreen(true)
                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            }
            override fun onHideCustomView() = exitFullscreen()
        }
        if (savedInstanceState != null) web.restoreState(savedInstanceState) else web.loadUrl(startUrl(intent))
    }

    @Volatile private var downloading = false
    private val status by lazy {
        TextView(this).apply {
            setBackgroundColor(Color.argb(220, 0, 105, 92)); setTextColor(Color.WHITE)
            textSize = 14f; gravity = Gravity.CENTER
            val p = (10 * resources.displayMetrics.density).toInt(); setPadding(p, p, p, p)
            visibility = View.GONE
            root.addView(this, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        }
    }

    /** Кнопка «⬇» на странице: получаем форматы и даём выбрать MP3 или MP4 нужного качества. */
    private fun askDownload(url: String) {
        if (downloading) { Toast.makeText(this, "Уже скачивается, дождитесь окончания", Toast.LENGTH_SHORT).show(); return }
        val wait = AlertDialog.Builder(this).setMessage("Получаю форматы…").setCancelable(true).show()
        Thread {
            val res = runCatching { VideoDownloads.options(url) }
            runOnUiThread {
                wait.dismiss()
                val opts = res.getOrElse { Toast.makeText(this, "Не удалось получить видео: ${it.message}", Toast.LENGTH_LONG).show(); return@runOnUiThread }
                if (opts.choices.isEmpty()) { Toast.makeText(this, "Нет доступных форматов", Toast.LENGTH_LONG).show(); return@runOnUiThread }
                AlertDialog.Builder(this)
                    .setTitle("Скачать: ${opts.title.take(60)}")
                    .setItems(opts.choices.map { it.label }.toTypedArray()) { _, i -> startDownload(opts.title, opts.choices[i]) }
                    .setNegativeButton("Отмена", null)
                    .show()
            }
        }.start()
    }

    private fun startDownload(title: String, c: VideoDownloads.Choice) {
        downloading = true
        status.text = "Подготовка…"; status.visibility = View.VISIBLE
        Thread {
            val res = runCatching { VideoDownloads.download(applicationContext, title, c) { msg -> runOnUiThread { status.text = msg } } }
            runOnUiThread {
                downloading = false
                status.visibility = View.GONE
                val msg = res.fold({ "Готово: $it" }, { "Ошибка скачивания: ${it.message}" })
                Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
            }
        }.start()
    }

    private fun exitFullscreen() {
        val v = fullscreen ?: return
        root.removeView(v)
        fullscreen = null
        fullscreenCallback?.onCustomViewHidden()
        fullscreenCallback = null
        web.visibility = View.VISIBLE
        setVideoFullscreen(false)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }

    /**
     * Полный экран видео: прячем строку состояния и панель навигации, рисуем под вырезом камеры.
     * Без этого в горизонтали оставались полосы сверху и слева — отступы fitsSystemWindows под системные панели.
     */
    @Suppress("DEPRECATION")
    private fun setVideoFullscreen(on: Boolean) {
        root.fitsSystemWindows = !on
        if (on) root.setPadding(0, 0, 0, 0)
        if (Build.VERSION.SDK_INT >= 28) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = if (on) {
                    if (Build.VERSION.SDK_INT >= 30) WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                    else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                } else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT
            }
        }
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(!on)
            window.insetsController?.let {
                if (on) {
                    it.hide(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                    it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                } else it.show(WindowInsets.Type.systemBars())
            }
        } else {
            window.decorView.systemUiVisibility = if (on) {
                View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            } else 0
        }
        root.requestApplyInsets()
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush() // чтобы вход не терялся, если систему закроет приложение
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // повторный запуск значком (без ссылки) не должен сбрасывать открытое видео на главную
        if (intent.dataString != null || intent.hasExtra(Intent.EXTRA_TEXT)) web.loadUrl(startUrl(intent))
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
            fullscreen != null -> exitFullscreen()
            web.canGoBack() -> web.goBack()
            else -> @Suppress("DEPRECATION") super.onBackPressed()
        }
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }
}
