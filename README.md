# 🔐 ShareLock — Pantalla Compartida Cifrada (Compatible Web y APK)

Aplicación web estática sin instalación y **sin tutor IA**, diseñada para compartir y recibir pantalla cifrada extremo a extremo (**AES-GCM 256-bit**) mediante código de sala de 8 caracteres, **100% compatible con tu otra web y APK (`tutoria/v2`)**.

## ✨ Qué incluye

- **Protocolo exacto `tutoria/v2` sobre MQTT WebSocket**:
  - Broker principal `wss://broker.emqx.io:8084/mqtt` con respaldo automático `wss://broker.hivemq.com:8884/mqtt`.
  - Topic derivado con `SHA-256("tutoria-topic-v2:" + CODE)` (primeros 12 bytes hex → `tutoria/v2/<24_hex>`).
  - Cifrado extremo a extremo `AES-GCM 256-bit` con clave `SHA-256("tutoria-key-v2:" + CODE)`, IV aleatorio de 12 bytes y sobre `{"v":2,"iv":"...","ct":"..."}`.
  - Conexión y respuestas automáticas **sin pedir aceptar** (`hello` / `hello-ack` / `bye`, `live-frame` 960px JPEG 0.62 cada 850ms, `request-snapshot` / `snapshot-frame`).
- **Código siempre visible (estilo Bytello Share)**:
  - **Ventana flotante siempre encima (Picture-in-Picture)**: usa Document Picture-in-Picture (Chrome/Edge) con respaldo automático a Video PiP (Canvas HUD) para mantener el código de 8 caracteres visible encima de otras pestañas y programas aunque minimices el navegador.
  - **Indicador flotante dentro del visor** con el código de sala mientras se comparte (visible también en pantalla completa).
  - **Código persistente**: se guarda en `localStorage` para conservar el mismo código al cerrar y volver a abrir la web o PWA.
- **Panel izquierdo**:
  - Selector entre **Mi pestaña compartida** y **Pantalla recibida (EN VIVO)**.
  - **Pantalla completa**, herramienta opcional **Recortar zona** (`✂️`), **Pedir captura remota** (`📸`) y botón grande **Compartir mi pestaña/pantalla** (`getDisplayMedia`).

## 🚀 Despliegue automático con GitHub Actions (HTTPS)

1. Crea un repositorio en GitHub y sube esta carpeta (`pantalla-share-cifrada`).
2. En GitHub, ve a **Settings → Pages → Build and deployment → Source** y selecciona **GitHub Actions**.
3. Al hacer `push` a `main` o `master` (o lanzarlo manualmente desde la pestaña **Actions**), el workflow `.github/workflows/deploy-pages.yml` publicará automáticamente la web en HTTPS (`https://<tu-usuario>.github.io/<tu-repo>/`).

> **Importante**: GitHub Pages ofrece HTTPS gratis, requisito imprescindible de los navegadores para `crypto.subtle` (AES-GCM) y `getDisplayMedia` desde cualquier ordenador.

## 🧪 Probar en local

```bash
cd /home/mtouila/pantalla-share-cifrada
python3 -m http.server 8080 --directory web
```

Abre `http://localhost:8080` en tu navegador.
