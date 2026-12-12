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

/** Video frames use a smaller input: about twice as fast, people are usually large. */
const FAST_INPUT = 448;

async function detect(bmp: ImageBitmap, INPUT: number): Promise<Det[]> {
  const session = await getDetector();
  if (canvas.width !== INPUT) canvas.width = canvas.height = INPUT;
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

export interface Revealing {
  regions: Region[];
  /** A woman shows several bare areas (or a lot of skin): hide the whole image. */
  whole: boolean;
  debug: string;
}

/** Female-specific body boxes, used to tell a woman's body when no face is in view. */
const FEMALE_BODY: Partial<Record<Label, number>> = {
  FEMALE_BREAST_COVERED: 0.35,
  FEMALE_BREAST_EXPOSED: 0.3,
  FEMALE_GENITALIA_COVERED: 0.35,
  FEMALE_GENITALIA_EXPOSED: 0.3,
  BUTTOCKS_EXPOSED: 0.35,
  BUTTOCKS_COVERED: 0.45,
};

/**
 * Finds what to hide on women. `suggestive` is the NSFW model's sexy+porn
 * score for the same picture, used as an extra cue for faceless shots.
 */
export async function revealingRegions(bmp: ImageBitmap, suggestive = 0, fast = false): Promise<Revealing> {
  const dets = await detect(bmp, fast ? FAST_INPUT : INPUT);
  const W = bmp.width;
  const H = bmp.height;
  const notes: string[] = [];
  const raw = dets.map((d) => `${d.label.toLowerCase()} ${d.score.toFixed(2)}`).join(', ');
  const done = (regions: Region[], whole: boolean): Revealing => ({
    regions: mergeRegions(regions),
    whole,
    debug: [...notes, raw && `ham: ${raw}`].filter(Boolean).join(' | '),
  });

  const anyMaleBody = dets.some((d) => (d.label === 'MALE_BREAST_EXPOSED' || d.label === 'MALE_GENITALIA_EXPOSED') && d.score >= 0.4);
  const explicit = dets.filter((d) => {
    const min = EXPLICIT[d.label];
    return min != null && d.score >= min && !(anyMaleBody && d.label === 'BUTTOCKS_EXPOSED');
  });
  if (explicit.length) {
    notes.push(...explicit.map((d) => `${d.label} ${d.score.toFixed(2)}`));
    return done([], true);
  }

  // Weak face boxes are often not faces at all: ignore them.
  const faces = dets.filter((d) => (d.label === 'FACE_FEMALE' || d.label === 'FACE_MALE') && d.score >= 0.5);
  // No possible woman (men only, objects): skip the segmenter, it is the slow part on CPU.
  const maybeWoman =
    faces.some((f) => f.label === 'FACE_FEMALE') ||
    dets.some((d) => FEMALE_BODY[d.label] != null && d.score >= FEMALE_BODY[d.label]!) ||
    (!faces.length && suggestive >= 0.2);
  if (!maybeWoman || anyMaleBody) {
    notes.push('kadın yok');
    return done([], false);
  }
  const skin = await skinMap(bmp);
  // Gender gate: NudeNet calls many men "female", so a woman's face also
  // needs long hair falling below the chin, or (tied-up hair) a confident
  // female chest box right under it.
  const womanFace = new Map<Det, boolean>();
  for (const f of faces) {
    const h = longHair(skin, f, W, H);
    const chest = dets.some(
      (d) => ((d.label === 'FEMALE_BREAST_COVERED' && d.score >= 0.65) || (d.label === 'FEMALE_BREAST_EXPOSED' && d.score >= 0.3)) && near(f, d, 3),
    );
    womanFace.set(f, f.label === 'FACE_FEMALE' && (h >= MIN_HAIR || (h >= 0.02 && chest)));
    notes.push(`yüz ${f.label === 'FACE_FEMALE' ? 'K' : 'E'} ${f.score.toFixed(2)} saç ${(h * 100).toFixed(0)}% → ${womanFace.get(f) ? 'kadın' : 'erkek'}`);
  }
  const nearestFace = (cx: number, cy: number): Det | undefined => {
    let best: Det | undefined;
    let bd = Infinity;
    for (const f of faces) {
      const d = Math.hypot((f.x + f.w / 2) / W - cx, ((f.y + f.h / 2) / H - cy) * 0.6);
      if (d < bd) {
        bd = d;
        best = f;
      }
    }
    return best;
  };
  const belongsToWoman = (cx: number, cy: number): boolean => {
    const f = nearestFace(cx, cy);
    return f ? womanFace.get(f)! : true;
  };

  // Is there a woman? A woman's face, a female body box that is not a man's,
  // or (no face at all) a suggestive picture.
  const bodyCues = dets.filter((d) => {
    const min = FEMALE_BODY[d.label];
    if (min == null || d.score < min || anyMaleBody) return false;
    return belongsToWoman((d.x + d.w / 2) / W, (d.y + d.h / 2) / H);
  });
  const women = [...womanFace.values()].some(Boolean) || bodyCues.length > 0 || (!faces.length && suggestive >= 0.2 && !anyMaleBody);
  notes.push(`kadın ${women ? 'var' : 'yok'} (beden ${bodyCues.length}, nsfw ${suggestive.toFixed(2)})`);
  if (!women) return done([], false);

  // Bare-skin areas on women: arms, legs, chest, midriff, back. A hand is
  // smaller than a face, a bare forearm or leg is bigger.
  const womanFaces = faces.filter((f) => womanFace.get(f));
  const faceArea = womanFaces.length ? Math.max(...womanFaces.map((f) => (f.w * f.h) / (W * H))) : 0;
  const minArea = Math.max(0.006, faceArea * 0.9);
  const areas: Region[] = [];
  let largest = 0;
  for (const p of skin.patches) {
    if (p.area < minArea) break;
    if (!belongsToWoman(p.x + p.w / 2, p.y + p.h / 2)) continue;
    areas.push({ x: p.x, y: p.y, w: p.w, h: p.h });
    largest = Math.max(largest, p.area);
    notes.push(`açık alan ${(p.area * 100).toFixed(1)}%`);
  }
  // Cleavage under a dress strap etc. that the skin patches can miss.
  for (const b of dets) {
    if (b.label !== 'FEMALE_BREAST_COVERED' || b.score < 0.35) continue;
    const z = grow(b, 0.1, 0.6, 0.1, 0);
    const share = skin.share(z.x / W, z.y / H, (z.x + z.w) / W, (z.y + z.h) / H);
    if (share >= 0.2 && belongsToWoman((b.x + b.w / 2) / W, (b.y + b.h / 2) / H)) {
      const g = grow(b, 0.25, 0.6, 0.25, 0.1);
      areas.push({ x: g.x / W, y: g.y / H, w: g.w / W, h: g.h / H });
      notes.push(`dekolte ten ${(share * 100).toFixed(0)}%`);
    }
  }
  // One small bare patch alone (a hand, a V-neck) is not worth a spot.
  if (areas.length === 1 && !notes.some((n) => n.startsWith('dekolte')) && largest < 0.025) areas.length = 0;
  const merged = mergeRegions(areas);
  const bare = faces.length && faces.some((f) => !womanFace.get(f)) ? 0 : skin.bareRatio;
  notes.push(`açık oran ${(bare * 100).toFixed(0)}%`);
  // Several bare areas (cleavage + midriff, arms + legs...) or mostly bare: hide it all.
  const whole = areas.length >= 2 || bare >= 0.35;
  return done(whole ? [] : merged, whole);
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
