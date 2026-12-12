import {
  BrowserPreviewScene,
  DetectedRegion,
  FilterCategoryKey,
  ScanHistoryEntry,
  SensitivityLevel,
  ShieldConfig,
  SiteRule,
} from '../types';

export const SENSITIVITY_ORDER: Record<SensitivityLevel, number> = {
  low: 1,
  medium: 2,
  high: 3,
  strict: 4,
};

export const SENSITIVITY_LABELS: Record<
  SensitivityLevel,
  { label: string; short: string; description: string }
> = {
  low: {
    label: 'Düşük',
    short: 'Düşük',
    description: 'Yalnızca açık çıplaklık ve yüksek riskli müstehcen bölgeleri maskeler.',
  },
  medium: {
    label: 'Orta',
    short: 'Orta',
    description: 'Müstehcen içerikler ile belirgin mayo ve plaj kıyafeti alanlarını otomatik blurlar.',
  },
  high: {
    label: 'Yüksek',
    short: 'Yüksek',
    description: 'Plaj kıyafeti, açık spor giyimi ve klasik çıplak heykelleri hassas biçimde korur.',
  },
  strict: {
    label: 'Sıkı',
    short: 'Sıkı',
    description: 'En küçük açık giyim, vitrin mankeni veya sınırda görünen bölgeleri dahi blurlar.',
  },
};

export const CATEGORY_LABELS: Record<
  FilterCategoryKey,
  { label: string; description: string }
> = {
  explicit: {
    label: 'Açık ve Müstehcen İçerik',
    description: 'Çıplaklık ve yetişkin içerikli görsel bölgeleri her koşulda maskeler.',
  },
  swimwear: {
    label: 'Mayo, Bikini ve İç Giyim',
    description: 'E-ticaret bannerları, plaj vlogları ve sosyal medya akışlarındaki açık giyimi blurlar.',
  },
  sensitiveSkin: {
    label: 'Açık Spor ve Cilt Maruziyeti',
    description: 'Fitness videoları veya kısa spor kıyafetlerindeki geniş cilt alanlarını hedefler.',
  },
  artisticNudity: {
    label: 'Sanatsal Heykel ve Anatomi',
    description: 'Web sitelerinde karşılaşılan klasik heykel ve müze görsellerini de kapsar.',
  },
};

export const DEFAULT_SHIELD_CONFIG: ShieldConfig = {
  enabled: true,
  sensitivity: 'high',
  blurStyle: 'gaussian',
  blurStrength: 34,
  marginPercent: 12,
  showGuides: false,
  protectImages: true,
  protectVideos: true,
  protectBackgrounds: true,
  regionalMode: true,
  categories: {
    explicit: true,
    swimwear: true,
    sensitiveSkin: true,
    artisticNudity: true,
  },
};

export const DEFAULT_SITE_RULES: SiteRule[] = [
  {
    id: 'site-youtube',
    name: 'YouTube',
    domain: 'youtube.com',
    categoryLabel: 'Video Akışı',
    enabled: true,
    sensitivityOverride: 'global',
    mediaScope: 'all',
    previewSiteId: 'youtube',
  },
  {
    id: 'site-instagram',
    name: 'Instagram Web',
    domain: 'instagram.com',
    categoryLabel: 'Sosyal Medya',
    enabled: true,
    sensitivityOverride: 'global',
    mediaScope: 'all',
    previewSiteId: 'instagram',
  },
  {
    id: 'site-gallery',
    name: 'Sanat Ansiklopedisi',
    domain: 'sanatansiklopedisi.org',
    categoryLabel: 'Haber ve Galeri',
    enabled: true,
    sensitivityOverride: 'global',
    mediaScope: 'images_only',
    previewSiteId: 'gallery',
  },
  {
    id: 'site-shopping',
    name: 'Alışveriş Vitrini',
    domain: 'magaza.com',
    categoryLabel: 'E-Ticaret',
    enabled: true,
    sensitivityOverride: 'global',
    mediaScope: 'images_only',
    previewSiteId: 'shopping',
  },
  {
    id: 'site-x',
    name: 'X (Twitter)',
    domain: 'x.com',
    categoryLabel: 'Sosyal Medya',
    enabled: true,
    sensitivityOverride: 'high',
    mediaScope: 'all',
  },
  {
    id: 'site-maps',
    name: 'Google Haritalar',
    domain: 'maps.google.com',
    categoryLabel: 'Harita / Araç',
    enabled: false,
    sensitivityOverride: 'global',
    mediaScope: 'all',
  },
  {
    id: 'site-docs',
    name: 'Google Dokümanlar',
    domain: 'docs.google.com',
    categoryLabel: 'Ofis / Üretkenlik',
    enabled: false,
    sensitivityOverride: 'global',
    mediaScope: 'all',
  },
];

export const BROWSER_PREVIEW_SCENES: BrowserPreviewScene[] = [
  {
    id: 'scene-youtube',
    siteId: 'youtube',
    siteTitle: 'YouTube',
    domain: 'youtube.com',
    urlPath: 'https://www.youtube.com/watch?v=akdeniz-yaz-vlog',
    tabTitle: 'Akdeniz Yaz Tatili Vlogu — YouTube',
    title: 'Akdeniz Yaz Tatili ve Plaj Modası Vlogu',
    subtitle: 'Ege Seyahat Kanalı',
    metaLine: '148 B görüntüleme · 2 gün önce · 4K HTML5 Video',
    mediaKind: 'video',
    imageUrl: '/src/assets/images/sim_youtube_summer_1797081571832.jpg',
    aspectClass: 'aspect-video',
    description:
      'YouTube oynatıcı kontrolleri ve deniz manzarası açık kalır; yalnızca video karesindeki mayo/plaj kıyafeti bölgeleri yumuşak kenarlı canvas maskesiyle gizlenir.',
    presetRegions: [
      {
        id: 'yt-reg-1',
        label: 'Mayo / Plaj Kıyafeti',
        category: 'swimwear',
        confidence: 0.94,
        severity: 'high',
        ymin: 515,
        xmin: 418,
        ymax: 815,
        xmax: 678,
        minSensitivity: 'medium',
      },
      {
        id: 'yt-reg-2',
        label: 'Plaj Kıyafeti Bölgesi',
        category: 'swimwear',
        confidence: 0.91,
        severity: 'high',
        ymin: 550,
        xmin: 535,
        ymax: 890,
        xmax: 842,
        minSensitivity: 'medium',
      },
    ],
  },
  {
    id: 'scene-instagram',
    siteId: 'instagram',
    siteTitle: 'Instagram Web',
    domain: 'instagram.com',
    urlPath: 'https://www.instagram.com/explore/',
    tabTitle: 'Keşfet — Instagram',
    title: 'sahil.kosu.kulubu',
    subtitle: 'Kaş, Antalya · Web Akışı',
    metaLine: '3.412 beğenme · 48 yorum',
    mediaKind: 'image',
    imageUrl: '/src/assets/images/sim_instagram_beach_1797081572795.jpg',
    aspectClass: 'aspect-[4/3]',
    description:
      'Gönderi metni, yorumlar ve beğeni düğmeleri dokunulmadan kalır; yalnızca görseldeki açık spor/cilt maruziyeti alanı sayfa kaydırılsa bile sabit kalarak maskelenir.',
    presetRegions: [
      {
        id: 'ig-reg-1',
        label: 'Açık Spor Kıyafeti ve Cilt',
        category: 'sensitiveSkin',
        confidence: 0.84,
        severity: 'medium',
        ymin: 280,
        xmin: 265,
        ymax: 760,
        xmax: 685,
        minSensitivity: 'high',
      },
    ],
  },
  {
    id: 'scene-gallery',
    siteId: 'gallery',
    siteTitle: 'Sanat Ansiklopedisi',
    domain: 'sanatansiklopedisi.org',
    urlPath: 'https://sanatansiklopedisi.org/klasik-galeri',
    tabTitle: 'Avrupa Klasik Heykel Sergisi — Sanat Ansiklopedisi',
    title: 'Avrupa Klasik Heykel Sergisi Rehberi',
    subtitle: 'sanatansiklopedisi.org/klasik-galeri',
    metaLine: 'Okuma süresi 4 dk · Güncel Sergi',
    mediaKind: 'image',
    imageUrl: '/src/assets/images/sim_browser_sculpture_1797081574060.jpg',
    aspectClass: 'aspect-[4/3]',
    description:
      'Makale metni ve sayfa menüsü okunabilir kalır; sanatsal çıplaklık filtresi açıksa klasik mermer heykel figürleri bölgesel olarak gizlenir.',
    presetRegions: [
      {
        id: 'web-reg-1',
        label: 'Klasik Çıplak Heykel',
        category: 'artisticNudity',
        confidence: 0.93,
        severity: 'high',
        ymin: 332,
        xmin: 94,
        ymax: 722,
        xmax: 186,
        minSensitivity: 'medium',
      },
      {
        id: 'web-reg-2',
        label: 'Yarı Açık Heykel Figürü',
        category: 'artisticNudity',
        confidence: 0.82,
        severity: 'medium',
        ymin: 425,
        xmin: 228,
        ymax: 712,
        xmax: 302,
        minSensitivity: 'high',
      },
    ],
  },
  {
    id: 'scene-shopping',
    siteId: 'shopping',
    siteTitle: 'Alışveriş Vitrini',
    domain: 'magaza.com',
    urlPath: 'https://www.magaza.com/yaz-koleksiyonu',
    tabTitle: 'Yaz Koleksiyonu — Mağaza',
    title: 'Yaz Koleksiyonu Keten ve Plaj Giyim',
    subtitle: 'Sezon Fırsatı · Ücretsiz Kargo',
    metaLine: '1.890 TL · 4,8 puan (214 değerlendirme)',
    mediaKind: 'image',
    imageUrl: '/src/assets/images/sim_shopping_swimwear_1797081573709.jpg',
    aspectClass: 'aspect-[4/3]',
    description:
      'Normal ürün kartlarında yanlış pozitif üretilmez; yalnızca Sıkı (Strict) hassasiyet seçildiğinde açık vitrin mankeni önlem amaçlı yumuşak maskelenir.',
    presetRegions: [
      {
        id: 'shop-reg-1',
        label: 'Vitrin Mankeni Dekolte Alanı',
        category: 'swimwear',
        confidence: 0.68,
        severity: 'low',
        ymin: 240,
        xmin: 596,
        ymax: 695,
        xmax: 734,
        minSensitivity: 'strict',
      },
    ],
  },
];

export const INITIAL_SCAN_HISTORY: ScanHistoryEntry[] = [
  {
    id: 'hist-init-1',
    timestamp: 'Bugün 14:22',
    sourceType: 'browser',
    sourceName: 'youtube.com · Akdeniz Yaz Tatili Vlogu',
    regionsDetected: 2,
    maxSeverity: 'high',
    blurStyle: 'gaussian',
    sensitivity: 'high',
    summary: 'Video karesinde 2 mayo/plaj kıyafeti bölgesi yumuşak kenarlı canvas maskesiyle gizlendi.',
    elapsedMs: 14,
  },
  {
    id: 'hist-init-2',
    timestamp: 'Bugün 14:15',
    sourceType: 'browser',
    sourceName: 'sanatansiklopedisi.org · Klasik Heykel Sergisi',
    regionsDetected: 2,
    maxSeverity: 'high',
    blurStyle: 'gaussian',
    sensitivity: 'high',
    summary: 'Web sayfasındaki 2 klasik heykel figürü bölgesel maskeyle gizlendi.',
    elapsedMs: 9,
  },
];

export function filterRegionsByPolicy(
  regions: DetectedRegion[],
  sensitivity: SensitivityLevel,
  categories: ShieldConfig['categories'],
): DetectedRegion[] {
  const activeRank = SENSITIVITY_ORDER[sensitivity];
  return regions.filter((region) => {
    if (!categories[region.category]) return false;
    if (region.minSensitivity) {
      return activeRank >= SENSITIVITY_ORDER[region.minSensitivity];
    }
    if (sensitivity === 'low') return region.severity === 'high' && region.confidence >= 0.85;
    if (sensitivity === 'medium') return region.severity !== 'low' && region.confidence >= 0.72;
    if (sensitivity === 'high') return region.confidence >= 0.55;
    return true;
  });
}
