/**
 * Herramienta interactiva de recorte de zona sobre <video> o <img> con object-fit: contain.
 * Devuelve coordenadas normalizadas { x, y, w, h } en el rango 0..1 respecto a la imagen real.
 */
(function (global) {
  'use strict';

  function createRegionCropper(stageEl, canvasEl, getMediaEl, onCropChange) {
    const ctx = canvasEl.getContext('2d');
    let enabled = false;
    let dragging = false;
    let startPt = null;
    let currentRect = null; // coordenadas en píxeles del canvas {x, y, w, h}
    let normalizedCrop = null; // {x, y, w, h} en 0..1 sobre la fuente real

    function getMediaDimensions(mediaEl) {
      if (!mediaEl) return { w: 0, h: 0 };
      if (mediaEl.tagName === 'VIDEO') {
        return { w: mediaEl.videoWidth || 0, h: mediaEl.videoHeight || 0 };
      }
      if (mediaEl.tagName === 'IMG') {
        return { w: mediaEl.naturalWidth || 0, h: mediaEl.naturalHeight || 0 };
      }
      return { w: 0, h: 0 };
    }

    function getRenderedImageBox() {
      const cw = canvasEl.width;
      const ch = canvasEl.height;
      const mediaEl = getMediaEl();
      const { w: nw, h: nh } = getMediaDimensions(mediaEl);
      if (!nw || !nh || !cw || !ch) {
        return { x: 0, y: 0, w: cw, h: ch, valid: false };
      }
      const mediaRatio = nw / nh;
      const boxRatio = cw / ch;
      let rw, rh, rx, ry;
      if (mediaRatio > boxRatio) {
        rw = cw;
        rh = cw / mediaRatio;
        rx = 0;
        ry = (ch - rh) / 2;
      } else {
        rh = ch;
        rw = ch * mediaRatio;
        ry = 0;
        rx = (cw - rw) / 2;
      }
      return { x: rx, y: ry, w: rw, h: rh, valid: true };
    }

    function resize() {
      const rect = stageEl.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (canvasEl.width !== w || canvasEl.height !== h) {
        canvasEl.width = w;
        canvasEl.height = h;
      }
      draw();
    }

    function draw() {
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
      if (!enabled) return;

      if (!currentRect || currentRect.w < 6 || currentRect.h < 6) {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.25)';
        ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
        return;
      }

      // Sombreado fuera del recorte
      ctx.fillStyle = 'rgba(2, 6, 23, 0.55)';
      ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
      ctx.clearRect(currentRect.x, currentRect.y, currentRect.w, currentRect.h);

      // Marco brillante
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(currentRect.x, currentRect.y, currentRect.w, currentRect.h);
      ctx.setLineDash([]);

      // Esquinas
      const cs = 10;
      ctx.strokeStyle = '#22c55e';
      ctx.lineWidth = 3;
      const { x, y, w, h } = currentRect;
      const corners = [
        [x, y, x + cs, y, x, y + cs],
        [x + w, y, x + w - cs, y, x + w, y + cs],
        [x, y + h, x + cs, y + h, x, y + h - cs],
        [x + w, y + h, x + w - cs, y + h, x + w, y + h - cs]
      ];
      for (const [cx, cy, hx, hy, vx, vy] of corners) {
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(vx, vy);
        ctx.stroke();
      }
    }

    function clampToImageBox(pt) {
      const box = getRenderedImageBox();
      return {
        x: Math.max(box.x, Math.min(box.x + box.w, pt.x)),
        y: Math.max(box.y, Math.min(box.y + box.h, pt.y))
      };
    }

    function computeNormalized(rect) {
      const box = getRenderedImageBox();
      if (!box.valid || !rect || rect.w < 12 || rect.h < 12) return null;
      const nx = Math.max(0, Math.min(1, (rect.x - box.x) / box.w));
      const ny = Math.max(0, Math.min(1, (rect.y - box.y) / box.h));
      const nw = Math.max(0, Math.min(1 - nx, rect.w / box.w));
      const nh = Math.max(0, Math.min(1 - ny, rect.h / box.h));
      if (nw < 0.03 || nh < 0.03) return null;
      return { x: nx, y: ny, w: nw, h: nh };
    }

    function getPointerPos(ev) {
      const r = canvasEl.getBoundingClientRect();
      return clampToImageBox({
        x: ev.clientX - r.left,
        y: ev.clientY - r.top
      });
    }

    canvasEl.addEventListener('pointerdown', (ev) => {
      if (!enabled) return;
      ev.preventDefault();
      resize();
      dragging = true;
      canvasEl.setPointerCapture(ev.pointerId);
      startPt = getPointerPos(ev);
      currentRect = { x: startPt.x, y: startPt.y, w: 0, h: 0 };
      draw();
    });

    canvasEl.addEventListener('pointermove', (ev) => {
      if (!enabled || !dragging || !startPt) return;
      const pt = getPointerPos(ev);
      currentRect = {
        x: Math.min(startPt.x, pt.x),
        y: Math.min(startPt.y, pt.y),
        w: Math.abs(pt.x - startPt.x),
        h: Math.abs(pt.y - startPt.y)
      };
      draw();
    });

    function finishDrag() {
      if (!dragging) return;
      dragging = false;
      normalizedCrop = computeNormalized(currentRect);
      if (!normalizedCrop) {
        currentRect = null;
      }
      draw();
      if (onCropChange) onCropChange(normalizedCrop);
    }

    canvasEl.addEventListener('pointerup', finishDrag);
    canvasEl.addEventListener('pointercancel', finishDrag);

    const ro = new ResizeObserver(() => resize());
    ro.observe(stageEl);

    function setEnabled(flag) {
      enabled = Boolean(flag);
      canvasEl.style.display = enabled ? 'block' : 'none';
      if (!enabled) {
        dragging = false;
        currentRect = null;
        normalizedCrop = null;
        if (onCropChange) onCropChange(null);
      } else {
        resize();
      }
      draw();
    }

    function clear() {
      currentRect = null;
      normalizedCrop = null;
      draw();
      if (onCropChange) onCropChange(null);
    }

    return {
      setEnabled,
      isEnabled: () => enabled,
      clear,
      getNormalizedCrop: () => normalizedCrop
    };
  }

  global.createRegionCropper = createRegionCropper;
})(window);
