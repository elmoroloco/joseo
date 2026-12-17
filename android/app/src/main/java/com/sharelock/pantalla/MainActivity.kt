package com.sharelock.pantalla

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var activeRoomCode: String = ""
    private var activeSenderId: String = ""
    private var activeConnState: String = "waiting"
    private var keepFloatingOnClose: Boolean = true

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ -> }

    private val overlayPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { _ ->
        if (Settings.canDrawOverlays(this)) {
            startOrUpdateFloatingService(forceStart = true)
            Toast.makeText(this, "Código flotante activado sobre otras apps", Toast.LENGTH_SHORT).show()
        } else {
            Toast.makeText(this, "Activa 'Mostrar sobre otras apps' para ver el código flotante", Toast.LENGTH_LONG).show()
        }
        notifyOverlayStateJs(FloatingCodeService.isOverlayVisible)
    }

    private val screenCaptureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            val svcIntent = Intent(this, ScreenCaptureService::class.java).apply {
                action = ScreenCaptureService.ACTION_START
                putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, result.data)
                putExtra(ScreenCaptureService.EXTRA_ROOM_CODE, activeRoomCode)
                putExtra(ScreenCaptureService.EXTRA_SENDER_ID, activeSenderId)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(svcIntent)
            } else {
                startService(svcIntent)
            }
            if (keepFloatingOnClose && Settings.canDrawOverlays(this)) {
                startOrUpdateFloatingService(forceStart = true)
            }
        } else {
            notifyCaptureStoppedJs()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }

        webView = WebView(this)
        setContentView(webView)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        }

        webView.addJavascriptInterface(AndroidBridgeInterface(), "AndroidBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread { request.grant(request.resources) }
            }
        }

        ScreenCaptureService.onFrameCallback = { base64Jpeg ->
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    webView.evaluateJavascript(
                        "window.__onAndroidNativeFrame && window.__onAndroidNativeFrame('$base64Jpeg');",
                        null
                    )
                }
            }
        }

        ScreenCaptureService.onStoppedCallback = {
            notifyCaptureStoppedJs()
        }

        FloatingCodeService.onOverlayVisibilityChanged = { visible ->
            notifyOverlayStateJs(visible)
        }

        webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
    }

    override fun onStop() {
        super.onStop()
        // Al minimizar o cerrar la app, mantener el código flotante activo (como Bytello Share)
        if (keepFloatingOnClose && activeRoomCode.length == 8) {
            startOrUpdateFloatingService(forceStart = true)
        }
    }

    private fun startOrUpdateFloatingService(forceStart: Boolean) {
        if (activeRoomCode.length != 8) return
        if (!forceStart && !FloatingCodeService.isServiceRunning) return
        try {
            val intent = Intent(this, FloatingCodeService::class.java).apply {
                action = FloatingCodeService.ACTION_SHOW_OR_UPDATE
                putExtra(FloatingCodeService.EXTRA_ROOM_CODE, activeRoomCode)
                putExtra(FloatingCodeService.EXTRA_CONN_STATE, activeConnState)
                putExtra(FloatingCodeService.EXTRA_IS_SHARING, ScreenCaptureService.isRunning)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(intent)
            } else {
                startService(intent)
            }
        } catch (_: Exception) {}
    }

    private fun hideFloatingService() {
        try {
            val intent = Intent(this, FloatingCodeService::class.java).apply {
                action = FloatingCodeService.ACTION_HIDE
            }
            startService(intent)
        } catch (_: Exception) {}
    }

    private fun requestOverlayPermission() {
        val intent = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:$packageName")
        )
        overlayPermissionLauncher.launch(intent)
    }

    private fun notifyCaptureStoppedJs() {
        runOnUiThread {
            if (!isFinishing && !isDestroyed) {
                webView.evaluateJavascript(
                    "window.__onAndroidCaptureStopped && window.__onAndroidCaptureStopped();",
                    null
                )
            }
        }
    }

    private fun notifyOverlayStateJs(visible: Boolean) {
        runOnUiThread {
            if (!isFinishing && !isDestroyed) {
                webView.evaluateJavascript(
                    "window.__onAndroidOverlayState && window.__onAndroidOverlayState(${if (visible) "true" else "false"});",
                    null
                )
            }
        }
    }

    inner class AndroidBridgeInterface {
        @JavascriptInterface
        fun setRoomCode(code: String, senderId: String) {
            activeRoomCode = code.trim().uppercase()
            if (senderId.isNotBlank()) activeSenderId = senderId.trim()

            if (ScreenCaptureService.isRunning) {
                val updateIntent = Intent(this@MainActivity, ScreenCaptureService::class.java).apply {
                    action = ScreenCaptureService.ACTION_SET_ROOM
                    putExtra(ScreenCaptureService.EXTRA_ROOM_CODE, activeRoomCode)
                    putExtra(ScreenCaptureService.EXTRA_SENDER_ID, activeSenderId)
                }
                startService(updateIntent)
            }
            if (activeRoomCode.length == 8 && (keepFloatingOnClose || FloatingCodeService.isServiceRunning)) {
                startOrUpdateFloatingService(forceStart = Settings.canDrawOverlays(this@MainActivity))
            }
        }

        @JavascriptInterface
        fun syncFloatingState(code: String, connState: String, sharing: Boolean) {
            val clean = code.trim().uppercase()
            if (clean.length == 8) activeRoomCode = clean
            if (connState.isNotBlank()) activeConnState = connState
            if (FloatingCodeService.isServiceRunning) {
                startOrUpdateFloatingService(forceStart = false)
            }
        }

        @JavascriptInterface
        fun setKeepFloatingOnClose(enabled: Boolean) {
            keepFloatingOnClose = enabled
        }

        @JavascriptInterface
        fun canDrawOverlays(): Boolean {
            return Settings.canDrawOverlays(this@MainActivity)
        }

        @JavascriptInterface
        fun isFloatingOverlayVisible(): Boolean {
            return FloatingCodeService.isOverlayVisible
        }

        @JavascriptInterface
        fun openFloatingOverlay(code: String, connState: String, sharing: Boolean) {
            val clean = code.trim().uppercase()
            if (clean.length == 8) activeRoomCode = clean
            if (connState.isNotBlank()) activeConnState = connState
            runOnUiThread {
                if (!Settings.canDrawOverlays(this@MainActivity)) {
                    Toast.makeText(
                        this@MainActivity,
                        "Permite 'Mostrar sobre otras apps' para mantener el código siempre visible",
                        Toast.LENGTH_LONG
                    ).show()
                    requestOverlayPermission()
                } else {
                    startOrUpdateFloatingService(forceStart = true)
                }
            }
        }

        @JavascriptInterface
        fun closeFloatingOverlay() {
            hideFloatingService()
        }

        @JavascriptInterface
        fun startScreenCapture() {
            startScreenCaptureWithRoom(activeRoomCode, activeSenderId)
        }

        @JavascriptInterface
        fun startScreenCaptureWithRoom(code: String, senderId: String) {
            if (code.isNotBlank()) activeRoomCode = code.trim().uppercase()
            if (senderId.isNotBlank()) activeSenderId = senderId.trim()
            runOnUiThread {
                val mpManager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                screenCaptureLauncher.launch(mpManager.createScreenCaptureIntent())
            }
        }

        @JavascriptInterface
        fun stopScreenCapture() {
            val stopIntent = Intent(this@MainActivity, ScreenCaptureService::class.java).apply {
                action = ScreenCaptureService.ACTION_STOP
            }
            startService(stopIntent)
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack()
        } else {
            // Al pulsar Atrás, mover a segundo plano manteniendo el código flotante visible
            if (keepFloatingOnClose && activeRoomCode.length == 8) {
                startOrUpdateFloatingService(forceStart = true)
            }
            moveTaskToBack(true)
        }
    }
}
