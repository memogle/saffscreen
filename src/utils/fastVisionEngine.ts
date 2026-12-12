import { DetectedRegion, FilterCategories, SensitivityLevel } from '../types';

/**
 * Ultra-fast client-side multi-angle vision pre-scanner & motion tracker.
 * Runs directly on a compact downsampled Canvas buffer (< 6ms per frame):
 * 1) Detects sudden camera angle changes / scene cuts immediately via 24x16 signature delta.
 * 2) Detects rotation-invariant skin/exposed-body clusters using combined YCbCr + HSV rules
 *    so tilted, rotated, side-profile, or fast-moving video frames are shielded immediately
 *    without waiting for cloud round-trips.
 * 3) Tracks and smoothly interpolates bounding boxes across consecutive frames.
 */

const SAMPLE_W = 128;
const SAMPLE_H = 96;
const SIG_W = 24;
const SIG_H = 16;

let sharedSampleCanvas: HTMLCanvasElement | null = null;
let sharedSigCanvas: HTMLCanvasElement | null = null;

function getSampleCanvas(): HTMLCanvasElement {
  if (!sharedSampleCanvas) {
    sharedSampleCanvas = document.createElement('canvas');
    sharedSampleCanvas.width = SAMPLE_W;
    sharedSampleCanvas.height = SAMPLE_H;
  }
  return sharedSampleCanvas;
}

function getSigCanvas(): HTMLCanvasElement {
  if (!sharedSigCanvas) {
    sharedSigCanvas = document.createElement('canvas');
    sharedSigCanvas.width = SIG_W;
    sharedSigCanvas.height = SIG_H;
  }
  return sharedSigCanvas;
}

export interface TransformParams {
  rotationDeg: number; // -180..180
  flipHorizontal: boolean;
}

/**
 * Draws a source image/video/canvas onto a target 2D context applying rotation & flip.
 */
export function drawTransformedSource(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  targetW: number,
  targetH: number,
  transform?: TransformParams,
): void {
  const rot = transform?.rotationDeg ?? 0;
  const flip = transform?.flipHorizontal ?? false;

  ctx.save();
  ctx.clearRect(0, 0, targetW, targetH);

  if (rot === 0 && !flip) {
    ctx.drawImage(source, 0, 0, targetW, targetH);
    ctx.restore();
    return;
  }

  ctx.fillStyle = '#070B14';
  ctx.fillRect(0, 0, targetW, targetH);

  const rad = (rot * Math.PI) / 180;
  const absCos = Math.abs(Math.cos(rad));
  const absSin = Math.abs(Math.sin(rad));

  // Scale down slightly when tilted so the entire frame stays visible inside the viewport
  const srcW =
    source instanceof HTMLVideoElement
      ? source.videoWidth || targetW
      : source instanceof HTMLImageElement
        ? source.naturalWidth || targetW
        : source.width || targetW;
  const srcH =
    source instanceof HTMLVideoElement
      ? source.videoHeight || targetH
      : source instanceof HTMLImageElement
        ? source.naturalHeight || targetH
        : source.height || targetH;

  const rotBoundW = srcW * absCos + srcH * absSin;
  const rotBoundH = srcW * absSin + srcH * absCos;
  const fitScale = Math.min(targetW / rotBoundW, targetH / rotBoundH);

  const drawW = srcW * fitScale;
  const drawH = srcH * fitScale;

  ctx.translate(targetW / 2, targetH / 2);
  if (flip) ctx.scale(-1, 1);
  ctx.rotate(rad);
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

/**
 * Computes a compact 24x16 RGB frame fingerprint for instant scene-cut / angle-shift detection.
 */
export function computeFrameSignature(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  transform?: TransformParams,
): Uint8ClampedArray {
  const canvas = getSigCanvas();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return new Uint8ClampedArray(SIG_W * SIG_H * 4);
  drawTransformedSource(ctx, source, SIG_W, SIG_H, transform);
  return ctx.getImageData(0, 0, SIG_W, SIG_H).data;
}

/**
 * Returns normalized mean pixel difference (0..1) between two frame signatures.
 * Values > 0.14 indicate significant motion/angle shift; > 0.24 indicates a scene cut.
 */
export function computeSignatureDelta(
  prev: Uint8ClampedArray | null,
  next: Uint8ClampedArray,
): number {
  if (!prev || prev.length !== next.length) return 1;
  let sum = 0;
  const count = next.length / 4;
  for (let i = 0; i < next.length; i += 4) {
    sum +=
      (Math.abs(prev[i] - next[i]) +
        Math.abs(prev[i + 1] - next[i + 1]) +
        Math.abs(prev[i + 2] - next[i + 2])) /
      765;
  }
  return sum / count;
}

/**
 * Rotation-invariant pixel classifier for exposed skin tones across diverse lighting
 * (dual YCbCr + RGB/HSV guard to reject sand, wood, and sky false positives).
 */
function isExposedSkinPixel(r: number, g: number, b: number): boolean {
  if (r < 68 || g < 36 || b < 22) return false;
  if (r <= g || r <= b) return false;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  if (maxC - minC < 16) return false;

  // Reject desaturated grey/beige stone & bright yellow sand
  const rgDiff = r - g;
  if (rgDiff < 12) return false;

  // YCbCr skin ellipsoid (covers light to deep skin tones)
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

  return y > 55 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 176;
}

/**
 * Runs instant (< 6ms) rotation-invariant connected-component clustering on the current
 * frame (at its actual rotated/tilted angle) to locate large exposed-skin regions.
 * Used for immediate zero-latency protection while camera angles shift or before AI finishes.
 */
export function detectLocalMultiAngleRegions(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  sensitivity: SensitivityLevel,
  categories: FilterCategories,
  transform?: TransformParams,
): DetectedRegion[] {
  if (!categories.explicit && !categories.swimwear && !categories.sensitiveSkin) {
    return [];
  }

  const canvas = getSampleCanvas();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  drawTransformedSource(ctx, source, SAMPLE_W, SAMPLE_H, transform);
  const { data } = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H);

  // Build binary mask
  const mask = new Uint8Array(SAMPLE_W * SAMPLE_H);
  for (let i = 0; i < SAMPLE_W * SAMPLE_H; i++) {
    const idx = i * 4;
    if (isExposedSkinPixel(data[idx], data[idx + 1], data[idx + 2])) {
      mask[i] = 1;
    }
  }

  // Fast 3x3 majority filter to remove isolated noise (sand specks, leaves)
  const clean = new Uint8Array(SAMPLE_W * SAMPLE_H);
  for (let y = 1; y < SAMPLE_H - 1; y++) {
    for (let x = 1; x < SAMPLE_W - 1; x++) {
      const idx = y * SAMPLE_W + x;
      if (!mask[idx]) continue;
      let neighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          neighbors += mask[(y + dy) * SAMPLE_W + (x + dx)];
        }
      }
      if (neighbors >= 5) clean[idx] = 1;
    }
  }

  // Connected component labeling (4-neighbor BFS)
  const visited = new Uint8Array(SAMPLE_W * SAMPLE_H);
  const minAreaRatio =
    sensitivity === 'strict'
      ? 0.012
      : sensitivity === 'high'
        ? 0.022
        : sensitivity === 'medium'
          ? 0.042
          : 0.075;
  const minPixels = Math.round(SAMPLE_W * SAMPLE_H * minAreaRatio);

  const rawBoxes: Array<{
    xmin: number;
    ymin: number;
    xmax: number;
    ymax: number;
    pixels: number;
    density: number;
  }> = [];

  const queue = new Int32Array(SAMPLE_W * SAMPLE_H);

  for (let y = 0; y < SAMPLE_H; y++) {
    for (let x = 0; x < SAMPLE_W; x++) {
      const startIdx = y * SAMPLE_W + x;
      if (!clean[startIdx] || visited[startIdx]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let pixels = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % SAMPLE_W;
        const cy = (cur - cx) / SAMPLE_W;
        pixels++;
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

      if (pixels >= minPixels) {
        const boxArea = Math.max(1, (maxX - minX + 1) * (maxY - minY + 1));
        const density = pixels / boxArea;
        // Reject ultra-thin strips or full-screen background tint (like warm desert/wall)
        const boxCoverage = boxArea / (SAMPLE_W * SAMPLE_H);
        if (density >= 0.22 && boxCoverage < 0.72) {
          rawBoxes.push({
            xmin: Math.round((minX / SAMPLE_W) * 1000),
            ymin: Math.round((minY / SAMPLE_H) * 1000),
            xmax: Math.round(((maxX + 1) / SAMPLE_W) * 1000),
            ymax: Math.round(((maxY + 1) / SAMPLE_H) * 1000),
            pixels,
            density,
          });
        }
      }
    }
  }

  // Merge nearby clusters (within 45/1000 gap) so body regions stay unified across angles
  const merged: typeof rawBoxes = [];
  for (const box of rawBoxes.sort((a, b) => b.pixels - a.pixels)) {
    const existing = merged.find(
      (m) =>
        box.xmin <= m.xmax + 45 &&
        box.xmax >= m.xmin - 45 &&
        box.ymin <= m.ymax + 45 &&
        box.ymax >= m.ymin - 45,
    );
    if (existing) {
      existing.xmin = Math.min(existing.xmin, box.xmin);
      existing.ymin = Math.min(existing.ymin, box.ymin);
      existing.xmax = Math.max(existing.xmax, box.xmax);
      existing.ymax = Math.max(existing.ymax, box.ymax);
      existing.pixels += box.pixels;
    } else {
      merged.push({ ...box });
    }
  }

  return merged.slice(0, 5).map((b, idx) => {
    const areaRatio = b.pixels / (SAMPLE_W * SAMPLE_H);
    const confidence = Math.min(0.92, Math.max(0.58, 0.52 + areaRatio * 3.2));
    return {
      id: `fast-${idx}-${b.xmin}-${b.ymin}`,
      label: 'Hızlı Yerel Tespit',
      category: categories.swimwear ? 'swimwear' : 'sensitiveSkin',
      confidence,
      severity: areaRatio > 0.08 ? 'high' : 'medium',
      ymin: Math.max(0, b.ymin - 18),
      xmin: Math.max(0, b.xmin - 18),
      ymax: Math.min(1000, b.ymax + 18),
      xmax: Math.min(1000, b.xmax + 18),
    };
  });
}

/**
 * Smooths bounding box transitions frame-to-frame (EMA) so blur masks glide naturally
 * instead of jumping when the camera angle or subject shifts.
 */
export function interpolateRegions(
  previous: DetectedRegion[],
  target: DetectedRegion[],
  alpha = 0.42,
): DetectedRegion[] {
  if (previous.length === 0) return target;
  if (target.length === 0) return [];

  return target.map((t) => {
    let bestMatch: DetectedRegion | null = null;
    let bestDist = 260;

    const tCx = (t.xmin + t.xmax) / 2;
    const tCy = (t.ymin + t.ymax) / 2;

    for (const p of previous) {
      const pCx = (p.xmin + p.xmax) / 2;
      const pCy = (p.ymin + p.ymax) / 2;
      const dist = Math.hypot(tCx - pCx, tCy - pCy);
      if (dist < bestDist) {
        bestDist = dist;
        bestMatch = p;
      }
    }

    if (!bestMatch) return t;
    return {
      ...t,
      ymin: Math.round(bestMatch.ymin + (t.ymin - bestMatch.ymin) * alpha),
      xmin: Math.round(bestMatch.xmin + (t.xmin - bestMatch.xmin) * alpha),
      ymax: Math.round(bestMatch.ymax + (t.ymax - bestMatch.ymax) * alpha),
      xmax: Math.round(bestMatch.xmax + (t.xmax - bestMatch.xmax) * alpha),
    };
  });
}

/**
 * Transforms normalized [0..1000] preset coordinates when the viewport rotates/flips
 * so preset simulator scenes stay locked on the subject even when rotated.
 */
export function transformRegionCoordinates(
  regions: DetectedRegion[],
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
  transform?: TransformParams,
): DetectedRegion[] {
  const rot = transform?.rotationDeg ?? 0;
  const flip = transform?.flipHorizontal ?? false;
  if (rot === 0 && !flip) return regions;

  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const absCos = Math.abs(cos);
  const absSin = Math.abs(sin);

  const rotBoundW = srcW * absCos + srcH * absSin;
  const rotBoundH = srcW * absSin + srcH * absCos;
  const fitScale = Math.min(targetW / rotBoundW, targetH / rotBoundH);
  const drawW = srcW * fitScale;
  const drawH = srcH * fitScale;

  const mapPoint = (nx: number, ny: number) => {
    // Source point centered at (0,0)
    const lx = (nx / 1000 - 0.5) * drawW;
    const ly = (ny / 1000 - 0.5) * drawH;
    // Rotate then flip (matching drawTransformedSource: translate -> flip -> rotate)
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    const fx = flip ? -rx : rx;
    const fy = ry;
    return {
      x: ((fx + targetW / 2) / targetW) * 1000,
      y: ((fy + targetH / 2) / targetH) * 1000,
    };
  };

  return regions.map((r) => {
    const corners = [
      mapPoint(r.xmin, r.ymin),
      mapPoint(r.xmax, r.ymin),
      mapPoint(r.xmax, r.ymax),
      mapPoint(r.xmin, r.ymax),
    ];
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    return {
      ...r,
      xmin: Math.max(0, Math.min(1000, Math.round(Math.min(...xs)))),
      xmax: Math.max(0, Math.min(1000, Math.round(Math.max(...xs)))),
      ymin: Math.max(0, Math.min(1000, Math.round(Math.min(...ys)))),
      ymax: Math.max(0, Math.min(1000, Math.round(Math.max(...ys)))),
    };
  });
}
