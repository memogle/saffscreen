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
const MIN_HAIR = 0.04;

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
    // Bottles, fruit and fabric can look like nudity to the detector: the box
    // must hold real bare skin.
    const sk = await skinMap(bmp);
    const real = explicit.filter((d) => sk.share(d.x / W, d.y / H, (d.x + d.w) / W, (d.y + d.h) / H) >= 0.2);
    notes.push(...explicit.map((d) => `${d.label} ${d.score.toFixed(2)}${real.includes(d) ? '' : ' (ten yok, yok sayıldı)'}`));
    if (real.length) return done([], true);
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
    // Tied-back hair shows no hair below the chin, so a confident female
    // body under the face also counts: a strong chest box, or two different
    // female-only boxes (chest + bikini bottom, ...). Men never get these
    // together; a man's chest alone reaches at most ~0.5.
    const body = dets.filter((d) => near(f, d, 6));
    const strongChest = body.some(
      (d) => (d.label === 'FEMALE_BREAST_COVERED' && d.score >= 0.65) || (d.label === 'FEMALE_BREAST_EXPOSED' && d.score >= 0.3),
    );
    const femaleKinds = new Set(
      body
        .filter(
          (d) =>
            (d.label === 'FEMALE_BREAST_COVERED' && d.score >= 0.4) ||
            (d.label === 'FEMALE_GENITALIA_COVERED' && d.score >= 0.4) ||
            (d.label === 'FEMALE_BREAST_EXPOSED' && d.score >= 0.3) ||
            (d.label === 'FEMALE_GENITALIA_EXPOSED' && d.score >= 0.3),
        )
        .map((d) => d.label),
    );
    // Bare shoulders around a chest box (strapless, off-shoulder, tied-up hair).
    const bareChest =
      body.some((d) => d.label === 'FEMALE_BREAST_COVERED' && d.score >= 0.45) &&
      body.some((d) => d.label === 'ARMPITS_EXPOSED' && d.score >= 0.4) &&
      f.score >= 0.75;
    const male = dets.some((d) => d.label === 'FACE_MALE' && d.score >= f.score - 0.1 && near(d, f, 0.6));
    womanFace.set(
      f,
      f.label === 'FACE_FEMALE' && !male && (h >= MIN_HAIR || ((f.score >= 0.7 && (strongChest || femaleKinds.size >= 2)) || bareChest)),
    );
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
    // A body box with no skin in or around it is usually an object.
    const z = grow(d, 0.3, 0.3, 0.3, 0.3);
    if (skin.share(z.x / W, z.y / H, (z.x + z.w) / W, (z.y + z.h) / H) < 0.12) return false;
    return belongsToWoman((d.x + d.w / 2) / W, (d.y + d.h / 2) / H);
  });
  const women = [...womanFace.values()].some(Boolean) || bodyCues.length > 0 || (!faces.length && suggestive >= 0.2 && !anyMaleBody);
  notes.push(`kadın ${women ? 'var' : 'yok'} (beden ${bodyCues.length}, nsfw ${suggestive.toFixed(2)})`);
  if (!women) return done([], false);

  // What counts (Mehmet's rule): cleavage, sleeveless/strappy tops, bare
  // midriff, miniskirts/shorts (bare thighs), swimwear, lingerie. A bare face,
  // hands, hair or forearms alone do not. Any one of these hides the picture.
  const reasons: string[] = [];
  const zone = (x0: number, y0: number, x1: number, y1: number) => skin.share(x0 / W, y0 / H, x1 / W, y1 / H);
  const pct = (v: number) => `${(v * 100).toFixed(0)}%`;

  // Body boxes that belong to a woman (or to a faceless body).
  const own = (d: Det) => belongsToWoman((d.x + d.w / 2) / W, (d.y + d.h / 2) / H) && !anyMaleBody;
  for (const d of dets) {
    if (!own(d)) continue;
    if (d.label === 'FEMALE_BREAST_COVERED' && d.score >= 0.35) {
      const z = grow(d, 0.1, 0.6, 0.1, 0);
      const sh = zone(z.x, z.y, z.x + z.w, z.y + z.h);
      if (sh >= 0.2) reasons.push(`dekolte (göğüs ${d.score.toFixed(2)}, ten ${pct(sh)})`);
    }
    if (d.label === 'BELLY_EXPOSED' && d.score >= 0.45) reasons.push(`açık göbek ${d.score.toFixed(2)}`);
    if (d.label === 'ARMPITS_EXPOSED' && d.score >= 0.45) {
      const z = grow(d, 0.3, 0.3, 0.3, 0.3);
      const sh = zone(z.x, z.y, z.x + z.w, z.y + z.h);
      if (sh >= 0.2) reasons.push(`sıfır kol (koltuk altı ${d.score.toFixed(2)})`);
    }
    if ((d.label === 'BUTTOCKS_COVERED' || d.label === 'FEMALE_GENITALIA_COVERED') && d.score >= 0.45) {
      const z = grow(d, 0.3, 0, 0.3, 0.6);
      const sh = zone(z.x, z.y, z.x + z.w, z.y + z.h);
      if (sh >= 0.3) reasons.push(`mayo / iç çamaşırı (ten ${pct(sh)})`);
    }
  }

  // Zones measured from each woman's face (a standing adult is ~7.5 heads tall).
  for (const f of faces) {
    if (!womanFace.get(f)) continue;
    const cx = f.x + f.w / 2;
    const fw = f.w;
    const fh = f.h;
    const top = f.y;
    const neck = zone(cx - 0.75 * fw, top + 1.25 * fh, cx + 0.75 * fw, top + 2.1 * fh);
    if (neck >= 0.4) reasons.push(`dekolte (boyun altı ten ${pct(neck)})`);
    const lShoulder = zone(cx - 1.9 * fw, top + 1.15 * fh, cx - 0.8 * fw, top + 1.9 * fh);
    const rShoulder = zone(cx + 0.8 * fw, top + 1.15 * fh, cx + 1.9 * fw, top + 1.9 * fh);
    if (Math.max(lShoulder, rShoulder) >= 0.45) reasons.push(`çıplak omuz (ten ${pct(Math.max(lShoulder, rShoulder))})`);
    const belly = zone(cx - 0.9 * fw, top + 2.9 * fh, cx + 0.9 * fw, top + 3.8 * fh);
    if (belly >= 0.45) reasons.push(`açık göbek (ten ${pct(belly)})`);
    // Thighs: hip to knee. Only when the picture shows that far down.
    // (NudeNet's face box is ~3/4 of a head: hips ~5, knees ~7.5 face boxes down.)
    if ((top + 5.6 * fh) / H < 0.97) {
      const thigh = zone(cx - 1.4 * fw, top + 5.2 * fh, cx + 1.4 * fw, Math.min(H, top + 7.4 * fh));
      notes.push(`uyluk ${pct(thigh)}`);
      if (thigh >= 0.3) reasons.push(`mini etek / şort (uyluk ten ${pct(thigh)})`);
    }
  }

  // Faceless body shots (product photos cut at the neck): use the body's box.
  if (!womanFaces().length && skin.person) {
    const p = skin.person;
    const band = (a: number, b: number) => skin.share(p.x, p.y + a * p.h, p.x + p.w, p.y + b * p.h);
    const upper = band(0, 0.3);
    const thighs = band(0.45, 0.72);
    if (thighs >= 0.3 && p.h >= 0.6) reasons.push(`mini etek / şort (yüzsüz, uyluk ten ${pct(thighs)})`);
    if (upper >= 0.4) reasons.push(`açık üst beden (yüzsüz, ten ${pct(upper)})`);
  }

  // The NSFW model is fairly sure this is suggestive and there is a woman: when unsure, cover.
  if (suggestive >= 0.55) reasons.push(`kışkırtıcı ${suggestive.toFixed(2)}`);
  if (skin.bareRatio >= 0.35 && (womanFaces().length > 0 || bodyCues.length > 0 || (!faces.length && suggestive >= 0.2)) && faces.every((f) => womanFace.get(f))) reasons.push(`çoğu açık (${pct(skin.bareRatio)})`);

  notes.push(reasons.length ? `UYGUNSUZ: ${reasons.join(', ')}` : 'uygun');
  return done([], reasons.length > 0);

  function womanFaces() {
    return faces.filter((f) => womanFace.get(f));
  }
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
