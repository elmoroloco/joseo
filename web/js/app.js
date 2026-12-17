/**
 * Controlador principal de ShareLock
 * - Sin tutor IA: enfocado 100% en compartición cifrada E2EE sin pedir aceptar
 * - Código persistente al cerrar/reabrir + Ventana flotante PiP estilo Bytello Share
 * - Totalmente compatible con TutorIA Web y APK (protocolo tutoria/v2)
 */
(function () {
  'use strict';

  const STORAGE_CODE_KEY = 'sharelock_room_code_v2';
  const STORAGE_REMEMBER_KEY = 'sharelock_remember_code_v2';
  const STORAGE_AUTOPIP_KEY = 'sharelock_autopip_v2';

  const Proto = window.EncryptedRoomProtocol;
  const PipHud = window.FloatingCodeHud;

  const $ = (id) => document.getElementById(id);

  // Elementos principales
  const localVideo = $('localVideo');
  const remoteImage = $('remoteImage');
  const cropCanvas = $('cropCanvas');
  const viewerStage = $('viewerStage');
  const stageEmpty = $('stageEmpty');
  const emptyRoomCode = $('emptyRoomCode');
  const floatingSharePill = $('floatingSharePill');
  const floatingPillCode = $('floatingPillCode');
  const remoteOverlayBadge = $('remoteOverlayBadge');
  const remoteFrameMeta = $('remoteFrameMeta');

  const tabLocal = $('tabLocal');
  const tabRemote = $('tabRemote');
  const remoteLiveDot = $('remoteLiveDot');

  const btnShareScreen = $('btnShareScreen');
  const btnSwitchTab = $('btnSwitchTab');
  const btnFullscreen = $('btnFullscreen');
  const btnCropToggle = $('btnCropToggle');
  const btnRequestSnapshot = $('btnRequestSnapshot');

  const cropToolbar = $('cropToolbar');
  const btnSaveCrop = $('btnSaveCrop');
  const btnDownloadCrop = $('btnDownloadCrop');
  const btnClearCrop = $('btnClearCrop');

  const roomCodeBig = $('roomCodeBig');
  const codeDisplayBox = $('codeDisplayBox');
  const btnCopyCode = $('btnCopyCode');
  const btnGenerateCode = $('btnGenerateCode');
  const btnCopyLink = $('btnCopyLink');
  const joinForm = $('joinForm');
  const joinCodeInput = $('joinCodeInput');

  const headerStatusBadge = $('headerStatusBadge');
  const headerStatusDot = $('headerStatusDot');
  const headerStatusText = $('headerStatusText');
  const connStatusInline = $('connStatusInline');
  const connDotInline = $('connDotInline');
  const connTextInline = $('connTextInline');
  const metaBroker = $('metaBroker');
  const metricStatus = $('metricStatus');
  const metricDetail = $('metricDetail');

  const btnTopPip = $('btnTopPip');
  const btnTogglePip = $('btnTogglePip');
  const pipStateChip = $('pipStateChip');
  const chkAutoPip = $('chkAutoPip');
  const chkRememberCode = $('chkRememberCode');
  const httpsWarning = $('httpsWarning');

  const snapsEmpty = $('snapsEmpty');
  const snapsList = $('snapsList');
  const btnClearSnaps = $('btnClearSnaps');

  const snapModal = $('snapModal');
  const snapModalBackdrop = $('snapModalBackdrop');
  const snapModalTitle = $('snapModalTitle');
  const snapModalImg = $('snapModalImg');
  const btnModalDownload = $('btnModalDownload');
  const btnModalClose = $('btnModalClose');

  // Estado UI
  let activeView = 'local'; // 'local' | 'remote'
  let hasRemoteImage = false;
  let remoteFrameCount = 0;
  let sentFrameCount = 0;
  let snapshots = [];
  let modalDataUrl = '';
  let modalFilename = 'captura.jpg';
  let cropper = null;

  // ===================== UTILIDADES UI =====================

  function formatCode(code) {
    const clean = Proto.normalizeCode(code);
    return clean.length === 8 ? clean.slice(0, 4) + ' ' + clean.slice(4) : clean || '---- ----';
  }

  function showToast(message) {
    const container = $('toastContainer');
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = message;
    container.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transition = 'opacity 0.25s';
      setTimeout(() => div.remove(), 260);
    }, 3200);
  }

  async function copyText(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(okMsg);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(okMsg);
    }
  }

  function downloadDataUrl(dataUrl, filename) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function getActiveMediaElement() {
    if (activeView === 'local' && Proto.isSharing() && localVideo.videoWidth > 0) {
      return localVideo;
    }
    if (activeView === 'remote' && hasRemoteImage && remoteImage.naturalWidth > 0) {
      return remoteImage;
    }
    if (Proto.isSharing() && localVideo.videoWidth > 0) return localVideo;
    if (hasRemoteImage && remoteImage.naturalWidth > 0) return remoteImage;
    return null;
  }

  function refreshViewerLayers() {
    const sharing = Proto.isSharing();
    tabLocal.classList.toggle('active', activeView === 'local');
    tabLocal.setAttribute('aria-selected', String(activeView === 'local'));
    tabRemote.classList.toggle('active', activeView === 'remote');
    tabRemote.setAttribute('aria-selected', String(activeView === 'remote'));

    const showLocal = activeView === 'local' && sharing;
    const showRemote = activeView === 'remote' && hasRemoteImage;

    // Importante: nunca usar display:none en localVideo mientras se comparte
    // para que el navegador siga decodificando frames para el envío cada 850ms
    localVideo.classList.toggle('visible-layer', showLocal);
    localVideo.classList.toggle('hidden-layer', !showLocal);

    remoteImage.classList.toggle('visible-layer', showRemote);
    remoteImage.classList.toggle('hidden-layer', !showRemote);

    stageEmpty.classList.toggle('hidden', showLocal || showRemote);
    floatingSharePill.classList.toggle('hidden', !sharing);
    remoteOverlayBadge.classList.toggle('hidden', !showRemote);

    if (sharing) {
      btnShareScreen.textContent = '⏹️ Detener compartición';
      btnShareScreen.classList.add('sharing');
      btnSwitchTab.classList.remove('hidden');
    } else {
      btnShareScreen.textContent = '🖥️ Compartir mi pestaña / pantalla';
      btnShareScreen.classList.remove('sharing');
      btnSwitchTab.classList.add('hidden');
      metricStatus.textContent = 'Sin transmisión local';
    }
  }

  function setView(view) {
    activeView = view === 'remote' ? 'remote' : 'local';
    if (cropper && cropper.isEnabled()) {
      cropper.clear();
    }
    refreshViewerLayers();
  }

  function updateCodeUI(code) {
    const formatted = formatCode(code);
    roomCodeBig.textContent = formatted;
    floatingPillCode.textContent = formatted;
    emptyRoomCode.textContent = code;
    document.title = `Sala ${code} • ShareLock`;
    PipHud.update({ code });

    if (chkRememberCode.checked) {
      try { localStorage.setItem(STORAGE_CODE_KEY, code); } catch (_) {}
    }

    // Actualizar URL sin recargar para facilitar volver al mismo código
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('sala', code);
      window.history.replaceState({}, '', url.toString());
    } catch (_) {}
  }

  function updateConnectionUI({ state, label, code, broker }) {
    const cleanState = state || 'waiting';
    headerStatusBadge.className = 'status-pill ' + cleanState;
    headerStatusDot.className = 'dot ' + cleanState;
    headerStatusText.textContent = label;

    connStatusInline.className = 'conn-inline ' + cleanState;
    connDotInline.className = 'dot ' + cleanState;
    connTextInline.textContent = label;

    metaBroker.textContent = broker || '—';
    PipHud.update({
      code: code || Proto.getRoomCode(),
      connState: cleanState,
      connLabel: label,
      broker
    });
  }

  function updatePipButtons(open) {
    pipStateChip.textContent = open ? 'Visible' : 'Cerrado';
    pipStateChip.className = open ? 'chip-on' : 'chip-off';
    btnTogglePip.textContent = open
      ? '📌 Cerrar ventana flotante'
      : '📌 Abrir ventana flotante con código';
    btnTopPip.textContent = open ? '📌 Flotante activo' : '📌 Código flotante';
  }

  // ===================== GALERÍA DE CAPTURAS Y RECORTES =====================

  function addSnapshotItem(dataUrl, title) {
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    snapshots.unshift({ id: Date.now() + Math.random(), dataUrl, title, time });
    if (snapshots.length > 15) snapshots = snapshots.slice(0, 15);
    renderSnapshots();
  }

  function renderSnapshots() {
    snapsEmpty.classList.toggle('hidden', snapshots.length > 0);
    btnClearSnaps.classList.toggle('hidden', snapshots.length === 0);
    snapsList.innerHTML = '';

    for (const item of snapshots) {
      const row = document.createElement('div');
      row.className = 'snap-item';

      const img = document.createElement('img');
      img.className = 'snap-thumb';
      img.src = item.dataUrl;
      img.alt = item.title;
      img.addEventListener('click', () => openSnapModal(item.dataUrl, `${item.title} (${item.time})`));

      const info = document.createElement('div');
      info.className = 'snap-info';
      const titleEl = document.createElement('div');
      titleEl.className = 'snap-title';
      titleEl.textContent = item.title;
      const timeEl = document.createElement('div');
      timeEl.className = 'snap-time';
      timeEl.textContent = item.time;
      info.appendChild(titleEl);
      info.appendChild(timeEl);

      const btns = document.createElement('div');
      btns.className = 'snap-btns';

      const dl = document.createElement('button');
      dl.className = 'btn btn-secondary btn-xs';
      dl.textContent = '⬇️';
      dl.title = 'Descargar imagen';
      dl.addEventListener('click', () => {
        downloadDataUrl(item.dataUrl, `sharelock_${Proto.getRoomCode()}_${item.time.replace(/:/g, '-')}.jpg`);
      });

      const viewBtn = document.createElement('button');
      viewBtn.className = 'btn btn-ghost btn-xs';
      viewBtn.textContent = '🔍';
      viewBtn.title = 'Ver en grande';
      viewBtn.addEventListener('click', () => openSnapModal(item.dataUrl, `${item.title} (${item.time})`));

      btns.appendChild(viewBtn);
      btns.appendChild(dl);
      row.appendChild(img);
      row.appendChild(info);
      row.appendChild(btns);
      snapsList.appendChild(row);
    }
  }

  function openSnapModal(dataUrl, title) {
    modalDataUrl = dataUrl;
    modalFilename = `sharelock_${Proto.getRoomCode()}_${Date.now()}.jpg`;
    snapModalTitle.textContent = title;
    snapModalImg.src = dataUrl;
    snapModal.classList.remove('hidden');
  }

  function closeSnapModal() {
    snapModal.classList.add('hidden');
  }

  // ===================== CONEXIÓN A SALA =====================

  async function joinOrCreateRoom(code, showNotice = false) {
    const clean = Proto.normalizeCode(code);
    if (!Proto.isValidCode(clean)) {
      showToast('⚠️ Introduce un código válido de 8 caracteres (A-Z sin I/O y 2-9).');
      return;
    }
    updateCodeUI(clean);
    try {
      await Proto.connectRoom(clean);
      if (showNotice) {
        showToast(`🔐 Conectado a la sala cifrada ${clean}`);
      }
    } catch (err) {
      showToast('❌ ' + (err.message || 'No se pudo conectar a la sala.'));
    }
  }

  function getInitialRoomCode() {
    // 1. Parámetro ?sala=XXXXXXXX en la URL
    try {
      const urlCode = new URLSearchParams(window.location.search).get('sala');
      if (urlCode && Proto.isValidCode(urlCode)) {
        return Proto.normalizeCode(urlCode);
      }
    } catch (_) {}

    // 2. Código recordado en localStorage (persiste al cerrar y volver a abrir)
    try {
      const remember = localStorage.getItem(STORAGE_REMEMBER_KEY);
      if (remember !== '0') {
        const saved = localStorage.getItem(STORAGE_CODE_KEY);
        if (saved && Proto.isValidCode(saved)) {
          return Proto.normalizeCode(saved);
        }
      }
    } catch (_) {}

    // 3. Nuevo código aleatorio de 8 caracteres
    return Proto.generateRoomCode();
  }

  // ===================== HANDLERS DEL PROTOCOLO MQTT CIFRADO =====================

  Proto.attachLocalVideoElement(localVideo);

  Proto.on('onStatusChange', (info) => {
    updateConnectionUI(info);
  });

  Proto.on('onPeerEvent', ({ type }) => {
    if (type === 'hello' || type === 'hello-ack') {
      showToast(`✅ Conectado • Sala ${Proto.getRoomCode()}`);
    } else if (type === 'bye') {
      showToast('ℹ️ El otro dispositivo salió de la sala.');
    }
  });

  Proto.on('onLiveFrame', ({ dataUrl }) => {
    remoteImage.src = dataUrl;
    hasRemoteImage = true;
    remoteFrameCount++;
    remoteLiveDot.classList.add('active');
    remoteFrameMeta.textContent = `• #${remoteFrameCount}`;

    // Si no estamos compartiendo localmente, cambiar automáticamente a la pantalla recibida EN VIVO
    if (!Proto.isSharing() && activeView !== 'remote') {
      setView('remote');
    } else {
      refreshViewerLayers();
    }
  });

  Proto.on('onSnapshotFrame', ({ dataUrl }) => {
    remoteImage.src = dataUrl;
    hasRemoteImage = true;
    remoteLiveDot.classList.add('active');
    addSnapshotItem(dataUrl, 'Captura remota nítida');
    showToast('📸 Captura remota nítida recibida.');
    if (!Proto.isSharing()) {
      setView('remote');
    } else {
      refreshViewerLayers();
    }
  });

  // Respuesta AUTOMÁTICA sin pedir aceptar cuando el otro dispositivo pide captura nítida
  Proto.on('onRequestSnapshot', async ({ autoAnalyze }) => {
    const source = (Proto.isSharing() && localVideo.videoWidth > 0)
      ? localVideo
      : getActiveMediaElement();
    if (!source) return;
    try {
      const sent = await Proto.sendSnapshotFromElement(source, null, autoAnalyze);
      if (sent) {
        showToast('📤 Captura nítida enviada automáticamente al dispositivo conectado.');
      }
    } catch (_) {}
  });

  Proto.on('onLocalStream', (stream) => {
    localVideo.srcObject = stream;
    localVideo.play().catch(() => {});
    sentFrameCount = 0;
    PipHud.update({ sharing: true });
    setView('local');
    metricStatus.textContent = 'Transmitiendo EN VIVO (cifrado)';
    showToast(`🖥️ Compartiendo pantalla en sala ${Proto.getRoomCode()}`);
  });

  Proto.on('onLocalStopped', () => {
    localVideo.srcObject = null;
    PipHud.update({ sharing: false });
    refreshViewerLayers();
    showToast('⏹️ Compartición de pantalla detenida.');
  });

  Proto.on('onFrameSent', ({ bytes, width, height }) => {
    sentFrameCount++;
    const kb = Math.round(bytes / 1024);
    metricStatus.textContent = `Transmitiendo EN VIVO • #${sentFrameCount}`;
    metricDetail.textContent = `${width}×${height} • ~${kb} KB • cada 850ms`;
  });

  Proto.on('onError', (msg) => {
    showToast('⚠️ ' + msg);
  });

  // ===================== HERRAMIENTA DE RECORTE =====================

  cropper = window.createRegionCropper(viewerStage, cropCanvas, getActiveMediaElement, (normCrop) => {
    const hasSelection = Boolean(normCrop);
    btnSaveCrop.disabled = !hasSelection;
    btnDownloadCrop.disabled = !hasSelection;
  });

  function toggleCropMode(forceState) {
    const next = typeof forceState === 'boolean' ? forceState : !cropper.isEnabled();
    if (next && !getActiveMediaElement()) {
      showToast('Primero comparte tu pantalla o recibe una imagen para recortar.');
      return;
    }
    cropper.setEnabled(next);
    btnCropToggle.classList.toggle('active-tool', next);
    cropToolbar.classList.toggle('hidden', !next);
    btnSaveCrop.disabled = true;
    btnDownloadCrop.disabled = true;
  }

  function captureCurrentCrop() {
    const media = getActiveMediaElement();
    const norm = cropper.getNormalizedCrop();
    if (!media || !norm) return null;
    const { dataUrl } = Proto.grabFrameFromElement(media, norm, 1600, 0.92);
    return dataUrl;
  }

  // ===================== EVENTOS DE INTERFAZ =====================

  tabLocal.addEventListener('click', () => setView('local'));
  tabRemote.addEventListener('click', () => setView('remote'));

  async function handleStartOrStopShare(forceNewTab = false) {
    if (Proto.isSharing() && !forceNewTab) {
      Proto.stopScreenShare();
      return;
    }
    try {
      await Proto.startScreenShare();
      // Abrir ventana flotante con código automáticamente si está marcado (como Bytello Share)
      if (chkAutoPip.checked && PipHud.isSupported() && !PipHud.isOpen()) {
        try {
          await PipHud.open();
        } catch (_) {
          showToast('💡 Pulsa "📌 Código flotante" para fijar el código encima de tus ventanas.');
        }
      }
    } catch (err) {
      if (err && err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        showToast('❌ ' + err.message);
      }
    }
  }

  btnShareScreen.addEventListener('click', () => handleStartOrStopShare(false));
  btnSwitchTab.addEventListener('click', () => handleStartOrStopShare(true));

  btnFullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await viewerStage.requestFullscreen();
      }
    } catch (_) {
      showToast('No se pudo activar pantalla completa en este navegador.');
    }
  });

  document.addEventListener('fullscreenchange', () => {
    btnFullscreen.textContent = document.fullscreenElement ? '⛶ Salir pantalla completa' : '⛶ Pantalla completa';
  });

  btnCropToggle.addEventListener('click', () => toggleCropMode());
  btnClearCrop.addEventListener('click', () => cropper.clear());

  btnSaveCrop.addEventListener('click', () => {
    try {
      const dataUrl = captureCurrentCrop();
      if (!dataUrl) return;
      addSnapshotItem(dataUrl, 'Recorte de zona');
      showToast('✂️ Recorte guardado en el panel derecho.');
      toggleCropMode(false);
    } catch (err) {
      showToast('⚠️ ' + err.message);
    }
  });

  btnDownloadCrop.addEventListener('click', () => {
    try {
      const dataUrl = captureCurrentCrop();
      if (!dataUrl) return;
      addSnapshotItem(dataUrl, 'Recorte de zona');
      downloadDataUrl(dataUrl, `recorte_${Proto.getRoomCode()}_${Date.now()}.jpg`);
      showToast('⬇️ Recorte descargado.');
    } catch (err) {
      showToast('⚠️ ' + err.message);
    }
  });

  btnRequestSnapshot.addEventListener('click', async () => {
    const ok = await Proto.requestRemoteSnapshot(true);
    if (ok) {
      showToast('📸 Solicitud de captura nítida enviada...');
    } else {
      showToast('⚠️ Aún conectando al broker MQTT. Espera un segundo.');
    }
  });

  // Código y sala
  function copyCurrentCode() {
    const code = Proto.getRoomCode();
    if (code) copyText(code, `📋 Código copiado: ${code}`);
  }

  codeDisplayBox.addEventListener('click', copyCurrentCode);
  btnCopyCode.addEventListener('click', copyCurrentCode);
  $('btnPillCopy').addEventListener('click', copyCurrentCode);
  $('btnPillStop').addEventListener('click', () => Proto.stopScreenShare());

  btnCopyLink.addEventListener('click', () => {
    const url = new URL(window.location.href);
    url.searchParams.set('sala', Proto.getRoomCode());
    copyText(url.toString(), '🔗 Enlace directo de sala copiado');
  });

  btnGenerateCode.addEventListener('click', () => {
    const newCode = Proto.generateRoomCode();
    joinOrCreateRoom(newCode, true);
  });

  joinCodeInput.addEventListener('input', () => {
    const cleaned = joinCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (joinCodeInput.value !== cleaned) joinCodeInput.value = cleaned;
  });

  joinForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const raw = Proto.normalizeCode(joinCodeInput.value);
    if (!Proto.isValidCode(raw)) {
      showToast('⚠️ El código debe tener 8 caracteres válidos (A-Z sin I/O y 2-9).');
      joinCodeInput.focus();
      return;
    }
    joinCodeInput.value = '';
    joinOrCreateRoom(raw, true);
  });

  // Ventana flotante PiP estilo Bytello Share
  PipHud.configure({
    onCopy: copyCurrentCode,
    onStopShare: () => Proto.stopScreenShare(),
    onPipStateChange: updatePipButtons
  });

  async function handleTogglePip() {
    try {
      const opened = await PipHud.toggle();
      if (opened) {
        showToast('📌 Código flotante fijado encima de tus ventanas.');
      }
    } catch (err) {
      showToast('⚠️ ' + (err.message || 'No se pudo abrir la ventana flotante.'));
    }
  }

  btnTogglePip.addEventListener('click', handleTogglePip);
  btnTopPip.addEventListener('click', handleTogglePip);
  $('btnPillPip').addEventListener('click', handleTogglePip);

  // Preferencias persistentes
  try {
    const savedRemember = localStorage.getItem(STORAGE_REMEMBER_KEY);
    if (savedRemember === '0') chkRememberCode.checked = false;
    const savedAutoPip = localStorage.getItem(STORAGE_AUTOPIP_KEY);
    if (savedAutoPip === '0') chkAutoPip.checked = false;
  } catch (_) {}

  chkRememberCode.addEventListener('change', () => {
    try {
      localStorage.setItem(STORAGE_REMEMBER_KEY, chkRememberCode.checked ? '1' : '0');
      if (chkRememberCode.checked) {
        localStorage.setItem(STORAGE_CODE_KEY, Proto.getRoomCode());
      } else {
        localStorage.removeItem(STORAGE_CODE_KEY);
      }
    } catch (_) {}
  });

  chkAutoPip.addEventListener('change', () => {
    try {
      localStorage.setItem(STORAGE_AUTOPIP_KEY, chkAutoPip.checked ? '1' : '0');
    } catch (_) {}
    if (window.AndroidBridge && typeof window.AndroidBridge.setKeepFloatingOnClose === 'function') {
      try { window.AndroidBridge.setKeepFloatingOnClose(chkAutoPip.checked); } catch (_) {}
    }
  });

  if (window.AndroidBridge && typeof window.AndroidBridge.setKeepFloatingOnClose === 'function') {
    try { window.AndroidBridge.setKeepFloatingOnClose(chkAutoPip.checked); } catch (_) {}
    updatePipButtons(PipHud.isOpen());
  }

  // Capturas modal
  btnClearSnaps.addEventListener('click', () => {
    snapshots = [];
    renderSnapshots();
  });
  btnModalClose.addEventListener('click', closeSnapModal);
  snapModalBackdrop.addEventListener('click', closeSnapModal);
  btnModalDownload.addEventListener('click', () => {
    if (modalDataUrl) downloadDataUrl(modalDataUrl, modalFilename);
  });

  // Enviar "bye" cifrado síncronamente al cerrar la pestaña
  window.addEventListener('pagehide', () => {
    Proto.disconnectSync();
  });

  // ===================== INICIO AUTOMÁTICO =====================

  function checkSecureContext() {
    if (!window.crypto || !window.crypto.subtle) {
      httpsWarning.classList.remove('hidden');
    }
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  function waitForMqttAndBoot(attemptsLeft = 40) {
    if (window.mqtt && typeof window.mqtt.connect === 'function') {
      const initialCode = getInitialRoomCode();
      joinOrCreateRoom(initialCode, false);
      return;
    }
    if (attemptsLeft <= 0) {
      updateConnectionUI({
        state: 'error',
        label: 'No cargó la librería MQTT',
        code: getInitialRoomCode(),
        broker: '—'
      });
      return;
    }
    setTimeout(() => waitForMqttAndBoot(attemptsLeft - 1), 150);
  }

  checkSecureContext();
  registerServiceWorker();
  refreshViewerLayers();
  waitForMqttAndBoot();
})();
