package com.sharelock.pantalla

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.Base64
import java.io.ByteArrayOutputStream

/**
 * Captura de pantalla nativa Android (MediaProjection) en segundo plano.
 * Envía fotogramas JPEG máx. 960px calidad 0.62 cada 850ms cifrados AES-GCM 256-bit
 * y responde automáticamente a request-snapshot incluso si cierras la app.
 */
class ScreenCaptureService : Service() {

    companion object {
        const val ACTION_START = "com.sharelock.pantalla.START_CAPTURE"
        const val ACTION_SET_ROOM = "com.sharelock.pantalla.SET_ROOM"
        const val ACTION_STOP = "com.sharelock.pantalla.STOP_CAPTURE"
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"
        const val EXTRA_ROOM_CODE = "room_code"
        const val EXTRA_SENDER_ID = "sender_id"

        private const val CHANNEL_ID = "sharelock_capture_channel"
        private const val NOTIF_ID = 1001
        private const val LIVE_INTERVAL_MS = 850L
        private const val LIVE_MAX_DIM = 960f
        private const val LIVE_JPEG_QUALITY = 62

        @Volatile
        var isRunning: Boolean = false

        @Volatile
        var onFrameCallback: ((String) -> Unit)? = null

        @Volatile
        var onStoppedCallback: (() -> Unit)? = null
    }

    private val cloudStreamer = CloudMqttStreamer()
    private var currentRoomCode: String = ""
    private var currentSenderId: String = ""
    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var workerThread: HandlerThread? = null
    private var workerHandler: Handler? = null
    private var lastPreviewMs = 0L
    private var lastCloudSentMs = 0L

    @Volatile
    private var latestBase64Frame: String = ""

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        cloudStreamer.onPeerPresenceChanged = { connected ->
            syncFloatingBanner(if (connected) "online" else "waiting", isRunning)
        }
        cloudStreamer.onSnapshotRequested = { autoAnalyze ->
            val snap = latestBase64Frame
            if (snap.isNotEmpty()) {
                cloudStreamer.sendSnapshotFrame(snap, autoAnalyze)
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                currentRoomCode = intent.getStringExtra(EXTRA_ROOM_CODE).orEmpty().trim().uppercase()
                currentSenderId = intent.getStringExtra(EXTRA_SENDER_ID).orEmpty().trim()
                startForegroundWithNotification()

                val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
                val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(EXTRA_RESULT_DATA)
                }

                if (resultData != null) {
                    isRunning = true
                    if (currentRoomCode.length == 8) {
                        cloudStreamer.start(currentRoomCode, currentSenderId)
                        syncFloatingBanner("waiting", true)
                    }
                    setupProjection(resultCode, resultData)
                } else {
                    stopProjection()
                    stopSelf()
                }
            }
            ACTION_SET_ROOM -> {
                val newCode = intent.getStringExtra(EXTRA_ROOM_CODE).orEmpty().trim().uppercase()
                val newSender = intent.getStringExtra(EXTRA_SENDER_ID).orEmpty().trim()
                currentRoomCode = newCode
                if (newSender.isNotBlank()) currentSenderId = newSender
                if (isRunning) {
                    if (newCode.length == 8) {
                        cloudStreamer.start(newCode, currentSenderId)
                        syncFloatingBanner("waiting", true)
                    } else {
                        cloudStreamer.stop()
                    }
                    updateNotification()
                }
            }
            ACTION_STOP -> {
                stopProjection()
                onStoppedCallback?.invoke()
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private fun syncFloatingBanner(state: String, sharing: Boolean) {
        if (currentRoomCode.length != 8) return
        try {
            val intent = Intent(this, FloatingCodeService::class.java).apply {
                action = FloatingCodeService.ACTION_SHOW_OR_UPDATE
                putExtra(FloatingCodeService.EXTRA_ROOM_CODE, currentRoomCode)
                putExtra(FloatingCodeService.EXTRA_CONN_STATE, state)
                putExtra(FloatingCodeService.EXTRA_IS_SHARING, sharing)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(intent)
            } else {
                startService(intent)
            }
        } catch (_: Exception) {}
    }

    private fun buildNotification(): Notification {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "ShareLock Captura en Vivo",
                NotificationManager.IMPORTANCE_LOW
            )
            nm.createNotificationChannel(channel)
        }

        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            this, 0, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(this, ScreenCaptureService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPending = PendingIntent.getService(
            this, 1, stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val statusText = if (currentRoomCode.length == 8) {
            "Sala $currentRoomCode • Compartiendo cifrado AES-256"
        } else {
            "Capturando pantalla en segundo plano"
        }

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        return builder
            .setContentTitle("ShareLock EN VIVO")
            .setContentText(statusText)
            .setSmallIcon(android.R.drawable.ic_menu_share)
            .setContentIntent(openPending)
            .setOngoing(true)
            .addAction(
                Notification.Action.Builder(
                    android.R.drawable.ic_media_pause,
                    "Detener",
                    stopPending
                ).build()
            )
            .build()
    }

    private fun startForegroundWithNotification() {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIF_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIF_ID, notification)
        }
    }

    private fun updateNotification() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_ID, buildNotification())
    }

    private fun setupProjection(resultCode: Int, data: Intent) {
        releaseProjectionOnly()
        val metrics = resources.displayMetrics
        val maxDim = maxOf(metrics.widthPixels, metrics.heightPixels).toFloat()
        val scale = minOf(1.0f, LIVE_MAX_DIM / maxOf(1f, maxDim))
        val width = maxOf(2, ((metrics.widthPixels * scale).toInt() / 2) * 2)
        val height = maxOf(2, ((metrics.heightPixels * scale).toInt() / 2) * 2)
        val density = metrics.densityDpi

        workerThread = HandlerThread("ShareLockCaptureWorker").apply { start() }
        workerHandler = Handler(workerThread!!.looper)

        val mpManager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        mediaProjection = mpManager.getMediaProjection(resultCode, data)

        mediaProjection?.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                stopProjection()
                onStoppedCallback?.invoke()
                stopSelf()
            }
        }, workerHandler)

        imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        imageReader?.setOnImageAvailableListener({ reader ->
            val img = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
            val now = System.currentTimeMillis()
            if (now - lastPreviewMs < 250L) {
                img.close()
                return@setOnImageAvailableListener
            }
            lastPreviewMs = now

            try {
                val plane = img.planes[0]
                val buffer = plane.buffer
                val pixelStride = plane.pixelStride
                val rowStride = plane.rowStride
                val rowPadding = rowStride - pixelStride * width

                val paddedWidth = width + rowPadding / pixelStride
                val fullBmp = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888)
                fullBmp.copyPixelsFromBuffer(buffer)

                val cropped = if (paddedWidth != width) {
                    Bitmap.createBitmap(fullBmp, 0, 0, width, height)
                } else {
                    fullBmp
                }

                val out = ByteArrayOutputStream()
                cropped.compress(Bitmap.CompressFormat.JPEG, LIVE_JPEG_QUALITY, out)
                if (cropped !== fullBmp) cropped.recycle()
                fullBmp.recycle()

                val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                latestBase64Frame = b64

                // Envío nativo cifrado cada 850ms en segundo plano
                if (currentRoomCode.length == 8 && now - lastCloudSentMs >= LIVE_INTERVAL_MS) {
                    lastCloudSentMs = now
                    cloudStreamer.sendLiveFrame(b64)
                }

                // Vista previa en la WebView si la app está abierta
                onFrameCallback?.invoke(b64)
            } catch (_: Exception) {
            } finally {
                img.close()
            }
        }, workerHandler)

        virtualDisplay = mediaProjection?.createVirtualDisplay(
            "ShareLockVirtualDisplay",
            width,
            height,
            density,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader?.surface,
            null,
            workerHandler
        )
    }

    private fun releaseProjectionOnly() {
        try { virtualDisplay?.release() } catch (_: Exception) {}
        virtualDisplay = null
        try { imageReader?.close() } catch (_: Exception) {}
        imageReader = null
        try { mediaProjection?.stop() } catch (_: Exception) {}
        mediaProjection = null
        workerThread?.quitSafely()
        workerThread = null
        workerHandler = null
    }

    private fun stopProjection() {
        isRunning = false
        cloudStreamer.stop()
        releaseProjectionOnly()
        syncFloatingBanner("waiting", false)
    }

    override fun onDestroy() {
        stopProjection()
        super.onDestroy()
    }
}
