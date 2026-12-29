// Runs the NSFW classifier. This is a hidden extension page (offscreen
// document), so it has WebGL for fast inference and can fetch cross-origin
// images with the extension's host permission. Nothing leaves the device.

import './quiet-logs';
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-webgl';
import '@tensorflow/tfjs-backend-cpu';
import { setWasmPaths } from '@tensorflow/tfjs-backend-wasm';
import { loadGraphModel, type GraphModel } from '@tensorflow/tfjs-converter';
import { CLASS_ORDER, type ClassifyResponse, type OffscreenClassify, type OffscreenRegions, type Region, type RegionsResponse, type Scores } from './shared';
import { getSegmenter } from './segmenter';
import { detectorBackend, getDetector, revealingRegions, type Revealing } from './detector';
import { softwareGL } from './gpu';

const SIZE = 224;
const MODEL_URL = chrome.runtime.getURL('models/mobilenet_v2_mid/model.json');
/** On WebGL, batches are padded to a few fixed sizes so few shader variants get compiled. */
let batchSizes = [1, 4, 8];
const MAX_QUEUE = 200;
const CACHE_LIMIT = 4000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_BYTES = 20 * 1024 * 1024;

const SAFE: Scores = { drawing: 0, hentai: 0, neutral: 1, porn: 0, sexy: 0, skin: 0 };

let modelPromise: Promise<GraphModel> | null = null;

async function tryBackend(name: string): Promise<boolean> {
  try {
    return (await tf.setBackend(name)) && tf.getBackend() === name;
  } catch {
    return false;
  }
}

async function timeOne(model: GraphModel): Promise<number> {
  const t = performance.now();
  const out = tf.tidy(() => model.predict(tf.zeros([1, SIZE, SIZE, 3])) as tf.Tensor);
  await out.data();
  out.dispose();
  return performance.now() - t;
}

async function initModel(): Promise<GraphModel> {
  setWasmPaths(chrome.runtime.getURL('wasm/'));
  // Threaded WASM spawns blob: workers, which the extension CSP forbids.
  tf.env().set('WASM_HAS_MULTITHREAD_SUPPORT', false);

  // GPU (WebGL) when there is a real one; otherwise SIMD WebAssembly, which is
  // ~6x faster than WebGL emulated on the CPU. Plain JS cpu is the last resort.
  const forced = process.env.SAFF_BACKEND; // build-time override, 'auto' by default
  const auto = forced === 'auto';
  const order = !auto ? [forced, 'wasm', 'cpu'] : softwareGL() ? ['wasm', 'webgl', 'cpu'] : ['webgl', 'wasm', 'cpu'];
  let model: GraphModel | null = null;
  for (const name of order) {
    if (!(await tryBackend(name))) continue;
    try {
      model = model ?? (await loadGraphModel(MODEL_URL));
      await timeOne(model); // warm-up (compiles shaders / wasm kernels)
      if (auto && name === 'webgl') {
        // A weak or blocklisted GPU can be slower than WASM; measure and switch.
        await timeOne(model);
        const gpu = await timeOne(model);
        if (gpu > 60 && (await tryBackend('wasm'))) {
          await timeOne(model);
          const cpu = await timeOne(model);
          if (cpu >= gpu) await tryBackend('webgl');
        }
      }
      break;
    } catch (e) {
      console.warn(`[SafEkran] backend ${name} failed`, e);
    }
  }
  if (!model) throw new Error('no usable backend');
  batchSizes = tf.getBackend() === 'webgl' ? [1, 4, 8] : [1, 2, 3, 4];
  console.info(`[SafEkran] model ready on ${tf.getBackend()}`);
  return model;
}

function getModel(): Promise<GraphModel> {
  if (!modelPromise) {
    modelPromise = initModel().catch((e) => {
      modelPromise = null;
      throw e;
    });
  }
  return modelPromise;
}

// ---- Result cache (LRU via Map insertion order) ----

const cache = new Map<string, Scores>();
function cacheGet(key: string): Scores | undefined {
  const v = cache.get(key);
  if (v) {
    cache.delete(key);
    cache.set(key, v);
  }
  return v;
}
function cacheSet(key: string, v: Scores) {
  cache.set(key, v);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
}

// ---- Decoding ----

async function fetchBlob(src: string): Promise<Blob> {
  const res = await fetch(src, {
    credentials: 'include',
    cache: 'force-cache',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  if (blob.size > MAX_BYTES) throw new Error('too large');
  return blob;
}

async function decode(job: OffscreenClassify): Promise<ImageBitmap | 'skip'> {
  const blob = await fetchBlob(job.src);
  // Vector graphics are icons/logos in practice and can't be decoded here.
  if (blob.type.includes('svg')) return 'skip';
  const opts: ImageBitmapOptions = { resizeWidth: SIZE, resizeHeight: SIZE, resizeQuality: 'medium' };
  if (job.crop) {
    const { x, y, w, h } = job.crop;
    return createImageBitmap(blob, Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)), opts);
  }
  return createImageBitmap(blob, opts);
}

// ---- Skin-tone share (a cheap sanity check on the model's verdict) ----

const probe = new OffscreenCanvas(64, 64);
const probeCtx = probe.getContext('2d', { willReadFrequently: true })!;

function skinStats(bmp: ImageBitmap): { skin: number; gray: boolean } {
  probeCtx.drawImage(bmp, 0, 0, 64, 64);
  const d = probeCtx.getImageData(0, 0, 64, 64).data;
  let skin = 0;
  let chroma = 0;
  const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    chroma += Math.abs(cb - 128) + Math.abs(cr - 128);
    if (y > 40 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173) skin++;
  }
  return { skin: skin / n, gray: chroma / n < 8 };
}

// ---- Batched inference queue ----

interface Job {
  req: OffscreenClassify;
  resolve: (r: ClassifyResponse) => void;
}

const queue: Job[] = [];
const inflight = new Map<string, Promise<ClassifyResponse>>();
let running = false;

function enqueue(req: OffscreenClassify): Promise<ClassifyResponse> {
  if (req.key) {
    const hit = cacheGet(req.key);
    if (hit) return Promise.resolve({ ok: true, scores: hit, cached: true });
    const pending = inflight.get(req.key);
    if (pending) return pending;
  }
  const p = new Promise<ClassifyResponse>((resolve) => {
    queue.push({ req, resolve });
    // Under heavy load drop the lowest-priority (furthest from view) work.
    if (queue.length > MAX_QUEUE) {
      queue.sort((a, b) => a.req.priority - b.req.priority);
      queue.pop()!.resolve({ ok: false, error: 'busy' });
    }
    void pump();
  });
  if (req.key) {
    inflight.set(req.key, p);
    void p.finally(() => inflight.delete(req.key));
  }
  return p;
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      queue.sort((a, b) => a.req.priority - b.req.priority);
      const batch = queue.splice(0, batchSizes[batchSizes.length - 1]);
      await runBatch(batch);
    }
  } finally {
    running = false;
  }
}

async function runBatch(batch: Job[]) {
  let model: GraphModel;
  try {
    model = await getModel();
  } catch (e) {
    for (const j of batch) j.resolve({ ok: false, error: `model: ${String(e)}` });
    return;
  }

  const decoded = await Promise.all(
    batch.map((j) =>
      decode(j.req).then(
        (b) => b,
        (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
      ),
    ),
  );

  const ready: { job: Job; bmp: ImageBitmap }[] = [];
  decoded.forEach((d, i) => {
    const job = batch[i];
    if (d === 'skip') {
      if (job.req.key) cacheSet(job.req.key, SAFE);
      job.resolve({ ok: true, scores: SAFE });
    } else if (d instanceof Error) {
      job.resolve({ ok: false, error: d.message });
    } else {
      ready.push({ job, bmp: d });
    }
  });
  if (!ready.length) return;

  const stats = ready.map((r) => skinStats(r.bmp));
  const padded = batchSizes.find((n) => n >= ready.length) ?? ready.length;
  let probs: Float32Array;
  try {
    const out = tf.tidy(() => {
      const imgs = ready.map((r) => tf.browser.fromPixels(r.bmp));
      while (imgs.length < padded) imgs.push(tf.zeros([SIZE, SIZE, 3], 'int32'));
      const input = tf.div(tf.cast(tf.stack(imgs), 'float32'), 255);
      return model.predict(input) as tf.Tensor;
    });
    probs = (await out.data()) as Float32Array;
    out.dispose();
  } catch (e) {
    for (const r of ready) r.job.resolve({ ok: false, error: `infer: ${String(e)}` });
    return;
  } finally {
    for (const r of ready) r.bmp.close();
  }

  ready.forEach((r, i) => {
    const s = { ...stats[i] } as Scores;
    CLASS_ORDER.forEach((c, k) => (s[c] = probs[i * CLASS_ORDER.length + k]));
    if (r.job.req.key) cacheSet(r.job.req.key, s);
    r.job.resolve({ ok: true, scores: s });
  });
}

// ---- Revealing regions (regional blur) ----

const regionCache = new Map<string, { regions: Region[]; whole: boolean; debug: string }>();
let regionChain: Promise<unknown> = Promise.resolve();
/** For video frames only the newest request per slot matters. */
const latestSlot = new Map<string, number>();
let regionSeq = 0;

/** NSFW scores for a bitmap (one picture, outside the batch queue). */
async function quickScores(bmp: ImageBitmap): Promise<Scores> {
  const model = await getModel();
  const small = await createImageBitmap(bmp, { resizeWidth: SIZE, resizeHeight: SIZE, resizeQuality: 'medium' });
  try {
    const s = { ...skinStats(small) } as Scores;
    const out = tf.tidy(() => model.predict(tf.div(tf.cast(tf.stack([tf.browser.fromPixels(small)]), 'float32'), 255)) as tf.Tensor);
    const p = (await out.data()) as Float32Array;
    out.dispose();
    CLASS_ORDER.forEach((c, k) => (s[c] = p[k]));
    return s;
  } finally {
    small.close();
  }
}

/**
 * Campaign banners and collages put several small photos in one wide (or
 * tall) picture. Squeezed to the model's input size the people become tiny
 * and the picture as a whole looks harmless, so look at overlapping square
 * tiles too. The first revealing tile hides the whole picture.
 */
async function checkTiles(bmp: ImageBitmap, full: Revealing): Promise<Revealing> {
  const W = bmp.width;
  const H = bmp.height;
  const side = Math.min(W, H);
  const long = Math.max(W, H);
  if (long / side < 1.8 || side < 120) return full;
  const n = Math.min(6, Math.ceil((long - side) / (side / 2)) + 1);
  const step = (long - side) / Math.max(1, n - 1);
  const notes = [full.debug];
  for (let k = 0; k < n; k++) {
    const off = Math.round(k * step);
    const tile = await createImageBitmap(bmp, W > H ? off : 0, W > H ? 0 : off, side, side);
    try {
      const sc = await quickScores(tile);
      const explicit = sc.porn + sc.hentai;
      const sugg = sc.sexy + explicit;
      if ((sc.skin ?? 1) >= 0.04 && (explicit >= 0.45 || sc.sexy >= 0.75)) {
        notes.push(`parça ${k + 1}/${n}: müstehcen ${(sugg * 100).toFixed(0)}%`);
        return { regions: [], whole: true, debug: notes.join(' ‖ ') };
      }
      const r = await revealingRegions(tile, sugg);
      if (r.whole) {
        notes.push(`parça ${k + 1}/${n}: ${r.debug}`);
        return { regions: [], whole: true, debug: notes.join(' ‖ ') };
      }
    } finally {
      tile.close();
    }
  }
  notes.push(`${n} parça temiz`);
  return { ...full, debug: notes.join(' ‖ ') };
}

async function regions(req: OffscreenRegions): Promise<RegionsResponse> {
  if (req.key) {
    const hit = regionCache.get(req.key);
    if (hit) return { ok: true, ...hit };
  }
  const seq = ++regionSeq;
  if (req.slot) latestSlot.set(req.slot, seq);
  const run = regionChain.then(async (): Promise<RegionsResponse> => {
    if (req.slot && latestSlot.get(req.slot) !== seq) return { ok: false, error: 'stale' };
    const blob = await fetchBlob(req.src);
    if (blob.type.includes('svg')) return { ok: true, regions: [], whole: false };
    const bmp = await createImageBitmap(blob);
    try {
      let r = await revealingRegions(bmp, req.suggestive ?? 0, !!req.slot);
      if (!r.whole && !req.slot) r = await checkTiles(bmp, r);
      if (req.key) {
        regionCache.set(req.key, r);
        if (regionCache.size > 2000) regionCache.delete(regionCache.keys().next().value!);
      }
      return { ok: true, ...r };
    } finally {
      bmp.close();
    }
  });
  regionChain = run.catch(() => undefined);
  return run.catch((e) => ({ ok: false, error: String(e) }));
}

chrome.runtime.onMessage.addListener((msg: OffscreenClassify | OffscreenRegions | { target: 'offscreen'; type: 'ping' }, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  if (msg.type === 'ping') {
    getModel().then(
      () => sendResponse({ ok: true, backend: tf.getBackend(), detector: detectorBackend }),
      (e) => sendResponse({ ok: false, error: String(e) }),
    );
    return true;
  }
  if (msg.type === 'classify') {
    enqueue(msg).then(sendResponse);
    return true;
  }
  if (msg.type === 'regions') {
    regions(msg).then(sendResponse);
    return true;
  }
  return false;
});

void getModel()
  .then(() => Promise.all([getDetector(), getSegmenter()]))
  .catch(() => {});
