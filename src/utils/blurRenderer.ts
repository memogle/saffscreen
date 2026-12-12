import { BlurStyle, DetectedRegion } from '../types';
import { drawTransformedSource, TransformParams } from './fastVisionEngine';

export interface RenderBlurOptions {
  regions: DetectedRegion[];
  enabled: boolean;
  blurStyle: BlurStyle;
  blurStrength: number; // 12..48
  marginPercent: number; // 0..20
  showGuides: boolean;
  compareOriginal?: boolean;
  emergencyFullBlur?: boolean;
  transform?: TransformParams;
  draftBox?: { xmin: number; ymin: number; xmax: number; ymax: number } | null;
}

let stageCanvas: HTMLCanvasElement | null = null;
let patchCanvas: HTMLCanvasElement | null = null;

function getStageCanvas(width: number, height: number): HTMLCanvasElement {
  if (!stageCanvas) {
    stageCanvas = document.createElement('canvas');
  }
  if (stageCanvas.width !== width || stageCanvas.height !== height) {
    stageCanvas.width = width;
    stageCanvas.height = height;
  }
  return stageCanvas;
}

function getPatchCanvas(width: number, height: number): HTMLCanvasElement {
  if (!patchCanvas) {
    patchCanvas = document.createElement('canvas');
  }
  if (patchCanvas.width !== width || patchCanvas.height !== height) {
    patchCanvas.width = width;
    patchCanvas.height = height;
  }
  return patchCanvas;
}

/**
 * Applies a smooth elliptical feathered alpha mask onto patchCtx using destination-in,
 * keeping the core sensitive area 100% opaque blurred while melting the outer halo seamlessly.
 */
function applyFeatheredAlphaMask(
  patchCtx: CanvasRenderingContext2D,
  w: number,
  h: number,
) {
  patchCtx.save();
  patchCtx.globalCompositeOperation = 'destination-in';
  // Transform unit circle radial gradient into an ellipse matching (w, h)
  patchCtx.translate(w / 2, h / 2);
  patchCtx.scale(w / 2, h / 2);
  const grad = patchCtx.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, 'rgba(0, 0, 0, 1)');
  grad.addColorStop(0.58, 'rgba(0, 0, 0, 1)');
  grad.addColorStop(0.76, 'rgba(0, 0, 0, 0.82)');
  grad.addColorStop(0.9, 'rgba(0, 0, 0, 0.32)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  patchCtx.fillStyle = grad;
  patchCtx.fillRect(-1, -1, 2, 2);
  patchCtx.restore();
}

export function renderRegionalBlur(
  canvas: HTMLCanvasElement,
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  options: RenderBlurOptions,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const srcWidth =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth || source.width
        : source.width;
  const srcHeight =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight || source.height
        : source.height;

  if (!srcWidth || !srcHeight) return;

  if (canvas.width !== srcWidth || canvas.height !== srcHeight) {
    canvas.width = srcWidth;
    canvas.height = srcHeight;
  }

  const stage = getStageCanvas(srcWidth, srcHeight);
  const stageCtx = stage.getContext('2d');
  if (!stageCtx) return;

  drawTransformedSource(stageCtx, source, srcWidth, srcHeight, options.transform);

  ctx.clearRect(0, 0, srcWidth, srcHeight);
  ctx.drawImage(stage, 0, 0, srcWidth, srcHeight);

  if (options.emergencyFullBlur && !options.compareOriginal) {
    ctx.save();
    const fullBlur = Math.max(
      18,
      Math.round((options.blurStrength / 1000) * Math.max(srcWidth, srcHeight) * 1.4),
    );
    ctx.filter = `blur(${fullBlur}px) brightness(0.65)`;
    ctx.drawImage(stage, 0, 0, srcWidth, srcHeight);
    ctx.filter = 'none';
    ctx.restore();
    return;
  }

  if (options.enabled && !options.compareOriginal && options.regions.length > 0) {
    const marginRatio = Math.max(0, Math.min(25, options.marginPercent)) / 100;
    // Extra soft feather halo so the core sensitive box stays 100% solidly obscured
    const featherHaloRatio = 0.16;

    for (const region of options.regions) {
      const rawX = (region.xmin / 1000) * srcWidth;
      const rawY = (region.ymin / 1000) * srcHeight;
      const rawW = ((region.xmax - region.xmin) / 1000) * srcWidth;
      const rawH = ((region.ymax - region.ymin) / 1000) * srcHeight;

      const totalPadRatio = marginRatio + featherHaloRatio;
      const padX = rawW * totalPadRatio;
      const padY = rawH * totalPadRatio;

      const x = Math.max(0, Math.floor(rawX - padX));
      const y = Math.max(0, Math.floor(rawY - padY));
      const right = Math.min(srcWidth, Math.ceil(rawX + rawW + padX));
      const bottom = Math.min(srcHeight, Math.ceil(rawY + rawH + padY));
      const w = Math.max(12, right - x);
      const h = Math.max(12, bottom - y);

      const patch = getPatchCanvas(w, h);
      const pCtx = patch.getContext('2d');
      if (!pCtx) continue;
      pCtx.clearRect(0, 0, w, h);

      if (options.blurStyle === 'gaussian') {
        const scaledBlur = Math.max(
          10,
          Math.round((options.blurStrength / 1000) * Math.max(srcWidth, srcHeight) * 1.3),
        );
        const bleed = scaledBlur * 2;
        const sx = Math.max(0, x - bleed);
        const sy = Math.max(0, y - bleed);
        const sw = Math.min(srcWidth - sx, w + bleed * 2);
        const sh = Math.min(srcHeight - sy, h + bleed * 2);

        pCtx.save();
        pCtx.filter = `blur(${scaledBlur}px) saturate(0.88)`;
        pCtx.drawImage(stage, sx, sy, sw, sh, sx - x, sy - y, sw, sh);
        pCtx.filter = 'none';
        pCtx.restore();
      } else {
        const pixelBlock = Math.max(
          10,
          Math.round((options.blurStrength / 26) * Math.max(16, Math.min(w, h) / 9)),
        );
        const tinyW = Math.max(2, Math.ceil(w / pixelBlock));
        const tinyH = Math.max(2, Math.ceil(h / pixelBlock));
        const offscreen = document.createElement('canvas');
        offscreen.width = tinyW;
        offscreen.height = tinyH;
        const offCtx = offscreen.getContext('2d');
        if (offCtx) {
          offCtx.imageSmoothingEnabled = true;
          offCtx.drawImage(stage, x, y, w, h, 0, 0, tinyW, tinyH);
          pCtx.imageSmoothingEnabled = false;
          pCtx.drawImage(offscreen, 0, 0, tinyW, tinyH, 0, 0, w, h);
          pCtx.imageSmoothingEnabled = true;
        }
      }

      // Feather edges smoothly into the surrounding image
      applyFeatheredAlphaMask(pCtx, w, h);
      ctx.drawImage(patch, x, y);

      if (options.showGuides) {
        ctx.save();
        ctx.strokeStyle = region.id.startsWith('manual-')
          ? 'rgba(16, 185, 129, 0.85)'
          : region.severity === 'high'
            ? 'rgba(239, 68, 68, 0.72)'
            : 'rgba(245, 158, 11, 0.72)';
        ctx.lineWidth = Math.max(1.5, Math.round(srcWidth / 520));
        ctx.setLineDash(region.id.startsWith('manual-') ? [] : [5, 4]);
        ctx.strokeRect(rawX, rawY, rawW, rawH);
        ctx.restore();
      }
    }
  }

  if (options.draftBox) {
    const dx = (options.draftBox.xmin / 1000) * srcWidth;
    const dy = (options.draftBox.ymin / 1000) * srcHeight;
    const dw = ((options.draftBox.xmax - options.draftBox.xmin) / 1000) * srcWidth;
    const dh = ((options.draftBox.ymax - options.draftBox.ymin) / 1000) * srcHeight;
    ctx.save();
    ctx.fillStyle = 'rgba(16, 185, 129, 0.2)';
    ctx.fillRect(dx, dy, dw, dh);
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = Math.max(2, Math.round(srcWidth / 400));
    ctx.strokeRect(dx, dy, dw, dh);
    ctx.restore();
  }
}

export function captureElementToJpegBase64(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  maxDimension = 512,
  quality = 0.78,
  transform?: TransformParams,
): { base64: string; mimeType: string } {
  const srcW =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth || source.width
        : source.width;
  const srcH =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight || source.height
        : source.height;

  if (!srcW || !srcH) {
    throw new Error('Görüntü kare boyutları okunamadı.');
  }

  const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas bağlamı oluşturulamadı.');

  drawTransformedSource(ctx, source, outW, outH, transform);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
  return { base64, mimeType: 'image/jpeg' };
}
