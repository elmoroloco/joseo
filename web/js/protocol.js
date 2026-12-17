/**
 * Protocolo de sala cifrada extremo a extremo sobre MQTT WebSocket (WSS)
 * 100% compatible con TutorIA Web y APK (protocolo v2):
 *  - Brokers WSS: wss://broker.emqx.io:8084/mqtt (respaldo: wss://broker.hivemq.com:8884/mqtt)
 *  - Topic: tutoria/v2/<primeros 12 bytes SHA-256("tutoria-topic-v2:" + CODE) en hex minúscula>
 *  - Clave AES-GCM 256-bit: SHA-256("tutoria-key-v2:" + CODE)
 *  - Sobre JSON: {"v":2,"iv":"<base64 12B>","ct":"<base64>"}
 *  - Mensaje interno: {"sender":"<clientId>","payload":{...}}
 */
(function (global) {
  'use strict';

  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const CODE_LENGTH = 8;
  const BROKERS = [
    { name: 'EMQX Cloud', url: 'wss://broker.emqx.io:8084/mqtt' },
    { name: 'HiveMQ Respaldo', url: 'wss://broker.hivemq.com:8884/mqtt' }
  ];

  const MAX_ENVELOPE_BYTES = 480000;
  const MAX_LIVE_FRAME_CHARS = 360000;
  const LIVE_FRAME_INTERVAL_MS = 850;
  const LIVE_FRAME_MAX_DIM = 960;
  const LIVE_FRAME_QUALITY = 0.62;

  const clientId = 'web_' + randomId(10);

  let mqttClient = null;
  let activeBroker = null;
  let roomCode = '';
  let roomTopic = '';
  let cachedKeyCode = '';
  let cachedCryptoKey = null;
  let peerConnected = false;
  let connectSeq = 0;
  let preEncryptedBye = null;

  // Captura local
  let localStream = null;
  let liveTimer = null;
  let captureCanvas = null;
  let captureCtx = null;
  let localVideoRef = null;
  let lastFrameSentAt = 0;

  // Puente nativo Android APK (MediaProjection en segundo plano)
  let nativeCanvas = null;
  let nativeCtx = null;
  let isAndroidNativeCapturing = false;

  function hasNativeAndroidBridge() {
    return Boolean(global.AndroidBridge && typeof global.AndroidBridge.startScreenCapture === 'function');
  }

  function syncNativeRoomCode(code) {
    if (hasNativeAndroidBridge() && typeof global.AndroidBridge.setRoomCode === 'function') {
      try {
        global.AndroidBridge.setRoomCode(code || '', clientId);
      } catch (_) {}
    }
  }

  if (typeof global !== 'undefined') {
    global.__onAndroidNativeFrame = function (base64Jpeg) {
      if (!nativeCanvas) {
        nativeCanvas = document.createElement('canvas');
        nativeCanvas.width = 720;
        nativeCanvas.height = 1280;
        nativeCtx = nativeCanvas.getContext('2d');
      }
      const img = new Image();
      img.onload = () => {
        if (nativeCanvas.width !== img.width || nativeCanvas.height !== img.height) {
          nativeCanvas.width = img.width;
          nativeCanvas.height = img.height;
        }
        nativeCtx.drawImage(img, 0, 0);
      };
      img.src = 'data:image/jpeg;base64,' + base64Jpeg;
    };

    global.__onAndroidCaptureStopped = function () {
      isAndroidNativeCapturing = false;
      stopScreenShare(true);
    };
  }

  const handlers = {
    onStatusChange: null,     // ({ state, label, code, broker, peerConnected })
    onLiveFrame: null,        // ({ dataUrl, sender })
    onSnapshotFrame: null,    // ({ dataUrl, autoAnalyze, sender })
    onRequestSnapshot: null,  // ({ autoAnalyze, sender })
    onPeerEvent: null,        // ({ type, sender, payload })
    onLocalStream: null,      // (stream)
    onLocalStopped: null,     // ()
    onFrameSent: null,        // ({ bytes, width, height, at })
    onError: null             // (message)
  };

  function getCrypto() {
    if (global.crypto && global.crypto.subtle) return global.crypto;
    return null;
  }

  function randomId(len) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const c = getCrypto();
    let out = '';
    if (c && c.getRandomValues) {
      const buf = new Uint8Array(len);
      c.getRandomValues(buf);
      for (let i = 0; i < len; i++) out += chars[buf[i] % chars.length];
      return out;
    }
    for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  function normalizeCode(raw) {
    return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  }

  function isValidCode(raw) {
    const code = normalizeCode(raw);
    if (code.length !== CODE_LENGTH) return false;
    for (let i = 0; i < code.length; i++) {
      if (!CODE_ALPHABET.includes(code[i])) return false;
    }
    return true;
  }

  function generateRoomCode() {
    const c = getCrypto();
    let out = '';
    if (c && c.getRandomValues) {
      const buf = new Uint8Array(CODE_LENGTH);
      c.getRandomValues(buf);
      for (let i = 0; i < CODE_LENGTH; i++) {
        out += CODE_ALPHABET[buf[i] % CODE_ALPHABET.length];
      }
      return out;
    }
    for (let i = 0; i < CODE_LENGTH; i++) {
      out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    return out;
  }

  // ===================== BASE64 & WEB CRYPTO (AES-GCM 256-BIT) =====================

  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined' && typeof btoa === 'undefined') {
      return Buffer.from(bytes).toString('base64');
    }
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    if (typeof Buffer !== 'undefined' && typeof atob === 'undefined') {
      return new Uint8Array(Buffer.from(b64, 'base64'));
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function sha256Bytes(text) {
    const c = getCrypto();
    if (!c || !c.subtle) {
      throw new Error('Web Crypto API (crypto.subtle) requiere HTTPS o localhost.');
    }
    const encoded = new TextEncoder().encode(text);
    const digest = await c.subtle.digest('SHA-256', encoded);
    return new Uint8Array(digest);
  }

  async function deriveRoomTopic(code) {
    const clean = normalizeCode(code);
    const digest = await sha256Bytes('tutoria-topic-v2:' + clean);
    let hex = '';
    for (let i = 0; i < 12; i++) {
      hex += digest[i].toString(16).padStart(2, '0');
    }
    return 'tutoria/v2/' + hex;
  }

  async function deriveAesKey(code) {
    const clean = normalizeCode(code);
    if (cachedCryptoKey && cachedKeyCode === clean) {
      return cachedCryptoKey;
    }
    const c = getCrypto();
    if (!c || !c.subtle) {
      throw new Error('Web Crypto API (crypto.subtle) no está disponible. Abre la web por HTTPS o localhost.');
    }
    const rawKey = await sha256Bytes('tutoria-key-v2:' + clean);
    const key = await c.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    cachedKeyCode = clean;
    cachedCryptoKey = key;
    return key;
  }

  async function encryptEnvelope(innerObj, code) {
    const c = getCrypto();
    if (!c || !c.subtle) {
      throw new Error('Cifrado AES-GCM no disponible fuera de HTTPS/localhost.');
    }
    const key = await deriveAesKey(code);
    const iv = c.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(JSON.stringify(innerObj));
    const ctBuf = await c.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
    return JSON.stringify({
      v: 2,
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(ctBuf))
    });
  }

  async function decryptEnvelope(rawStr, code) {
    let env;
    try {
      env = JSON.parse(rawStr);
    } catch (_) {
      return null;
    }
    if (!env || env.v !== 2 || !env.iv || !env.ct) {
      return null;
    }
    const c = getCrypto();
    if (!c || !c.subtle) return null;
    const key = await deriveAesKey(code);
    const iv = base64ToBytes(env.iv);
    const ct = base64ToBytes(env.ct);
    const ptBuf = await c.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return JSON.parse(new TextDecoder().decode(ptBuf));
  }

  // ===================== ESTADO Y PUBLICACIÓN MQTT =====================

  function emitStatus(state, label) {
    if (handlers.onStatusChange) {
      handlers.onStatusChange({
        state,
        label,
        code: roomCode,
        broker: activeBroker ? activeBroker.name : '',
        peerConnected
      });
    }
  }

  async function publishPayload(payloadObj) {
    if (!mqttClient || !mqttClient.connected || !roomTopic || !roomCode) {
      return false;
    }
    try {
      const inner = { sender: clientId, payload: payloadObj };
      const envelopeStr = await encryptEnvelope(inner, roomCode);
      if (envelopeStr.length > MAX_ENVELOPE_BYTES) {
        return false;
      }
      mqttClient.publish(roomTopic, envelopeStr, { qos: 0 });
      return true;
    } catch (err) {
      if (handlers.onError) handlers.onError('Error cifrando/enviando mensaje: ' + err.message);
      return false;
    }
  }

  function connectSingleBroker(broker, topic) {
    return new Promise((resolve, reject) => {
      if (!global.mqtt || typeof global.mqtt.connect !== 'function') {
        return reject(new Error('La librería MQTT aún no se ha cargado. Comprueba tu conexión a Internet.'));
      }
      let settled = false;
      const client = global.mqtt.connect(broker.url, {
        clientId: 'tutoria_' + clientId + '_' + Math.floor(Math.random() * 9999),
        clean: true,
        connectTimeout: 6000,
        reconnectPeriod: 3500,
        keepalive: 30
      });

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { client.end(true); } catch (_) {}
          reject(new Error('Tiempo agotado en ' + broker.name));
        }
      }, 6500);

      client.on('connect', () => {
        if (settled) {
          // Reconexión automática tras corte temporal: volver a suscribirse y anunciar presencia
          client.subscribe(topic, { qos: 0 }, () => {
            if (mqttClient === client) {
              publishPayload({ type: 'hello' });
            }
          });
          return;
        }
        clearTimeout(timeout);
        settled = true;
        client.subscribe(topic, { qos: 0 }, (err) => {
          if (err) {
            try { client.end(true); } catch (_) {}
            reject(err);
          } else {
            resolve(client);
          }
        });
      });

      client.on('error', (err) => {
        if (!settled) {
          clearTimeout(timeout);
          settled = true;
          try { client.end(true); } catch (_) {}
          reject(err || new Error('Error conectando con ' + broker.name));
        }
      });
    });
  }

  async function disconnect(sendBye = true) {
    stopLiveFrameLoop();
    const prevClient = mqttClient;
    const prevTopic = roomTopic;
    const prevCode = roomCode;

    if (sendBye && prevClient && prevClient.connected && prevTopic && prevCode) {
      try {
        const envelopeStr = await encryptEnvelope({ sender: clientId, payload: { type: 'bye' } }, prevCode);
        prevClient.publish(prevTopic, envelopeStr, { qos: 0 });
      } catch (_) {}
    }

    mqttClient = null;
    activeBroker = null;
    peerConnected = false;
    preEncryptedBye = null;

    if (prevClient) {
      try {
        prevClient.removeAllListeners();
        prevClient.end(true);
      } catch (_) {}
    }
  }

  function disconnectSync() {
    stopLiveFrameLoop();
    // En la APK nativa, si el servicio de fondo está capturando pantalla, no enviar bye al cerrar la actividad
    if (isAndroidNativeCapturing) {
      if (mqttClient) {
        try { mqttClient.end(true); } catch (_) {}
      }
      mqttClient = null;
      preEncryptedBye = null;
      return;
    }
    if (mqttClient && mqttClient.connected && roomTopic && preEncryptedBye) {
      try {
        mqttClient.publish(roomTopic, preEncryptedBye, { qos: 0 });
      } catch (_) {}
    }
    if (mqttClient) {
      try { mqttClient.end(true); } catch (_) {}
    }
    mqttClient = null;
    preEncryptedBye = null;
  }

  async function connectRoom(codeInput) {
    const clean = normalizeCode(codeInput);
    if (!isValidCode(clean)) {
      throw new Error('El código de sala debe tener 8 caracteres válidos (A-Z sin I/O y 2-9).');
    }

    const mySeq = ++connectSeq;
    await disconnect(true);
    if (mySeq !== connectSeq) return clean;

    roomCode = clean;
    peerConnected = false;
    roomTopic = await deriveRoomTopic(clean);
    await deriveAesKey(clean); // Precalentar clave AES-GCM
    syncNativeRoomCode(clean);

    emitStatus('connecting', `Conectando a sala ${clean}...`);

    let connectedClient = null;
    let chosenBroker = null;
    let lastErr = null;

    for (const broker of BROKERS) {
      if (mySeq !== connectSeq) return clean;
      try {
        connectedClient = await connectSingleBroker(broker, roomTopic);
        chosenBroker = broker;
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (mySeq !== connectSeq) {
      if (connectedClient) {
        try { connectedClient.end(true); } catch (_) {}
      }
      return clean;
    }

    if (!connectedClient) {
      emitStatus('error', 'Sin conexión a brokers WSS');
      throw lastErr || new Error('No se pudo conectar con EMQX ni HiveMQ.');
    }

    mqttClient = connectedClient;
    activeBroker = chosenBroker;
    emitStatus('waiting', `Esperando dispositivo • Sala ${roomCode}`);

    mqttClient.on('offline', () => {
      if (mqttClient !== connectedClient) return;
      emitStatus('connecting', `Reconectando • Sala ${roomCode}`);
    });

    mqttClient.on('message', async (_topic, rawBuf) => {
      if (mqttClient !== connectedClient) return;
      try {
        const rawStr = typeof rawBuf === 'string' ? rawBuf : rawBuf.toString('utf8');
        const msg = await decryptEnvelope(rawStr, roomCode);
        if (!msg || !msg.sender || msg.sender === clientId || !msg.payload) return;

        const p = msg.payload;

        if (p.type === 'hello') {
          peerConnected = true;
          emitStatus('online', `Conectado • Sala ${roomCode}`);
          // Respuesta automática inmediata sin pedir aceptar
          await publishPayload({ type: 'hello-ack' });
          if (localStream) {
            pushSingleLiveFrame();
            startLiveFrameLoop();
          }
          if (handlers.onPeerEvent) handlers.onPeerEvent({ type: 'hello', sender: msg.sender, payload: p });
          return;
        }

        if (p.type === 'hello-ack') {
          peerConnected = true;
          emitStatus('online', `Conectado • Sala ${roomCode}`);
          if (localStream) {
            pushSingleLiveFrame();
            startLiveFrameLoop();
          }
          if (handlers.onPeerEvent) handlers.onPeerEvent({ type: 'hello-ack', sender: msg.sender, payload: p });
          return;
        }

        if (p.type === 'bye') {
          peerConnected = false;
          emitStatus('waiting', `Esperando dispositivo • Sala ${roomCode}`);
          if (handlers.onPeerEvent) handlers.onPeerEvent({ type: 'bye', sender: msg.sender, payload: p });
          return;
        }

        // Cualquier otro mensaje válido descifrado confirma presencia activa del otro dispositivo
        if (!peerConnected) {
          peerConnected = true;
          emitStatus('online', `Conectado • Sala ${roomCode}`);
        }

        if (p.type === 'live-frame' && typeof p.dataUrl === 'string') {
          if (handlers.onLiveFrame) {
            handlers.onLiveFrame({ dataUrl: p.dataUrl, sender: msg.sender });
          }
          return;
        }

        if (p.type === 'snapshot-frame' && typeof p.dataUrl === 'string') {
          if (handlers.onSnapshotFrame) {
            handlers.onSnapshotFrame({
              dataUrl: p.dataUrl,
              autoAnalyze: Boolean(p.autoAnalyze),
              sender: msg.sender
            });
          }
          return;
        }

        if (p.type === 'request-snapshot') {
          if (handlers.onRequestSnapshot) {
            handlers.onRequestSnapshot({
              autoAnalyze: Boolean(p.autoAnalyze),
              sender: msg.sender
            });
          }
          return;
        }

        if (handlers.onPeerEvent) {
          handlers.onPeerEvent({ type: p.type, sender: msg.sender, payload: p });
        }
      } catch (_) {
        // Ignorar mensajes corruptos o cifrados con otra clave
      }
    });

    // Pre-cifrar mensaje "bye" para poder enviarlo síncronamente al cerrar la pestaña
    try {
      preEncryptedBye = await encryptEnvelope({ sender: clientId, payload: { type: 'bye' } }, roomCode);
    } catch (_) {
      preEncryptedBye = null;
    }

    await publishPayload({ type: 'hello' });
    if (localStream) {
      startLiveFrameLoop();
      pushSingleLiveFrame();
    }
    return roomCode;
  }

  // ===================== CAPTURA DE PANTALLA / PESTAÑA (getDisplayMedia) =====================

  function attachLocalVideoElement(videoEl) {
    localVideoRef = videoEl;
  }

  function grabFrameFromElement(mediaEl, normalizedCrop = null, maxDim = LIVE_FRAME_MAX_DIM, quality = LIVE_FRAME_QUALITY) {
    if (!mediaEl) throw new Error('No hay fuente de imagen disponible.');
    let srcW = 0;
    let srcH = 0;
    if (mediaEl.tagName === 'VIDEO') {
      srcW = mediaEl.videoWidth;
      srcH = mediaEl.videoHeight;
    } else if (mediaEl.tagName === 'IMG') {
      srcW = mediaEl.naturalWidth;
      srcH = mediaEl.naturalHeight;
    } else if (mediaEl.tagName === 'CANVAS') {
      srcW = mediaEl.width;
      srcH = mediaEl.height;
    }

    if (!srcW || !srcH) {
      throw new Error('Todavía no hay fotograma listo.');
    }

    let sx = 0, sy = 0, sw = srcW, sh = srcH;
    if (normalizedCrop && normalizedCrop.w > 0.02 && normalizedCrop.h > 0.02) {
      sx = Math.max(0, Math.round(normalizedCrop.x * srcW));
      sy = Math.max(0, Math.round(normalizedCrop.y * srcH));
      sw = Math.max(1, Math.min(srcW - sx, Math.round(normalizedCrop.w * srcW)));
      sh = Math.max(1, Math.min(srcH - sy, Math.round(normalizedCrop.h * srcH)));
    }

    let outW = sw;
    let outH = sh;
    if (Math.max(outW, outH) > maxDim) {
      const scale = maxDim / Math.max(outW, outH);
      outW = Math.max(1, Math.round(outW * scale));
      outH = Math.max(1, Math.round(outH * scale));
    }

    if (!captureCanvas) {
      captureCanvas = document.createElement('canvas');
      captureCtx = captureCanvas.getContext('2d', { alpha: false });
    }
    if (captureCanvas.width !== outW || captureCanvas.height !== outH) {
      captureCanvas.width = outW;
      captureCanvas.height = outH;
    }
    captureCtx.drawImage(mediaEl, sx, sy, sw, sh, 0, 0, outW, outH);
    const dataUrl = captureCanvas.toDataURL('image/jpeg', quality);
    return { dataUrl, width: outW, height: outH };
  }

  function pushSingleLiveFrame() {
    if (!mqttClient || !mqttClient.connected || !localStream || !localVideoRef) return;
    if (!localVideoRef.videoWidth || !localVideoRef.videoHeight) return;
    try {
      const { dataUrl, width, height } = grabFrameFromElement(
        localVideoRef,
        null,
        LIVE_FRAME_MAX_DIM,
        LIVE_FRAME_QUALITY
      );
      if (dataUrl.length < MAX_LIVE_FRAME_CHARS) {
        publishPayload({ type: 'live-frame', dataUrl });
        lastFrameSentAt = Date.now();
        if (handlers.onFrameSent) {
          handlers.onFrameSent({ bytes: dataUrl.length, width, height, at: lastFrameSentAt });
        }
      }
    } catch (_) {}
  }

  function startLiveFrameLoop() {
    stopLiveFrameLoop();
    // En la APK nativa, ScreenCaptureService ya envía live-frame cifrado en segundo plano
    if (isAndroidNativeCapturing) return;
    if (!localStream) return;
    liveTimer = setInterval(pushSingleLiveFrame, LIVE_FRAME_INTERVAL_MS);
  }

  function stopLiveFrameLoop() {
    if (liveTimer) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
  }

  async function startScreenShare() {
    // 1. Dentro de la APK Android nativa: usar MediaProjection (sigue compartiendo al cerrar/minimizar)
    if (hasNativeAndroidBridge()) {
      if (!nativeCanvas) {
        nativeCanvas = document.createElement('canvas');
        nativeCanvas.width = 720;
        nativeCanvas.height = 1280;
        nativeCtx = nativeCanvas.getContext('2d');
        nativeCtx.fillStyle = '#090d1a';
        nativeCtx.fillRect(0, 0, nativeCanvas.width, nativeCanvas.height);
      }
      isAndroidNativeCapturing = true;
      if (typeof global.AndroidBridge.startScreenCaptureWithRoom === 'function') {
        global.AndroidBridge.startScreenCaptureWithRoom(roomCode || '', clientId);
      } else {
        global.AndroidBridge.startScreenCapture();
      }
      localStream = nativeCanvas.captureStream(10);
      if (handlers.onLocalStream) handlers.onLocalStream(localStream);
      return localStream;
    }

    // 2. Navegador Web en PC (sin instalar nada: getDisplayMedia)
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error('Tu navegador no soporta getDisplayMedia. En Android usa la APK de ShareLock.');
    }

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        cursor: 'always',
        frameRate: { ideal: 15, max: 30 }
      },
      audio: false
    });

    if (localStream) {
      stopScreenShare();
    }

    localStream = stream;
    const track = localStream.getVideoTracks()[0];
    if (track) {
      track.addEventListener('ended', () => {
        stopScreenShare();
      });
    }

    if (handlers.onLocalStream) handlers.onLocalStream(localStream);
    startLiveFrameLoop();
    setTimeout(pushSingleLiveFrame, 250);
    return localStream;
  }

  function stopScreenShare(fromNative = false) {
    stopLiveFrameLoop();
    if (hasNativeAndroidBridge() && isAndroidNativeCapturing && !fromNative) {
      try {
        global.AndroidBridge.stopScreenCapture();
      } catch (_) {}
      isAndroidNativeCapturing = false;
    }
    if (localStream) {
      localStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      localStream = null;
      if (handlers.onLocalStopped) handlers.onLocalStopped();
    }
  }

  async function requestRemoteSnapshot(autoAnalyze = true) {
    return publishPayload({ type: 'request-snapshot', autoAnalyze: Boolean(autoAnalyze) });
  }

  async function sendSnapshotFromElement(mediaEl, normalizedCrop = null, autoAnalyze = true) {
    // Captura nítida bajo demanda, ajustando calidad automáticamente si supera el límite del broker
    const attempts = [
      { maxDim: 1500, quality: 0.86 },
      { maxDim: 1280, quality: 0.76 },
      { maxDim: 1024, quality: 0.65 }
    ];
    for (const cfg of attempts) {
      const { dataUrl } = grabFrameFromElement(mediaEl, normalizedCrop, cfg.maxDim, cfg.quality);
      if (dataUrl.length < MAX_ENVELOPE_BYTES - 25000) {
        const ok = await publishPayload({
          type: 'snapshot-frame',
          dataUrl,
          autoAnalyze: Boolean(autoAnalyze)
        });
        if (ok) return dataUrl;
      }
    }
    return null;
  }

  function on(eventName, fn) {
    if (Object.prototype.hasOwnProperty.call(handlers, eventName)) {
      handlers[eventName] = fn;
    }
  }

  const api = {
    CODE_ALPHABET,
    CODE_LENGTH,
    BROKERS,
    LIVE_FRAME_INTERVAL_MS,
    LIVE_FRAME_MAX_DIM,
    LIVE_FRAME_QUALITY,
    clientId,
    normalizeCode,
    isValidCode,
    generateRoomCode,
    deriveRoomTopic,
    deriveAesKey,
    encryptEnvelope,
    decryptEnvelope,
    connectRoom,
    disconnect,
    disconnectSync,
    publishPayload,
    attachLocalVideoElement,
    grabFrameFromElement,
    startScreenShare,
    stopScreenShare,
    requestRemoteSnapshot,
    sendSnapshotFromElement,
    on,
    getRoomCode: () => roomCode,
    getRoomTopic: () => roomTopic,
    getActiveBroker: () => activeBroker,
    isPeerConnected: () => peerConnected,
    isSharing: () => Boolean(localStream)
  };

  global.EncryptedRoomProtocol = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
