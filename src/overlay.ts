// Regional blur: a blurred, grey-tinted patch shaped like the exposed skin,
// laid over an image or video. It lives in one fixed layer on top of the page
// (so it never changes the page's own layout) and uses backdrop-filter, so it
// works for cross-origin media too. The mask is small and scaled up smoothly.

import type { SkinMaskData } from './shared';

type Media = HTMLImageElement | HTMLVideoElement;

interface Entry {
  clip: HTMLDivElement;
  patch: HTMLDivElement;
  maskUrl: string;
}

let layer: HTMLDivElement | null = null;
const entries = new Map<Media, Entry>();
let raf = 0;
let hiddenAll = false;
const maskCanvas = document.createElement('canvas');

function ensureLayer(): HTMLDivElement {
  if (layer?.isConnected) return layer;
  layer = document.createElement('div');
  layer.setAttribute('data-saff-layer', '');
  layer.style.cssText =
    'position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden;contain:strict;';
  layer.style.display = hiddenAll ? 'none' : '';
  layerHost().appendChild(layer);
  return layer;
}

function maskToUrl(m: SkinMaskData): string {
  maskCanvas.width = m.w;
  maskCanvas.height = m.h;
  const ctx = maskCanvas.getContext('2d')!;
  const img = ctx.createImageData(m.w, m.h);
  const bytes = atob(m.data);
  for (let i = 0; i < bytes.length; i++) {
    img.data[i * 4 + 3] = bytes.charCodeAt(i); // only alpha matters for mask-image
  }
  ctx.putImageData(img, 0, 0);
  return maskCanvas.toDataURL('image/png');
}

/** Where the media's pixels actually land inside its box (object-fit aware). */
function contentRect(el: Media, box: DOMRect): { x: number; y: number; w: number; h: number } {
  const iw = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
  const ih = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
  const fit = getComputedStyle(el).objectFit || (el instanceof HTMLVideoElement ? 'contain' : 'fill');
  if (!iw || !ih || fit === 'fill') return { x: 0, y: 0, w: box.width, h: box.height };
  let s: number;
  if (fit === 'contain') s = Math.min(box.width / iw, box.height / ih);
  else if (fit === 'cover') s = Math.max(box.width / iw, box.height / ih);
  else if (fit === 'scale-down') s = Math.min(1, box.width / iw, box.height / ih);
  else s = 1; // none
  const w = iw * s;
  const h = ih * s;
  return { x: (box.width - w) / 2, y: (box.height - h) / 2, w, h };
}

function place(el: Media, e: Entry) {
  const box = el.getBoundingClientRect();
  if (!el.isConnected || box.width < 2 || box.height < 2) {
    e.clip.style.display = 'none';
    return;
  }
  e.clip.style.display = '';
  e.clip.style.transform = `translate(${box.left}px,${box.top}px)`;
  e.clip.style.width = `${box.width}px`;
  e.clip.style.height = `${box.height}px`;
  const c = contentRect(el, box);
  e.patch.style.transform = `translate(${c.x}px,${c.y}px)`;
  e.patch.style.width = `${c.w}px`;
  e.patch.style.height = `${c.h}px`;
}

function layerHost(): Element {
  // In fullscreen only the fullscreen element is drawn, so the layer must live inside it.
  const fs = document.fullscreenElement;
  return fs && !(fs instanceof HTMLVideoElement) ? fs : (document.body ?? document.documentElement);
}

function loop() {
  raf = 0;
  if (layer && layer.parentElement !== layerHost()) layerHost().appendChild(layer);
  for (const [el, e] of entries) {
    if (!el.isConnected) remove(el);
    else place(el, e);
  }
  if (entries.size) raf = requestAnimationFrame(loop);
}

/** Show (or update) the regional blur for one element. */
export function setMask(el: Media, m: SkinMaskData) {
  let e = entries.get(el);
  if (!e) {
    const clip = document.createElement('div');
    clip.style.cssText = 'position:absolute;left:0;top:0;overflow:hidden;will-change:transform;';
    const patch = document.createElement('div');
    patch.style.cssText =
      'position:absolute;left:0;top:0;will-change:transform;' +
      'backdrop-filter:blur(var(--saff-blur,28px)) saturate(.4);-webkit-backdrop-filter:blur(var(--saff-blur,28px));' +
      'background:rgba(120,120,120,.45);mask-size:100% 100%;-webkit-mask-size:100% 100%;mask-repeat:no-repeat;-webkit-mask-repeat:no-repeat;';
    clip.appendChild(patch);
    ensureLayer().appendChild(clip);
    e = { clip, patch, maskUrl: '' };
    entries.set(el, e);
  }
  const url = maskToUrl(m);
  if (url !== e.maskUrl) {
    e.maskUrl = url;
    e.patch.style.maskImage = `url(${url})`;
    e.patch.style.webkitMaskImage = `url(${url})`;
  }
  place(el, e);
  if (!raf) raf = requestAnimationFrame(loop);
}

export function remove(el: Media) {
  const e = entries.get(el);
  if (!e) return;
  e.clip.remove();
  entries.delete(el);
}

export function hasMask(el: Media): boolean {
  return entries.has(el);
}

export function setOverlaysHidden(hidden: boolean) {
  hiddenAll = hidden;
  if (layer) layer.style.display = hidden ? 'none' : '';
}

export function clearAll() {
  for (const el of [...entries.keys()]) remove(el);
  layer?.remove();
  layer = null;
}
