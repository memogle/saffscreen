import { useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  Globe,
  Lock,
  RotateCw,
  Shield,
  ShieldOff,
  Sparkles,
} from 'lucide-react';
import {
  BrowserSiteId,
  DetectedRegion,
  ScanHistoryEntry,
  SensitivityLevel,
  ShieldConfig,
  SiteRule,
} from '../types';
import {
  BROWSER_PREVIEW_SCENES,
  CATEGORY_LABELS,
  filterRegionsByPolicy,
  SENSITIVITY_LABELS,
} from '../data/presets';
import { analyzeFrame } from '../utils/api';
import { captureElementToJpegBase64 } from '../utils/blurRenderer';
import { RegionalBlurCanvas } from './RegionalBlurCanvas';

interface BrowserPreviewViewProps {
  config: ShieldConfig;
  onUpdateConfig: (updater: (prev: ShieldConfig) => ShieldConfig) => void;
  siteRules: SiteRule[];
  onToggleSiteRule: (id: string) => void;
  onAddHistory: (entry: ScanHistoryEntry) => void;
}

const SENSITIVITY_OPTIONS: SensitivityLevel[] = ['low', 'medium', 'high', 'strict'];

export function BrowserPreviewView({
  config,
  onUpdateConfig,
  siteRules,
  onToggleSiteRule,
  onAddHistory,
}: BrowserPreviewViewProps) {
  const [activeSiteId, setActiveSiteId] = useState<BrowserSiteId>('youtube');
  const [popupOpen, setPopupOpen] = useState<boolean>(true);
  const [compareOriginal, setCompareOriginal] = useState<boolean>(false);
  const [liveRegionsByScene, setLiveRegionsByScene] = useState<
    Record<string, DetectedRegion[]>
  >({});
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [analysisNote, setAnalysisNote] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const loadedImgRef = useRef<HTMLImageElement | null>(null);

  const scene =
    BROWSER_PREVIEW_SCENES.find((s) => s.siteId === activeSiteId) ??
    BROWSER_PREVIEW_SCENES[0];

  const siteRule = siteRules.find((r) => r.previewSiteId === scene.siteId);
  const isSiteEnabled = siteRule ? siteRule.enabled : true;

  const effectiveSensitivity: SensitivityLevel =
    siteRule && siteRule.sensitivityOverride !== 'global'
      ? siteRule.sensitivityOverride
      : config.sensitivity;

  const mediaAllowedByConfig =
    scene.mediaKind === 'video' ? config.protectVideos : config.protectImages;

  const mediaAllowedBySite =
    !siteRule ||
    siteRule.mediaScope === 'all' ||
    (siteRule.mediaScope === 'videos_only' && scene.mediaKind === 'video') ||
    (siteRule.mediaScope === 'images_only' && scene.mediaKind === 'image');

  const shieldActiveHere =
    config.enabled && isSiteEnabled && mediaAllowedByConfig && mediaAllowedBySite;

  const baseRegions = liveRegionsByScene[scene.id] ?? scene.presetRegions;
  const activeRegions = useMemo<DetectedRegion[]>(() => {
    if (!shieldActiveHere) return [];
    const filtered = filterRegionsByPolicy(
      baseRegions,
      effectiveSensitivity,
      config.categories,
    );
    if (!config.regionalMode && filtered.length > 0) {
      return [
        {
          id: `full-${scene.id}`,
          label: 'Tam Medya Maskesi',
          category: filtered[0].category,
          confidence: 1,
          severity: 'high',
          ymin: 0,
          xmin: 0,
          ymax: 1000,
          xmax: 1000,
        },
      ];
    }
    return filtered;
  }, [
    baseRegions,
    config.categories,
    config.regionalMode,
    effectiveSensitivity,
    scene.id,
    shieldActiveHere,
  ]);

  async function handleRunLiveAiScan() {
    if (!loadedImgRef.current || isAnalyzing) return;
    setIsAnalyzing(true);
    setAnalysisError(null);
    setAnalysisNote(null);

    try {
      const { base64, mimeType } = captureElementToJpegBase64(
        loadedImgRef.current,
        512,
        0.78,
      );
      const result = await analyzeFrame({
        imageBase64: base64,
        mimeType,
        sensitivity: effectiveSensitivity,
        categories: config.categories,
        sourceContext: `Chrome Sekmesi (${scene.domain}) — ${scene.title}`,
      });

      setLiveRegionsByScene((prev) => ({
        ...prev,
        [scene.id]: result.regions,
      }));
      setAnalysisNote(
        `${result.regions.length} bölge doğrulandı · ${result.elapsedMs} ms`,
      );

      const maxSeverity = result.regions.reduce<'none' | 'low' | 'medium' | 'high'>(
        (acc, r) => {
          if (r.severity === 'high') return 'high';
          if (r.severity === 'medium' && acc !== 'high') return 'medium';
          if (r.severity === 'low' && acc === 'none') return 'low';
          return acc;
        },
        'none',
      );

      onAddHistory({
        id: `browser-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('tr-TR', {
          hour: '2-digit',
          minute: '2-digit',
        }),
        sourceType: 'browser',
        sourceName: `${scene.domain} · ${scene.title}`,
        regionsDetected: result.regions.length,
        maxSeverity,
        blurStyle: config.blurStyle,
        sensitivity: effectiveSensitivity,
        summary: result.summary,
        elapsedMs: result.elapsedMs,
      });
    } catch (err: unknown) {
      setAnalysisError(
        err instanceof Error ? err.message : 'Canlı doğrulama sırasında bir hata oluştu.',
      );
    } finally {
      setIsAnalyzing(false);
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Desktop Chrome Window Frame (8 cols) */}
      <section className="xl:col-span-8 bg-[#111827] border border-slate-800/90 rounded-xl overflow-hidden">
        {/* Chrome Tab Strip */}
        <div className="bg-[#0A0F1D] border-b border-slate-800/90 px-3 pt-2.5 flex items-end justify-between gap-3">
          <div className="flex items-end gap-1 overflow-x-auto" role="tablist" aria-label="Tarayıcı sekmeleri">
            {BROWSER_PREVIEW_SCENES.map((tab) => {
              const selected = tab.siteId === scene.siteId;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    setActiveSiteId(tab.siteId);
                    setAnalysisNote(null);
                    setAnalysisError(null);
                  }}
                  className={`flex items-center gap-2 px-3.5 py-2 text-xs rounded-t-lg border-t border-x transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selected
                      ? 'bg-[#111827] border-slate-800 text-slate-100 font-medium -mb-px'
                      : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                  }`}
                >
                  <Globe className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>{tab.siteTitle}</span>
                </button>
              );
            })}
          </div>

          <div className="hidden sm:flex items-center gap-1.5 pb-2 pr-1 shrink-0" aria-hidden="true">
            <span className="w-2.5 h-2.5 rounded-full bg-slate-700" />
            <span className="w-2.5 h-2.5 rounded-full bg-slate-700" />
            <span className="w-2.5 h-2.5 rounded-full bg-slate-700" />
          </div>
        </div>

        {/* Chrome Omnibox Toolbar + Extension Action Button */}
        <div className="px-3.5 py-2.5 bg-[#111827] border-b border-slate-800/90 flex items-center gap-2.5 relative">
          <div className="hidden sm:flex items-center gap-1 text-slate-500 shrink-0" aria-hidden="true">
            <ChevronLeft className="w-4 h-4" />
            <ChevronRight className="w-4 h-4" />
            <RotateCw className="w-3.5 h-3.5 ml-0.5" />
          </div>

          <div className="flex-1 min-w-0 flex items-center gap-2 px-3 py-1.5 bg-[#0B1120] border border-slate-800 rounded-lg text-xs text-slate-300 font-mono">
            <Lock className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            <span className="truncate">{scene.urlPath}</span>
          </div>

          {/* Simulated Chrome Extension Toolbar Icon */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPopupOpen((open) => !open)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                popupOpen
                  ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                  : 'bg-[#0B1120] border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
              title="SafEkran Chrome eklenti menüsünü aç/kapat"
            >
              {shieldActiveHere ? (
                <Shield className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <ShieldOff className="w-3.5 h-3.5 text-slate-500" />
              )}
              <span className="font-mono tabular-nums">{activeRegions.length}</span>
            </button>
          </div>

          {/* Interactive Simulated Chrome Extension Popup */}
          {popupOpen && (
            <div className="absolute right-3.5 top-12 z-20 w-72 bg-[#0B1120] border border-slate-700/90 rounded-xl shadow-2xl p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-800">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-100">SafEkran</p>
                  <p className="text-[11px] font-mono text-slate-400 truncate">
                    {scene.domain} · {activeRegions.length} maske
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateConfig((prev) => ({ ...prev, enabled: !prev.enabled }))
                  }
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded-md border transition-colors cursor-pointer ${
                    config.enabled
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-slate-900 border-slate-700 text-slate-400'
                  }`}
                >
                  {config.enabled ? 'AÇIK' : 'KAPALI'}
                </button>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400 block">Hassasiyet</span>
                <div className="grid grid-cols-4 gap-1 p-0.5 bg-[#111827] border border-slate-800 rounded-md">
                  {SENSITIVITY_OPTIONS.map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() =>
                        onUpdateConfig((prev) => ({ ...prev, sensitivity: lvl }))
                      }
                      className={`py-1 text-[11px] font-medium rounded cursor-pointer ${
                        config.sensitivity === lvl
                          ? 'bg-emerald-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {SENSITIVITY_LABELS[lvl].short}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">Blur Şiddeti</span>
                  <span className="font-mono tabular-nums text-slate-200">
                    {config.blurStrength} px
                  </span>
                </div>
                <input
                  type="range"
                  min={12}
                  max={48}
                  step={2}
                  value={config.blurStrength}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({
                      ...prev,
                      blurStrength: Number(e.target.value),
                    }))
                  }
                  className="w-full accent-emerald-500 cursor-pointer"
                />
              </div>

              <label className="flex items-center justify-between text-[11px] text-slate-300 cursor-pointer">
                <span>Yalnızca hassas bölgeyi blurla</span>
                <input
                  type="checkbox"
                  checked={config.regionalMode}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({
                      ...prev,
                      regionalMode: e.target.checked,
                    }))
                  }
                  className="w-3.5 h-3.5 accent-emerald-500 cursor-pointer"
                />
              </label>

              {siteRule && (
                <button
                  type="button"
                  onClick={() => onToggleSiteRule(siteRule.id)}
                  className="w-full py-1.5 text-[11px] font-medium rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 transition-colors cursor-pointer"
                >
                  {siteRule.enabled
                    ? `${scene.domain} için Duraklat`
                    : `${scene.domain} için Korumayı Aç`}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Rendered Web Page Body inside Chrome */}
        <div className="p-5 bg-[#090E1A] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <p className="font-semibold text-slate-100 truncate">{scene.title}</p>
              <p className="text-slate-400 mt-0.5">
                {scene.subtitle} · {scene.metaLine}
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-400 shrink-0">
              {shieldActiveHere
                ? `${activeRegions.length} yumuşak maske aktif`
                : 'Bu sekmede koruma duraklatıldı'}
            </span>
          </div>

          {/* Media Canvas */}
          <div className="relative rounded-lg overflow-hidden border border-slate-800/80 bg-[#070B14] aspect-[16/10] w-full flex items-center justify-center">
            <RegionalBlurCanvas
              imageUrl={scene.imageUrl}
              alt={scene.title}
              regions={activeRegions}
              enabled={shieldActiveHere}
              blurStyle={config.blurStyle}
              blurStrength={config.blurStrength}
              marginPercent={config.marginPercent}
              showGuides={config.showGuides}
              compareOriginal={compareOriginal}
              className="w-full h-full"
              onImageReady={(img) => {
                loadedImgRef.current = img;
              }}
            />
          </div>

          {/* Page Footer Action Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-xs text-slate-400 max-w-xl leading-relaxed">
              {scene.description}
            </p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onPointerDown={() => setCompareOriginal(true)}
                onPointerUp={() => setCompareOriginal(false)}
                onPointerLeave={() => setCompareOriginal(false)}
                onBlur={() => setCompareOriginal(false)}
                disabled={activeRegions.length === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#111827] hover:bg-slate-800 disabled:opacity-40 border border-slate-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer select-none"
              >
                <Eye className="w-3.5 h-3.5 text-slate-400" />
                <span>{compareOriginal ? 'Orijinal' : 'Basılı Tut: Orijinal'}</span>
              </button>

              <button
                type="button"
                disabled={isAnalyzing}
                onClick={() => void handleRunLiveAiScan()}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{isAnalyzing ? 'Taranıyor...' : 'Canlı AI Doğrula'}</span>
              </button>
            </div>
          </div>

          {analysisNote && (
            <p className="text-xs font-mono text-emerald-400">{analysisNote}</p>
          )}
          {analysisError && (
            <p className="text-xs text-red-400">{analysisError}</p>
          )}
        </div>
      </section>

      {/* Right Control Panel (4 cols) */}
      <aside className="xl:col-span-4 bg-[#111827] border border-slate-800/90 rounded-xl divide-y divide-slate-800/80">
        <div className="p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Eklenti Maske Ayarları
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Buradaki değişiklikler doğrudan Chrome Eklentisi (.zip) paketine yansır.
            </p>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-300">Maskeleme Stili</span>
            <div className="flex items-center gap-1 p-0.5 bg-[#0B1120] border border-slate-800 rounded-md">
              <button
                type="button"
                onClick={() =>
                  onUpdateConfig((prev) => ({ ...prev, blurStyle: 'gaussian' }))
                }
                className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer ${
                  config.blurStyle === 'gaussian'
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Yumuşak Blur
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateConfig((prev) => ({ ...prev, blurStyle: 'pixelate' }))
                }
                className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer ${
                  config.blurStyle === 'pixelate'
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Mozaik
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <label htmlFor="preview-margin" className="text-slate-300">
                Kenar Güvenlik Payı (Feather)
              </label>
              <span className="font-mono tabular-nums text-slate-200">
                +{config.marginPercent}%
              </span>
            </div>
            <input
              id="preview-margin"
              type="range"
              min={0}
              max={24}
              step={2}
              value={config.marginPercent}
              onChange={(e) =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  marginPercent: Number(e.target.value),
                }))
              }
              className="w-full accent-emerald-500 cursor-pointer"
            />
          </div>

          <label className="flex items-center justify-between cursor-pointer pt-1">
            <span className="text-xs text-slate-300">Bölge sınır çizgilerini göster</span>
            <input
              type="checkbox"
              checked={config.showGuides}
              onChange={(e) =>
                onUpdateConfig((prev) => ({ ...prev, showGuides: e.target.checked }))
              }
              className="w-4 h-4 accent-emerald-500 cursor-pointer"
            />
          </label>
        </div>

        {/* Active Categories */}
        <div className="p-5 space-y-3">
          <h3 className="text-xs font-semibold text-slate-200">
            Aktif İçerik Kategorileri
          </h3>
          {(Object.keys(CATEGORY_LABELS) as Array<keyof typeof CATEGORY_LABELS>).map(
            (catKey) => (
              <label
                key={catKey}
                className="flex items-start justify-between gap-3 cursor-pointer"
              >
                <div>
                  <p className="text-xs font-medium text-slate-200">
                    {CATEGORY_LABELS[catKey].label}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                    {CATEGORY_LABELS[catKey].description}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={config.categories[catKey]}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({
                      ...prev,
                      categories: {
                        ...prev.categories,
                        [catKey]: e.target.checked,
                      },
                    }))
                  }
                  className="mt-0.5 w-4 h-4 accent-emerald-500 shrink-0 cursor-pointer"
                />
              </label>
            ),
          )}
        </div>

        {/* Detected Regions Summary */}
        <div className="p-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">Bu Sekmedeki Maskeler</span>
            <span className="font-mono tabular-nums text-slate-400">
              {activeRegions.length}
            </span>
          </div>
          {activeRegions.length === 0 ? (
            <p className="text-xs text-slate-500">
              {shieldActiveHere
                ? 'Seçili hassasiyette maskelenecek bölge yok.'
                : 'Bu site için koruma kapalı veya hariç tutuldu.'}
            </p>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {activeRegions.map((reg) => (
                <div
                  key={reg.id}
                  className="py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <span className="text-slate-200 truncate">{reg.label}</span>
                  <span className="font-mono tabular-nums text-emerald-400 shrink-0">
                    %{Math.round(reg.confidence * 100)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
