// Measures bare skin (not the face) with the MediaPipe multiclass selfie
// segmenter. Used only to confirm that a detected region is really revealing.
// Runs inside the offscreen document, entirely on the device.

import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';
import { softwareGL } from './gpu';

/** Category index of "body-skin" in selfie_multiclass_256x256. */
const BODY_SKIN = 2;
let segPromise: Promise<ImageSegmenter> | null = null;

async function create(): Promise<ImageSegmenter> {
  const fileset = await FilesetResolver.forVisionTasks(chrome.runtime.getURL('mediapipe'));
  const opts = (delegate: 'GPU' | 'CPU') => ({
    baseOptions: { modelAssetPath: chrome.runtime.getURL('models/selfie_multiclass_256x256.tflite'), delegate },
    runningMode: 'IMAGE' as const,
    outputCategoryMask: true,
    outputConfidenceMasks: false,
  });
  // Emulated WebGL is slower than the CPU (XNNPACK) path.
  if (softwareGL()) return ImageSegmenter.createFromOptions(fileset, opts('CPU'));
  try {
    return await ImageSegmenter.createFromOptions(fileset, { ...opts('GPU'), canvas: new OffscreenCanvas(1, 1) });
  } catch (e) {
    console.warn('[SafEkran] segmenter GPU failed, using CPU', e);
    return ImageSegmenter.createFromOptions(fileset, opts('CPU'));
  }
}

export function getSegmenter(): Promise<ImageSegmenter> {
  if (!segPromise) {
    segPromise = create().catch((e) => {
      segPromise = null;
      throw e;
    });
  }
  return segPromise;
}

export interface SkinMap {
  /** Share of body-skin pixels inside a normalized rectangle (0..1 coordinates). */
  share(x0: number, y0: number, x1: number, y1: number): number;
  /** Share of hair pixels inside a normalized rectangle. */
  hair(x0: number, y0: number, x1: number, y1: number): number;
  /** Connected patches of bare body skin (not the face), largest first, normalized. */
  patches: SkinPatch[];
  /** Bare body skin / (bare body skin + clothes): how much of the bodies is uncovered. */
  bareRatio: number;
  /** Bounding box of everything that is not background (people), normalized; null if none. */
  person: { x: number; y: number; w: number; h: number } | null;
}

export interface SkinPatch {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Share of the whole image covered by this patch's skin pixels. */
  area: number;
}
const CLOTHES = 4;
const HAIR = 1;

export async function skinMap(bmp: ImageBitmap): Promise<SkinMap> {
  const seg = await getSegmenter();
  // The model works at 256x256; feeding it a small copy keeps the mask (and
  // every loop over it) small.
  const k = Math.min(1, 320 / Math.max(bmp.width, bmp.height));
  const small = k < 1 ? await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * k), resizeHeight: Math.round(bmp.height * k), resizeQuality: 'medium' }) : bmp;
  const result = seg.segment(small);
  if (small !== bmp) small.close();
  const cat = result.categoryMask!;
  const w = cat.width;
  const h = cat.height;
  const src = cat.getAsUint8Array();
  // Summed-area tables of skin and hair pixels, so each region query is O(1).
  const table = (cls: number) => {
    const sat = new Uint32Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += src[y * w + x] === cls ? 1 : 0;
        sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row;
      }
    }
    return sat;
  };
  const skin = table(BODY_SKIN);
  const hair = table(HAIR);
  let bodyPx = 0;
  let clothesPx = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === BODY_SKIN) bodyPx++;
    else if (src[i] === CLOTHES) clothesPx++;
  }
  const patches = skinPatches(src, w, h);
  // Person box: rows/columns where at least 2% of the pixels are not background.
  const rows = new Uint32Array(h);
  const cols = new Uint32Array(w);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (src[y * w + x] !== 0) {
        rows[y]++;
        cols[x]++;
      }
  const firstLast = (a: Uint32Array, len: number, min: number): [number, number] | null => {
    let f = -1;
    let l = -1;
    for (let i = 0; i < a.length; i++) if (a[i] >= min) (f < 0 && (f = i), (l = i));
    return f < 0 ? null : [f / len, (l + 1) / len];
  };
  const ry = firstLast(rows, h, Math.max(2, w * 0.02));
  const rx = firstLast(cols, w, Math.max(2, h * 0.02));
  const person = ry && rx ? { x: rx[0], y: ry[0], w: rx[1] - rx[0], h: ry[1] - ry[0] } : null;
  cat.close();
  result.close();
  const query = (sat: Uint32Array, x0: number, y0: number, x1: number, y1: number) => {
      const ax = Math.max(0, Math.min(w, Math.round(x0 * w)));
      const bx = Math.max(0, Math.min(w, Math.round(x1 * w)));
      const ay = Math.max(0, Math.min(h, Math.round(y0 * h)));
      const by = Math.max(0, Math.min(h, Math.round(y1 * h)));
      const area = (bx - ax) * (by - ay);
      if (area <= 0) return 0;
      const sum = sat[by * (w + 1) + bx] - sat[ay * (w + 1) + bx] - sat[by * (w + 1) + ax] + sat[ay * (w + 1) + ax];
      return sum / area;
  };
  return {
    share: (x0, y0, x1, y1) => query(skin, x0, y0, x1, y1),
    hair: (x0, y0, x1, y1) => query(hair, x0, y0, x1, y1),
    patches,
    person,
    bareRatio: bodyPx / (bodyPx + clothesPx || 1),
  };
}

/** Connected components of body skin on a coarse grid (cheap, and joins speckles). */
function skinPatches(src: Uint8Array, w: number, h: number): SkinPatch[] {
  const step = Math.max(1, Math.round(Math.max(w, h) / 128));
  const gw = Math.ceil(w / step);
  const gh = Math.ceil(h / step);
  const grid = new Uint8Array(gw * gh);
  const cnt = new Uint16Array(gw * gh);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) if (src[y * w + x] === BODY_SKIN) cnt[((y / step) | 0) * gw + ((x / step) | 0)]++;
  const half = (step * step) / 3;
  for (let i = 0; i < grid.length; i++) grid[i] = cnt[i] >= half ? 1 : 0;
  const seen = new Uint8Array(gw * gh);
  const out: SkinPatch[] = [];
  const stack: number[] = [];
  for (let start = 0; start < grid.length; start++) {
    if (!grid[start] || seen[start]) continue;
    let x0 = gw, y0 = gh, x1 = 0, y1 = 0, n = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      const cx = c % gw;
      const cy = (c / gw) | 0;
      n++;
      if (cx < x0) x0 = cx;
      if (cy < y0) y0 = cy;
      if (cx > x1) x1 = cx;
      if (cy > y1) y1 = cy;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const k = ny * gw + nx;
        if (grid[k] && !seen[k]) {
          seen[k] = 1;
          stack.push(k);
        }
      }
    }
    out.push({ x: x0 / gw, y: y0 / gh, w: (x1 - x0 + 1) / gw, h: (y1 - y0 + 1) / gh, area: n / (gw * gh) });
  }
  return out.sort((a, b) => b.area - a.area);
}
