/**
 * Ventana flotante siempre visible estilo Bytello Share (Picture-in-Picture)
 * Mantiene el código de sala de 8 caracteres y el estado cifrado siempre visible
 * encima de otras pestañas y aplicaciones:
 *  1) Document Picture-in-Picture API (Chrome/Edge moderno) con botones Copiar y Detener.
 *  2) Respaldo universal Video Picture-in-Picture mediante Canvas HUD.
 */
(function (global) {
  'use strict';

  let docPipWin = null;
  let canvasEl = null;
  let canvasCtx = null;
  let videoEl = null;
  let canvasStream = null;
  let keepAliveTimer = null;

  const state = {
    code: '--------',
    connState: 'waiting', // 'connecting' | 'waiting' | 'online' | 'error'
    connLabel: 'Esperando...',
    sharing: false,
    broker: ''
  };

  let actions = {
    onCopy: null,
    onStopShare: null,
    onPipStateChange: null
  };

  function formatCodeDisplay(code) {
    const clean = String(code || '--------').trim().toUpperCase();
    if (clean.length === 8) return clean.slice(0, 4) + ' ' + clean.slice(4);
    return clean;
  }

  function hasAndroidOverlay() {
    return Boolean(global.AndroidBridge && typeof global.AndroidBridge.openFloatingOverlay === 'function');
  }

  function isDocPipSupported() {
    return Boolean(global.documentPictureInPicture && typeof global.documentPictureInPicture.requestWindow === 'function');
  }

  function isVideoPipSupported() {
    return Boolean(document.pictureInPictureEnabled && HTMLVideoElement.prototype.requestPictureInPicture);
  }

  function isOpen() {
    if (hasAndroidOverlay()) {
      try { return Boolean(global.AndroidBridge.isFloatingOverlayVisible()); } catch (_) { return false; }
    }
    if (docPipWin && !docPipWin.closed) return true;
    if (document.pictureInPictureElement && videoEl && document.pictureInPictureElement === videoEl) return true;
    return false;
  }

  function notifyPipState(forcedState) {
    if (actions.onPipStateChange) {
      actions.onPipStateChange(typeof forcedState === 'boolean' ? forcedState : isOpen());
    }
  }

  global.__onAndroidOverlayState = function (visible) {
    notifyPipState(Boolean(visible));
  };

  // ===================== DOCUMENT PICTURE-IN-PICTURE (BYT-STYLE BAR) =====================

  function renderDocPipContent() {
    if (!docPipWin || docPipWin.closed) return;
    const d = docPipWin.document;
    const codeEl = d.getElementById('pipCode');
    const dotEl = d.getElementById('pipDot');
    const statusEl = d.getElementById('pipStatus');
    const liveBadge = d.getElementById('pipLive');
    const stopBtn = d.getElementById('pipStopBtn');

    if (codeEl) codeEl.textContent = formatCodeDisplay(state.code);
    if (dotEl) dotEl.className = 'dot ' + state.connState;
    if (statusEl) {
      statusEl.textContent = state.connState === 'online'
        ? `Conectado • Sala ${state.code}`
        : state.connLabel || `Sala ${state.code}`;
    }
    if (liveBadge) liveBadge.style.display = state.sharing ? 'inline-flex' : 'none';
    if (stopBtn) stopBtn.style.display = state.sharing ? 'inline-flex' : 'none';
  }

  async function openDocumentPip() {
    if (docPipWin && !docPipWin.closed) {
      docPipWin.focus();
      renderDocPipContent();
      return true;
    }

    const win = await global.documentPictureInPicture.requestWindow({
      width: 340,
      height: 128,
      disallowReturnToOpener: false
    });

    docPipWin = win;
    const d = win.document;
    d.title = `Código ${state.code} • ShareLock`;
    d.head.innerHTML = `
      <meta charset="utf-8" />
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; }
        body {
          background: linear-gradient(135deg, #0b1120 0%, #111c36 100%);
          color: #f8fafc;
          height: 100vh;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          padding: 10px 14px;
          overflow: hidden;
          user-select: none;
        }
        .top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 11px;
          color: #cbd5e1;
        }
        .status-wrap {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
        }
        .status-text {
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          font-weight: 600;
        }
        .dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          flex-shrink: 0;
          background: #f59e0b;
        }
        .dot.online { background: #22c55e; box-shadow: 0 0 8px #22c55e; }
        .dot.waiting { background: #f59e0b; }
        .dot.connecting { background: #38bdf8; }
        .dot.error { background: #ef4444; }
        .badges { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
        .live-pill {
          display: none;
          align-items: center;
          gap: 4px;
          background: rgba(239, 68, 68, 0.2);
          color: #fca5a5;
          border: 1px solid rgba(239, 68, 68, 0.45);
          border-radius: 999px;
          padding: 1px 7px;
          font-size: 10px;
          font-weight: 700;
        }
        .lock-pill {
          background: rgba(56, 189, 248, 0.14);
          color: #7dd3fc;
          border: 1px solid rgba(56, 189, 248, 0.35);
          border-radius: 999px;
          padding: 1px 7px;
          font-size: 10px;
          font-weight: 700;
        }
        .middle {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
        }
        .code {
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 32px;
          font-weight: 800;
          letter-spacing: 3px;
          color: #ffffff;
          text-shadow: 0 2px 14px rgba(56, 189, 248, 0.35);
          user-select: all;
        }
        .btns { display: flex; gap: 6px; }
        button {
          border: 1px solid rgba(148, 163, 184, 0.3);
          background: rgba(30, 41, 59, 0.85);
          color: #f8fafc;
          border-radius: 8px;
          padding: 6px 10px;
          font-size: 11px;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.15s;
        }
        button:hover { background: rgba(51, 65, 85, 0.95); }
        button.stop {
          display: none;
          background: rgba(220, 38, 38, 0.85);
          border-color: rgba(248, 113, 113, 0.5);
        }
        button.stop:hover { background: rgba(239, 68, 68, 1); }
        .hint {
          font-size: 10px;
          color: #94a3b8;
          display: flex;
          justify-content: space-between;
        }
      </style>
    `;

    d.body.innerHTML = `
      <div class="top">
        <div class="status-wrap">
          <span id="pipDot" class="dot"></span>
          <span id="pipStatus" class="status-text"></span>
        </div>
        <div class="badges">
          <span id="pipLive" class="live-pill">● EN VIVO</span>
          <span class="lock-pill">AES-256</span>
        </div>
      </div>
      <div class="middle">
        <div id="pipCode" class="code"></div>
        <div class="btns">
          <button id="pipCopyBtn" title="Copiar código">Copiar</button>
          <button id="pipStopBtn" class="stop" title="Detener compartición">Detener</button>
        </div>
      </div>
      <div class="hint">
        <span>Código siempre visible (modo flotante)</span>
        <span>Sin aceptar • E2EE</span>
      </div>
    `;

    d.getElementById('pipCopyBtn').addEventListener('click', () => {
      if (actions.onCopy) actions.onCopy();
      const btn = d.getElementById('pipCopyBtn');
      if (btn) {
        btn.textContent = '¡Copiado!';
        setTimeout(() => { if (btn) btn.textContent = 'Copiar'; }, 1200);
      }
    });

    d.getElementById('pipStopBtn').addEventListener('click', () => {
      if (actions.onStopShare) actions.onStopShare();
    });

    win.addEventListener('pagehide', () => {
      docPipWin = null;
      notifyPipState();
    });

    renderDocPipContent();
    notifyPipState();
    return true;
  }

  // ===================== FALLBACK: CANVAS -> VIDEO PICTURE-IN-PICTURE =====================

  function drawCanvasHud() {
    if (!canvasEl || !canvasCtx) return;
    const w = canvasEl.width;
    const h = canvasEl.height;
    const ctx = canvasCtx;

    // Fondo degradado oscuro
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#0b1120');
    grad.addColorStop(1, '#162544');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Borde sutil
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.lineWidth = 4;
    ctx.strokeRect(6, 6, w - 12, h - 12);

    // Punto de estado
    const dotColors = {
      online: '#22c55e',
      waiting: '#f59e0b',
      connecting: '#38bdf8',
      error: '#ef4444'
    };
    ctx.beginPath();
    ctx.arc(38, 42, 9, 0, Math.PI * 2);
    ctx.fillStyle = dotColors[state.connState] || '#f59e0b';
    ctx.fill();

    // Texto estado
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 22px system-ui, -apple-system, sans-serif';
    const label = state.connState === 'online'
      ? `Conectado • Sala ${state.code}`
      : (state.connLabel || `Sala ${state.code}`);
    ctx.fillText(label.slice(0, 34), 60, 50);

    // Badge AES-256 / EN VIVO
    ctx.fillStyle = state.sharing ? '#ef4444' : '#0ea5e9';
    ctx.font = '700 18px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(state.sharing ? '● EN VIVO • AES-256' : '🔒 AES-256 E2EE', w - 28, 48);
    ctx.textAlign = 'left';

    // Código gigante de 8 caracteres
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 84px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(formatCodeDisplay(state.code), w / 2, 162);

    // Pie
    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 18px system-ui, -apple-system, sans-serif';
    ctx.fillText('Código de sala cifrada • Conexión directa', w / 2, 212);
    ctx.textAlign = 'left';
  }

  async function openVideoPip() {
    if (!canvasEl) {
      canvasEl = document.createElement('canvas');
      canvasEl.width = 640;
      canvasEl.height = 240;
      canvasCtx = canvasEl.getContext('2d');
    }
    drawCanvasHud();

    if (!videoEl) {
      videoEl = document.createElement('video');
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.style.position = 'fixed';
      videoEl.style.width = '1px';
      videoEl.style.height = '1px';
      videoEl.style.opacity = '0';
      videoEl.style.pointerEvents = 'none';
      document.body.appendChild(videoEl);

      videoEl.addEventListener('leavepictureinpicture', () => {
        if (keepAliveTimer) {
          clearInterval(keepAliveTimer);
          keepAliveTimer = null;
        }
        notifyPipState();
      });
    }

    if (!canvasStream) {
      canvasStream = canvasEl.captureStream(2);
      videoEl.srcObject = canvasStream;
    }

    await videoEl.play();
    await videoEl.requestPictureInPicture();

    if (keepAliveTimer) clearInterval(keepAliveTimer);
    keepAliveTimer = setInterval(drawCanvasHud, 1500);
    notifyPipState();
    return true;
  }

  // ===================== API PÚBLICA =====================

  function update(partial) {
    Object.assign(state, partial || {});
    if (hasAndroidOverlay() && typeof global.AndroidBridge.syncFloatingState === 'function') {
      try {
        global.AndroidBridge.syncFloatingState(state.code || '', state.connState || 'waiting', Boolean(state.sharing));
      } catch (_) {}
    }
    renderDocPipContent();
    drawCanvasHud();
  }

  async function open() {
    if (hasAndroidOverlay()) {
      global.AndroidBridge.openFloatingOverlay(state.code || '', state.connState || 'waiting', Boolean(state.sharing));
      return true;
    }
    if (isDocPipSupported()) {
      return openDocumentPip();
    }
    if (isVideoPipSupported()) {
      return openVideoPip();
    }
    throw new Error('Tu navegador no soporta ventana flotante Picture-in-Picture.');
  }

  async function close() {
    if (hasAndroidOverlay()) {
      global.AndroidBridge.closeFloatingOverlay();
      notifyPipState(false);
      return;
    }
    if (docPipWin && !docPipWin.closed) {
      docPipWin.close();
      docPipWin = null;
    }
    if (document.pictureInPictureElement) {
      try { await document.exitPictureInPicture(); } catch (_) {}
    }
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
    notifyPipState();
  }

  async function toggle() {
    if (isOpen()) {
      await close();
      return false;
    }
    await open();
    return true;
  }

  function configure(opts) {
    actions = Object.assign(actions, opts || {});
  }

  global.FloatingCodeHud = {
    update,
    open,
    close,
    toggle,
    isOpen,
    isSupported: () => hasAndroidOverlay() || isDocPipSupported() || isVideoPipSupported(),
    configure
  };
})(window);
