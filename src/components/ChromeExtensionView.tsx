import { useMemo, useState } from 'react';
import { Check, Copy, Download, Plus, Trash2 } from 'lucide-react';
import { SensitivityLevel, ShieldConfig, SiteRule } from '../types';
import { SENSITIVITY_LABELS } from '../data/presets';
import {
  buildChromeExtensionTextFiles,
  buildChromeExtensionZipBlob,
  ChromeExtensionOptions,
} from '../utils/chromeExtensionBuilder';

interface ChromeExtensionViewProps {
  config: ShieldConfig;
  onUpdateConfig: (updater: (prev: ShieldConfig) => ShieldConfig) => void;
  siteRules: SiteRule[];
  onAddExcludedDomain: (domain: string) => void;
  onEnableDomainRule: (id: string) => void;
}

const SENSITIVITY_OPTIONS: SensitivityLevel[] = ['low', 'medium', 'high', 'strict'];

export function ChromeExtensionView({
  config,
  onUpdateConfig,
  siteRules,
  onAddExcludedDomain,
  onEnableDomainRule,
}: ChromeExtensionViewProps) {
  const [newDomain, setNewDomain] = useState('');
  const [domainError, setDomainError] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadSuccess, setDownloadSuccess] = useState(false);
  const [selectedFilePath, setSelectedFilePath] = useState<string>('manifest.json');
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const excludedRules = useMemo(
    () => siteRules.filter((rule) => !rule.enabled),
    [siteRules],
  );

  const options: ChromeExtensionOptions = useMemo(
    () => ({
      sensitivity: config.sensitivity,
      blurStyle: config.blurStyle,
      blurStrength: config.blurStrength,
      marginPercent: config.marginPercent,
      protectImages: config.protectImages,
      protectVideos: config.protectVideos,
      protectBackgrounds: config.protectBackgrounds,
      regionalMode: config.regionalMode,
      excludedDomains: excludedRules.map((r) => r.domain),
    }),
    [config, excludedRules],
  );

  const files = useMemo(() => buildChromeExtensionTextFiles(options), [options]);
  const selectedFile =
    files.find((f) => f.path === selectedFilePath) ?? files[0];

  async function handleDownloadZip() {
    setIsDownloading(true);
    setDownloadSuccess(false);
    try {
      const blob = await buildChromeExtensionZipBlob(options);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'safekran-chrome-eklentisi-v1.3.zip';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      setDownloadSuccess(true);
      window.setTimeout(() => setDownloadSuccess(false), 3500);
    } finally {
      setIsDownloading(false);
    }
  }

  function handleAddDomain(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = newDomain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/\/.*$/, '');
    if (!cleaned || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(cleaned)) {
      setDomainError('Geçerli bir alan adı girin (ör. bankaniz.com).');
      return;
    }
    if (excludedRules.some((r) => r.domain === cleaned)) {
      setDomainError('Bu site zaten hariç listesinde.');
      return;
    }
    onAddExcludedDomain(cleaned);
    setNewDomain('');
    setDomainError(null);
  }

  async function handleCopyFile() {
    try {
      await navigator.clipboard.writeText(selectedFile.content);
      setCopiedPath(selectedFile.path);
      window.setTimeout(() => setCopiedPath(null), 1800);
    } catch {
      setCopiedPath(null);
    }
  }

  return (
    <div className="space-y-8">
      {/* Top Configurator + Desktop Chrome Setup Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-8 items-start">
        {/* Left: Extension Package Configurator */}
        <section className="xl:col-span-7 bg-[#111827] border border-slate-800/90 rounded-xl divide-y divide-slate-800/80">
          <div className="p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Chrome Eklenti Paketi Yapılandırması
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Manifest V3 (v1.3) · Tüm sitelerde yumuşak kenarlı (feathered) bölgesel blur · 700px kaydırma öngörüsü
              </p>
            </div>

            <button
              type="button"
              disabled={isDownloading}
              onClick={() => void handleDownloadZip()}
              className="flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-950 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {downloadSuccess ? (
                <>
                  <Check className="w-4 h-4" />
                  <span>ZIP İndirildi</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>{isDownloading ? 'Hazırlanıyor...' : 'Chrome Eklentisini İndir (.zip)'}</span>
                </>
              )}
            </button>
          </div>

          {/* Media Coverage Toggles */}
          <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-3">
              <span className="text-sm font-medium text-slate-200 block">
                Korunan Tarayıcı Medyaları
              </span>
              <label className="flex items-start justify-between gap-3 cursor-pointer">
                <div>
                  <p className="text-xs font-medium text-slate-200">Tüm Görseller (&lt;img&gt;, &lt;picture&gt;)</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Sosyal medya, haber ve e-ticaret görsellerini cross-origin hatası üretmeden tarar.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={config.protectImages}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({ ...prev, protectImages: e.target.checked }))
                  }
                  className="mt-0.5 w-4 h-4 accent-emerald-500 rounded shrink-0 cursor-pointer"
                />
              </label>

              <label className="flex items-start justify-between gap-3 cursor-pointer">
                <div>
                  <p className="text-xs font-medium text-slate-200">Tüm Videolar (&lt;video&gt;)</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    YouTube, Reels ve HTML5 oynatıcılarda 30fps canlı piksel maskesiyle korur.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={config.protectVideos}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({ ...prev, protectVideos: e.target.checked }))
                  }
                  className="mt-0.5 w-4 h-4 accent-emerald-500 rounded shrink-0 cursor-pointer"
                />
              </label>

              <label className="flex items-start justify-between gap-3 cursor-pointer">
                <div>
                  <p className="text-xs font-medium text-slate-200">CSS Arka Plan Görselleri</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Banner, kart ve reklam alanlarındaki arka plan medyalarını da kapsar.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={config.protectBackgrounds}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({ ...prev, protectBackgrounds: e.target.checked }))
                  }
                  className="mt-0.5 w-4 h-4 accent-emerald-500 rounded shrink-0 cursor-pointer"
                />
              </label>

              <label className="flex items-start justify-between gap-3 cursor-pointer pt-2 border-t border-slate-800/70">
                <div>
                  <p className="text-xs font-medium text-slate-200">Yalnızca Hassas Bölgeyi Blurla</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Kapalıysa tespit edilen görsel veya video tamamen bulanıklaştırılır.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={config.regionalMode}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({ ...prev, regionalMode: e.target.checked }))
                  }
                  className="mt-0.5 w-4 h-4 accent-emerald-500 rounded shrink-0 cursor-pointer"
                />
              </label>
            </div>

            {/* Sensitivity, Blur & Excluded Domains Synced Globally */}
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-slate-200">Varsayılan Hassasiyet</span>
                  <span className="text-slate-400">
                    {SENSITIVITY_LABELS[config.sensitivity].label}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1 p-1 bg-[#0B1120] border border-slate-800 rounded-lg">
                  {SENSITIVITY_OPTIONS.map((level) => (
                    <button
                      key={level}
                      type="button"
                      onClick={() => onUpdateConfig((prev) => ({ ...prev, sensitivity: level }))}
                      className={`py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                        config.sensitivity === level
                          ? 'bg-emerald-500 text-slate-950'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {SENSITIVITY_LABELS[level].short}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="ext-blur-strength" className="text-slate-300">
                    Blur Şiddeti
                  </label>
                  <span className="font-mono tabular-nums text-slate-200">
                    {config.blurStrength} px
                  </span>
                </div>
                <input
                  id="ext-blur-strength"
                  type="range"
                  min={12}
                  max={48}
                  step={2}
                  value={config.blurStrength}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({ ...prev, blurStrength: Number(e.target.value) }))
                  }
                  className="w-full accent-emerald-500 cursor-pointer"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="ext-margin" className="text-slate-300">
                    Yumuşak Kenar Payı (Feather)
                  </label>
                  <span className="font-mono tabular-nums text-slate-200">
                    +{config.marginPercent}%
                  </span>
                </div>
                <input
                  id="ext-margin"
                  type="range"
                  min={0}
                  max={24}
                  step={2}
                  value={config.marginPercent}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({ ...prev, marginPercent: Number(e.target.value) }))
                  }
                  className="w-full accent-emerald-500 cursor-pointer"
                />
              </div>

              {/* Excluded Domains (synced with Site Rules) */}
              <div className="space-y-2 pt-2 border-t border-slate-800/70">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300">Hariç Tutulan Siteler</span>
                  <span className="font-mono tabular-nums text-slate-500">
                    {excludedRules.length} site
                  </span>
                </div>
                <form onSubmit={handleAddDomain} className="flex gap-2">
                  <input
                    type="text"
                    value={newDomain}
                    onChange={(e) => setNewDomain(e.target.value)}
                    placeholder="ornek-site.com"
                    className="flex-1 min-w-0 px-3 py-1.5 text-xs font-mono bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                  <button
                    type="submit"
                    className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Hariç Tut</span>
                  </button>
                </form>
                {domainError && <p className="text-[11px] text-red-400">{domainError}</p>}
                <div className="divide-y divide-slate-800/70">
                  {excludedRules.length === 0 ? (
                    <p className="py-2 text-[11px] text-slate-500">
                      Hariç tutulan site yok; koruma tüm web sitelerinde etkin.
                    </p>
                  ) : (
                    excludedRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="py-1.5 flex items-center justify-between text-xs font-mono text-slate-300"
                      >
                        <span className="truncate">{rule.domain}</span>
                        <button
                          type="button"
                          aria-label={`${rule.domain} sitesini tekrar korumaya al`}
                          onClick={() => onEnableDomainRule(rule.id)}
                          className="p-1 text-slate-500 hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Right: Desktop Chrome / Chromium Installation & Shortcuts */}
        <section className="xl:col-span-5 bg-[#111827] border border-slate-800/90 rounded-xl divide-y divide-slate-800/80">
          <div className="p-6">
            <h2 className="text-base font-semibold text-slate-100">
              Chrome Tarayıcıya Kurulum
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Google Chrome, Microsoft Edge, Brave, Arc ve Opera tarayıcılarıyla tam uyumludur.
            </p>
          </div>

          <div className="p-6 space-y-4">
            <div className="space-y-1">
              <p className="text-xs font-mono text-emerald-400">01. Paketi İndir ve Klasöre Çıkar</p>
              <p className="text-xs text-slate-300 leading-relaxed">
                Soldaki <strong>Chrome Eklentisini İndir (.zip)</strong> düğmesiyle güncel ayarlarınıza göre oluşturulan paketi indirin ve ZIP dosyasını bir klasöre açın.
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-xs font-mono text-emerald-400">02. Uzantılar Sayfasını Aç</p>
              <p className="text-xs text-slate-300 leading-relaxed">
                Adres çubuğuna <code className="font-mono text-slate-100">chrome://extensions</code> yazın ve sağ üst köşedeki <strong>Geliştirici modu</strong> anahtarını açın.
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-xs font-mono text-emerald-400">03. Klasörü Yükle — Tüm Sekmelerde Aktif</p>
              <p className="text-xs text-slate-300 leading-relaxed">
                Daha önce yüklediğiniz eski sürüm varsa kaldırın ve <strong>Paketlenmemiş öğe yükle</strong> düğmesiyle açtığınız klasörü seçin. Açık olan tüm web sekmelerinde otomatik devreye girer.
              </p>
            </div>
          </div>

          <div className="p-6 space-y-2.5 bg-[#0F172A]/50">
            <h3 className="text-xs font-semibold text-slate-200">
              Tarayıcı İçi Hızlı Kısayollar
            </h3>
            <div className="space-y-1.5 text-xs text-slate-400 leading-relaxed">
              <p>
                <strong className="font-mono text-slate-200">Alt + Tıkla:</strong> Herhangi bir görsel veya videoyu anında (0 ms) manuel blurla veya maskeyi kaldır.
              </p>
              <p>
                <strong className="font-mono text-slate-200">Alt + Shift + B:</strong> Açık sekmenin tamamında acil gizlilik perdesini tek hamlede aç / kapat.
              </p>
              <p className="pt-1 text-[11px] text-slate-500">
                Araç çubuğundaki SafEkran simgesini sabitleyerek bulunduğunuz siteyi tek tıkla duraklatabilir veya hassasiyeti anında değiştirebilirsiniz.
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* Interactive Manifest V3 Source Inspector */}
      <section className="bg-[#111827] border border-slate-800/90 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1">
            {files.map((file) => {
              const active = file.path === selectedFile.path;
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setSelectedFilePath(file.path)}
                  className={`px-2.5 py-1.5 text-xs font-mono rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-slate-800 text-emerald-300 font-medium'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {file.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void handleCopyFile()}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copiedPath === selectedFile.path ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                <span>Kopyalandı</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Kodu Kopyala</span>
              </>
            )}
          </button>
        </div>

        <div className="px-5 py-2.5 bg-[#0D1424] border-b border-slate-800/70 text-xs text-slate-400">
          {selectedFile.description}
        </div>

        <pre className="p-5 bg-[#090E1A] text-xs font-mono text-slate-300 overflow-x-auto max-h-[420px] leading-relaxed">
          <code>{selectedFile.content}</code>
        </pre>
      </section>
    </div>
  );
}
