// Service worker: registers the content script, owns the offscreen
// classifier page, throttles tab captures, and handles the context menu.

import {
  DEFAULT_SETTINGS,
  getSettings,
  type ClassifyRequest,
  type ClassifyResponse,
  type OffscreenClassify,
  type Settings,
} from './shared';

const SCRIPT_ID = 'safekran';
const OFFSCREEN_URL = 'offscreen.html';
/** Chrome allows 2 captureVisibleTab calls per second; stay well under. */
const CAPTURE_INTERVAL_MS = 1100;

// ---- Content script registration ----
// Registered dynamically so that switching off (globally or per site)
// means the script is not injected at all: no blur, no work.

function sitePatterns(site: string): string[] {
  const host = site.replace(/[^a-z0-9.-]/gi, '').toLowerCase();
  if (!host) return [];
  return [`*://${host}/*`, `*://*.${host}/*`];
}

let syncChain: Promise<void> = Promise.resolve();
function syncContentScripts(s: Settings): Promise<void> {
  syncChain = syncChain.then(async () => {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
    if (!s.enabled) {
      if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
      return;
    }
    const script: chrome.scripting.RegisteredContentScript = {
      id: SCRIPT_ID,
      js: ['content.js'],
      css: ['content.css'],
      matches: ['<all_urls>'],
      excludeMatches: s.disabledSites.flatMap(sitePatterns),
      runAt: 'document_start',
      allFrames: true,
      matchOriginAsFallback: true,
      persistAcrossSessions: true,
    };
    if (existing.length) await chrome.scripting.updateContentScripts([script]);
    else await chrome.scripting.registerContentScripts([script]);
  }).catch((e) => console.error('[SafEkran] content script sync failed', e));
  return syncChain;
}

/** Inject into tabs that were already open when the extension was installed. */
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id == null) return;
      try {
        await chrome.scripting.insertCSS({ target: { tabId: tab.id, allFrames: true }, files: ['content.css'] });
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] });
      } catch {
        // ignored: chrome:// pages, the Web Store and similar can't be scripted
      }
    }),
  );
}

// ---- Offscreen classifier ----

let offscreenReady: Promise<void> | null = null;

async function createOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: [chrome.offscreen.Reason.WORKERS],
    justification: 'Runs the on-device image classifier (WebGL) that decides which images to blur.',
  });
}

function ensureOffscreen(): Promise<void> {
  if (!offscreenReady) {
    offscreenReady = createOffscreen().catch((e) => {
      offscreenReady = null;
      throw e;
    });
  }
  return offscreenReady;
}

async function toOffscreen<T>(msg: object): Promise<T> {
  await ensureOffscreen();
  try {
    return await chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
  } catch {
    // The offscreen page may have been closed (e.g. after a crash); recreate once.
    offscreenReady = null;
    await ensureOffscreen();
    return chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
  }
}

// ---- Tab capture (only for cross-origin videos the page can't read) ----

let lastCapture = 0;

async function capture(tab: chrome.tabs.Tab): Promise<string | null> {
  const now = Date.now();
  if (!tab.active || now - lastCapture < CAPTURE_INTERVAL_MS) return null;
  lastCapture = now;
  try {
    return await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 80 });
  } catch {
    return null;
  }
}

async function classify(req: ClassifyRequest, sender: chrome.runtime.MessageSender): Promise<ClassifyResponse> {
  const { source, priority } = req;
  let job: Omit<OffscreenClassify, 'target'>;
  if (source.kind === 'data') {
    job = { type: 'classify', src: source.data, key: source.key ?? '', priority };
  } else if (source.kind === 'url') {
    job = { type: 'classify', src: source.url, key: source.url, priority };
  } else {
    if (!sender.tab) return { ok: false, error: 'no tab' };
    const shot = await capture(sender.tab);
    if (!shot) return { ok: false, error: 'throttled' };
    const { x, y, w, h } = source.rect;
    const d = source.dpr;
    job = { type: 'classify', src: shot, key: '', priority, crop: { x: x * d, y: y * d, w: w * d, h: h * d } };
  }
  try {
    return await toOffscreen<ClassifyResponse>(job);
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

// ---- Messages ----

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target === 'offscreen') return false; // meant for the offscreen page
  switch (msg?.type) {
    case 'classify':
      classify(msg as ClassifyRequest, sender).then(sendResponse);
      return true;
    case 'count':
      if (sender.tab?.id != null && sender.frameId === 0) {
        const n = msg.hidden as number;
        void chrome.action.setBadgeText({ tabId: sender.tab.id, text: n > 0 ? String(n > 99 ? '99+' : n) : '' });
      }
      return false;
    case 'status':
      toOffscreen<{ ok: boolean; backend?: string; error?: string }>({ type: 'ping' }).then(sendResponse, (e) =>
        sendResponse({ ok: false, error: String(e) }),
      );
      return true;
  }
  return false;
});

// ---- Context menu: reveal a single image or video ----

function setupMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'reveal', title: 'SafEkran: bunu göster', contexts: ['image', 'video'] });
    chrome.contextMenus.create({ id: 'hide', title: 'SafEkran: bunu gizle', contexts: ['image', 'video'] });
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id == null) return;
  void chrome.tabs
    .sendMessage(tab.id, { type: info.menuItemId, srcUrl: info.srcUrl }, { frameId: info.frameId ?? 0 })
    .catch(() => {});
});

// ---- Lifecycle ----

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const s = await getSettings();
  await chrome.storage.sync.set({ ...DEFAULT_SETTINGS, ...s });
  setupMenu();
  await syncContentScripts(s);
  await chrome.action.setBadgeBackgroundColor({ color: '#7c3aed' });
  void ensureOffscreen();
  if (reason === 'install' || reason === 'update') await injectIntoOpenTabs();
});

chrome.runtime.onStartup.addListener(async () => {
  await syncContentScripts(await getSettings());
  void ensureOffscreen();
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync' || !(changes.enabled || changes.disabledSites)) return;
  await syncContentScripts(await getSettings());
});
