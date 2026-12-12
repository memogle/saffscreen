// Finds exposed skin (arms, legs, shoulders, belly; not the face) with the
// MediaPipe multiclass selfie segmenter, for blurring only those regions.
// Runs inside the offscreen document, entirely on the device.

import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';
import { softwareGL } from './gpu';

/** Category index of "body-skin" in selfie_multiclass_256x256. */
const BODY_SKIN = 2;
/** Long side of the returned mask; the page scales it up smoothly. */
const MASK_SIDE = 96;

export interface SkinMask {
  w: number;
  h: number;
  /** w*h bytes, 0 or 255, base64. */
  data: string;
  /** Share of the image that is exposed body skin (0..1). */
  coverage: number;
}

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

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function skinMask(bmp: ImageBitmap): Promise<SkinMask> {
  const seg = await getSegmenter();
  const result = seg.segment(bmp);
  const cat = result.categoryMask!;
  try {
    const src = cat.getAsUint8Array();
    const sw = cat.width;
    const sh = cat.height;
    const scale = MASK_SIDE / Math.max(sw, sh);
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const out = new Uint8Array(w * h);
    let skin = 0;
    for (let i = 0; i < src.length; i++) if (src[i] === BODY_SKIN) skin++;
    // Downscale with "any skin in the block" so thin limbs survive, then grow
    // by one cell so the blur still covers a person who moves between updates.
    for (let y = 0; y < sh; y++) {
      const ty = Math.min(h - 1, Math.floor(y * scale));
      for (let x = 0; x < sw; x++) if (src[y * sw + x] === BODY_SKIN) out[ty * w + Math.min(w - 1, Math.floor(x * scale))] = 255;
    }
    const grown = new Uint8Array(out);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (out[y * w + x])
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const yy = y + dy;
              const xx = x + dx;
              if (yy >= 0 && yy < h && xx >= 0 && xx < w) grown[yy * w + xx] = 255;
            }
    return { w, h, data: toBase64(grown), coverage: skin / src.length };
  } finally {
    cat.close();
    result.close();
  }
}
