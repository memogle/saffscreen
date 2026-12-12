// Regional blur: soft, feathered ellipses of blur laid over parts of an image
// or video. Each patch is inserted right after the media element in the page,
// so it inherits the page's own clipping (rounded corners, carousels) and
// stacking: site controls drawn above the image stay above the blur. It is
// absolutely positioned and ignores the mouse, so it never changes layout or
// blocks clicks. backdrop-filter blurs whatever is underneath, so it works for
// cross-origin media too.

import type { Region } from './shared';

type Media = HTMLImageElement | HTMLVideoElement;

interface Entry {
  patch: HTMLElement;
  key: string;
}

const entries = new Map<Media, Entry>();
const ro = new ResizeObserver((items) => items.forEach((it) => reposition(it.target as Media)));
let timer = 0;
let hiddenAll = false;

function anchorOf(el: Media): Element {
  const p = el.parentElement;
  return p instanceof HTMLPictureElement ? p : el;
}

/** Where the media's pixels land inside its box (object-fit aware), in px. */
function contentRect(el: Media, box: DOMRect): { x: number; y: number; w: number; h: number } {
  const iw = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
  const ih = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
  const fit = getComputedStyle(el).objectFit || (el instanceof HTMLVideoElement ? 'contain' : 'fill');
  if (!iw || !ih || fit === 'fill') return { x: 0, y: 0, w: box.width, h: box.height };
  let s: number;
  if (fit === 'contain') s = Math.min(box.width / iw, box.height / ih);
  else if (fit === 'cover') s = Math.max(box.width / iw, box.height / ih);
  else if (fit === 'scale-down') s = Math.min(1, box.width / iw, box.height / ih);
  else s = 1;
  const w = iw * s;
  const h = ih * s;
  return { x: (box.width - w) / 2, y: (box.height - h) / 2, w, h };
}

function reposition(el: Media) {
  const e = entries.get(el);
  if (!e) return;
  if (!el.isConnected) return remove(el);
  // Keep the patch right after the media (frameworks may move nodes around).
  const anchor = anchorOf(el);
  if (e.patch.previousElementSibling !== anchor) anchor.after(e.patch);
  const box = el.getBoundingClientRect();
  if (box.width < 2 || box.height < 2 || hiddenAll) {
    e.patch.style.display = 'none';
    return;
  }
  e.patch.style.display = 'block';
  const c = contentRect(el, box);
  // Measure where (0,0) of the patch's containing block is, then offset.
  e.patch.style.left = '0px';
  e.patch.style.top = '0px';
  const origin = e.patch.getBoundingClientRect();
  e.patch.style.left = `${box.left + c.x - origin.left}px`;
  e.patch.style.top = `${box.top + c.y - origin.top}px`;
  e.patch.style.width = `${c.w}px`;
  e.patch.style.height = `${c.h}px`;
  const z = getComputedStyle(el).zIndex;
  e.patch.style.zIndex = z === 'auto' ? '' : z;
}

function tick() {
  timer = 0;
  for (const el of [...entries.keys()]) reposition(el);
  if (entries.size) timer = window.setTimeout(tick, 500);
}

function makeSpot(r: Region): HTMLElement {
  const spot = document.createElement('div');
  // Slightly larger than the region; the radial mask fades the edge out.
  const padX = r.w * 0.12;
  const padY = r.h * 0.12;
  spot.style.cssText =
    `position:absolute;left:${(r.x - padX) * 100}%;top:${(r.y - padY) * 100}%;` +
    `width:${(r.w + 2 * padX) * 100}%;height:${(r.h + 2 * padY) * 100}%;` +
    'backdrop-filter:blur(calc(var(--saff-blur,28px) * 1.2));-webkit-backdrop-filter:blur(calc(var(--saff-blur,28px) * 1.2));' +
    'mask-image:radial-gradient(closest-side,#000 55%,transparent 100%);-webkit-mask-image:radial-gradient(closest-side,#000 55%,transparent 100%);';
  return spot;
}

/** Show (or update) the soft blur spots for one element. An empty list removes them. */
export function setRegions(el: Media, regions: Region[]) {
  if (!regions.length) return remove(el);
  const key = regions.map((r) => [r.x, r.y, r.w, r.h].map((v) => v.toFixed(3)).join(',')).join(';');
  let e = entries.get(el);
  if (!e) {
    const patch = document.createElement('saff-patch');
    patch.setAttribute('aria-hidden', 'true');
    patch.style.cssText = 'position:absolute;display:block;pointer-events:none;overflow:hidden;margin:0;padding:0;border:0;';
    e = { patch, key: '' };
    entries.set(el, e);
    ro.observe(el);
  }
  if (e.key !== key) {
    e.key = key;
    e.patch.replaceChildren(...regions.map(makeSpot));
  }
  reposition(el);
  if (!timer) timer = window.setTimeout(tick, 500);
}

export function remove(el: Media) {
  const e = entries.get(el);
  if (!e) return;
  e.patch.remove();
  entries.delete(el);
  ro.unobserve(el);
}

export function hasRegions(el: Media): boolean {
  return entries.has(el);
}

export function setOverlaysHidden(hidden: boolean) {
  hiddenAll = hidden;
  for (const el of entries.keys()) reposition(el);
}

export function clearAll() {
  for (const el of [...entries.keys()]) remove(el);
}
