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
  regions: Region[];
}

/** User settings: how much bigger than the found region a spot is, and how soft its edge. */
let scale = 1.4;
let feather = 45; // 0 = hard edge, 100 = all fade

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

function placeSpot(spot: HTMLElement, r: Region) {
  // Grow the region around its centre; the radial mask fades the edge out,
  // so a bigger fade needs a bigger spot to still cover the middle.
  const k = scale * (1 + feather / 250);
  const w = r.w * k;
  const h = r.h * k;
  spot.style.left = `${(r.x + r.w / 2 - w / 2) * 100}%`;
  spot.style.top = `${(r.y + r.h / 2 - h / 2) * 100}%`;
  spot.style.width = `${w * 100}%`;
  spot.style.height = `${h * 100}%`;
  const solid = Math.max(5, 90 - feather * 0.85);
  const mask = `radial-gradient(closest-side,#000 ${solid}%,transparent 100%)`;
  spot.style.maskImage = mask;
  spot.style.setProperty('-webkit-mask-image', mask);
}

function makeSpot(r: Region): HTMLElement {
  const spot = document.createElement('div');
  spot.style.cssText =
    'position:absolute;' +
    'backdrop-filter:blur(calc(var(--saff-blur,28px) * 1.2));-webkit-backdrop-filter:blur(calc(var(--saff-blur,28px) * 1.2));' +
    // Video: glide to the new place instead of jumping.
    'transition:left .25s linear,top .25s linear,width .25s linear,height .25s linear;';
  placeSpot(spot, r);
  return spot;
}

function render(e: Entry) {
  const spots = [...e.patch.children] as HTMLElement[];
  if (spots.length === e.regions.length) e.regions.forEach((r, i) => placeSpot(spots[i], r));
  else e.patch.replaceChildren(...e.regions.map(makeSpot));
}

/** Show (or update) the soft blur spots for one element. An empty list removes them. */
export function setRegions(el: Media, regions: Region[]) {
  if (!regions.length) return remove(el);
  let e = entries.get(el);
  if (!e) {
    const patch = document.createElement('saff-patch');
    patch.setAttribute('aria-hidden', 'true');
    patch.style.cssText = 'position:absolute;display:block;pointer-events:none;overflow:hidden;margin:0;padding:0;border:0;';
    e = { patch, regions: [] };
    entries.set(el, e);
    ro.observe(el);
  }
  // Keep each spot on the nearest new region, so moving people glide.
  const next = e.regions.length === regions.length ? matchOrder(e.regions, regions) : regions;
  e.regions = next;
  render(e);
  reposition(el);
  if (!timer) timer = window.setTimeout(tick, 500);
}

function matchOrder(prev: Region[], next: Region[]): Region[] {
  const left = [...next];
  return prev.map((p) => {
    let bi = 0;
    let bd = Infinity;
    left.forEach((n, i) => {
      const d = Math.hypot(n.x + n.w / 2 - p.x - p.w / 2, n.y + n.h / 2 - p.y - p.h / 2);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    });
    return left.splice(bi, 1)[0];
  });
}

/** Spot size (1 = the found region) and edge softness (0..100). */
export function setSpotStyle(nextScale: number, nextFeather: number) {
  if (nextScale === scale && nextFeather === feather) return;
  scale = nextScale;
  feather = nextFeather;
  for (const e of entries.values()) render(e);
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
