'use strict';

const SIZES = [16, 32, 64];
const ALPHA_THRESHOLD = 32; // ignore fringe pixels left by downsample blending

const state = {
  sourceImage: null,
  sourceName: 'texture',
  sourceCanvas: null,   // full-res source on a canvas
  sourceBBox: null,     // { x, y, w, h } of non-transparent content in source
  downsized: {},        // tile previews { 16, 32, 64 }
  editorSize: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const dropzone = $('#dropzone');
const fileInput = $('#file-input');
const sourceMeta = $('#source-meta');
const downsizeSection = $('#downsize-section');
const editorSection = $('#editor-section');
const editorCanvas = $('#editor-canvas');
const thicknessInput = $('#thickness');
const colorInput = $('#color');
const showGridInput = $('#show-grid');
const trimAlphaInput = $('#trim-alpha');
const trimThresholdInput = $('#trim-threshold');
const contentSizeInput = $('#content-size');
const outputDims = $('#output-dims');
const saveBtn = $('#save-btn');
const closeEditorBtn = $('#close-editor');

// ---------- Import ----------

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('drag');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('drag');
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) loadFile(file);
});
fileInput.addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (file) loadFile(file);
});

function loadFile(file) {
  state.sourceName = file.name.replace(/\.[^.]+$/, '') || 'texture';
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      state.sourceImage = img;

      // Cache full-res source on a canvas and compute the content bbox once.
      const sc = document.createElement('canvas');
      sc.width = img.naturalWidth;
      sc.height = img.naturalHeight;
      sc.getContext('2d').drawImage(img, 0, 0);
      state.sourceCanvas = sc;
      state.sourceBBox = null; // computed lazily with the current threshold

      sourceMeta.textContent = `${file.name} — ${img.naturalWidth} × ${img.naturalHeight}`;
      buildDownsizes();
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

function computeBBox(canvas, alphaThreshold) {
  const w = canvas.width;
  const h = canvas.height;
  const data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] >= alphaThreshold) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, w, h };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

// ---------- Downsize ----------

function downsize(sourceImage, targetSize) {
  // Two-step: smooth-downsample to 2x target, then nearest to target.
  // Only useful when source is much larger than target.
  const srcW = sourceImage.naturalWidth;
  const srcH = sourceImage.naturalHeight;
  let intermediate = sourceImage;

  if (Math.min(srcW, srcH) >= targetSize * 4) {
    const mid = document.createElement('canvas');
    mid.width = targetSize * 2;
    mid.height = targetSize * 2;
    const mctx = mid.getContext('2d');
    mctx.imageSmoothingEnabled = true;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(sourceImage, 0, 0, mid.width, mid.height);
    intermediate = mid;
  }

  const out = document.createElement('canvas');
  out.width = targetSize;
  out.height = targetSize;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(intermediate, 0, 0, targetSize, targetSize);
  return out;
}

function buildDownsizes() {
  state.downsized = {};
  for (const size of SIZES) {
    const canvas = downsize(state.sourceImage, size);
    state.downsized[size] = canvas;

    const tile = document.querySelector(`.tile[data-size="${size}"]`);
    const preview = tile.querySelector('canvas.preview');
    preview.width = size;
    preview.height = size;
    const pctx = preview.getContext('2d');
    pctx.imageSmoothingEnabled = false;
    pctx.clearRect(0, 0, size, size);
    pctx.drawImage(canvas, 0, 0);
  }
  downsizeSection.hidden = false;
}

// Tile actions
$$('.tile').forEach((tile) => {
  const size = parseInt(tile.dataset.size, 10);
  tile.querySelector('[data-action="download"]').addEventListener('click', () => {
    const c = state.downsized[size];
    if (!c) return;
    downloadCanvas(c, `${state.sourceName}_${size}.png`);
  });
  tile.querySelector('[data-action="edit"]').addEventListener('click', () => {
    openEditor(size);
  });
});

// ---------- Editor ----------

function openEditor(size) {
  if (!state.downsized[size]) return;
  state.editorSize = size;
  contentSizeInput.max = String(size);
  contentSizeInput.value = String(size);
  editorSection.hidden = false;
  editorSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  renderEditor();
}

closeEditorBtn.addEventListener('click', () => {
  editorSection.hidden = true;
  state.editorSize = null;
});

[thicknessInput, colorInput, showGridInput, trimAlphaInput, trimThresholdInput, contentSizeInput].forEach((el) =>
  el.addEventListener('input', renderEditor),
);
trimAlphaInput.addEventListener('change', renderEditor);
$$('input[name="mode"]').forEach((el) =>
  el.addEventListener('change', () => {
    const mode = getMode();
    colorInput.disabled = mode !== 'solid';
    renderEditor();
  }),
);

function getMode() {
  const sel = document.querySelector('input[name="mode"]:checked');
  return sel ? sel.value : 'bleed';
}

function downsizeRegion(srcCanvas, sx, sy, sw, sh, targetW, targetH) {
  // Two-step nearest-friendly downsize from a region of the source canvas.
  let intermediate = srcCanvas;
  let ix = sx, iy = sy, iw = sw, ih = sh;
  if (Math.min(sw, sh) >= Math.max(targetW, targetH) * 4) {
    const mid = document.createElement('canvas');
    mid.width = targetW * 2;
    mid.height = targetH * 2;
    const mctx = mid.getContext('2d');
    mctx.imageSmoothingEnabled = true;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, mid.width, mid.height);
    intermediate = mid;
    ix = 0; iy = 0; iw = mid.width; ih = mid.height;
  }
  const out = document.createElement('canvas');
  out.width = targetW;
  out.height = targetH;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(intermediate, ix, iy, iw, ih, 0, 0, targetW, targetH);
  return out;
}

function buildContent() {
  // Build the editor-size canvas containing the content, downsized fresh
  // from the original source so increasing content-size resamples properly.
  const editorSize = state.editorSize;
  const sourceCanvas = state.sourceCanvas;
  const out = document.createElement('canvas');
  out.width = editorSize;
  out.height = editorSize;
  if (!sourceCanvas) return out;

  let sx = 0, sy = 0, sw = sourceCanvas.width, sh = sourceCanvas.height;
  if (trimAlphaInput.checked) {
    const threshold = Math.max(1, Math.min(255, parseInt(trimThresholdInput.value, 10) || 128));
    const bbox = computeBBox(sourceCanvas, threshold);
    sx = bbox.x; sy = bbox.y; sw = bbox.w; sh = bbox.h;
  }

  const contentSize = Math.max(1, Math.min(editorSize, parseInt(contentSizeInput.value, 10) || editorSize));
  const longest = Math.max(sw, sh);
  const targetW = Math.max(1, Math.round((sw / longest) * contentSize));
  const targetH = Math.max(1, Math.round((sh / longest) * contentSize));

  const downsized = downsizeRegion(sourceCanvas, sx, sy, sw, sh, targetW, targetH);

  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  const dx = Math.floor((editorSize - targetW) / 2);
  const dy = Math.floor((editorSize - targetH) / 2);
  ctx.drawImage(downsized, dx, dy);
  return out;
}

function buildBordered() {
  const src = buildContent();
  const sw = src.width;
  const sh = src.height;
  const t = Math.max(0, Math.min(16, parseInt(thicknessInput.value, 10) || 0));
  const mode = getMode();
  const out = document.createElement('canvas');
  out.width = sw + 2 * t;
  out.height = sh + 2 * t;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  if (t > 0) {
    if (mode === 'solid') {
      ctx.fillStyle = colorInput.value;
      ctx.fillRect(0, 0, out.width, out.height);
    } else if (mode === 'bleed') {
      // Top edge
      ctx.drawImage(src, 0, 0, sw, 1, t, 0, sw, t);
      // Bottom edge
      ctx.drawImage(src, 0, sh - 1, sw, 1, t, sh + t, sw, t);
      // Left edge
      ctx.drawImage(src, 0, 0, 1, sh, 0, t, t, sh);
      // Right edge
      ctx.drawImage(src, sw - 1, 0, 1, sh, sw + t, t, t, sh);
      // Corners
      ctx.drawImage(src, 0, 0, 1, 1, 0, 0, t, t);
      ctx.drawImage(src, sw - 1, 0, 1, 1, sw + t, 0, t, t);
      ctx.drawImage(src, 0, sh - 1, 1, 1, 0, sh + t, t, t);
      ctx.drawImage(src, sw - 1, sh - 1, 1, 1, sw + t, sh + t, t, t);
    }
    // 'transparent' leaves the ring as-is (clear pixels)
  }

  ctx.drawImage(src, t, t);
  return out;
}

function renderEditor() {
  if (state.editorSize == null) return;
  const composed = buildBordered();
  const baseSize = state.editorSize;
  const scale = baseSize <= 16 ? 32 : baseSize <= 32 ? 16 : 8;
  const dispW = composed.width * scale;
  const dispH = composed.height * scale;

  editorCanvas.width = dispW;
  editorCanvas.height = dispH;
  const ctx = editorCanvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, dispW, dispH);
  ctx.drawImage(composed, 0, 0, dispW, dispH);

  if (showGridInput.checked) {
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= composed.width; x++) {
      const px = Math.round(x * scale) + 0.5;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, dispH);
      ctx.stroke();
    }
    for (let y = 0; y <= composed.height; y++) {
      const py = Math.round(y * scale) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(dispW, py);
      ctx.stroke();
    }
  }

  outputDims.textContent = `Output: ${composed.width} × ${composed.height}`;
  state._composed = composed;
}

saveBtn.addEventListener('click', () => {
  const composed = buildBordered();
  const baseSize = state.editorSize;
  const t = parseInt(thicknessInput.value, 10) || 0;
  const suffix = t > 0 ? `_${baseSize}_bordered${composed.width}` : `_${baseSize}`;
  downloadCanvas(composed, `${state.sourceName}${suffix}.png`);
});

// ---------- Save helper ----------

function downloadCanvas(canvas, filename) {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
}
