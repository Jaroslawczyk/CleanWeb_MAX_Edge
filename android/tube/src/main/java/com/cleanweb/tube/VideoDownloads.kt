package com.cleanweb.tube

import android.content.ContentValues
import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import de.sciss.jump3r.lowlevel.LameEncoder
import org.schabi.newpipe.extractor.MediaFormat as NpFormat
import org.schabi.newpipe.extractor.NewPipe
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.localization.Localization
import org.schabi.newpipe.extractor.stream.AudioStream
import org.schabi.newpipe.extractor.stream.DeliveryMethod
import org.schabi.newpipe.extractor.stream.StreamInfo
import org.schabi.newpipe.extractor.stream.VideoStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale

/**
 * Скачивание видео: ссылки на потоки берёт NewPipeExtractor, файлы склеиваются системным MediaMuxer,
 * MP3 кодируется из звуковой дорожки (MediaCodec → PCM → LAME/jump3r).
 */
object VideoDownloads {

    /** Один пункт в меню выбора формата. */
    class Choice(val label: String, val kind: Kind, val video: VideoStream?, val audio: AudioStream?)
    enum class Kind { MP3, MP4_MUXED, MP4_MERGE }

    class Options(val title: String, val choices: List<Choice>)

    @Volatile private var inited = false

    private fun init() {
        if (inited) return
        NewPipe.init(NpDownloader, Localization.fromLocale(Locale.getDefault()))
        inited = true
    }

    /** Варианты для меню. Сеть — вызывать не из UI-потока. */
    fun options(url: String): Options {
        init()
        val info = StreamInfo.getInfo(ServiceList.YouTube, url)
        val audio = info.audioStreams
            .filter { it.deliveryMethod == DeliveryMethod.PROGRESSIVE_HTTP && it.isUrl }
        val m4a = audio.filter { it.format == NpFormat.M4A }.maxByOrNull { it.averageBitrate }
        val bestAudio = m4a ?: audio.maxByOrNull { it.averageBitrate }
        val choices = ArrayList<Choice>()
        if (bestAudio != null) choices += Choice("MP3 — только звук", Kind.MP3, null, bestAudio)

        // MP4 с высоким качеством: видео без звука (H.264) + звук M4A, склеиваем
        val byRes = LinkedHashMap<Int, Choice>()
        if (m4a != null) {
            info.videoOnlyStreams
                .filter { it.deliveryMethod == DeliveryMethod.PROGRESSIVE_HTTP && it.isUrl && it.format == NpFormat.MPEG_4 && (it.codec ?: "").startsWith("avc") }
                .forEach { v ->
                    val h = v.height
                    val cur = byRes[h]
                    if (cur == null || (cur.video?.bitrate ?: 0) < v.bitrate) byRes[h] = Choice("MP4 ${label(v)}", Kind.MP4_MERGE, v, m4a)
                }
        }
        // готовые MP4 со звуком (обычно 360p)
        info.videoStreams
            .filter { it.deliveryMethod == DeliveryMethod.PROGRESSIVE_HTTP && it.isUrl && it.format == NpFormat.MPEG_4 }
            .forEach { v -> if (v.height !in byRes) byRes[v.height] = Choice("MP4 ${label(v)}", Kind.MP4_MUXED, v, null) }
        byRes.keys.sortedDescending().forEach { choices += byRes.getValue(it) }
        return Options(info.name, choices)
    }

    private fun label(v: VideoStream): String {
        val r = v.getResolution().ifBlank { "${v.height}p" }
        return if (v.fps > 30 && !r.contains(v.fps.toString())) "$r ${v.fps}fps" else r
    }

    /** Скачивает выбранный вариант и кладёт в «Загрузки/CleanTube». Возвращает путь для показа. */
    fun download(ctx: Context, title: String, c: Choice, progress: (String) -> Unit): String {
        val tmp = File(ctx.cacheDir, "dl").apply { mkdirs() }
        val safe = title.replace(Regex("[\\\\/:*?\"<>|\\n\\r\\t]"), " ").trim().take(80).ifBlank { "video" }
        return when (c.kind) {
            Kind.MP4_MUXED -> {
                val f = File(tmp, "v.mp4")
                fetch(c.video!!.content, f) { progress("Скачивание: $it%") }
                save(ctx, f, "$safe.mp4", "video/mp4")
            }
            Kind.MP4_MERGE -> {
                val v = File(tmp, "v.mp4"); val a = File(tmp, "a.m4a"); val out = File(tmp, "out.mp4")
                fetch(c.video!!.content, v) { progress("Видео: $it%") }
                fetch(c.audio!!.content, a) { progress("Звук: $it%") }
                progress("Склейка видео и звука…")
                merge(v, a, out)
                v.delete(); a.delete()
                save(ctx, out, "$safe.mp4", "video/mp4")
            }
            Kind.MP3 -> {
                val a = File(tmp, "a.audio"); val out = File(tmp, "out.mp3")
                fetch(c.audio!!.content, a) { progress("Звук: $it%") }
                toMp3(a, out) { progress("Перевод в MP3: $it%") }
                a.delete()
                save(ctx, out, "$safe.mp3", "audio/mpeg")
            }
        }
    }

    /** Скачивание кусками по 8 МБ: без Range YouTube сильно режет скорость. */
    private fun fetch(url: String, dst: File, progress: (Int) -> Unit) {
        val chunk = 8L * 1024 * 1024
        var pos = 0L
        var total = -1L
        FileOutputStream(dst).use { out ->
            val buf = ByteArray(64 * 1024)
            while (total < 0 || pos < total) {
                val conn = URL(url).openConnection() as HttpURLConnection
                conn.setRequestProperty("User-Agent", NpDownloader.USER_AGENT)
                conn.setRequestProperty("Range", "bytes=$pos-${pos + chunk - 1}")
                conn.connectTimeout = 15_000; conn.readTimeout = 30_000
                val code = conn.responseCode
                if (code != 206 && code != 200) { conn.disconnect(); error("HTTP $code") }
                if (total < 0) {
                    total = conn.getHeaderField("Content-Range")?.substringAfter('/')?.toLongOrNull()
                        ?: conn.contentLengthLong.takeIf { it > 0 } ?: Long.MAX_VALUE
                }
                var got = 0L
                conn.inputStream.use { input ->
                    while (true) {
                        val n = input.read(buf); if (n < 0) break
                        out.write(buf, 0, n); got += n; pos += n
                        if (total != Long.MAX_VALUE) progress((pos * 100 / total).toInt())
                    }
                }
                conn.disconnect()
                if (code == 200 || got == 0L) break // сервер отдал весь файл сразу
            }
        }
    }

    /** Видео без звука + звук → один MP4 (системный MediaMuxer, без перекодирования). */
    private fun merge(video: File, audio: File, out: File) {
        val mux = MediaMuxer(out.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        val sources = listOf(video, audio).map { f ->
            val ex = MediaExtractor().apply { setDataSource(f.path) }
            val prefix = if (f == video) "video/" else "audio/"
            val track = (0 until ex.trackCount).first { ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)!!.startsWith(prefix) }
            ex.selectTrack(track)
            ex to mux.addTrack(ex.getTrackFormat(track))
        }
        mux.start()
        val buf = ByteBuffer.allocate(4 * 1024 * 1024)
        val info = MediaCodec.BufferInfo()
        val done = BooleanArray(sources.size)
        while (!done.all { it }) {
            // пишем отсчёт с меньшим временем — дорожки идут вперемешку, как в обычном MP4
            var pick = -1
            for (i in sources.indices) if (!done[i] && (pick < 0 || sources[i].first.sampleTime < sources[pick].first.sampleTime)) pick = i
            val (ex, track) = sources[pick]
            val size = ex.readSampleData(buf, 0)
            if (size < 0) { done[pick] = true; continue }
            info.set(0, size, ex.sampleTime, if (ex.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
            mux.writeSampleData(track, buf, info)
            ex.advance()
        }
        mux.stop(); mux.release()
        sources.forEach { it.first.release() }
    }

    /** Звуковая дорожка → PCM (MediaCodec) → MP3 192 кбит/с (LAME). */
    private fun toMp3(src: File, out: File, progress: (Int) -> Unit) {
        val ex = MediaExtractor().apply { setDataSource(src.path) }
        val track = (0 until ex.trackCount).first { ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)!!.startsWith("audio/") }
        ex.selectTrack(track)
        val fmt = ex.getTrackFormat(track)
        val durationUs = if (fmt.containsKey(MediaFormat.KEY_DURATION)) fmt.getLong(MediaFormat.KEY_DURATION) else 0L
        val codec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME)!!)
        codec.configure(fmt, null, null, 0)
        codec.start()
        var lame: LameEncoder? = null
        var mp3buf = ByteArray(0)
        val info = MediaCodec.BufferInfo()
        var inputDone = false
        FileOutputStream(out).use { fos ->
            while (true) {
                if (!inputDone) {
                    val i = codec.dequeueInputBuffer(10_000)
                    if (i >= 0) {
                        val n = ex.readSampleData(codec.getInputBuffer(i)!!, 0)
                        if (n < 0) { codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inputDone = true }
                        else { codec.queueInputBuffer(i, 0, n, ex.sampleTime, 0); ex.advance() }
                    }
                }
                val o = codec.dequeueOutputBuffer(info, 10_000)
                if (o < 0) continue
                if (lame == null) {
                    val of = codec.getOutputFormat(o)
                    val ch = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceIn(1, 2)
                    val rate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    lame = LameEncoder(javax.sound.sampled.AudioFormat(rate.toFloat(), 16, ch, true, false),
                        192, LameEncoder.CHANNEL_MODE_AUTO, LameEncoder.QUALITY_MIDDLE, false)
                    mp3buf = ByteArray(lame.mP3BufferSize)
                }
                val enc = lame!!
                if (info.size > 0) {
                    val bb = codec.getOutputBuffer(o)!!.order(ByteOrder.LITTLE_ENDIAN)
                    bb.position(info.offset); bb.limit(info.offset + info.size)
                    val pcm = ByteArray(info.size).also { bb.get(it) }
                    val step = enc.pcmBufferSize
                    var off = 0
                    while (off < pcm.size) {
                        val len = minOf(step, pcm.size - off)
                        val n = enc.encodeBuffer(pcm, off, len, mp3buf)
                        if (n > 0) fos.write(mp3buf, 0, n)
                        off += len
                    }
                    if (durationUs > 0) progress((info.presentationTimeUs * 100 / durationUs).toInt().coerceIn(0, 100))
                }
                codec.releaseOutputBuffer(o, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
            }
            lame?.let { val n = it.encodeFinish(mp3buf); if (n > 0) fos.write(mp3buf, 0, n); it.close() }
        }
        codec.stop(); codec.release(); ex.release()
    }

    /** Кладёт файл в общую папку «Загрузки/CleanTube» (видна в галерее и файловом менеджере). */
    private fun save(ctx: Context, f: File, name: String, mime: String): String {
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/CleanTube")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val r = ctx.contentResolver
            val uri = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("не удалось создать файл")
            r.openOutputStream(uri)!!.use { out -> f.inputStream().use { it.copyTo(out) } }
            values.clear(); values.put(MediaStore.Downloads.IS_PENDING, 0)
            r.update(uri, values, null, null)
            f.delete()
            return "Загрузки/CleanTube/$name"
        }
        // Android 8–9: папка приложения, без отдельного разрешения на память
        val dir = File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "CleanTube").apply { mkdirs() }
        val dst = File(dir, name)
        f.copyTo(dst, overwrite = true); f.delete()
        return dst.path
    }
}
