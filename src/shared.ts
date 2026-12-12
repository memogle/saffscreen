// Types and helpers shared by every part of the extension.

export type Sensitivity = 'low' | 'medium' | 'high';

export interface Settings {
  enabled: boolean;
  sensitivity: Sensitivity;
  /** Blur radius in px. */
  blur: number;
  /** Hostnames (e.g. "example.com") where SafEkran is switched off. */
  disabledSites: string[];
  /** In images the NSFW model cleared, softly blur revealing regions on women (cleavage, bikini...). */
  regional: boolean;
  /** Regional spot size: 1 = the found region, 2 = twice as wide and tall. */
  spotScale: number;
  /** Regional spot edge softness, 0 (hard) .. 100 (all fade). */
  feather: number;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  sensitivity: 'medium',
  blur: 28,
  disabledSites: [],
  regional: true,
  spotScale: 1.4,
  feather: 45,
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
  /** Share of skin-coloured pixels (0..1); -1 when not measured. */
  skin?: number;
  /** The image is (nearly) black and white, so skin colour says nothing. */
  gray?: boolean;
}

export const CLASS_ORDER = ['drawing', 'hentai', 'neutral', 'porn', 'sexy'] as const;

/**
 * Decides whether a classification should stay hidden.
 * "explicit" = porn + hentai, "sexy" = suggestive (lingerie, swimwear, poses).
 */
export function isUnsafe(s: Scores, level: Sensitivity): boolean {
  const explicit = s.porn + s.hentai;
  // Nudity needs visible skin. Pink products, food or sunsets can fool the
  // model; if a colour image has almost no skin tones, only a very confident
  // explicit score still hides it.
  if (s.skin != null && s.skin >= 0 && !s.gray && s.skin < 0.04 && explicit < 0.8) return false;
  switch (level) {
    case 'low':
      return explicit >= 0.7;
    case 'medium':
      return explicit >= 0.45 || s.sexy >= 0.75 || explicit + s.sexy >= 0.8;
    case 'high':
      return explicit >= 0.25 || s.sexy >= 0.45 || explicit + s.sexy >= 0.55;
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

/** Normalized (0..1) box; drawn as a soft ellipse. */
export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RegionsRequest {
  type: 'regions';
  source: { kind: 'data'; data: string; key?: string } | { kind: 'url'; url: string };
  /** Video frames: only the newest request for this slot is processed. */
  slot?: string;
  /** The NSFW model's sexy + porn + hentai score for this picture (a cue for faceless shots). */
  suggestive?: number;
}

export interface OffscreenRegions {
  target: 'offscreen';
  type: 'regions';
  src: string;
  key: string;
  slot?: string;
  suggestive?: number;
}

export type RegionsResponse = { ok: true; regions: Region[]; whole: boolean; debug?: string } | { ok: false; error: string };

/** What the regional pass decided for one picture. */
export interface RegionVerdict {
  regions: Region[];
  whole: boolean;
}
