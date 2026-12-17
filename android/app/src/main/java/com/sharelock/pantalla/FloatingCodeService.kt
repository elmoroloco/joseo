package com.sharelock.pantalla

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import kotlin.math.abs

/**
 * Servicio en primer plano estilo Bytello Share:
 * Mantiene una barra flotante arrastrable SIEMPRE VISIBLE encima de otras apps
 * con el código de sala de 8 caracteres y el estado cifrado, incluso si cierras
 * o minimizas la aplicación principal.
 */
class FloatingCodeService : Service() {

    companion object {
        const val ACTION_SHOW_OR_UPDATE = "com.sharelock.pantalla.FLOATING_UPDATE"
        const val ACTION_HIDE = "com.sharelock.pantalla.FLOATING_HIDE"
        const val ACTION_COPY_CODE = "com.sharelock.pantalla.FLOATING_COPY"

        const val EXTRA_ROOM_CODE = "room_code"
        const val EXTRA_CONN_STATE = "conn_state"
        const val EXTRA_IS_SHARING = "is_sharing"

        private const val PREFS_NAME = "sharelock_floating_prefs"
        private const val KEY_CODE = "last_room_code"
        private const val CHANNEL_ID = "sharelock_floating_code_channel"
        private const val NOTIF_ID = 2001

        @Volatile
        var isOverlayVisible: Boolean = false

        @Volatile
        var isServiceRunning: Boolean = false

        @Volatile
        var onOverlayVisibilityChanged: ((Boolean) -> Unit)? = null
    }

    private var windowManager: WindowManager? = null
    private var overlayRoot: View? = null
    private var overlayParams: WindowManager.LayoutParams? = null
    private var dotView: View? = null
    private var codeTextView: TextView? = null
    private var statusTextView: TextView? = null
    private var borderDrawable: GradientDrawable? = null

    private var currentCode: String = "--------"
    private var currentState: String = "waiting"
    private var isSharing: Boolean = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val saved = prefs.getString(KEY_CODE, "").orEmpty().trim().uppercase()
        if (saved.length == 8) {
            currentCode = saved
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_HIDE -> {
                removeOverlayView()
                isServiceRunning = false
                onOverlayVisibilityChanged?.invoke(false)
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_COPY_CODE -> {
                copyCodeToClipboard()
                return START_STICKY
            }
            else -> {
                val incomingCode = intent?.getStringExtra(EXTRA_ROOM_CODE)?.trim()?.uppercase().orEmpty()
                if (incomingCode.length == 8) {
                    currentCode = incomingCode
                    getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                        .edit()
                        .putString(KEY_CODE, currentCode)
                        .apply()
                }
                val incomingState = intent?.getStringExtra(EXTRA_CONN_STATE)?.trim().orEmpty()
                if (incomingState.isNotEmpty()) {
                    currentState = incomingState
                }
                if (intent != null && intent.hasExtra(EXTRA_IS_SHARING)) {
                    isSharing = intent.getBooleanExtra(EXTRA_IS_SHARING, isSharing)
                }

                isServiceRunning = true
                startForegroundCompat()
                ensureOverlayView()
                refreshOverlayContent()
                updateNotification()
            }
        }
        return START_STICKY
    }

    private fun formatCode(code: String): String {
        val clean = code.trim().uppercase()
        return if (clean.length == 8) "${clean.substring(0, 4)} ${clean.substring(4)}" else clean
    }

    private fun copyCodeToClipboard() {
        if (currentCode.length != 8) return
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("Código ShareLock", currentCode))
        Toast.makeText(this, "Código copiado: $currentCode", Toast.LENGTH_SHORT).show()
    }

    private fun openMainApp() {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        startActivity(openIntent)
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    private fun ensureOverlayView() {
        if (!Settings.canDrawOverlays(this)) {
            isOverlayVisible = false
            onOverlayVisibilityChanged?.invoke(false)
            return
        }
        if (overlayRoot != null) {
            isOverlayVisible = true
            onOverlayVisibilityChanged?.invoke(true)
            return
        }

        val bg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(16).toFloat()
            setColor(Color.parseColor("#EC0B1120"))
            setStroke(dp(1), Color.parseColor("#8038BDF8"))
        }
        borderDrawable = bg

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = bg
            setPadding(dp(12), dp(8), dp(10), dp(8))
            elevation = dp(10).toFloat()
        }

        // Punto de estado
        val dot = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(10), dp(10)).apply {
                marginEnd = dp(9)
            }
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#F59E0B"))
            }
        }
        dotView = dot

        // Columna de código + estado
        val textCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                marginEnd = dp(10)
            }
        }

        val codeTv = TextView(this).apply {
            text = formatCode(currentCode)
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
            letterSpacing = 0.08f
        }
        codeTextView = codeTv

        val statusTv = TextView(this).apply {
            text = "Sala cifrada • E2EE"
            setTextColor(Color.parseColor("#94A3B8"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10f)
            typeface = Typeface.DEFAULT_BOLD
        }
        statusTextView = statusTv

        textCol.addView(codeTv)
        textCol.addView(statusTv)

        // Botón Abrir app
        val openBtn = makeMiniButton("↗", "#1E293B") {
            openMainApp()
        }

        // Botón Cerrar flotante
        val closeBtn = makeMiniButton("✕", "#7F1D1D") {
            val hideIntent = Intent(this, FloatingCodeService::class.java).apply {
                action = ACTION_HIDE
            }
            startService(hideIntent)
        }

        container.addView(dot)
        container.addView(textCol)
        container.addView(openBtn)
        container.addView(closeBtn)

        val typeFlag = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            typeFlag,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(16)
            y = dp(90)
        }
        overlayParams = params

        // Arrastrar suavemente o tocar el código para copiarlo
        var startX = 0
        var startY = 0
        var touchX = 0f
        var touchY = 0f
        var moved = false

        container.setOnTouchListener { _, event ->
            val p = overlayParams ?: return@setOnTouchListener false
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    startX = p.x
                    startY = p.y
                    touchX = event.rawX
                    touchY = event.rawY
                    moved = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - touchX).toInt()
                    val dy = (event.rawY - touchY).toInt()
                    if (abs(dx) > 10 || abs(dy) > 10) {
                        moved = true
                    }
                    p.x = startX + dx
                    p.y = startY + dy
                    try {
                        windowManager?.updateViewLayout(container, p)
                    } catch (_: Exception) {}
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved) {
                        copyCodeToClipboard()
                    }
                    true
                }
                else -> false
            }
        }

        try {
            windowManager?.addView(container, params)
            overlayRoot = container
            isOverlayVisible = true
            onOverlayVisibilityChanged?.invoke(true)
        } catch (_: Exception) {
            overlayRoot = null
            isOverlayVisible = false
            onOverlayVisibilityChanged?.invoke(false)
        }
    }

    private fun makeMiniButton(label: String, bgHex: String, onClick: () -> Unit): TextView {
        val btnBg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(8).toFloat()
            setColor(Color.parseColor(bgHex))
        }
        return TextView(this).apply {
            text = label
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            background = btnBg
            layoutParams = LinearLayout.LayoutParams(dp(26), dp(26)).apply {
                marginStart = dp(6)
            }
            setOnClickListener { onClick() }
        }
    }

    private fun refreshOverlayContent() {
        codeTextView?.text = formatCode(currentCode)

        val dotColor = when {
            isSharing -> Color.parseColor("#EF4444")
            currentState == "online" -> Color.parseColor("#22C55E")
            currentState == "connecting" -> Color.parseColor("#38BDF8")
            currentState == "error" -> Color.parseColor("#EF4444")
            else -> Color.parseColor("#F59E0B")
        }
        (dotView?.background as? GradientDrawable)?.setColor(dotColor)

        val strokeColor = when {
            isSharing -> Color.parseColor("#B0EF4444")
            currentState == "online" -> Color.parseColor("#B022C55E")
            else -> Color.parseColor("#8038BDF8")
        }
        borderDrawable?.setStroke(dp(1), strokeColor)

        statusTextView?.text = when {
            isSharing && currentState == "online" -> "● EN VIVO • Conectado"
            isSharing -> "● EN VIVO • AES-256"
            currentState == "online" -> "Conectado • AES-256"
            currentState == "connecting" -> "Conectando • WSS"
            else -> "Toca para copiar • E2EE"
        }
    }

    private fun removeOverlayView() {
        val v = overlayRoot ?: return
        try {
            windowManager?.removeView(v)
        } catch (_: Exception) {}
        overlayRoot = null
        dotView = null
        codeTextView = null
        statusTextView = null
        borderDrawable = null
        isOverlayVisible = false
    }

    private fun buildNotification(): Notification {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Código de Sala ShareLock",
                NotificationManager.IMPORTANCE_LOW
            )
            nm.createNotificationChannel(channel)
        }

        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            this, 10, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val copyIntent = Intent(this, FloatingCodeService::class.java).apply {
            action = ACTION_COPY_CODE
        }
        val copyPending = PendingIntent.getService(
            this, 11, copyIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val hideIntent = Intent(this, FloatingCodeService::class.java).apply {
            action = ACTION_HIDE
        }
        val hidePending = PendingIntent.getService(
            this, 12, hideIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val statusSummary = when {
            isSharing -> "Compartiendo EN VIVO • Cifrado AES-256"
            currentState == "online" -> "Conectado • Cifrado AES-256"
            else -> "Esperando dispositivo • Sin pedir aceptar"
        }

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        return builder
            .setContentTitle("ShareLock • Código: ${formatCode(currentCode)}")
            .setContentText(statusSummary)
            .setSmallIcon(android.R.drawable.ic_menu_share)
            .setContentIntent(openPending)
            .setOngoing(true)
            .addAction(
                Notification.Action.Builder(
                    android.R.drawable.ic_menu_save,
                    "Copiar",
                    copyPending
                ).build()
            )
            .addAction(
                Notification.Action.Builder(
                    android.R.drawable.ic_menu_close_clear_cancel,
                    "Ocultar",
                    hidePending
                ).build()
            )
            .build()
    }

    private fun startForegroundCompat() {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIF_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            startForeground(NOTIF_ID, notification)
        }
    }

    private fun updateNotification() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_ID, buildNotification())
    }

    override fun onDestroy() {
        removeOverlayView()
        isServiceRunning = false
        onOverlayVisibilityChanged?.invoke(false)
        super.onDestroy()
    }
}
