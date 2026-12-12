import { getSettings, normalizeHost, siteMatches, type Sensitivity, type Settings, type StatsResponse } from './shared';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const HELP: Record<Sensitivity, string> = {
  low: 'Yalnızca açıkça müstehcen görseller gizlenir.',
  medium: 'Müstehcen ve belirgin şekilde açık/kışkırtıcı görseller gizlenir. Önerilen.',
  high: 'Mayo, iç çamaşırı ve şüpheli her şey gizlenir.',
};

let settings: Settings;
let host = '';
let tabId: number | undefined;

function save(patch: Partial<Settings>) {
  settings = { ...settings, ...patch };
  void chrome.storage.sync.set(patch);
  render();
}

function siteOff(): boolean {
  return !!host && settings.disabledSites.some((s) => siteMatches(host, s));
}

function render() {
  $<HTMLInputElement>('enabled').checked = settings.enabled;
  $<HTMLInputElement>('regional').checked = settings.regional;
  document.body.classList.toggle('off', !settings.enabled);
  document.querySelectorAll<HTMLButtonElement>('[data-level]').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.level === settings.sensitivity));
  });
  $('level-help').textContent = HELP[settings.sensitivity];
  $<HTMLInputElement>('blur').value = String(settings.blur);
  $('blur-value').textContent = `${settings.blur}px`;
  $<HTMLInputElement>('spot-scale').value = String(Math.round(settings.spotScale * 100));
  $('scale-value').textContent = `%${Math.round(settings.spotScale * 100)}`;
  $<HTMLInputElement>('feather').value = String(settings.feather);
  $('feather-value').textContent = `%${settings.feather}`;
  document.querySelectorAll<HTMLElement>('.regional-only').forEach((el) => (el.style.opacity = settings.regional ? '' : '0.45'));
  $('host').textContent = host || 'Bu sayfada kullanılamaz';
  const btn = $<HTMLButtonElement>('site-toggle');
  btn.disabled = !host;
  btn.textContent = siteOff() ? 'Bu sitede aç' : 'Bu sitede kapat';
}

async function init() {
  settings = await getSettings();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  try {
    const url = new URL(tab?.url ?? '');
    if (url.protocol === 'http:' || url.protocol === 'https:') host = normalizeHost(url.hostname);
  } catch {
    // ignored: no URL (e.g. chrome:// pages without the tabs permission)
  }
  render();

  $<HTMLInputElement>('enabled').addEventListener('change', (e) => save({ enabled: (e.target as HTMLInputElement).checked }));
  $<HTMLInputElement>('regional').addEventListener('change', (e) => save({ regional: (e.target as HTMLInputElement).checked }));
  document.querySelectorAll<HTMLButtonElement>('[data-level]').forEach((b) =>
    b.addEventListener('click', () => save({ sensitivity: b.dataset.level as Sensitivity })),
  );
  // Sliders: preview while dragging, store on release (storage.sync has a write quota).
  const slider = (id: string, patch: (v: number) => Partial<Settings>) => {
    const el = $<HTMLInputElement>(id);
    el.addEventListener('input', () => {
      settings = { ...settings, ...patch(Number(el.value)) };
      render();
    });
    el.addEventListener('change', () => save(patch(Number(el.value))));
  };
  slider('blur', (v) => ({ blur: v }));
  slider('spot-scale', (v) => ({ spotScale: v / 100 }));
  slider('feather', (v) => ({ feather: v }));
  $('site-toggle').addEventListener('click', () => {
    if (!host) return;
    const sites = siteOff()
      ? settings.disabledSites.filter((s) => !siteMatches(host, s))
      : [...settings.disabledSites, host];
    save({ disabledSites: sites });
  });

  if (tabId != null) {
    chrome.tabs.sendMessage(tabId, { type: 'stats' }, { frameId: 0 }).then(
      (s: StatsResponse | undefined) => {
        if (!s) return;
        $('scanned').textContent = String(s.scanned);
        $('hidden').textContent = String(s.hidden);
      },
      () => {},
    );
  }
  chrome.runtime.sendMessage({ type: 'status' }).then(
    (r: { ok: boolean; backend?: string; error?: string }) => {
      $('model-status').textContent = r?.ok
        ? `Model hazır (${r.backend === 'webgl' ? 'ekran kartı' : r.backend === 'wasm' ? 'işlemci, WASM' : 'işlemci, yavaş mod'}) · veriler cihazdan çıkmaz`
        : `Model hatası: ${r?.error ?? 'bilinmiyor'}`;
    },
    () => ($('model-status').textContent = 'Model durumu alınamadı'),
  );
}

void init();
