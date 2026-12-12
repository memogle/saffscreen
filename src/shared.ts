// Types and helpers shared by every part of the extension.

export type Sensitivity = 'low' | 'medium' | 'high' | 'strict';

export interface Settings {
  enabled: boolean;
  sensitivity: Sensitivity;
  /** Blur radius in px. */
  blur: number;
  /** Hostnames (e.g. "example.com") where SafEkran is switched off. */
  disabledSites: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  sensitivity: 'medium',
  blur: 28,
  disabledSites: [],
};

export async function getSettings(): Promise<Settings> {
  const stored = await chrome.storage.sync.get({ ...DEFAULT_SETTINGS });
  return { ...DEFAULT_SETTINGS, ...stored } as Settings;
}

/** Class probabilities in the model's output order. */
export interface Scores {
  drawing: number;
  hentai: number;
  neutral: number;
  porn: number;
  sexy: number;
}

export const CLASS_ORDER = ['drawing', 'hentai', 'neutral', 'porn', 'sexy'] as const;

/**
 * Decides whether a classification should stay hidden.
 * "explicit" = porn + hentai, "sexy" = suggestive (lingerie, swimwear, poses).
 */
export function isUnsafe(s: Scores, level: Sensitivity): boolean {
  const explicit = s.porn + s.hentai;
  switch (level) {
    case 'low':
      return explicit >= 0.7;
    case 'medium':
      return explicit >= 0.45 || s.sexy >= 0.75 || explicit + s.sexy >= 0.8;
    case 'high':
      return explicit >= 0.25 || s.sexy >= 0.45 || explicit + s.sexy >= 0.55;
    case 'strict':
      return explicit >= 0.12 || s.sexy >= 0.2 || explicit + s.sexy >= 0.25;
  }
}

/** Hostname match that also covers subdomains ("m.example.com" matches "example.com"). */
export function siteMatches(hostname: string, site: string): boolean {
  return hostname === site || hostname.endsWith('.' + site);
}

export function normalizeHost(hostname: string): string {
  return hostname.replace(/^www\./, '').toLowerCase();
}

// ---- Messages ----

/** What the content script asks the classifier to look at. */
export type ImageSource =
  /** A small JPEG data URL the content script drew itself (same-origin pixels). */
  | { kind: 'data'; data: string; key?: string }
  /** A URL the classifier fetches itself (cross-origin images the page can't read). */
  | { kind: 'url'; url: string }
  /** Crop a region of the visible tab (cross-origin video frames). */
  | { kind: 'capture'; rect: { x: number; y: number; w: number; h: number }; dpr: number };

export interface ClassifyRequest {
  type: 'classify';
  source: ImageSource;
  /** Lower runs first. 0 = video frame / on-screen image. */
  priority: number;
}

export type ClassifyResponse = { ok: true; scores: Scores; cached?: boolean } | { ok: false; error: string };

export interface OffscreenClassify {
  target: 'offscreen';
  type: 'classify';
  /** Resolved image (data URL or http URL) the offscreen page decodes. */
  src: string;
  /** Cache key; empty for frames that must not be cached. */
  key: string;
  crop?: { x: number; y: number; w: number; h: number };
  priority: number;
}

export interface StatsResponse {
  scanned: number;
  hidden: number;
}
