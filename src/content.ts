// Content script. content.css has already blurred every <img> and <video>
// before the first paint; this script decides which ones to un-blur.
//
// Work is kept small on purpose:
//  - only images near the viewport are classified (IntersectionObserver),
//  - tiny images (icons, avatars, spacers) are cleared without the model,
//  - verdicts are cached per URL, in this page and in the classifier,
//  - videos are sampled about once a second, only while visible and playing.

import { clearAll, remove as removeMask, setOverlaysHidden, setRegions, setSpotStyle } from './overlay';
import {
  getSettings,
  isUnsafe,
  normalizeHost,
  siteMatches,
  type ClassifyRequest,
  type ClassifyResponse,
  type ImageSource,
  type Scores,
  type RegionVerdict,
  type RegionsRequest,
  type RegionsResponse,
  type Settings,
} from './shared';

type Media = HTMLImageElement | HTMLVideoElement;
type State = 'safe' | 'nsfw' | 'shown';

interface Info {
  /** The image URL the current verdict belongs to. */
  src: string;
  scores?: Scores;
  busy: boolean;
  visible: boolean;
  /** Set by the context menu; the model never overrides it. */
  pinned?: 'shown' | 'nsfw';
  // video only
  nextAt: number;
  safeStreak: number;
  tainted?: boolean;
  // regional blur (videos)
  segAt: number;
  segBusy: boolean;
  segDone: boolean;
  slot: string;
  /** Regional passes in a row that found nothing (video). */
  emptyStreak: number;
}

const SIZE = 224;
const MIN_SIDE = 40; // smaller images are icons/avatars: not worth a model run
const MAX_INFLIGHT = 8;
const VIDEO_TICK_MS = 250;
const SHUTDOWN_EVENT = 'safekran:shutdown';
const SHADOW_EVENT = 'safekran:shadow';

// ---- One instance per frame (an extension update re-injects the script) ----

document.dispatchEvent(new CustomEvent(SHUTDOWN_EVENT));

let settings: Settings | null = null;
let paused = false;
let stopped = false;

const infos = new WeakMap<Media, Info>();
let slotSeq = 0;
const regionCache = new Map<string, RegionVerdict>();
const pageCache = new Map<string, Scores>();
const hidden = new Set<Media>();
const visibleVideos = new Set<HTMLVideoElement>();
const shadowStyles = new Set<HTMLStyleElement>();
let scanned = 0;
let inflight = 0;
const waiting: HTMLImageElement[] = [];

const root = document.documentElement;

function info(el: Media): Info {
  let i = infos.get(el);
  if (!i) {
    i = { src: '', busy: false, visible: false, nextAt: 0, safeStreak: 0, segAt: 0, segBusy: false, segDone: false, slot: String(++slotSeq), emptyStreak: 0 };
    infos.set(el, i);
  }
  return i;
}

function setState(el: Media, state: State | null) {
  if (state) el.dataset.saff = state;
  else delete el.dataset.saff;
  if (state === 'nsfw') hidden.add(el);
  else hidden.delete(el);
  if (state !== 'safe') removeMask(el);
  reportCount();
}

let countTimer = 0;
function reportCount() {
  if (window !== window.top || countTimer) return;
  countTimer = window.setTimeout(() => {
    countTimer = 0;
    send({ type: 'count', hidden: hidden.size });
  }, 400);
}

function send<T>(msg: object): Promise<T | undefined> {
  if (!chrome.runtime?.id) {
    shutdown(); // extension was reloaded or removed; this copy is orphaned
    return Promise.resolve(undefined);
  }
  return chrome.runtime.sendMessage(msg).catch(() => undefined);
}

function verdict(scores: Scores): State {
  return isUnsafe(scores, settings?.sensitivity ?? 'medium') ? 'nsfw' : 'safe';
}

/** Short, human-readable reason, kept on the element for troubleshooting (DevTools). */
function why(s: Scores): string {
  const pct = (v: number) => Math.round(v * 100);
  return `müstehcen ${pct(s.porn + s.hentai)}% · açık ${pct(s.sexy)}% · ten ${s.skin != null && s.skin >= 0 ? pct(s.skin) + '%' : '?'}`;
}

// ---- Pixel access ----

function srcOf(el: Media): string {
  return el.currentSrc || (el instanceof HTMLImageElement ? el.src : el.src) || '';
}

/** True when the page itself can read the pixels (no canvas taint). */
function likelyReadable(el: Media, src: string): boolean {
  if (src.startsWith('data:') || src.startsWith('blob:')) return true;
  if (el.crossOrigin != null) return true;
  try {
    return new URL(src, location.href).origin === location.origin;
  } catch {
    return false;
  }
}

/** Draws the element at 224x224 and returns a JPEG data URL, or null if tainted. */
async function snapshot(el: CanvasImageSource, w = SIZE, h = SIZE): Promise<string | null> {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;
  try {
    ctx.drawImage(el, 0, 0, w, h);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    return await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  } catch {
    return null; // SecurityError: cross-origin pixels
  }
}

/** Aspect-preserving snapshot for the region detector. */
function segSnapshot(el: Media, side: number): Promise<string | null> {
  const iw = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
  const ih = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
  if (!iw || !ih) return Promise.resolve(null);
  const k = Math.min(1, side / Math.max(iw, ih));
  return snapshot(el, Math.max(1, Math.round(iw * k)), Math.max(1, Math.round(ih * k)));
}

function wantsRegional(el: Media): boolean {
  if (!settings?.regional) return false;
  const r = el.getBoundingClientRect();
  return r.width >= 80 && r.height >= 80;
}

async function findRegions(req: Omit<RegionsRequest, 'type'>): Promise<RegionsResponse> {
  return (await send<RegionsResponse>({ type: 'regions', ...req })) ?? { ok: false, error: 'no response' };
}

function suggestive(sc?: Scores): number {
  return sc ? sc.sexy + sc.porn + sc.hentai : 0;
}

/** Applies a regional verdict: soft spots, or the whole picture hidden. */
function applyRegional(el: Media, v: RegionVerdict) {
  if (v.whole) {
    removeMask(el);
    el.dataset.saffWhy = `${el.dataset.saffWhy ?? ''} · kadında birden çok açık bölge`.replace(/^ · /, '');
  } else setRegions(el, v.regions);
}

/** Finds revealing regions in a cleared image. Returns null when it could not look. */
async function regionalImage(img: HTMLImageElement, src: string, readable: boolean): Promise<RegionVerdict | null> {
  let v = regionCache.get(src);
  if (v === undefined) {
    const hint = suggestive(info(img).scores);
    let res: RegionsResponse | null = null;
    if (readable) {
      const data = await segSnapshot(img, 640);
      if (data) res = await findRegions({ source: { kind: 'data', data, key: src.startsWith('blob:') ? undefined : src }, suggestive: hint });
    }
    if (!res && /^https?:/i.test(src)) res = await findRegions({ source: { kind: 'url', url: src }, suggestive: hint });
    if (!res?.ok) return null;
    img.dataset.saffRegions = res.debug || '-';
    v = { regions: res.regions, whole: res.whole };
    regionCache.set(src, v);
  }
  if (srcOf(img) === src) applyRegional(img, v);
  return v;
}

async function classify(source: ImageSource, priority: number): Promise<ClassifyResponse> {
  const req: ClassifyRequest = { type: 'classify', source, priority };
  return (await send<ClassifyResponse>(req)) ?? { ok: false, error: 'no response' };
}

// ---- Images ----

function isTiny(img: HTMLImageElement): boolean {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (Math.min(nw, nh) < MIN_SIDE) return true;
  const r = img.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.width < MIN_SIDE && r.height < MIN_SIDE;
}

function queueImage(img: HTMLImageElement) {
  if (paused || stopped) return;
  const i = info(img);
  if (i.busy || i.pinned) return;
  if (!img.complete) return; // the load listener calls back
  const src = srcOf(img);
  if (!src) return;
  if (i.src === src && img.dataset.saff) return; // already decided
  if (img.naturalWidth === 0) {
    // Broken or not-yet-decoded image: nothing to show, nothing to hide.
    setState(img, 'safe');
    return;
  }
  const cached = pageCache.get(src);
  if (cached && (!settings?.regional || regionCache.has(src) || verdict(cached) === 'nsfw' || (cached.skin ?? 1) < 0.03 || !wantsRegional(img))) {
    i.src = src;
    i.scores = cached;
    const rv = regionCache.get(src);
    const state = verdict(cached);
    if (rv && state === 'safe' && settings?.regional) {
      applyRegional(img, rv);
      setState(img, rv.whole ? 'nsfw' : 'safe');
    } else setState(img, state);
    return;
  }
  if (isTiny(img) || /\.svg(\?|#|$)/i.test(src) || src.startsWith('data:image/svg')) {
    i.src = src;
    setState(img, 'safe');
    return;
  }
  if (inflight >= MAX_INFLIGHT) {
    if (!waiting.includes(img)) waiting.push(img);
    return;
  }
  void runImage(img, src);
}

async function runImage(img: HTMLImageElement, src: string) {
  const i = info(img);
  i.busy = true;
  inflight++;
  try {
    const priority = i.visible ? 0 : 1;
    let res: ClassifyResponse | null = null;
    if (likelyReadable(img, src)) {
      const data = await snapshot(img);
      // Cache same-origin results by URL too, but not blob: URLs (single use).
      if (data) res = await classify({ kind: 'data', data, key: src.startsWith('blob:') ? undefined : src }, priority);
    }
    if (!res && /^https?:/i.test(src)) res = await classify({ kind: 'url', url: src }, priority);
    if (stopped) return;
    if (srcOf(img) !== src) return; // src changed meanwhile; a new pass follows

    i.src = src;
    scanned++;
    if (res?.ok) {
      pageCache.set(src, res.scores);
      i.scores = res.scores;
      img.dataset.saffWhy = why(res.scores);
      let state = verdict(res.scores);
      // Keep it fully blurred until any exposed skin has been masked.
      if (state === 'safe' && !i.pinned && wantsRegional(img) && (res.scores.skin ?? 1) >= 0.03) {
        const rv = await regionalImage(img, src, likelyReadable(img, src));
        if (stopped || srcOf(img) !== src) return;
        if (rv?.whole) state = 'nsfw';
      }
      if (!i.pinned) setState(img, state);
    } else if (res && !res.ok && res.error === 'busy') {
      i.src = ''; // retry when it scrolls into view again
    } else if (!i.pinned) {
      // Could not analyse (blocked download, decode error...): don't break the page.
      setState(img, 'safe');
      img.dataset.saffWhy = `incelenemedi: ${res && !res.ok ? res.error : 'yanıt yok'}`;
    }
  } finally {
    i.busy = false;
    inflight--;
    // The src changed while we were busy: its load event was ignored, so run again.
    if (!stopped && i.visible && img.complete && srcOf(img) !== src) queueImage(img);
    const next = waiting.shift();
    if (next) queueImage(next);
  }
}

// ---- Videos ----

function scheduleVideo(v: HTMLVideoElement, delay: number) {
  info(v).nextAt = performance.now() + delay;
}

async function sampleVideo(v: HTMLVideoElement) {
  const i = info(v);
  if (i.pinned) return;
  const r = v.getBoundingClientRect();
  if (r.width < MIN_SIDE * 2 || r.height < MIN_SIDE * 2) {
    if (!v.dataset.saff) setState(v, 'safe');
    scheduleVideo(v, 2000);
    return;
  }
  i.busy = true;
  try {
    let res: ClassifyResponse | undefined;
    if (!i.tainted) {
      const data = await snapshot(v);
      if (data) res = await classify({ kind: 'data', data }, 0);
      else i.tainted = true;
    }
    if (i.tainted) {
      // Cross-origin video without CORS: the only way to see its pixels is a
      // screenshot of the tab. A screenshot of a blurred video is useless, so
      // a video we already hid stays hidden (the menu can reveal it), and an
      // unchecked one is shown and watched instead of blocking it forever.
      if (v.dataset.saff === 'nsfw') return scheduleVideo(v, 3000);
      if (!v.dataset.saff) setState(v, 'safe');
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const x = Math.max(0, r.left);
      const y = Math.max(0, r.top);
      const w = Math.min(vw, r.right) - x;
      const h = Math.min(vh, r.bottom) - y;
      if (w < MIN_SIDE || h < MIN_SIDE || window !== window.top) return scheduleVideo(v, 2000);
      res = await classify({ kind: 'capture', rect: { x, y, w, h }, dpr: window.devicePixelRatio || 1 }, 0);
      if (res && !res.ok && res.error === 'throttled') return scheduleVideo(v, 600);
    }
    if (stopped || i.pinned) return;
    if (!res?.ok) {
      if (!v.dataset.saff) setState(v, 'safe');
      return scheduleVideo(v, 1500);
    }
    scanned++;
    i.scores = res.scores;
    const state = verdict(res.scores);
    if (state === 'nsfw') {
      i.safeStreak = 0;
      setState(v, 'nsfw');
    } else {
      i.safeStreak++;
      // Hide at once, but un-hide only after two clean frames in a row, so a
      // scene doesn't flicker back on a single lucky frame.
      if (v.dataset.saff !== 'nsfw' || i.safeStreak >= 2) {
        // With regional blur, look at the frame before un-blurring: mask
        // exposed skin, or keep it hidden when a woman shows several areas.
        if (!i.tainted && wantsRegional(v) && (!i.segDone || v.dataset.saff === 'nsfw')) {
          const whole = await sampleSeg(v);
          if (stopped || i.pinned) return;
          if (whole) return scheduleVideo(v, 400);
        }
        if (stopped || i.pinned) return;
        setState(v, 'safe');
        i.segAt = 0;
      }
    }
    const s = res.scores;
    const risky = s.porn + s.hentai + s.sexy;
    scheduleVideo(v, state === 'nsfw' || risky > 0.3 ? 600 : risky < 0.08 ? 1500 : 1000);
  } finally {
    i.busy = false;
  }
}

/**
 * Updates the regional blur of a playing video, as often as the model allows.
 * Spots follow the people as they move; they are only removed after a few
 * frames in a row with nothing found (the person left the frame). Returns
 * true when the frame should be hidden whole.
 */
async function sampleSeg(v: HTMLVideoElement): Promise<boolean> {
  const i = info(v);
  if (i.segBusy) return v.dataset.saff === 'nsfw';
  i.segBusy = true;
  try {
    const data = await segSnapshot(v, 640);
    if (!data) {
      i.tainted = true;
      return false;
    }
    const res = await findRegions({ source: { kind: 'data', data }, slot: i.slot, suggestive: suggestive(i.scores) });
    if (stopped || !res.ok) return v.dataset.saff === 'nsfw';
    i.segDone = true;
    v.dataset.saffRegions = res.debug || '-';
    if (!settings?.regional || i.pinned) {
      setRegions(v, []);
      return false;
    }
    if (res.whole) {
      i.emptyStreak = 0;
      i.safeStreak = 0;
      removeMask(v);
      setState(v, 'nsfw');
      return true;
    }
    if (res.regions.length) {
      i.emptyStreak = 0;
      setRegions(v, res.regions);
    } else if (++i.emptyStreak >= 3) setRegions(v, []);
    return false;
  } finally {
    i.segBusy = false;
    // Paused: one update until the next seek/play. Playing: as fast as the model allows.
    i.segAt = v.paused ? Infinity : performance.now() + 30;
  }
}

let videoTimer = 0;
function videoTick() {
  videoTimer = 0;
  if (paused || stopped || !visibleVideos.size) return;
  if (!document.hidden) {
    const now = performance.now();
    for (const v of visibleVideos) {
      if (!v.isConnected) {
        visibleVideos.delete(v);
        continue;
      }
      const i = info(v);
      if (v.readyState < 2) continue; // no frame yet
      if (settings?.regional && v.dataset.saff === 'safe' && !i.tainted && !i.segBusy && now >= i.segAt && wantsRegional(v)) void sampleSeg(v);
      if (i.busy || i.pinned || now < i.nextAt) continue;
      // A paused video only needs a look when its frame changes (seek/play).
      if (v.paused && v.dataset.saff && i.nextAt !== 0) continue;
      void sampleVideo(v);
    }
  }
  videoTimer = window.setTimeout(videoTick, settings?.regional ? 60 : VIDEO_TICK_MS);
}
function startVideoLoop() {
  if (!videoTimer) videoTimer = window.setTimeout(videoTick, 0);
}

function onVideoEvent(e: Event) {
  const v = e.target;
  if (!(v instanceof HTMLVideoElement)) return;
  if (e.type === 'emptied') {
    // New source: start over (hidden until the first frame is checked).
    const i = info(v);
    i.tainted = undefined;
    i.safeStreak = 0;
    i.segDone = false;
    if (!i.pinned) setState(v, null);
  }
  info(v).nextAt = 0; // check this frame now
  info(v).segAt = 0;
  startVideoLoop();
}

// ---- Discovery ----

const io = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const el = e.target as Media;
      info(el).visible = e.isIntersecting;
      if (el instanceof HTMLVideoElement) {
        if (e.isIntersecting) {
          visibleVideos.add(el);
          startVideoLoop();
        } else visibleVideos.delete(el);
      } else if (e.isIntersecting) {
        queueImage(el);
      }
    }
  },
  { rootMargin: '600px 0px' },
);

function track(el: Element) {
  if (el instanceof HTMLImageElement || el instanceof HTMLVideoElement) {
    if (!infos.has(el)) {
      info(el);
      io.observe(el);
    }
  }
}

function shadowOf(el: Element): ShadowRoot | null {
  if (el.shadowRoot) return el.shadowRoot;
  // chrome.dom also reaches closed shadow roots, but it only accepts HTML
  // elements (SVG etc. throw) and throws on some others, so guard it.
  if (!(el instanceof HTMLElement) || !chrome.dom?.openOrClosedShadowRoot) return null;
  try {
    return (chrome.dom.openOrClosedShadowRoot(el) as ShadowRoot | null) ?? null;
  } catch {
    return null;
  }
}

function scan(node: ParentNode) {
  node.querySelectorAll('img,video').forEach(track);
  // Components with their own (already populated) shadow roots inside this subtree.
  const walker = document.createTreeWalker(node as Node, NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const sr = (n as Element).shadowRoot; // closed roots arrive via the attachShadow hook
    if (sr) watchShadow(sr);
  }
}

function onMutations(records: MutationRecord[]) {
  for (const m of records) {
    if (m.type === 'attributes') {
      const el = m.target as Media;
      // New src: hide again right now (before it loads), re-check after load.
      const i = infos.get(el);
      if (i && !i.pinned && srcOf(el) !== i.src) setState(el, null);
      continue;
    }
    m.addedNodes.forEach((n) => {
      if (n.nodeType !== 1) return;
      const el = n as Element;
      track(el);
      if (el.shadowRoot) watchShadow(el.shadowRoot);
      if (el.firstElementChild) scan(el);
    });
  }
}

const mo = new MutationObserver(onMutations);
const MO_OPTS: MutationObserverInit = { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset'] };

/** Open shadow roots don't see page CSS, so give them their own copy of the blur rule. */
const watchedShadows = new WeakSet<ShadowRoot>();
function watchShadow(sr: ShadowRoot) {
  if (watchedShadows.has(sr)) return;
  watchedShadows.add(sr);
  const style = document.createElement('style');
  style.dataset.saff = '';
  style.textContent =
    'img:not([data-saff="safe"]):not([data-saff="shown"]),video:not([data-saff="safe"]):not([data-saff="shown"]){filter:blur(var(--saff-blur,28px))!important}';
  style.disabled = paused;
  sr.prepend(style);
  shadowStyles.add(style);
  scan(sr);
  mo.observe(sr, MO_OPTS);
}

/** shadow-hook.js (main world) reports shadow roots attached after insertion. */
function onShadowAttached(e: Event) {
  const host = e.target;
  if (host instanceof Element) {
    const sr = shadowOf(host);
    if (sr) watchShadow(sr);
  }
}

function onLoad(e: Event) {
  const el = e.target;
  if (el instanceof HTMLImageElement) {
    track(el);
    const i = info(el);
    if (!i.pinned && i.src && srcOf(el) !== i.src) setState(el, null);
    if (i.visible) queueImage(el);
  }
}

function onError(e: Event) {
  const el = e.target;
  if (el instanceof HTMLImageElement && !info(el).pinned) setState(el, 'safe');
}

// ---- Context menu (reveal / hide one element) ----

let lastContextTarget: Media | null = null;
function onContextMenu(e: MouseEvent) {
  const path = e.composedPath();
  lastContextTarget = (path.find((n) => n instanceof HTMLImageElement || n instanceof HTMLVideoElement) as Media) ?? null;
  if (!lastContextTarget) {
    // Overlays often sit on top of the media; look underneath the pointer.
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      if (el instanceof HTMLImageElement || el instanceof HTMLVideoElement) {
        lastContextTarget = el;
        break;
      }
    }
  }
}

/** Alt + click toggles one image/video between shown and hidden. */
function onClick(e: MouseEvent) {
  if (!e.altKey || paused) return;
  const el = e.composedPath().find((n) => n instanceof HTMLImageElement || n instanceof HTMLVideoElement) as Media | undefined;
  if (!el) return;
  e.preventDefault();
  e.stopPropagation();
  const state = el.dataset.saff === 'safe' || el.dataset.saff === 'shown' ? 'nsfw' : 'shown';
  info(el).pinned = state;
  setState(el, state);
}

function findBySrc(src: string): Media | null {
  for (const el of document.querySelectorAll<Media>('img,video')) if (srcOf(el) === src) return el;
  return null;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (stopped) return false;
  if (msg?.type === 'reveal' || msg?.type === 'hide') {
    const el = lastContextTarget ?? (msg.srcUrl ? findBySrc(msg.srcUrl) : null);
    if (el) {
      const state = msg.type === 'reveal' ? 'shown' : 'nsfw';
      info(el).pinned = state;
      setState(el, state);
    }
    return false;
  }
  if (msg?.type === 'stats') {
    sendResponse({ scanned, hidden: hidden.size });
    return false;
  }
  return false;
});

// ---- Settings ----

function applySettings(s: Settings) {
  const prev = settings;
  settings = s;
  const host = normalizeHost(location.hostname);
  const off = !s.enabled || s.disabledSites.some((site) => siteMatches(host, site));
  root.style.setProperty('--saff-blur', `${s.blur}px`);
  setSpotStyle(s.spotScale, s.feather);
  setPaused(off);
  if (prev && prev.regional !== s.regional) {
    if (!s.regional) clearAll();
    else {
      // Re-run visible images through the (cached) pipeline to add masks.
      document.querySelectorAll<Media>('img,video').forEach((el) => {
        const i = infos.get(el);
        if (!i || i.pinned) return;
        i.segDone = false;
        i.segAt = 0;
        if (el instanceof HTMLImageElement && el.dataset.saff === 'safe') {
          i.src = '';
          if (i.visible) queueImage(el);
        }
      });
    }
  }
  // Sensitivity changed: re-decide everything we already scored, no model run needed.
  if (prev && prev.sensitivity !== s.sensitivity) {
    for (const el of document.querySelectorAll<Media>('img,video')) {
      const i = infos.get(el);
      if (!i?.scores || i.pinned) continue;
      const state = verdict(i.scores);
      setState(el, state === 'safe' && s.regional && regionCache.get(i.src)?.whole ? 'nsfw' : state);
    }
  }
}

function setPaused(p: boolean) {
  paused = p;
  if (p) root.setAttribute('data-saff-off', '');
  else root.removeAttribute('data-saff-off');
  shadowStyles.forEach((s) => (s.disabled = p));
  setOverlaysHidden(p);
  if (!p) {
    document.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      if (info(img).visible) queueImage(img);
    });
    startVideoLoop();
  }
}

function onStorage(changes: Record<string, chrome.storage.StorageChange>, area: string) {
  if (area !== 'sync' || !settings) return;
  const next = { ...settings };
  for (const [k, c] of Object.entries(changes)) (next as Record<string, unknown>)[k] = c.newValue;
  applySettings(next);
}

// ---- Start / stop ----

function shutdown() {
  if (stopped) return;
  stopped = true;
  mo.disconnect();
  io.disconnect();
  clearTimeout(videoTimer);
  clearAll();
  document.removeEventListener('load', onLoad, true);
  document.removeEventListener('error', onError, true);
  document.removeEventListener('contextmenu', onContextMenu, true);
  document.removeEventListener('click', onClick, true);
  document.removeEventListener(SHUTDOWN_EVENT, shutdown);
  document.removeEventListener(SHADOW_EVENT, onShadowAttached, true);
  for (const t of ['loadeddata', 'seeked', 'playing', 'emptied']) document.removeEventListener(t, onVideoEvent, true);
  try {
    chrome.storage.onChanged.removeListener(onStorage);
  } catch {
    // ignored: the extension context is already gone
  }
}

function start() {
  if (!root) return;
  document.addEventListener(SHUTDOWN_EVENT, shutdown);
  document.addEventListener(SHADOW_EVENT, onShadowAttached, true);
  document.addEventListener('load', onLoad, true);
  document.addEventListener('error', onError, true);
  document.addEventListener('contextmenu', onContextMenu, true);
  document.addEventListener('click', onClick, true);
  for (const t of ['loadeddata', 'seeked', 'playing', 'emptied']) document.addEventListener(t, onVideoEvent, true);
  mo.observe(document, MO_OPTS);
  scan(document);
  chrome.storage.onChanged.addListener(onStorage);
  getSettings().then(applySettings, () => {});
}

start();
