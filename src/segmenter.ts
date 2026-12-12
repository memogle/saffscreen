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
}
const HAIR = 1;

export async function skinMap(bmp: ImageBitmap): Promise<SkinMap> {
  const seg = await getSegmenter();
  const result = seg.segment(bmp);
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
  };
}
