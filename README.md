# 🔐 ShareLock — Pantalla Compartida Cifrada (Web + APK Android)

Aplicación **Web + APK Android** sin tutor IA, diseñada para compartir y recibir pantalla cifrada extremo a extremo (**AES-GCM 256-bit**) con código de sala de 8 caracteres, **100% compatible con tu otra web y APK (`tutoria/v2`)**.

## ✨ Características

- **Protocolo exacto `tutoria/v2` sobre MQTT WSS**:
  - Broker principal `wss://broker.emqx.io:8084/mqtt` y respaldo automático `wss://broker.hivemq.com:8884/mqtt`.
  - Topic `tutoria/v2/<24_hex>` (`SHA-256("tutoria-topic-v2:" + CODE)` primeros 12 bytes) y clave `AES-GCM` 256-bit (`SHA-256("tutoria-key-v2:" + CODE)`).
  - Conexión, presencia (`hello` / `hello-ack` / `bye`), vídeo en vivo (`live-frame` 960px, JPEG 0.62, 850ms) y capturas bajo demanda (`request-snapshot` / `snapshot-frame`) **sin pedir aceptar**.
- **APK Android con código flotante SIEMPRE visible (estilo Bytello Share)**:
  - **Barra flotante arrastrable encima de todas las apps** (`FloatingCodeService` + `SYSTEM_ALERT_WINDOW`): aunque minimices o cierres la app, **el código de 8 caracteres sigue saliendo flotando en pantalla** (tocar para copiar, `↗` para reabrir, `✕` para ocultar).
  - **Notificación persistente** con el código de sala y botones rápidos (`Copiar` / `Ocultar`).
  - **Captura de pantalla en segundo plano (`MediaProjection`)**: sigue transmitiendo fotogramas cifrados y respondiendo a `request-snapshot` incluso con la app cerrada/minimizada.
- **Web PC sin instalación**:
  - Panel izquierdo con selector `Mi pestaña compartida` / `Pantalla recibida (EN VIVO)`, pantalla completa, herramienta de recorte de zona (`✂️`), `Pedir captura remota` (`📸`), botón grande `Compartir mi pestaña/pantalla` y ventana flotante Picture-in-Picture con el código.

## 🚀 Subir a GitHub y compilar Web + APK con GitHub Actions

Ejecuta directamente (no hace falta tener `git` instalado):

```bash
./subir-a-github.sh
```

El script sube todo el proyecto con los dos workflows de GitHub Actions:
- **`.github/workflows/deploy-pages.yml`** → publica la web en HTTPS en GitHub Pages.
- **`.github/workflows/build-android-apk.yml`** → compila y publica **`ShareLock-Pantalla.apk`** en **Actions → Artifacts** y en **Releases** (`apk-latest`).
