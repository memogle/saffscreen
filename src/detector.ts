// Finds revealing regions on women (cleavage, bra/bikini tops, strappy or
// sleeveless tops, bare midriff, swimwear) and returns soft ellipses to blur.
//
// 1. NudeNet (YOLOv8 body-part detector, run with onnxruntime-web) proposes
//    regions: FEMALE_BREAST_COVERED, BELLY_EXPOSED, ARMPITS_EXPOSED, ...
//    Its classes are female-specific where it matters, so men are skipped.
// 2. A "covered" region only counts when there is real bare skin around it,
//    measured with the MediaPipe skin segmenter. A woman in a normal top has
//    a FEMALE_BREAST_COVERED box but no skin there, so nothing is blurred.

import * as ort from 'onnxruntime-web/webgpu';
import { skinMap, type SkinMap } from './segmenter';
import type { Region } from './shared';

const INPUT = 640;
const LABELS = [
  'FEMALE_GENITALIA_COVERED',
  'FACE_FEMALE',
  'BUTTOCKS_EXPOSED',
  'FEMALE_BREAST_EXPOSED',
  'FEMALE_GENITALIA_EXPOSED',
  'MALE_BREAST_EXPOSED',
  'ANUS_EXPOSED',
  'FEET_EXPOSED',
  'BELLY_COVERED',
  'FEET_COVERED',
  'ARMPITS_COVERED',
  'ARMPITS_EXPOSED',
  'FACE_MALE',
  'BELLY_EXPOSED',
  'MALE_GENITALIA_EXPOSED',
  'ANUS_COVERED',
  'FEMALE_BREAST_COVERED',
  'BUTTOCKS_COVERED',
] as const;
type Label = (typeof LABELS)[number];

interface Det {
  label: Label;
  score: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Always blurred when found (explicit nudity). */
const EXPLICIT: Partial<Record<Label, number>> = {
  FEMALE_BREAST_EXPOSED: 0.4,
  FEMALE_GENITALIA_EXPOSED: 0.4,
  BUTTOCKS_EXPOSED: 0.4,
  ANUS_EXPOSED: 0.4,
};

let sessionPromise: Promise<ort.InferenceSession> | null = null;
export let detectorBackend = '';

async function createSession(): Promise<ort.InferenceSession> {
  ort.env.wasm.wasmPaths = chrome.runtime.getURL('ort/');
  ort.env.wasm.numThreads = 1; // threads need blob: workers, which the CSP forbids
  ort.env.logLevel = 'error';
  const url = chrome.runtime.getURL('models/nudenet-320n.onnx');
  const model = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (gpu && (await gpu.requestAdapter().catch(() => null))) {
    try {
      const s = await ort.InferenceSession.create(model, { executionProviders: ['webgpu'], logSeverityLevel: 3 });
      detectorBackend = 'webgpu';
      return s;
    } catch (e) {
      console.warn('[SafEkran] detector WebGPU failed, using WASM', e);
    }
  }
  detectorBackend = 'wasm';
  return ort.InferenceSession.create(model, { executionProviders: ['wasm'], logSeverityLevel: 3 });
}

export function getDetector(): Promise<ort.InferenceSession> {
  if (!sessionPromise) {
    sessionPromise = createSession().catch((e) => {
      sessionPromise = null;
      throw e;
    });
  }
  return sessionPromise;
}

const canvas = new OffscreenCanvas(INPUT, INPUT);
const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

async function detect(bmp: ImageBitmap): Promise<Det[]> {
  const session = await getDetector();
  // Letterbox like NudeNet: image at top-left of a square, padded with black.
  const side = Math.max(bmp.width, bmp.height);
  const k = INPUT / side;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, INPUT, INPUT);
  ctx.drawImage(bmp, 0, 0, bmp.width * k, bmp.height * k);
  const px = ctx.getImageData(0, 0, INPUT, INPUT).data;
  const plane = INPUT * INPUT;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    input[i] = px[i * 4] / 255;
    input[plane + i] = px[i * 4 + 1] / 255;
    input[2 * plane + i] = px[i * 4 + 2] / 255;
  }
  const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, INPUT, INPUT]) };
  const out = (await session.run(feeds))[session.outputNames[0]];
  const data = out.data as Float32Array;
  const n = out.dims[2];
  const dets: Det[] = [];
  for (let j = 0; j < n; j++) {
    let best = 0;
    let cls = 0;
    for (let c = 0; c < LABELS.length; c++) {
      const v = data[(4 + c) * n + j];
      if (v > best) {
        best = v;
        cls = c;
      }
    }
    if (best < 0.3) continue;
    const cx = data[j];
    const cy = data[n + j];
    const w = data[2 * n + j];
    const h = data[3 * n + j];
    // back to source-image pixels
    dets.push({ label: LABELS[cls], score: best, x: (cx - w / 2) / k, y: (cy - h / 2) / k, w: w / k, h: h / k });
  }
  out.dispose();
  return nms(dets, 0.45);
}

function iou(a: Det, b: Det): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
}

function nms(dets: Det[], thr: number): Det[] {
  dets.sort((a, b) => b.score - a.score);
  const keep: Det[] = [];
  for (const d of dets) if (!keep.some((k) => k.label === d.label && iou(k, d) > thr)) keep.push(d);
  return keep;
}

function grow(d: Det, left: number, top: number, right: number, bottom: number): Det {
  return { ...d, x: d.x - d.w * left, y: d.y - d.h * top, w: d.w * (1 + left + right), h: d.h * (1 + top + bottom) };
}

/** Long-hair share (see longHair) a face needs to count as a woman's. */
const MIN_HAIR = 0.06;

function dist(a: Det, b: Det): number {
  return Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2);
}

function near(a: Det, b: Det, factor: number): boolean {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2;
  const by = b.y + b.h / 2;
  return Math.hypot(ax - bx, ay - by) < factor * Math.max(a.w, a.h, b.w, b.h);
}

/**
 * Long hair below the chin, beside the neck: the strongest "this is a woman"
 * cue we have, since NudeNet's face gender is unreliable on men.
 */
function longHair(skin: SkinMap, f: Det, W: number, H: number): number {
  const y0 = (f.y + 0.75 * f.h) / H;
  const y1 = (f.y + 1.8 * f.h) / H;
  const left = skin.hair((f.x - 0.6 * f.w) / W, y0, (f.x + 0.2 * f.w) / W, y1);
  const right = skin.hair((f.x + 0.8 * f.w) / W, y0, (f.x + 1.6 * f.w) / W, y1);
  return Math.max(left, right);
}

/** Returns normalized (0..1) ellipses to blur, or [] when nothing is revealing. */
export async function revealingRegions(bmp: ImageBitmap): Promise<{ regions: Region[]; debug: string }> {
  const dets = await detect(bmp);
  const W = bmp.width;
  const H = bmp.height;
  const picked: Det[] = [];
  const notes: string[] = [];

  for (const d of dets) {
    const min = EXPLICIT[d.label];
    if (min != null && d.score >= min) {
      picked.push(grow(d, 0.15, 0.15, 0.15, 0.15));
      notes.push(`${d.label} ${d.score.toFixed(2)}`);
    }
  }

  const breasts = dets.filter((d) => d.label === 'FEMALE_BREAST_COVERED' && d.score >= 0.35);
  const faces = dets.filter((d) => (d.label === 'FACE_FEMALE' || d.label === 'FACE_MALE') && d.score >= 0.3);
  const anyMale = dets.some((d) => (d.label === 'MALE_BREAST_EXPOSED' || d.label === 'MALE_GENITALIA_EXPOSED') && d.score >= 0.4);
  const candidates: { det: Det; area: Det; minSkin: number }[] = [];
  // Cleavage, bra, bikini top, strappy or sleeveless top: bare skin on and above the chest.
  for (const b of breasts) candidates.push({ det: grow(b, 0.25, 0.6, 0.25, 0.1), area: grow(b, 0.1, 0.6, 0.1, 0), minSkin: 0.2 });
  for (const d of dets) {
    // Bare midriff (crop tops, bikinis) and bare armpits/shoulders (sleeveless) next to a chest box.
    if (d.label === 'BELLY_EXPOSED' && d.score >= 0.5 && breasts.some((b) => near(b, d, 2.5)))
      candidates.push({ det: grow(d, 0.2, 0.2, 0.2, 0.2), area: d, minSkin: 0.3 });
    if (d.label === 'ARMPITS_EXPOSED' && d.score >= 0.45 && breasts.some((b) => near(b, d, 2.5)))
      candidates.push({ det: grow(d, 0.5, 0.6, 0.5, 0.3), area: grow(d, 0.3, 0.6, 0.3, 0), minSkin: 0.25 });
    // Lingerie / swimwear bottoms: covered, with lots of bare skin around (also faceless product shots).
    if ((d.label === 'BUTTOCKS_COVERED' || d.label === 'FEMALE_GENITALIA_COVERED') && d.score >= 0.5 && !anyMale)
      candidates.push({ det: grow(d, 0.3, 0.2, 0.3, 0.3), area: grow(d, 0.3, 0, 0.3, 0.5), minSkin: 0.35 });
  }
  // Sleeveless or strappy top with no chest box: a female face with a bare
  // armpit next to it. Blur the shoulders and upper chest under the face.
  if (!breasts.length) {
    for (const f of faces) {
      if (f.label !== 'FACE_FEMALE' || f.score < 0.6) continue;
      const pit = dets.find((d) => d.label === 'ARMPITS_EXPOSED' && d.score >= 0.5 && near(f, d, 3));
      if (!pit) continue;
      const zone: Det = { ...f, x: f.x + f.w / 2 - 1.4 * f.w, y: f.y + f.h * 0.9, w: 2.8 * f.w, h: 1.7 * f.h };
      candidates.push({ det: { ...zone, label: 'ARMPITS_EXPOSED', score: pit.score }, area: zone, minSkin: 0.3 });
    }
  }

  if (candidates.length) {
    const skin = await skinMap(bmp);
    const hair = new Map(faces.map((f) => [f, longHair(skin, f, W, H)]));
    for (const c of candidates) {
      const share = skin.share(c.area.x / W, c.area.y / H, (c.area.x + c.area.w) / W, (c.area.y + c.area.h) / H);
      // Gender gate. NudeNet calls many men "female", so the face it belongs
      // to must also have long hair falling below the chin. A body with no
      // face in view (product shots) is judged by the body boxes alone.
      const face = faces
        .filter((f) => near(f, c.det, 4))
        .sort((p, q) => dist(p, c.det) - dist(q, c.det))[0];
      const h = face ? hair.get(face)! : -1;
      const woman = !face || (face.label === 'FACE_FEMALE' && h >= MIN_HAIR);
      notes.push(
        `${c.det.label} ${c.det.score.toFixed(2)} ten ${(share * 100).toFixed(0)}%` +
          (face ? ` yüz ${face.label === 'FACE_FEMALE' ? 'K' : 'E'} saç ${(h * 100).toFixed(0)}%` : ' yüz yok'),
      );
      if (woman && share >= c.minSkin) picked.push(c.det);
    }
  }

  const regions = picked.map((d) => ({
    x: Math.max(0, d.x / W),
    y: Math.max(0, d.y / H),
    w: Math.min(1, (d.x + d.w) / W) - Math.max(0, d.x / W),
    h: Math.min(1, (d.y + d.h) / H) - Math.max(0, d.y / H),
  }));
  const raw = dets.map((d) => `${d.label.toLowerCase()} ${d.score.toFixed(2)}`).join(', ');
  return { regions: mergeRegions(regions), debug: [...notes, raw && `ham: ${raw}`].filter(Boolean).join(' | ') };
}

/** Merge heavily overlapping ellipses so one person gets one soft patch. */
function mergeRegions(rs: Region[]): Region[] {
  const out: Region[] = [];
  for (const r of rs) {
    const hit = out.find((o) => {
      const ix = Math.max(0, Math.min(o.x + o.w, r.x + r.w) - Math.max(o.x, r.x));
      const iy = Math.max(0, Math.min(o.y + o.h, r.y + r.h) - Math.max(o.y, r.y));
      return ix * iy > 0.3 * Math.min(o.w * o.h, r.w * r.h);
    });
    if (hit) {
      const x2 = Math.max(hit.x + hit.w, r.x + r.w);
      const y2 = Math.max(hit.y + hit.h, r.y + r.h);
      hit.x = Math.min(hit.x, r.x);
      hit.y = Math.min(hit.y, r.y);
      hit.w = x2 - hit.x;
      hit.h = y2 - hit.y;
    } else out.push({ ...r });
  }
  return out;
}
