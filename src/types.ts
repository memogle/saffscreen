export type SensitivityLevel = 'low' | 'medium' | 'high' | 'strict';
export type BlurStyle = 'gaussian' | 'pixelate';
export type FilterCategoryKey = 'explicit' | 'swimwear' | 'sensitiveSkin' | 'artisticNudity';
export type WorkspaceView = 'extension' | 'preview' | 'lab' | 'sites';
export type BrowserSiteId = 'youtube' | 'instagram' | 'gallery' | 'shopping';
export type MediaScope = 'all' | 'images_only' | 'videos_only';

export interface FilterCategories {
  explicit: boolean;
  swimwear: boolean;
  sensitiveSkin: boolean;
  artisticNudity: boolean;
}

export interface ShieldConfig {
  enabled: boolean;
  sensitivity: SensitivityLevel;
  blurStyle: BlurStyle;
  blurStrength: number; // 12 - 48
  marginPercent: number; // 0 - 24
  showGuides: boolean;
  protectImages: boolean;
  protectVideos: boolean;
  protectBackgrounds: boolean;
  regionalMode: boolean;
  categories: FilterCategories;
}

export interface DetectedRegion {
  id: string;
  label: string;
  category: FilterCategoryKey;
  confidence: number; // 0..1
  severity: 'low' | 'medium' | 'high';
  ymin: number; // 0..1000
  xmin: number; // 0..1000
  ymax: number; // 0..1000
  xmax: number; // 0..1000
  minSensitivity?: SensitivityLevel;
}

export interface AnalysisResponse {
  safe: boolean;
  summary: string;
  regions: DetectedRegion[];
  elapsedMs: number;
  model: string;
}

export interface SiteRule {
  id: string;
  name: string;
  domain: string;
  categoryLabel: string;
  enabled: boolean; // false => excludedDomains in Chrome extension
  sensitivityOverride: SensitivityLevel | 'global';
  mediaScope: MediaScope;
  previewSiteId?: BrowserSiteId;
}

export interface ScanHistoryEntry {
  id: string;
  timestamp: string;
  sourceType: 'browser' | 'image' | 'video' | 'screen';
  sourceName: string;
  regionsDetected: number;
  maxSeverity: 'none' | 'low' | 'medium' | 'high';
  blurStyle: BlurStyle;
  sensitivity: SensitivityLevel;
  summary: string;
  elapsedMs?: number;
}

export interface BrowserPreviewScene {
  id: string;
  siteId: BrowserSiteId;
  siteTitle: string;
  domain: string;
  urlPath: string;
  tabTitle: string;
  title: string;
  subtitle: string;
  metaLine: string;
  mediaKind: 'video' | 'image';
  imageUrl: string;
  aspectClass: string;
  description: string;
  presetRegions: DetectedRegion[];
}
