package app.studyguide.reader.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONArray
import java.io.File
import java.util.Locale

/**
 * Keeps document reading alive after the webview is backgrounded or the screen turns off.
 * A media foreground service plus a partial wake lock is what Android requires for that.
 */
class ReadingService : Service(), TextToSpeech.OnInitListener {
    companion object {
        const val ACTION_START = "app.studyguide.reader.phone.READ_START"
        const val ACTION_PAUSE = "app.studyguide.reader.phone.READ_PAUSE"
        const val ACTION_RESUME = "app.studyguide.reader.phone.READ_RESUME"
        const val ACTION_TOGGLE = "app.studyguide.reader.phone.READ_TOGGLE"
        const val ACTION_STOP = "app.studyguide.reader.phone.READ_STOP"
        const val ACTION_PREVIOUS = "app.studyguide.reader.phone.READ_PREVIOUS"
        const val ACTION_NEXT = "app.studyguide.reader.phone.READ_NEXT"
        const val ACTION_RATE = "app.studyguide.reader.phone.READ_RATE"
        const val ACTION_PROGRESS = "app.studyguide.reader.phone.READ_PROGRESS"

        const val EXTRA_FILE = "reading_file"
        const val EXTRA_START = "start"
        const val EXTRA_RATE = "rate"
        const val EXTRA_TITLE = "title"

        @Volatile var running = false
        private const val CHANNEL = "studyguide-reading"
        private const val NOTIFICATION_ID = 41
        private const val PREFS = "studyguide-reading"
    }

    private lateinit var tts: TextToSpeech
    private lateinit var session: MediaSession
    private var ready = false
    private var started = false
    private var playing = false
    private var chunks: List<String> = emptyList()
    private var pages: List<Int> = emptyList()
    private var index = 0
    private var rate = 1f
    private var title = "studyGuide"
    private var wake: PowerManager.WakeLock? = null
    private val main = Handler(Looper.getMainLooper())

    override fun onCreate() {
        super.onCreate()
        running = true
        val channel = NotificationChannel(CHANNEL, "Reading aloud", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Playback controls for reading a document aloud."
            setShowBadge(false)
        }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        session = MediaSession(this, "studyGuideReading").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() = resumeReading()
                override fun onPause() = pauseReading()
                override fun onStop() = stopReading()
                override fun onSkipToNext() = step(1)
                override fun onSkipToPrevious() = step(-1)
                override fun onSeekTo(pos: Long) {
                    index = pos.toInt().coerceIn(0, (chunks.size - 1).coerceAtLeast(0))
                    if (playing) speakCurrent() else publish()
                }
            })
            isActive = true
        }
        tts = TextToSpeech(applicationContext, this)
    }

    override fun onInit(status: Int) {
        if (status != TextToSpeech.SUCCESS) {
            playing = false
            publish()
            stopSelf()
            return
        }
        ready = true
        tts.setSpeechRate(rate)
        val language = tts.setLanguage(Locale.getDefault())
        if (language == TextToSpeech.LANG_MISSING_DATA || language == TextToSpeech.LANG_NOT_SUPPORTED) {
            tts.language = Locale.US
        }
        tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                main.post { publish() }
            }
            override fun onError(utteranceId: String?) {
                main.post {
                    if (utteranceId == "reading-$index") advance()
                }
            }
            override fun onDone(utteranceId: String?) {
                main.post {
                    if (utteranceId == "reading-$index") advance()
                }
            }

            override fun onRangeStart(utteranceId: String?, start: Int, end: Int, frame: Int) {
                main.post {
                    if (utteranceId == "reading-$index" && end > start) publishWord(start, end)
                }
            }
        })
        if (playing) speakCurrent()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null) {
            if (!restore()) {
                stopSelf()
                return START_NOT_STICKY
            }
        } else {
            when (intent.action) {
                ACTION_START -> {
                    val payload = intent.getStringExtra(EXTRA_FILE)?.let { runCatching { JSONArray(File(it).readText()) }.getOrNull() }
                    if (payload == null) {
                        stopSelf()
                        return START_NOT_STICKY
                    }
                    val texts = ArrayList<String>()
                    val pageNumbers = ArrayList<Int>()
                    for (i in 0 until payload.length()) {
                        val item = payload.optJSONObject(i) ?: continue
                        val text = item.optString("text", "").trim()
                        if (text.isEmpty()) continue
                        texts.add(text)
                        pageNumbers.add(item.optInt("page", 1).coerceAtLeast(1))
                    }
                    File(intent.getStringExtra(EXTRA_FILE) ?: "").delete()
                    chunks = texts
                    pages = pageNumbers
                    index = intent.getIntExtra(EXTRA_START, 0).coerceIn(0, (chunks.size - 1).coerceAtLeast(0))
                    rate = intent.getFloatExtra(EXTRA_RATE, 1f).coerceIn(0.5f, 3f)
                    title = intent.getStringExtra(EXTRA_TITLE) ?: "studyGuide"
                    playing = chunks.isNotEmpty()
                    persist()
                }
                ACTION_PAUSE -> {
                    pauseReading()
                    return START_STICKY
                }
                ACTION_RESUME -> {
                    resumeReading()
                    return START_STICKY
                }
                ACTION_TOGGLE -> {
                    if (playing) pauseReading() else resumeReading()
                    return START_STICKY
                }
                ACTION_STOP -> {
                    stopReading()
                    return START_NOT_STICKY
                }
                ACTION_PREVIOUS -> {
                    step(-1)
                    return START_STICKY
                }
                ACTION_NEXT -> {
                    step(1)
                    return START_STICKY
                }
                ACTION_RATE -> {
                    rate = intent.getFloatExtra(EXTRA_RATE, rate).coerceIn(0.5f, 3f)
                    tts.setSpeechRate(rate)
                    persist()
                    if (playing) speakCurrent() else publish()
                    return START_STICKY
                }
            }
        }
        if (chunks.isEmpty()) {
            stopSelf()
            return START_NOT_STICKY
        }
        startAsForeground()
        if (ready && playing) speakCurrent() else publish()
        return START_STICKY
    }

    private fun startAsForeground() {
        if (!started) {
            startForeground(NOTIFICATION_ID, notification())
            started = true
        } else {
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification())
        }
        setWake(playing)
    }

    private fun setWake(active: Boolean) {
        if (!active) {
            wake?.release()
            wake = null
            return
        }
        if (wake == null) {
            wake = (getSystemService(POWER_SERVICE) as PowerManager)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "studyGuide:reading")
                .apply { setReferenceCounted(false); acquire() }
        }
    }

    private fun speakCurrent() {
        if (!ready || chunks.isEmpty()) return
        if (index !in chunks.indices) {
            stopReading()
            return
        }
        persist()
        publish()
        tts.speak(chunks[index], TextToSpeech.QUEUE_FLUSH, null, "reading-$index")
    }

    private fun advance() {
        if (!playing) return
        index += 1
        if (index >= chunks.size) {
            playing = false
            persist()
            publish()
            stopSelf()
            return
        }
        speakCurrent()
    }

    private fun pauseReading() {
        playing = false
        setWake(false)
        tts.stop()
        persist()
        publish()
    }

    private fun resumeReading() {
        if (chunks.isEmpty()) return
        playing = true
        setWake(true)
        persist()
        if (ready) speakCurrent() else publish()
    }

    private fun step(delta: Int) {
        if (chunks.isEmpty()) return
        index = (index + delta).coerceIn(0, chunks.size - 1)
        persist()
        if (playing) speakCurrent() else publish()
    }

    private fun stopReading() {
        playing = false
        setWake(false)
        tts.stop()
        persist()
        publish()
        stopSelf()
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        fun action(name: String, code: Int) = PendingIntent.getService(
            this, code, Intent(this, ReadingService::class.java).setAction(name),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val previous = action(ACTION_PREVIOUS, 1)
        val toggle = action(if (playing) ACTION_PAUSE else ACTION_RESUME, 2)
        val next = action(ACTION_NEXT, 3)
        val page = pages.getOrElse(index) { 1 }
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(title)
            .setContentText("Page $page")
            .setContentIntent(open)
            .setOngoing(playing)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .addAction(android.R.drawable.ic_media_previous, "Previous", previous)
            .addAction(
                if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
                if (playing) "Pause" else "Play",
                toggle,
            )
            .addAction(android.R.drawable.ic_media_next, "Next", next)
            .setStyle(
                Notification.MediaStyle()
                    .setMediaSession(session.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2),
            )
            .build()
    }

    private fun publishWord(start: Int, end: Int) {
        val page = pages.getOrElse(index) { 1 }
        sendBroadcast(Intent(ACTION_PROGRESS).setPackage(packageName)
            .putExtra("index", index)
            .putExtra("page", page)
            .putExtra("playing", playing)
            .putExtra("wordStart", start)
            .putExtra("wordEnd", end))
    }

    private fun publish() {
        val page = pages.getOrElse(index) { 1 }
        val actions = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
            PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP or
            PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or
            PlaybackState.ACTION_SEEK_TO
        session.setPlaybackState(
            PlaybackState.Builder()
                .setActions(actions)
                .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, index.toLong(), rate)
                .build(),
        )
        session.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, "Page $page")
                .build(),
        )
        if (started) getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification())
        val event = Intent(ACTION_PROGRESS).setPackage(packageName)
            .putExtra("index", index)
            .putExtra("page", page)
            .putExtra("playing", playing)
        sendBroadcast(event)
    }

    private fun persist() {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
            .putString("chunks", JSONArray(chunks).toString())
            .putString("pages", JSONArray(pages).toString())
            .putInt("index", index)
            .putFloat("rate", rate)
            .putString("title", title)
            .putBoolean("playing", playing)
            .apply()
    }

    private fun restore(): Boolean {
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        val raw = prefs.getString("chunks", null) ?: return false
        val array = JSONArray(raw)
        chunks = (0 until array.length()).map { array.optString(it) }
        val pageArray = JSONArray(prefs.getString("pages", "[]"))
        pages = (0 until pageArray.length()).map { pageArray.optInt(it, 1) }
        index = prefs.getInt("index", 0).coerceIn(0, (chunks.size - 1).coerceAtLeast(0))
        rate = prefs.getFloat("rate", 1f)
        title = prefs.getString("title", "studyGuide") ?: "studyGuide"
        playing = prefs.getBoolean("playing", false)
        return chunks.isNotEmpty()
    }

    override fun onDestroy() {
        running = false
        playing = false
        tts.stop()
        tts.shutdown()
        wake?.release()
        wake = null
        session.isActive = false
        session.release()
        if (started) {
            val event = Intent(ACTION_PROGRESS).setPackage(packageName)
                .putExtra("index", index)
                .putExtra("page", pages.getOrElse(index) { 1 })
                .putExtra("playing", false)
            sendBroadcast(event)
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
