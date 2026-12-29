// End-to-end check: loads dist/ into Chromium, opens a test page with
// same-origin images, cross-origin images, lazy images, an icon and a video,
// and reports what the extension decided and how fast.
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { join, resolve, extname } from 'node:path';
import { tmpdir } from 'node:os';

// Uses the project's playwright if installed, else a global one (NODE_PATH).
const { chromium } = await import('playwright').catch(() => createRequire(import.meta.url)('playwright'));

const FIX = resolve('test/fixtures');
// Optional, git-ignored: test/private/regional.jpg (a woman with one revealing
// area, e.g. cleavage: gets a soft patch) and test/private/whole.jpg (a woman
// with several bare areas: hidden whole). Real-world samples stay out of git.
const PRIV = resolve('test/private');
const hasPriv = existsSync(join(PRIV, 'regional.jpg'));
const EXT = resolve('dist');
const TYPES = { '.jpg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4', '.html': 'text/html' };

function serve(port, routes = {}) {
  return new Promise((ok) => {
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname in routes) {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(routes[url.pathname]);
      }
      const base = url.pathname.startsWith('/private/') ? resolve('test') : FIX;
      const file = join(base, url.pathname);
      if (!file.startsWith(base) || !existsSync(file)) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
      res.end(readFileSync(file));
    });
    srv.listen(port, '127.0.0.1', () => ok(srv));
  });
}

const A = 'http://127.0.0.1:8701';
const B = 'http://localhost:8702'; // different origin
const imgs = ['beach', 'sculpture', 'shop', 'summer'];
const page = `<!doctype html><meta charset=utf-8><title>SafEkran test</title>
<style>img,video{width:180px;margin:4px;vertical-align:top}</style>
<h1>SafEkran test</h1>
<img id=icon src="${A}/summer.jpg?icon" style="width:24px;height:24px">
${imgs.map((n) => `<img id="same-${n}" src="${A}/${n}.jpg">`).join('\n')}
${imgs.map((n) => `<img id="cross-${n}" src="${B}/${n}.jpg">`).join('\n')}
<video id=vid src="${A}/clip.mp4" muted autoplay loop playsinline></video>
<video id=vid2 src="${A}/people.mp4" muted autoplay loop playsinline></video>
${hasPriv ? `<img id=regional src="${A}/private/regional.jpg" style="width:360px"><img id=whole src="${A}/private/whole.jpg" style="width:360px">` : ''}
<div style="height:4000px"></div>
<img id=lazy src="${A}/beach.jpg?lazy">
`;

const srvA = await serve(8701, { '/': page, '/favicon.ico': '' });
const srvB = await serve(8702);
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'saff-')), {
  headless: true,
  channel: 'chromium', // full Chromium in new headless mode: supports extensions
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});

const errors = [];
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
sw.on('console', (m) => m.type() === 'error' && errors.push(`[sw] ${m.text()}`));

// Wait until the dynamic content script is registered.
for (let i = 0; i < 50; i++) {
  const n = await sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length);
  if (n) break;
  await new Promise((r) => setTimeout(r, 100));
}
const status = await sw.evaluate(() => chrome.runtime.sendMessage({ target: 'offscreen', type: 'ping' }));
console.log('model status:', JSON.stringify(status));

const p = await ctx.newPage();
p.on('console', (m) => m.type() === 'error' && errors.push(`[page] ${m.text()}`));
p.on('pageerror', (e) => errors.push(`[page] ${e.message}`));
const t0 = Date.now();
await p.goto(A + '/');

const ids = ['icon', ...imgs.map((n) => `same-${n}`), ...imgs.map((n) => `cross-${n}`)];
await p.waitForFunction((ids) => ids.every((id) => document.getElementById(id)?.dataset.saff), ids, { timeout: 30000 });
console.log(`all visible images decided in ${Date.now() - t0} ms (includes model warm-up)`);
const states = await p.evaluate((ids) => ids.map((id) => [id, document.getElementById(id).dataset.saff, getComputedStyle(document.getElementById(id)).filter]), ids);
console.table(states);

await p.waitForFunction(() => document.getElementById('vid')?.dataset.saff, null, { timeout: 15000 });
console.log('video:', await p.evaluate(() => document.getElementById('vid').dataset.saff));
const lazy = await p.evaluate(() => [document.getElementById('lazy').dataset.saff, getComputedStyle(document.getElementById('lazy')).filter]);
console.log('lazy (off-screen) before scroll:', lazy[0] ?? 'not analysed yet', '| filter:', lazy[1]);
if (lazy[0] || !lazy[1].includes('blur')) errors.push('off-screen image should stay blurred and unanalysed');
await p.evaluate(() => document.getElementById('lazy').scrollIntoView());
await p.waitForFunction(() => document.getElementById('lazy')?.dataset.saff, null, { timeout: 10000 });
console.log('lazy after scroll:', await p.evaluate(() => document.getElementById('lazy').dataset.saff));

// Second load: everything is cached, so this measures the steady-state delay.
const t1 = Date.now();
await p.goto(A + '/?again'); // same image URLs, new page
await p.waitForFunction((ids) => ids.every((id) => document.getElementById(id)?.dataset.saff), ids, { timeout: 30000 });
console.log(`reload: all images decided in ${Date.now() - t1} ms`);

// Fresh, uncached images: measure per-image latency with a warm model.
const t2 = Date.now();
await p.evaluate((A) => {
  for (let i = 0; i < 12; i++) {
    const img = document.createElement('img');
    img.className = 'fresh';
    img.src = `${A}/${['beach', 'sculpture', 'shop', 'summer'][i % 4]}.jpg?fresh=${i}`;
    document.body.prepend(img);
  }
}, A);
await p.waitForFunction(() => [...document.querySelectorAll('img.fresh')].every((i) => i.dataset.saff), null, { timeout: 30000 });
console.log(`12 new uncached images decided in ${Date.now() - t2} ms`);

// Scores straight from the classifier, for eyeballing accuracy.
const scores = await sw.evaluate(async (urls) => {
  const out = {};
  for (const u of urls) {
    const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'classify', src: u, key: '', priority: 0 });
    out[u.split('/').pop()] = r.ok ? Object.fromEntries(Object.entries(r.scores).map(([k, v]) => [k, typeof v === "number" ? +v.toFixed(3) : v])) : r.error;
  }
  return out;
}, imgs.map((n) => `${A}/${n}.jpg`));
console.table(scores);

// Regional blur: every cleared photo with skin goes through the detector.
await p.waitForFunction(() => document.getElementById('same-beach').dataset.saffRegions, null, { timeout: 15000 });
console.log('regions (beach):', await p.evaluate(() => document.getElementById('same-beach').dataset.saffRegions));
// Product names: lingerie/swimwear words hide the picture; men's products don't.
await p.evaluate((A) => {
  const add = (id, name) => {
    const a = document.createElement('a');
    a.innerHTML = `<img id=${id} src="${A}/shop.jpg?${id}" style="width:150px"><span>${name}</span>`;
    document.body.prepend(a);
  };
  add('kw-yes', 'Blizard Kadın Siyah Dantelli Gecelik Takımı');
  add('kw-men', 'Erkek Mayo Şort Lacivert');
  window.scrollTo(0, 0);
}, A);
await p.waitForFunction(() => ['kw-yes', 'kw-men'].every((id) => document.getElementById(id).dataset.saff), null, { timeout: 15000 });
const kw = await p.evaluate(() => ['kw-yes', 'kw-men'].map((id) => `${id}: ${document.getElementById(id).dataset.saff} (${document.getElementById(id).dataset.saffWhy})`));
console.log('product names:', kw.join(' | '));
if (!kw[0].includes('nsfw') || !kw[0].includes('gecelik')) errors.push('expected "gecelik" in a product name to hide the picture');
if (kw[1].includes('ürün adı')) errors.push('a men\'s product name must not hide the picture');

if (hasPriv) {
  for (const id of ['regional', 'whole']) {
    await p.evaluate((id) => document.getElementById(id).scrollIntoView(), id);
    await p.waitForFunction((id) => document.getElementById(id).dataset.saffRegions, id, { timeout: 20000 });
    const r = await p.evaluate((id) => { const e = document.getElementById(id); return { state: e.dataset.saff, why: e.dataset.saffRegions }; }, id);
    console.log(`woman check (${id}):`, JSON.stringify(r));
    if (r.state !== 'nsfw') errors.push(`expected test/private/${id}.jpg to be hidden`);
  }
  // A video whose cover picture is revealing is hidden and kept stopped.
  await p.evaluate((A) => {
    const v = document.createElement('video');
    Object.assign(v, { id: 'covered', muted: true, loop: true, playsInline: true, poster: `${A}/private/whole.jpg`, src: `${A}/clip.mp4` });
    v.style.width = '320px';
    document.body.prepend(v);
    window.scrollTo(0, 0);
  }, A);
  await p.waitForFunction(() => document.getElementById('covered').dataset.saff === 'nsfw', null, { timeout: 20000 });
  await p.evaluate(() => document.getElementById('covered').play().catch(() => {}));
  await p.waitForTimeout(800);
  const cov = await p.evaluate(() => { const v = document.getElementById('covered'); return { state: v.dataset.saff, paused: v.paused, why: v.dataset.saffWhy }; });
  console.log('revealing cover:', JSON.stringify(cov));
  if (cov.state !== 'nsfw' || !cov.paused) errors.push('expected a video with a revealing cover to stay hidden and paused');
  await p.evaluate(() => document.getElementById('covered').remove());
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace('.png', '-page.png') });
} else console.log('woman check: skipped (no test/private/*.jpg)');

// The regional pass runs on playing videos too (frame by frame).
await p.evaluate(() => document.getElementById('vid2').scrollIntoView());
await p.waitForFunction(() => document.getElementById('vid2').dataset.saffRegions, null, { timeout: 20000 });
console.log('video regional pass:', await p.evaluate(() => document.getElementById('vid2').dataset.saffRegions));

// Alt+click toggles.
await p.evaluate(() => window.scrollTo(0, 0));
await p.click('#same-sculpture', { modifiers: ['Alt'] });
console.log('after alt+click:', await p.evaluate(() => document.getElementById('same-sculpture').dataset.saff));
await p.click('#same-sculpture', { modifiers: ['Alt'] });
console.log('after 2nd alt+click:', await p.evaluate(() => document.getElementById('same-sculpture').dataset.saff));

// Popup renders and reports the model.
const extId = sw.url().split('/')[2];
const pop = await ctx.newPage();
pop.on('pageerror', (e) => errors.push(`[popup] ${e.message}`));
await pop.setViewportSize({ width: 300, height: 480 });
await pop.goto(`chrome-extension://${extId}/popup.html`);
await pop.waitForFunction(() => !document.getElementById('model-status').textContent.includes('yükleniyor'), null, { timeout: 10000 });
console.log('popup:', await pop.textContent('#model-status'));
if (process.env.SHOT) await pop.screenshot({ path: process.env.SHOT });
await pop.close();

// Turning regional blur off removes the patches.
await sw.evaluate(() => chrome.storage.sync.set({ regional: false }));
await p.waitForTimeout(500);
if (hasPriv) {
  const st = await p.evaluate(() => document.getElementById('whole').dataset.saff);
  console.log('woman check off:', st);
  if (st === 'nsfw') errors.push('turning the woman check off should show pictures it hid');
}
await sw.evaluate(() => chrome.storage.sync.set({ regional: true }));

// Turning protection off removes the blur in open tabs.
await sw.evaluate(() => chrome.storage.sync.set({ enabled: false }));
await p.waitForFunction(() => document.documentElement.hasAttribute('data-saff-off'), null, { timeout: 5000 });
const reg = await sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length);
console.log('disabled: page off attribute set, registered scripts =', reg);

const off = await ctx.newPage();
await off.goto(A + '/');
await off.waitForTimeout(500);
console.log('new tab while disabled has script?', await off.evaluate(() => !!document.getElementById('icon').dataset.saff));

// Turning it back on protects that already-open tab without a reload.
await sw.evaluate(() => chrome.storage.sync.set({ enabled: true }));
await off.waitForFunction(() => document.getElementById('same-beach')?.dataset.saff, null, { timeout: 10000 });
console.log('re-enabled: old tab now protected:', await off.evaluate(() => document.getElementById('same-beach').dataset.saff));

// Shadow DOM: a populated component appended inside a wrapper, and a root attached after insertion.
await off.evaluate((A) => {
  const wrap = document.createElement('div');
  const host = document.createElement('div');
  host.id = 'host1';
  host.attachShadow({ mode: 'open' }).innerHTML = `<img id=sh1 src="${A}/shop.jpg?sh1" style="width:150px">`;
  wrap.append(host);
  document.body.prepend(wrap);
  const late = document.createElement('div');
  late.id = 'host2';
  document.body.prepend(late);
  setTimeout(() => (late.attachShadow({ mode: 'open' }).innerHTML = `<img id=sh2 src="${A}/beach.jpg?sh2" style="width:150px">`, window.__late = late), 50);
}, A);
await off.waitForFunction(() => document.getElementById('host1').shadowRoot.getElementById('sh1')?.dataset.saff, null, { timeout: 10000 });
console.log('shadow root inside an appended wrapper:', await off.evaluate(() => document.getElementById('host1').shadowRoot.getElementById('sh1').dataset.saff));
// A root attached after its host was inserted (caught by the main-world attachShadow hook).
await off.waitForFunction(() => document.getElementById('host2').shadowRoot?.getElementById('sh2')?.dataset.saff, null, { timeout: 10000 });
console.log('shadow root attached later:', await off.evaluate(() => document.getElementById('host2').shadowRoot.getElementById('sh2').dataset.saff));

// Custom elements with closed roots, and SVG, must not throw (YouTube-like DOM).
await off.evaluate((A) => {
  customElements.define('x-card', class extends HTMLElement {
    constructor() { super(); const r = this.attachShadow({ mode: 'closed' }); (window.__roots ??= []).push(r); r.innerHTML = `<img id=sh3 src="${A}/shop.jpg?sh3" style="width:150px">`; }
  });
  const box = document.createElement('div');
  box.innerHTML = '<svg width=20 height=20><g><path d="M0 0h10v10z"/></g></svg><x-card></x-card><x-card></x-card>';
  document.body.prepend(box);
}, A);
await off.waitForFunction(() => window.__roots?.length === 2 && window.__roots.every((r) => r.getElementById('sh3')?.dataset.saff), null, { timeout: 10000 });
console.log('closed shadow roots in custom elements:', await off.evaluate(() => window.__roots.map((r) => r.getElementById('sh3').dataset.saff).join(',')));

// src swapped while the first classification is still running.
await off.evaluate((A) => {
  const img = document.createElement('img');
  img.id = 'swap';
  img.style.width = '150px';
  img.src = `${A}/summer.jpg?swap1`;
  document.body.prepend(img);
  img.addEventListener('load', () => { if (!img.src.includes('swap2')) img.src = `${A}/sculpture.jpg?swap2`; }, { once: true });
}, A);
await off.waitForFunction(() => { const i = document.getElementById('swap'); return i?.src.includes('swap2') && i.complete && i.dataset.saff; }, null, { timeout: 10000 });
console.log('swapped src decided:', await off.evaluate(() => document.getElementById('swap').dataset.saff));

console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no console errors');
await ctx.close();
srvA.close();
srvB.close();
process.exit(errors.length ? 1 : 0);
