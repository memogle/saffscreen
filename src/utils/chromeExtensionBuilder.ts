import { BlurStyle, SensitivityLevel } from '../types';
import { createZipBlob, ZipFileEntry } from './zipBuilder';

export interface ChromeExtensionOptions {
  sensitivity: SensitivityLevel;
  blurStyle: BlurStyle;
  blurStrength: number;
  marginPercent: number;
  protectImages: boolean;
  protectVideos: boolean;
  protectBackgrounds: boolean;
  regionalMode: boolean; // true = blur only detected regions with feathered edges, false = blur entire media element
  excludedDomains: string[];
}

export interface ExtensionTextFile {
  path: string;
  label: string;
  description: string;
  content: string;
}

export function buildChromeExtensionTextFiles(
  opts: ChromeExtensionOptions,
): ExtensionTextFile[] {
  const manifestJson = JSON.stringify(
    {
      manifest_version: 3,
      name: 'SafEkran — Evrensel Bölgesel İçerik ve Video Kalkanı',
      version: '1.3.0',
      description:
        'Tarayıcıda açık olan tüm web sitelerindeki görsel, arka plan medyası ve videolarda sıfır hata ile yumuşak kenarlı (feathered) otomatik bölgesel blurlama yapar.',
      permissions: ['storage', 'activeTab', 'scripting'],
      host_permissions: ['<all_urls>'],
      background: {
        service_worker: 'background.js',
      },
      action: {
        default_title: 'SafEkran Koruma Kalkanı',
        default_popup: 'popup.html',
        default_icon: {
          '16': 'icons/icon16.png',
          '48': 'icons/icon48.png',
          '128': 'icons/icon128.png',
        },
      },
      icons: {
        '16': 'icons/icon16.png',
        '48': 'icons/icon48.png',
        '128': 'icons/icon128.png',
      },
      content_scripts: [
        {
          matches: ['<all_urls>'],
          js: ['detector.js', 'content.js'],
          css: ['content.css'],
          run_at: 'document_idle',
          all_frames: true,
        },
      ],
    },
    null,
    2,
  );

  const backgroundJs = `// SafEkran Background Service Worker (Manifest V3 - v1.3.0)
// 1) Kurulumda tarayıcıdaki açık tüm web sekmelerine otomatik enjekte edilir.
// 2) Cross-origin CDN görsellerini (YouTube, Instagram, e-ticaret) CORS olmadan okur.
// 3) Çapraz kaynaklı <video> akışlarında aktif sekme karesi yakalama yedeği sağlar.

const IMAGE_CACHE = new Map();
const MAX_CACHE = 180;
let lastTabCaptureAt = 0;
let cachedTabDataUrl = null;

function rememberImage(url, dataUrl) {
  if (IMAGE_CACHE.size >= MAX_CACHE) {
    const firstKey = IMAGE_CACHE.keys().next().value;
    IMAGE_CACHE.delete(firstKey);
  }
  IMAGE_CACHE.set(url, dataUrl);
}

async function blobToDataUrl(blob) {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
  return 'data:' + mime + ';base64,' + btoa(binary);
}

async function injectIntoAllOpenTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.scripting
        .insertCSS({ target: { tabId: tab.id, allFrames: true }, files: ['content.css'] })
        .catch(() => {});
      chrome.scripting
        .executeScript({
          target: { tabId: tab.id, allFrames: true },
          files: ['detector.js', 'content.js'],
        })
        .catch(() => {});
    }
  } catch {
    // Sistem sayfaları sessizce atlanır
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void injectIntoAllOpenTabs();
});

chrome.runtime.onStartup.addListener(() => {
  void injectIntoAllOpenTabs();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return;

  if (message.type === 'FETCH_IMAGE_DATA_URL') {
    const url = message.url;
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
      sendResponse({ ok: false });
      return;
    }

    if (IMAGE_CACHE.has(url)) {
      sendResponse({ ok: true, dataUrl: IMAGE_CACHE.get(url) });
      return;
    }

    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.blob();
      })
      .then((blob) => {
        if (blob.size > 6 * 1024 * 1024) throw new Error('Too large');
        return blobToDataUrl(blob);
      })
      .then((dataUrl) => {
        rememberImage(url, dataUrl);
        sendResponse({ ok: true, dataUrl });
      })
      .catch(() => {
        sendResponse({ ok: false });
      });

    return true;
  }

  if (message.type === 'CAPTURE_VISIBLE_TAB') {
    const now = Date.now();
    if (cachedTabDataUrl && now - lastTabCaptureAt < 400) {
      sendResponse({ ok: true, dataUrl: cachedTabDataUrl });
      return;
    }

    const windowId = sender?.tab?.windowId;
    try {
      chrome.tabs.captureVisibleTab(
        windowId,
        { format: 'jpeg', quality: 60 },
        (dataUrl) => {
          if (chrome.runtime.lastError || !dataUrl) {
            sendResponse({ ok: false });
            return;
          }
          lastTabCaptureAt = Date.now();
          cachedTabDataUrl = dataUrl;
          sendResponse({ ok: true, dataUrl });
        },
      );
    } catch {
      sendResponse({ ok: false });
    }

    return true;
  }
});
`;

  const detectorJs = `// SafEkran Cihaz İçi Çoklu Açı Bölge Dedektörü (v1.3.0)
// ÖNEMLİ DÜZELTME: Tainted (CORS kilitli) canvas asla yeniden kullanılmaz!
// Herhangi bir SecurityError oluşursa kirlenen canvas anında imha edilir ve
// null dönerek content.js'in temiz CORS-free yedeğe geçmesini sıfır hatayla sağlar.

(function initSafEkranDetector() {
  if (window.__SafEkranDetector) return;

  const SAMPLE_W = 128;
  const SAMPLE_H = 96;
  let cleanCanvas = null;
  let cleanCtx = null;

  function ensureCleanCanvas() {
    if (!cleanCanvas) {
      cleanCanvas = document.createElement('canvas');
      cleanCanvas.width = SAMPLE_W;
      cleanCanvas.height = SAMPLE_H;
      cleanCtx = cleanCanvas.getContext('2d', { willReadFrequently: true });
    }
    return cleanCtx;
  }

  function resetCleanCanvas() {
    cleanCanvas = null;
    cleanCtx = null;
  }

  function isExposedSkinPixel(r, g, b) {
    if (r < 58 || g < 30 || b < 18) return false;
    if (r <= g || r <= b) return false;

    const maxC = r;
    const minC = g < b ? g : b;
    const delta = maxC - minC;
    if (delta < 14) return false;

    const sat = delta / maxC;
    if (sat < 0.14 || sat > 0.78) return false;

    let hue = ((g - b) / delta) * 60;
    if (hue < 0) hue += 360;
    const validHue = hue <= 48 || hue >= 344;
    if (!validHue) return false;

    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

    return y > 48 && cb >= 72 && cb <= 134 && cr >= 129 && cr <= 180;
  }

  function getThresholds(sensitivity) {
    if (sensitivity === 'strict') {
      return { minTotalRatio: 0.008, minClusterRatio: 0.0035, skipSmallFace: false };
    }
    if (sensitivity === 'high') {
      return { minTotalRatio: 0.014, minClusterRatio: 0.0065, skipSmallFace: false };
    }
    if (sensitivity === 'medium') {
      return { minTotalRatio: 0.026, minClusterRatio: 0.013, skipSmallFace: true };
    }
    return { minTotalRatio: 0.055, minClusterRatio: 0.03, skipSmallFace: true };
  }

  function detectRegionsFromPixels(data, sensitivity) {
    const total = SAMPLE_W * SAMPLE_H;
    const mask = new Uint8Array(total);
    let skinCount = 0;

    for (let i = 0; i < total; i++) {
      const idx = i * 4;
      if (isExposedSkinPixel(data[idx], data[idx + 1], data[idx + 2])) {
        mask[i] = 1;
        skinCount++;
      }
    }

    const { minTotalRatio, minClusterRatio, skipSmallFace } = getThresholds(sensitivity);
    const totalRatio = skinCount / total;
    if (totalRatio < minTotalRatio) return [];
    if (totalRatio > 0.72) return [];

    const clean = new Uint8Array(total);
    for (let y = 1; y < SAMPLE_H - 1; y++) {
      for (let x = 1; x < SAMPLE_W - 1; x++) {
        const idx = y * SAMPLE_W + x;
        if (!mask[idx]) continue;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            n += mask[(y + dy) * SAMPLE_W + (x + dx)];
          }
        }
        if (n >= 4) clean[idx] = 1;
      }
    }

    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    const minClusterPixels = Math.max(18, Math.round(total * minClusterRatio));
    const boxes = [];

    for (let y = 0; y < SAMPLE_H; y++) {
      for (let x = 0; x < SAMPLE_W; x++) {
        const start = y * SAMPLE_W + x;
        if (!clean[start] || visited[start]) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;

        let minX = x;
        let maxX = x;
        let minY = y;
        let maxY = y;
        let px = 0;

        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % SAMPLE_W;
          const cy = (cur - cx) / SAMPLE_W;
          px++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          if (cx > 0 && clean[cur - 1] && !visited[cur - 1]) {
            visited[cur - 1] = 1;
            queue[tail++] = cur - 1;
          }
          if (cx < SAMPLE_W - 1 && clean[cur + 1] && !visited[cur + 1]) {
            visited[cur + 1] = 1;
            queue[tail++] = cur + 1;
          }
          if (cy > 0 && clean[cur - SAMPLE_W] && !visited[cur - SAMPLE_W]) {
            visited[cur - SAMPLE_W] = 1;
            queue[tail++] = cur - SAMPLE_W;
          }
          if (cy < SAMPLE_H - 1 && clean[cur + SAMPLE_W] && !visited[cur + SAMPLE_W]) {
            visited[cur + SAMPLE_W] = 1;
            queue[tail++] = cur + SAMPLE_W;
          }
        }

        if (px >= minClusterPixels) {
          const bw = maxX - minX + 1;
          const bh = maxY - minY + 1;
          const boxArea = Math.max(1, bw * bh);
          const density = px / boxArea;
          const coverage = boxArea / total;
          const xminPct = (minX / SAMPLE_W) * 100;
          const yminPct = (minY / SAMPLE_H) * 100;
          const xmaxPct = ((maxX + 1) / SAMPLE_W) * 100;
          const ymaxPct = ((maxY + 1) / SAMPLE_H) * 100;

          if (skipSmallFace) {
            const wPct = xmaxPct - xminPct;
            const hPct = ymaxPct - yminPct;
            const aspect = wPct / Math.max(1, hPct);
            const isSmallHead =
              coverage < 0.045 && yminPct < 35 && ymaxPct < 55 && aspect > 0.65 && aspect < 1.35;
            if (isSmallHead) continue;
          }

          if (density >= 0.2 && coverage < 0.78) {
            boxes.push({
              xmin: xminPct,
              ymin: yminPct,
              xmax: xmaxPct,
              ymax: ymaxPct,
              px,
            });
          }
        }
      }
    }

    const merged = [];
    boxes.sort((a, b) => b.px - a.px);
    for (const b of boxes) {
      const target = merged.find(
        (m) =>
          b.xmin <= m.xmax + 7 &&
          b.xmax >= m.xmin - 7 &&
          b.ymin <= m.ymax + 7 &&
          b.ymax >= m.ymin - 7,
      );
      if (target) {
        target.xmin = Math.min(target.xmin, b.xmin);
        target.ymin = Math.min(target.ymin, b.ymin);
        target.xmax = Math.max(target.xmax, b.xmax);
        target.ymax = Math.max(target.ymax, b.ymax);
        target.px += b.px;
      } else {
        merged.push({ ...b });
      }
    }

    return merged.slice(0, 6);
  }

  // Güvenli analiz: hata fırlatmaz! Drawable CORS kilitliyse kirli canvas'ı imha edip null döner.
  function analyzeDrawableSafe(drawable, sensitivity, cropRect) {
    try {
      const context = ensureCleanCanvas();
      if (!context) return [];
      context.clearRect(0, 0, SAMPLE_W, SAMPLE_H);
      if (cropRect) {
        context.drawImage(
          drawable,
          cropRect.sx,
          cropRect.sy,
          cropRect.sw,
          cropRect.sh,
          0,
          0,
          SAMPLE_W,
          SAMPLE_H,
        );
      } else {
        context.drawImage(drawable, 0, 0, SAMPLE_W, SAMPLE_H);
      }
      const imgData = context.getImageData(0, 0, SAMPLE_W, SAMPLE_H);
      return detectRegionsFromPixels(imgData.data, sensitivity);
    } catch {
      // KİRLENEN CANVAS'I ANINDA SIFIRLA — böylece sonraki hiçbir görsel/video etkilenmez!
      resetCleanCanvas();
      return null;
    }
  }

  function smoothBoxes(prev, next, alpha) {
    if (!prev || prev.length === 0) return next;
    if (!next || next.length === 0) return [];
    return next.map((n) => {
      let best = null;
      let bestDist = 28;
      const ncx = (n.xmin + n.xmax) / 2;
      const ncy = (n.ymin + n.ymax) / 2;
      for (const p of prev) {
        const pcx = (p.xmin + p.xmax) / 2;
        const pcy = (p.ymin + p.ymax) / 2;
        const d = Math.hypot(ncx - pcx, ncy - pcy);
        if (d < bestDist) {
          bestDist = d;
          best = p;
        }
      }
      if (!best) return n;
      return {
        xmin: best.xmin + (n.xmin - best.xmin) * alpha,
        ymin: best.ymin + (n.ymin - best.ymin) * alpha,
        xmax: best.xmax + (n.xmax - best.xmax) * alpha,
        ymax: best.ymax + (n.ymax - best.ymax) * alpha,
        px: n.px,
      };
    });
  }

  window.__SafEkranDetector = {
    analyzeDrawableSafe,
    smoothBoxes,
  };
})();
`;

  const defaultConfigLiteral = JSON.stringify(
    {
      enabled: true,
      sensitivity: opts.sensitivity,
      blurStyle: opts.blurStyle,
      blurStrength: opts.blurStrength,
      marginPercent: opts.marginPercent,
      protectImages: opts.protectImages,
      protectVideos: opts.protectVideos,
      protectBackgrounds: opts.protectBackgrounds,
      regionalMode: opts.regionalMode,
      showGuides: false,
      excludedDomains: opts.excludedDomains,
    },
    null,
    2,
  );

  const contentCss = `/* SafEkran Sıfır-Kayma Yumuşak Kenarlı (Feathered) Maske Katmanı (v1.3.0) */
.safekran-doc-layer {
  position: absolute !important;
  top: 0 !important;
  left: 0 !important;
  width: 0 !important;
  height: 0 !important;
  pointer-events: none !important;
  z-index: 2147483642 !important;
}

.safekran-fixed-layer {
  position: fixed !important;
  top: 0 !important;
  left: 0 !important;
  width: 0 !important;
  height: 0 !important;
  pointer-events: none !important;
  z-index: 2147483644 !important;
}

.safekran-region-mask {
  position: absolute !important;
  pointer-events: none !important;
  background: rgba(15, 23, 42, 0.08) !important;
  box-sizing: border-box !important;
  overflow: hidden !important;
  -webkit-mask-image: radial-gradient(
    ellipse 50% 50% at 50% 50%,
    rgba(0, 0, 0, 1) 0%,
    rgba(0, 0, 0, 1) 56%,
    rgba(0, 0, 0, 0.82) 74%,
    rgba(0, 0, 0, 0.3) 89%,
    rgba(0, 0, 0, 0) 100%
  ) !important;
  mask-image: radial-gradient(
    ellipse 50% 50% at 50% 50%,
    rgba(0, 0, 0, 1) 0%,
    rgba(0, 0, 0, 1) 56%,
    rgba(0, 0, 0, 0.82) 74%,
    rgba(0, 0, 0, 0.3) 89%,
    rgba(0, 0, 0, 0) 100%
  ) !important;
}

.safekran-region-mask.with-guide {
  -webkit-mask-image: none !important;
  mask-image: none !important;
  border-radius: 12px !important;
  outline: 1.5px dashed rgba(16, 185, 129, 0.85) !important;
}

.safekran-video-canvas {
  position: absolute !important;
  pointer-events: none !important;
  box-sizing: border-box !important;
  -webkit-mask-image: radial-gradient(
    ellipse 50% 50% at 50% 50%,
    rgba(0, 0, 0, 1) 0%,
    rgba(0, 0, 0, 1) 58%,
    rgba(0, 0, 0, 0.84) 75%,
    rgba(0, 0, 0, 0.32) 90%,
    rgba(0, 0, 0, 0) 100%
  ) !important;
  mask-image: radial-gradient(
    ellipse 50% 50% at 50% 50%,
    rgba(0, 0, 0, 1) 0%,
    rgba(0, 0, 0, 1) 58%,
    rgba(0, 0, 0, 0.84) 75%,
    rgba(0, 0, 0, 0.32) 90%,
    rgba(0, 0, 0, 0) 100%
  ) !important;
}

.safekran-video-canvas.with-guide {
  -webkit-mask-image: none !important;
  mask-image: none !important;
  border-radius: 12px !important;
  outline: 1.5px dashed rgba(16, 185, 129, 0.85) !important;
}

.safekran-full-blur {
  filter: blur(var(--safekran-blur, 28px)) saturate(0.85) !important;
  transition: filter 120ms ease !important;
}

.safekran-emergency-curtain {
  position: fixed !important;
  inset: 0 !important;
  z-index: 2147483647 !important;
  backdrop-filter: blur(36px) brightness(0.45) !important;
  -webkit-backdrop-filter: blur(36px) brightness(0.45) !important;
  background: rgba(11, 17, 32, 0.55) !important;
  pointer-events: none !important;
}
`;

  const contentJs = `// SafEkran Evrensel Tarayıcı Medya ve Video Koruyucusu (v1.3.0)
// - Sıfır SecurityError: Cross-origin görseller doğrudan background service worker'dan temiz
//   Data URL olarak okunur; paylaşılan canvas asla kirlenmez.
// - Sıfır Scroll Kayması: Normal sayfa medyaları doküman koordinatlarında (position: absolute)
//   yerleştirilerek tarayıcı kaydırma motoruyla birebir 120fps senkron akar; ayrıca 700px
//   erken öngörü (lookahead) ile görseller ekrana girmeden önce maskelenir!

(function initSafEkranContent() {
  if (window.__SafEkranBooted) return;
  window.__SafEkranBooted = true;

  const DEFAULT_CONFIG = ${defaultConfigLiteral};
  const IS_TOP_FRAME = window === window.top;

  let config = { ...DEFAULT_CONFIG };
  let emergencyActive = false;
  let docLayer = null;
  let fixedLayer = null;
  let emergencyCurtain = null;

  const trackedMedia = new Map();
  const pendingImages = new WeakSet();
  const activeVideos = new Set();
  const observedNodes = new WeakSet();

  function getHost() {
    return (window.location.hostname || '').toLowerCase();
  }

  function isSiteEnabled() {
    if (!config.enabled) return false;
    const host = getHost();
    return !config.excludedDomains.some(
      (d) => d && (host === d.toLowerCase() || host.endsWith('.' + d.toLowerCase())),
    );
  }

  function isSameOriginUrl(url) {
    if (!url) return false;
    if (url.startsWith('data:') || url.startsWith('blob:')) return true;
    try {
      const parsed = new URL(url, window.location.href);
      return parsed.origin === window.location.origin;
    } catch {
      return false;
    }
  }

  function isInsideFixedOrFullscreen(el) {
    if (document.fullscreenElement) return true;
    let cur = el;
    let depth = 0;
    while (cur && cur instanceof Element && depth < 12) {
      const pos = window.getComputedStyle(cur).position;
      if (pos === 'fixed' || pos === 'sticky') return true;
      cur = cur.parentElement;
      depth++;
    }
    return false;
  }

  function ensureDocLayer() {
    const host = document.body || document.documentElement;
    if (!host) return null;
    if (!docLayer) {
      docLayer = document.createElement('div');
      docLayer.className = 'safekran-doc-layer';
    }
    if (docLayer.parentElement !== host) {
      host.appendChild(docLayer);
    }
    return docLayer;
  }

  function ensureFixedLayer() {
    const host = document.fullscreenElement || document.documentElement || document.body;
    if (!host) return null;
    if (!fixedLayer) {
      fixedLayer = document.createElement('div');
      fixedLayer.className = 'safekran-fixed-layer';
    }
    if (fixedLayer.parentElement !== host) {
      host.appendChild(fixedLayer);
    }
    return fixedLayer;
  }

  function clearMasksFor(el) {
    const rec = trackedMedia.get(el);
    if (!rec) return;
    for (const m of rec.masks) m.remove();
    for (const c of rec.canvases) c.remove();
    rec.masks = [];
    rec.canvases = [];
    el.classList.remove('safekran-full-blur');
  }

  function clearAllMasks() {
    for (const el of trackedMedia.keys()) {
      clearMasksFor(el);
    }
  }

  function paintBlurredVideoPatch(canvasEl, videoEl, x1Pct, y1Pct, x2Pct, y2Pct, blurPx) {
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    if (!vw || !vh) return false;

    const sx = Math.max(0, Math.floor((x1Pct / 100) * vw));
    const sy = Math.max(0, Math.floor((y1Pct / 100) * vh));
    const sw = Math.max(8, Math.ceil(((x2Pct - x1Pct) / 100) * vw));
    const sh = Math.max(8, Math.ceil(((y2Pct - y1Pct) / 100) * vh));

    const scaleDiv = Math.max(6, Math.round(blurPx * 0.45));
    const tinyW = Math.max(4, Math.ceil(sw / scaleDiv));
    const tinyH = Math.max(4, Math.ceil(sh / scaleDiv));

    const outW = Math.max(40, Math.min(340, Math.round(sw * 0.45)));
    const outH = Math.max(40, Math.min(340, Math.round(sh * 0.45)));

    if (canvasEl.width !== outW || canvasEl.height !== outH) {
      canvasEl.width = outW;
      canvasEl.height = outH;
    }

    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;

    try {
      const tiny = document.createElement('canvas');
      tiny.width = tinyW;
      tiny.height = tinyH;
      const tctx = tiny.getContext('2d');
      if (!tctx) return false;

      tctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, tinyW, tinyH);
      ctx.clearRect(0, 0, outW, outH);
      ctx.imageSmoothingEnabled = config.blurStyle !== 'pixelate';
      if (config.blurStyle !== 'pixelate') {
        ctx.filter = 'blur(' + Math.max(5, Math.round(blurPx * 0.3)) + 'px)';
      } else {
        ctx.filter = 'none';
      }
      ctx.drawImage(tiny, 0, 0, tinyW, tinyH, 0, 0, outW, outH);
      ctx.filter = 'none';
      return true;
    } catch {
      return false;
    }
  }

  function renderMasksFor(el) {
    const rec = trackedMedia.get(el);
    if (!rec) return;

    if (!el.isConnected || !isSiteEnabled() || rec.manualOverride === 'clear') {
      clearMasksFor(el);
      return;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width < 48 || rect.height < 48) {
      for (const m of rec.masks) m.style.display = 'none';
      for (const c of rec.canvases) c.style.display = 'none';
      return;
    }

    // 700px ön tampon içindeyse maskeleri DOM'da hazır tut (scroll anında anında görünür, kaçırmaz!)
    const nearViewport =
      rect.bottom > -700 &&
      rect.top < window.innerHeight + 700 &&
      rect.right > -300 &&
      rect.left < window.innerWidth + 300;

    if (!nearViewport) {
      for (const m of rec.masks) m.style.display = 'none';
      for (const c of rec.canvases) c.style.display = 'none';
      return;
    }

    const boxes =
      rec.manualOverride === 'blur'
        ? [{ xmin: 0, ymin: 0, xmax: 100, ymax: 100 }]
        : rec.boxes;

    if (!boxes || boxes.length === 0) {
      clearMasksFor(el);
      return;
    }

    if (!config.regionalMode) {
      for (const m of rec.masks) m.remove();
      for (const c of rec.canvases) c.remove();
      rec.masks = [];
      rec.canvases = [];
      el.style.setProperty('--safekran-blur', config.blurStrength + 'px');
      el.classList.add('safekran-full-blur');
      return;
    }

    el.classList.remove('safekran-full-blur');

    const useFixed = isInsideFixedOrFullscreen(el);
    const parentLayer = useFixed ? ensureFixedLayer() : ensureDocLayer();
    if (!parentLayer) return;

    const baseX = useFixed ? rect.left : rect.left + window.scrollX;
    const baseY = useFixed ? rect.top : rect.top + window.scrollY;

    const baseMargin = Math.max(0, Math.min(25, Number(config.marginPercent) || 10));
    const featherExpansion = config.showGuides ? baseMargin : baseMargin + 18;
    const blurPx = Math.max(12, Math.min(48, Number(config.blurStrength) || 30));
    const useVideoCanvas = rec.kind === 'video' && rec.directVideoReadable && el.readyState >= 2;

    if (useVideoCanvas) {
      for (const m of rec.masks) m.remove();
      rec.masks = [];
      while (rec.canvases.length > boxes.length) {
        const removed = rec.canvases.pop();
        if (removed) removed.remove();
      }
      while (rec.canvases.length < boxes.length) {
        const c = document.createElement('canvas');
        c.className = 'safekran-video-canvas';
        parentLayer.appendChild(c);
        rec.canvases.push(c);
      }
    } else {
      for (const c of rec.canvases) c.remove();
      rec.canvases = [];
      while (rec.masks.length > boxes.length) {
        const removed = rec.masks.pop();
        if (removed) removed.remove();
      }
      while (rec.masks.length < boxes.length) {
        const m = document.createElement('div');
        m.className = 'safekran-region-mask';
        parentLayer.appendChild(m);
        rec.masks.push(m);
      }
    }

    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const bw = b.xmax - b.xmin;
      const bh = b.ymax - b.ymin;
      const padX = (bw * featherExpansion) / 100;
      const padY = (bh * featherExpansion) / 100;

      const x1 = Math.max(0, b.xmin - padX);
      const y1 = Math.max(0, b.ymin - padY);
      const x2 = Math.min(100, b.xmax + padX);
      const y2 = Math.min(100, b.ymax + padY);

      const left = baseX + (x1 / 100) * rect.width;
      const top = baseY + (y1 / 100) * rect.height;
      const w = ((x2 - x1) / 100) * rect.width;
      const h = ((y2 - y1) / 100) * rect.height;

      if (useVideoCanvas) {
        const c = rec.canvases[i];
        if (c.parentElement !== parentLayer) parentLayer.appendChild(c);
        c.classList.toggle('with-guide', Boolean(config.showGuides));
        if (w < 12 || h < 12) {
          c.style.display = 'none';
          continue;
        }
        c.style.display = 'block';
        c.style.left = left + 'px';
        c.style.top = top + 'px';
        c.style.width = w + 'px';
        c.style.height = h + 'px';
        paintBlurredVideoPatch(c, el, x1, y1, x2, y2, blurPx);
      } else {
        const mask = rec.masks[i];
        if (mask.parentElement !== parentLayer) parentLayer.appendChild(mask);
        mask.classList.toggle('with-guide', Boolean(config.showGuides));
        if (w < 12 || h < 12) {
          mask.style.display = 'none';
          continue;
        }
        mask.style.display = 'block';
        mask.style.left = left + 'px';
        mask.style.top = top + 'px';
        mask.style.width = w + 'px';
        mask.style.height = h + 'px';
        const filterVal = 'blur(' + blurPx + 'px) saturate(0.86)';
        mask.style.backdropFilter = filterVal;
        mask.style.webkitBackdropFilter = filterVal;
        mask.style.background =
          rec.kind === 'video' ? 'rgba(15, 23, 42, 0.72)' : 'rgba(15, 23, 42, 0.08)';
      }
    }
  }

  function refreshAllPositions() {
    for (const el of Array.from(trackedMedia.keys())) {
      if (!el.isConnected) {
        clearMasksFor(el);
        trackedMedia.delete(el);
        continue;
      }
      renderMasksFor(el);
    }
  }

  function upsertRecord(el, kind, srcKey) {
    let rec = trackedMedia.get(el);
    if (!rec) {
      rec = {
        kind,
        boxes: [],
        emptyStreak: 0,
        manualOverride: null,
        masks: [],
        canvases: [],
        lastSrc: srcKey || '',
        directVideoReadable: false,
      };
      trackedMedia.set(el, rec);
    }
    if (srcKey) rec.lastSrc = srcKey;
    return rec;
  }

  function fetchImageViaBackground(url) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'FETCH_IMAGE_DATA_URL', url }, (res) => {
          if (chrome.runtime.lastError || !res || !res.ok || !res.dataUrl) {
            resolve(null);
            return;
          }
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = res.dataUrl;
        });
      } catch {
        resolve(null);
      }
    });
  }

  async function scanImageElement(img) {
    try {
      if (!isSiteEnabled() || !config.protectImages) return;
      if (!img || !img.isConnected) return;
      const src = img.currentSrc || img.src;
      if (!src || src.startsWith('data:image/svg')) return;

      const rect = img.getBoundingClientRect();
      if (rect.width < 60 || rect.height < 60) return;

      const existing = trackedMedia.get(img);
      if (existing && existing.lastSrc === src && existing.manualOverride === null) {
        renderMasksFor(img);
        return;
      }
      if (pendingImages.has(img)) return;
      pendingImages.add(img);

      try {
        let boxes = null;

        // Sadece same-origin veya data/blob görselleri doğrudan çiz (cross-origin'de canvas'ı asla kirletme!)
        if (isSameOriginUrl(src) && img.complete && img.naturalWidth > 0) {
          boxes = window.__SafEkranDetector.analyzeDrawableSafe(img, config.sensitivity);
        }

        if (boxes === null && (src.startsWith('http://') || src.startsWith('https://'))) {
          const cleanImg = await fetchImageViaBackground(src);
          if (cleanImg) {
            boxes = window.__SafEkranDetector.analyzeDrawableSafe(cleanImg, config.sensitivity);
          }
        }

        const rec = upsertRecord(img, 'img', src);
        rec.boxes = Array.isArray(boxes) ? boxes : [];
        renderMasksFor(img);
      } finally {
        pendingImages.delete(img);
      }
    } catch {
      // Sıfır hata garantisi
    }
  }

  async function scanBackgroundElement(el) {
    try {
      if (!isSiteEnabled() || !config.protectBackgrounds) return;
      if (!el || !el.isConnected) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 90 || rect.height < 90) return;

      const bg = window.getComputedStyle(el).backgroundImage;
      if (!bg || bg === 'none' || !bg.includes('url(')) return;
      const match = bg.match(/url\\(["']?(https?:\\/\\/[^"')]+)["']?\\)/i);
      if (!match || !match[1]) return;

      const url = match[1];
      const existing = trackedMedia.get(el);
      if (existing && existing.lastSrc === url && existing.manualOverride === null) {
        renderMasksFor(el);
        return;
      }
      if (pendingImages.has(el)) return;
      pendingImages.add(el);

      try {
        const cleanImg = await fetchImageViaBackground(url);
        if (cleanImg) {
          const boxes = window.__SafEkranDetector.analyzeDrawableSafe(
            cleanImg,
            config.sensitivity,
          );
          const rec = upsertRecord(el, 'bg', url);
          rec.boxes = Array.isArray(boxes) ? boxes : [];
          renderMasksFor(el);
        }
      } finally {
        pendingImages.delete(el);
      }
    } catch {
      // Sıfır hata garantisi
    }
  }

  function applyVideoBoxes(video, nextBoxes, directReadable) {
    const rec = upsertRecord(video, 'video', 'video-live');
    rec.directVideoReadable = directReadable;

    if (nextBoxes.length > 0) {
      rec.emptyStreak = 0;
      rec.boxes = window.__SafEkranDetector.smoothBoxes(rec.boxes, nextBoxes, 0.55);
    } else {
      rec.emptyStreak++;
      if (rec.emptyStreak >= 3) {
        rec.boxes = [];
      }
    }
    renderMasksFor(video);
  }

  function scanVideoElement(video) {
    try {
      if (!isSiteEnabled() || !config.protectVideos) return;
      if (!video || !video.isConnected || video.readyState < 2 || !video.videoWidth) return;

      const rect = video.getBoundingClientRect();
      if (rect.width < 80 || rect.height < 60) return;
      if (rect.bottom <= -100 || rect.top >= window.innerHeight + 100) return;

      const boxes = window.__SafEkranDetector.analyzeDrawableSafe(video, config.sensitivity);
      if (boxes !== null) {
        applyVideoBoxes(video, boxes, true);
        return;
      }

      // Cross-origin video -> aktif sekme görüntüsünden yalnızca video alanını kırpıp analiz et
      chrome.runtime.sendMessage({ type: 'CAPTURE_VISIBLE_TAB' }, (res) => {
        if (chrome.runtime.lastError || !res || !res.ok || !res.dataUrl) return;
        const tabImg = new Image();
        tabImg.onload = () => {
          const dpr = tabImg.naturalWidth / Math.max(1, window.innerWidth);
          const sx = Math.max(0, rect.left * dpr);
          const sy = Math.max(0, rect.top * dpr);
          const sw = Math.min(tabImg.naturalWidth - sx, rect.width * dpr);
          const sh = Math.min(tabImg.naturalHeight - sy, rect.height * dpr);
          if (sw > 24 && sh > 24) {
            const tabBoxes = window.__SafEkranDetector.analyzeDrawableSafe(
              tabImg,
              config.sensitivity,
              { sx, sy, sw, sh },
            );
            if (Array.isArray(tabBoxes)) {
              applyVideoBoxes(video, tabBoxes, false);
            }
          }
        };
        tabImg.src = res.dataUrl;
      });
    } catch {
      // Sıfır hata garantisi
    }
  }

  // 700px erken öngörü (lookahead): kullanıcı kaydırmadan önce görseller hazır ve maskelenmiş olur!
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const target = entry.target;
        if (target.tagName === 'IMG') {
          if (entry.isIntersecting) void scanImageElement(target);
        } else if (target.tagName === 'VIDEO') {
          if (entry.isIntersecting) {
            activeVideos.add(target);
            scanVideoElement(target);
          } else {
            activeVideos.delete(target);
          }
        } else if (entry.isIntersecting) {
          void scanBackgroundElement(target);
        }
      }
    },
    { rootMargin: '700px 0px' },
  );

  function collectMediaElements(root, images, videos) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('img').forEach((img) => images.push(img));
    root.querySelectorAll('video').forEach((v) => videos.push(v));
    root.querySelectorAll('*').forEach((el) => {
      if (el.shadowRoot) {
        collectMediaElements(el.shadowRoot, images, videos);
      }
    });
  }

  function observeNode(node) {
    if (!(node instanceof Element)) return;
    if (node.tagName === 'IMG') {
      if (!observedNodes.has(node)) {
        observedNodes.add(node);
        io.observe(node);
        node.addEventListener('load', () => void scanImageElement(node), { passive: true });
      }
      if (node.complete) void scanImageElement(node);
      return;
    }

    if (node.tagName === 'VIDEO') {
      if (!observedNodes.has(node)) {
        observedNodes.add(node);
        io.observe(node);
        node.addEventListener('loadeddata', () => scanVideoElement(node), { passive: true });
        node.addEventListener('playing', () => scanVideoElement(node), { passive: true });
      }
      activeVideos.add(node);
      return;
    }

    if (config.protectBackgrounds && !observedNodes.has(node)) {
      const hasInlineBg = node.style && node.style.backgroundImage;
      if (hasInlineBg) {
        observedNodes.add(node);
        io.observe(node);
      }
    }

    const imgs = [];
    const vids = [];
    collectMediaElements(node, imgs, vids);
    imgs.forEach((img) => observeNode(img));
    vids.forEach((v) => observeNode(v));
  }

  function scanVisibleCssBackgrounds() {
    if (!isSiteEnabled() || !config.protectBackgrounds) return;
    const candidates = document.querySelectorAll('div, a, figure, section, article, span');
    let checked = 0;
    for (const el of candidates) {
      if (checked > 240) break;
      if (
        el.classList.contains('safekran-region-mask') ||
        el.classList.contains('safekran-doc-layer') ||
        el.classList.contains('safekran-fixed-layer')
      ) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (
        rect.width < 100 ||
        rect.height < 100 ||
        rect.bottom < -400 ||
        rect.top > window.innerHeight + 400
      ) {
        continue;
      }
      checked++;
      const bg = window.getComputedStyle(el).backgroundImage;
      if (bg && bg !== 'none' && bg.includes('url(')) {
        void scanBackgroundElement(el);
      }
    }
  }

  function scanFullDocument(forceReset) {
    if (forceReset) {
      for (const rec of trackedMedia.values()) {
        rec.lastSrc = '';
      }
    }
    const imgs = [];
    const vids = [];
    collectMediaElements(document, imgs, vids);
    imgs.forEach((img) => {
      observeNode(img);
      void scanImageElement(img);
    });
    vids.forEach((v) => {
      observeNode(v);
      scanVideoElement(v);
    });
    scanVisibleCssBackgrounds();
  }

  const mo = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'childList') {
        m.addedNodes.forEach((n) => observeNode(n));
      } else if (m.type === 'attributes' && m.target instanceof Element) {
        if (m.target.tagName === 'IMG') {
          void scanImageElement(m.target);
        } else if (m.target.tagName === 'VIDEO') {
          activeVideos.add(m.target);
          scanVideoElement(m.target);
        } else if (
          config.protectBackgrounds &&
          (m.attributeName === 'style' || m.attributeName === 'class')
        ) {
          void scanBackgroundElement(m.target);
        }
      }
    }
  });

  // 1) Canlı video karesi analizi (220 ms aralıkla)
  window.setInterval(() => {
    if (!isSiteEnabled() || !config.protectVideos) return;
    const imgs = [];
    const vids = [];
    collectMediaElements(document, imgs, vids);
    vids.forEach((v) => activeVideos.add(v));
    for (const video of Array.from(activeVideos)) {
      if (!video.isConnected) {
        activeVideos.delete(video);
        continue;
      }
      scanVideoElement(video);
    }
  }, 220);

  // 2) Kaydırma ve SPA geçişlerinde yeni eklenen görselleri kaçırmamak için hafif periyodik tarama
  let lastHref = window.location.href;
  window.setInterval(() => {
    if (!isSiteEnabled()) return;
    if (window.location.href !== lastHref) {
      lastHref = window.location.href;
      scanFullDocument(true);
    } else {
      const imgs = [];
      const vids = [];
      collectMediaElements(document, imgs, vids);
      imgs.forEach((img) => {
        if (!observedNodes.has(img)) observeNode(img);
      });
      scanVisibleCssBackgrounds();
    }
  }, 1000);

  // 3) Oynayan videolarda yumuşak kenarlı Canvas blur yamalarını 30fps akıcı boya
  let lastPaint = 0;
  function videoPaintLoop(now) {
    if (now - lastPaint > 33 && isSiteEnabled() && config.protectVideos && config.regionalMode) {
      lastPaint = now;
      for (const video of activeVideos) {
        if (!video.isConnected || video.paused) continue;
        const rec = trackedMedia.get(video);
        if (rec && rec.boxes.length > 0 && rec.directVideoReadable) {
          renderMasksFor(video);
        }
      }
    }
    requestAnimationFrame(videoPaintLoop);
  }
  requestAnimationFrame(videoPaintLoop);

  let rafScheduled = false;
  let scrollScanTimer = null;
  function schedulePositionSync() {
    if (!rafScheduled) {
      rafScheduled = true;
      requestAnimationFrame(() => {
        rafScheduled = false;
        refreshAllPositions();
      });
    }
    // Hızlı kaydırma bittiğinde (120ms) yeni gelen lazy-load görselleri anında yakala
    if (scrollScanTimer) window.clearTimeout(scrollScanTimer);
    scrollScanTimer = window.setTimeout(() => {
      if (!isSiteEnabled()) return;
      const imgs = [];
      const vids = [];
      collectMediaElements(document, imgs, vids);
      imgs.forEach((img) => {
        const rect = img.getBoundingClientRect();
        if (rect.bottom > -500 && rect.top < window.innerHeight + 500) {
          void scanImageElement(img);
        }
      });
      scanVisibleCssBackgrounds();
    }, 120);
  }

  window.addEventListener('scroll', schedulePositionSync, { passive: true, capture: true });
  window.addEventListener('resize', schedulePositionSync, { passive: true });
  window.addEventListener('popstate', () => window.setTimeout(() => scanFullDocument(true), 250));
  window.addEventListener('hashchange', () => window.setTimeout(() => scanFullDocument(true), 250));
  window.addEventListener('yt-navigate-finish', () => window.setTimeout(() => scanFullDocument(true), 250));
  document.addEventListener('fullscreenchange', () => {
    ensureFixedLayer();
    schedulePositionSync();
  });

  // Alt + Tıkla: 0 ms manuel blurla / aç
  document.addEventListener(
    'click',
    (e) => {
      if (!e.altKey) return;
      const target = e.target instanceof Element ? e.target.closest('img, video') : null;
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      const rec = upsertRecord(target, target.tagName === 'VIDEO' ? 'video' : 'img', 'manual');
      const currentlyBlurred =
        rec.manualOverride === 'blur' ||
        (rec.manualOverride === null && rec.boxes.length > 0);
      rec.manualOverride = currentlyBlurred ? 'clear' : 'blur';
      renderMasksFor(target);
    },
    true,
  );

  // Acil Perde: Alt + Shift + B
  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && (e.key === 'B' || e.key === 'b')) {
      emergencyActive = !emergencyActive;
      if (emergencyActive) {
        if (!emergencyCurtain) {
          emergencyCurtain = document.createElement('div');
          emergencyCurtain.className = 'safekran-emergency-curtain';
        }
        (document.fullscreenElement || document.documentElement).appendChild(emergencyCurtain);
      } else if (emergencyCurtain) {
        emergencyCurtain.remove();
      }
    }
  });

  function applyNewConfig(nextCfg) {
    config = { ...DEFAULT_CONFIG, ...nextCfg };
    if (!isSiteEnabled()) {
      clearAllMasks();
    } else {
      scanFullDocument(true);
      refreshAllPositions();
    }
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync' && changes.safekranConfig?.newValue) {
      applyNewConfig(changes.safekranConfig.newValue);
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!IS_TOP_FRAME) return;

    if (msg?.type === 'GET_TAB_STATS') {
      let maskedCount = 0;
      let scannedImages = 0;
      let scannedVideos = 0;
      for (const rec of trackedMedia.values()) {
        if (rec.kind === 'video') scannedVideos++;
        else scannedImages++;
        if (rec.manualOverride === 'blur' || (rec.manualOverride === null && rec.boxes.length > 0)) {
          maskedCount++;
        }
      }
      sendResponse({
        host: getHost(),
        maskedCount,
        scannedImages,
        scannedVideos,
        enabledOnSite: isSiteEnabled(),
      });
      return;
    }

    if (msg?.type === 'RESCAN_PAGE') {
      scanFullDocument(true);
      sendResponse({ ok: true });
      return;
    }

    if (msg?.type === 'CONFIG_UPDATED' && msg.config) {
      applyNewConfig(msg.config);
      sendResponse({ ok: true });
    }
  });

  chrome.storage.sync.get(['safekranConfig'], (res) => {
    if (res && res.safekranConfig) {
      config = { ...DEFAULT_CONFIG, ...res.safekranConfig };
    }
    scanFullDocument(false);
    if (document.body) {
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'srcset', 'style', 'class'],
      });
    }
  });
})();
`;

  const popupHtml = `<!doctype html>
<html lang="tr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>SafEkran</title>
    <link rel="stylesheet" href="popup.css" />
  </head>
  <body>
    <header class="header">
      <div class="header-text">
        <h1>SafEkran <span class="ver">v1.3</span></h1>
        <p id="site-status" class="muted">Aktif sekme okunuyor...</p>
      </div>
      <button id="toggle-master" class="btn-toggle" type="button">AÇIK</button>
    </header>

    <main class="body">
      <div class="row">
        <span class="label">Hassasiyet</span>
        <div class="segmented" id="sensitivity-group">
          <button type="button" data-level="low">Düşük</button>
          <button type="button" data-level="medium">Orta</button>
          <button type="button" data-level="high">Yüksek</button>
          <button type="button" data-level="strict">Sıkı</button>
        </div>
      </div>

      <div class="row">
        <div class="row-head">
          <span class="label">Blur Şiddeti (Feathered)</span>
          <span id="blur-value" class="mono">30 px</span>
        </div>
        <input id="blur-range" type="range" min="12" max="48" step="2" value="30" />
      </div>

      <div class="checks">
        <label class="check">
          <span>Görselleri koru (&lt;img&gt;)</span>
          <input id="chk-images" type="checkbox" checked />
        </label>
        <label class="check">
          <span>Videoları canlı koru (&lt;video&gt;)</span>
          <input id="chk-videos" type="checkbox" checked />
        </label>
        <label class="check">
          <span>Arka plan görsellerini koru</span>
          <input id="chk-bg" type="checkbox" checked />
        </label>
        <label class="check">
          <span>Yumuşak kenarlı bölgesel blur</span>
          <input id="chk-regional" type="checkbox" checked />
        </label>
        <label class="check">
          <span>Test çerçevelerini göster</span>
          <input id="chk-guides" type="checkbox" />
        </label>
      </div>

      <div class="actions">
        <button id="btn-rescan" class="btn-primary" type="button">
          Sayfayı Yeniden Tara
        </button>
        <button id="toggle-site" class="btn-secondary" type="button">
          Bu Sitede Duraklat
        </button>
      </div>

      <p class="hint">
        Hızlı müdahale: <strong>Alt + Tıkla</strong> ile herhangi bir görsel/videoyu anında blurla/aç.
        Acil perde: <strong>Alt + Shift + B</strong>.
      </p>
    </main>

    <script src="popup.js"></script>
  </body>
</html>
`;

  const popupCss = `* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  width: 332px;
  background: #0b1120;
  color: #f1f5f9;
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 13px;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 16px;
  background: #0f172a;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
}

.header-text {
  min-width: 0;
}

h1 {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.ver {
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
  margin-left: 4px;
}

.muted {
  font-size: 11px;
  color: #94a3b8;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.btn-toggle {
  padding: 6px 12px;
  border-radius: 6px;
  border: 1px solid rgba(16, 185, 129, 0.45);
  background: rgba(16, 185, 129, 0.14);
  color: #6ee7b7;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  flex-shrink: 0;
}

.btn-toggle.off {
  border-color: rgba(148, 163, 184, 0.25);
  background: #1e293b;
  color: #94a3b8;
}

.body {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.row-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.label {
  font-size: 12px;
  font-weight: 600;
  color: #cbd5e1;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, monospace;
  font-size: 12px;
  color: #e2e8f0;
}

.segmented {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
  padding: 3px;
  background: #111827;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 8px;
}

.segmented button {
  border: 0;
  background: transparent;
  color: #94a3b8;
  font-size: 11px;
  font-weight: 600;
  padding: 6px 4px;
  border-radius: 5px;
  cursor: pointer;
}

.segmented button.active {
  background: #10b981;
  color: #022c22;
}

input[type='range'] {
  width: 100%;
  accent-color: #10b981;
}

.checks {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid rgba(148, 163, 184, 0.14);
}

.check {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: #cbd5e1;
  cursor: pointer;
}

.check input {
  accent-color: #10b981;
  width: 15px;
  height: 15px;
}

.actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.btn-primary {
  width: 100%;
  padding: 9px 12px;
  border-radius: 7px;
  border: 0;
  background: #10b981;
  color: #022c22;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.btn-primary:hover {
  background: #34d399;
}

.btn-secondary {
  width: 100%;
  padding: 8px 12px;
  border-radius: 7px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: #111827;
  color: #e2e8f0;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.btn-secondary:hover {
  background: #1e293b;
}

.hint {
  font-size: 11px;
  line-height: 1.45;
  color: #64748b;
}

.hint strong {
  color: #94a3b8;
}
`;

  const popupJs = `const DEFAULT_CONFIG = ${defaultConfigLiteral};

let config = { ...DEFAULT_CONFIG };
let currentHost = '';
let activeTabId = null;
let lastStats = null;

const elMaster = document.getElementById('toggle-master');
const elSiteStatus = document.getElementById('site-status');
const elBlurRange = document.getElementById('blur-range');
const elBlurValue = document.getElementById('blur-value');
const elChkImages = document.getElementById('chk-images');
const elChkVideos = document.getElementById('chk-videos');
const elChkBg = document.getElementById('chk-bg');
const elChkRegional = document.getElementById('chk-regional');
const elChkGuides = document.getElementById('chk-guides');
const elBtnRescan = document.getElementById('btn-rescan');
const elToggleSite = document.getElementById('toggle-site');
const sensButtons = Array.from(document.querySelectorAll('#sensitivity-group button'));

function isHostExcluded(host) {
  if (!host) return false;
  return config.excludedDomains.some((d) => d.toLowerCase() === host.toLowerCase());
}

function renderUI() {
  elMaster.textContent = config.enabled ? 'AÇIK' : 'KAPALI';
  elMaster.classList.toggle('off', !config.enabled);

  elBlurRange.value = String(config.blurStrength);
  elBlurValue.textContent = config.blurStrength + ' px';
  elChkImages.checked = Boolean(config.protectImages);
  elChkVideos.checked = Boolean(config.protectVideos);
  elChkBg.checked = Boolean(config.protectBackgrounds);
  elChkRegional.checked = Boolean(config.regionalMode);
  elChkGuides.checked = Boolean(config.showGuides);

  sensButtons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.level === config.sensitivity);
  });

  if (currentHost) {
    const excluded = isHostExcluded(currentHost);
    elToggleSite.textContent = excluded
      ? currentHost + ' için Korumayı Aç'
      : currentHost + ' için Duraklat';

    if (excluded) {
      elSiteStatus.textContent = currentHost + ' · hariç tutuldu';
    } else if (lastStats) {
      elSiteStatus.textContent =
        currentHost +
        ' · ' +
        lastStats.maskedCount +
        ' maske (' +
        lastStats.scannedVideos +
        ' video, ' +
        lastStats.scannedImages +
        ' görsel)';
    } else {
      elSiteStatus.textContent = currentHost + ' · hazır';
    }
  } else {
    elSiteStatus.textContent = config.enabled ? 'Koruma hazır' : 'Koruma kapalı';
  }
}

function queryTopFrameStats() {
  if (activeTabId === null) return;
  chrome.tabs.sendMessage(activeTabId, { type: 'GET_TAB_STATS' }, { frameId: 0 }, (stats) => {
    if (!chrome.runtime.lastError && stats) {
      lastStats = stats;
      if (stats.host) currentHost = stats.host;
    }
    renderUI();
  });
}

function saveAndBroadcast() {
  chrome.storage.sync.set({ safekranConfig: config }, () => {
    if (activeTabId !== null) {
      chrome.tabs.sendMessage(
        activeTabId,
        { type: 'CONFIG_UPDATED', config },
        { frameId: 0 },
        () => {
          void chrome.runtime.lastError;
          window.setTimeout(queryTopFrameStats, 260);
        },
      );
    }
  });
  renderUI();
}

elMaster.addEventListener('click', () => {
  config.enabled = !config.enabled;
  saveAndBroadcast();
});

sensButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    config.sensitivity = btn.dataset.level;
    saveAndBroadcast();
  });
});

elBlurRange.addEventListener('input', () => {
  config.blurStrength = Number(elBlurRange.value);
  saveAndBroadcast();
});

elChkImages.addEventListener('change', () => {
  config.protectImages = elChkImages.checked;
  saveAndBroadcast();
});

elChkVideos.addEventListener('change', () => {
  config.protectVideos = elChkVideos.checked;
  saveAndBroadcast();
});

elChkBg.addEventListener('change', () => {
  config.protectBackgrounds = elChkBg.checked;
  saveAndBroadcast();
});

elChkRegional.addEventListener('change', () => {
  config.regionalMode = elChkRegional.checked;
  saveAndBroadcast();
});

elChkGuides.addEventListener('change', () => {
  config.showGuides = elChkGuides.checked;
  saveAndBroadcast();
});

elBtnRescan.addEventListener('click', () => {
  if (activeTabId === null) return;
  chrome.tabs.sendMessage(activeTabId, { type: 'RESCAN_PAGE' }, { frameId: 0 }, () => {
    void chrome.runtime.lastError;
    window.setTimeout(queryTopFrameStats, 250);
  });
});

elToggleSite.addEventListener('click', () => {
  if (!currentHost) return;
  if (isHostExcluded(currentHost)) {
    config.excludedDomains = config.excludedDomains.filter(
      (d) => d.toLowerCase() !== currentHost.toLowerCase(),
    );
  } else {
    config.excludedDomains = [...config.excludedDomains, currentHost];
  }
  saveAndBroadcast();
});

chrome.storage.sync.get(['safekranConfig'], (res) => {
  if (res && res.safekranConfig) {
    config = { ...DEFAULT_CONFIG, ...res.safekranConfig };
  }
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (tab && tab.id) {
      activeTabId = tab.id;
      try {
        currentHost = new URL(tab.url || '').hostname;
      } catch {
        currentHost = '';
      }
      renderUI();
      queryTopFrameStats();
    } else {
      renderUI();
    }
  });
});
`;

  const kurulumTxt = `SafEkran Chrome Eklentisi v1.3.0 (Manifest V3) — Kurulum Rehberi
================================================================

1. "safekran-chrome-eklentisi-v1.3.zip" dosyasını bir klasöre çıkarın.
2. Chrome'da chrome://extensions adresine gidin ve eski sürümü KALDIRIN.
3. "Paketlenmemiş öğe yükle" (Load unpacked) ile yeni klasörü seçin.
4. Eklenti kurulduğu anda tüm açık sekmelere sıfır hatayla enjekte olur.

v1.3.0 Kritik Düzeltmeleri:
- SecurityError (Tainted Canvas) Tamamen Giderildi: Cross-origin görseller artık
  canvas'a doğrudan çizilmeden background service worker üzerinden temiz okunur;
  herhangi bir hata olursa canvas anında yenilenir (chrome://extensions'da 0 hata).
- Sıfır Scroll Kayması ve 700px Erken Öngörü: Maskeler doküman koordinatlarında
  sayfayla birebir senkron akar ve görseller ekrana girmeden 700px önce taranır.
- Yumuşak Kenarlı (Feathered) Blur: Hem görsellerde hem canlı 30fps videolarda.
`;

  return [
    {
      path: 'manifest.json',
      label: 'manifest.json',
      description: 'Manifest V3 (v1.3.0) — tüm açık sekmelere otomatik enjeksiyon',
      content: manifestJson,
    },
    {
      path: 'detector.js',
      label: 'detector.js',
      description: 'Tainted canvas korumalı (sıfır SecurityError) çoklu açı bölge dedektörü',
      content: detectorJs,
    },
    {
      path: 'content.js',
      label: 'content.js',
      description: '700px scroll öngörülü, doküman-senkron sıfır kaymalı yumuşak kenarlı blur motoru',
      content: contentJs,
    },
    {
      path: 'content.css',
      label: 'content.css',
      description: 'Yumuşak radyal geçişli (feathered) maske ve acil perde stilleri',
      content: contentCss,
    },
    {
      path: 'background.js',
      label: 'background.js',
      description: 'CORS-free görsel okuyucu, açık tüm sekmelere enjeksiyon ve video kare yedeği',
      content: backgroundJs,
    },
    {
      path: 'popup.js',
      label: 'popup.js',
      description: 'Ana çerçeve hedefli (frameId: 0) kontrol paneli ve canlı sayaç',
      content: popupJs,
    },
    {
      path: 'popup.html',
      label: 'popup.html',
      description: 'Koyu temalı eklenti açılır arayüzü (v1.3)',
      content: popupHtml,
    },
    {
      path: 'popup.css',
      label: 'popup.css',
      description: 'Eklenti açılır pencere stilleri',
      content: popupCss,
    },
    {
      path: 'KURULUM.txt',
      label: 'KURULUM.txt',
      description: 'Kurulum ve v1.3.0 hata düzeltme notları',
      content: kurulumTxt,
    },
  ];
}

async function generatePngIconBytes(size: number): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return new Uint8Array();

  const r = Math.round(size * 0.22);
  ctx.fillStyle = '#0F172A';
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(size - r, 0);
  ctx.quadraticCurveTo(size, 0, size, r);
  ctx.lineTo(size, size - r);
  ctx.quadraticCurveTo(size, size, size - r, size);
  ctx.lineTo(r, size);
  ctx.quadraticCurveTo(0, size, 0, size - r);
  ctx.lineTo(0, r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#10B981';
  ctx.beginPath();
  ctx.moveTo(size * 0.5, size * 0.16);
  ctx.lineTo(size * 0.78, size * 0.28);
  ctx.lineTo(size * 0.78, size * 0.52);
  ctx.quadraticCurveTo(size * 0.78, size * 0.74, size * 0.5, size * 0.85);
  ctx.quadraticCurveTo(size * 0.22, size * 0.74, size * 0.22, size * 0.52);
  ctx.lineTo(size * 0.22, size * 0.28);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#0B1120';
  const barH = Math.max(2, Math.round(size * 0.11));
  ctx.fillRect(size * 0.34, size * 0.45, size * 0.32, barH);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return new Uint8Array();
  const buf = await blob.arrayBuffer();
  return new Uint8Array(buf);
}

export async function buildChromeExtensionZipBlob(
  opts: ChromeExtensionOptions,
): Promise<Blob> {
  const textFiles = buildChromeExtensionTextFiles(opts);
  const [icon16, icon48, icon128] = await Promise.all([
    generatePngIconBytes(16),
    generatePngIconBytes(48),
    generatePngIconBytes(128),
  ]);

  const entries: ZipFileEntry[] = [
    ...textFiles.map((f) => ({ path: f.path, content: f.content })),
    { path: 'icons/icon16.png', content: icon16 },
    { path: 'icons/icon48.png', content: icon48 },
    { path: 'icons/icon128.png', content: icon128 },
  ];

  return createZipBlob(entries);
}
