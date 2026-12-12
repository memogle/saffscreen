import { useEffect, useState } from 'react';
import {
  Globe,
  Menu,
  Puzzle,
  ScanSearch,
  Shield,
  ShieldOff,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  ScanHistoryEntry,
  ShieldConfig,
  SiteRule,
  WorkspaceView,
} from './types';
import {
  DEFAULT_SHIELD_CONFIG,
  DEFAULT_SITE_RULES,
  INITIAL_SCAN_HISTORY,
} from './data/presets';
import { ChromeExtensionView } from './components/ChromeExtensionView';
import { BrowserPreviewView } from './components/BrowserPreviewView';
import { LiveBlurLabView } from './components/LiveBlurLabView';
import { SiteRulesAndLogsView } from './components/SiteRulesAndLogsView';

const STORAGE_KEYS = {
  config: 'safekran_chrome_config_v3',
  siteRules: 'safekran_site_rules_v1',
  history: 'safekran_chrome_history_v1',
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const NAV_ITEMS: Array<{
  id: WorkspaceView;
  label: string;
  breadcrumb: string;
  heading: string;
  subtitle: string;
  icon: typeof Puzzle;
}> = [
  {
    id: 'extension',
    label: 'Eklenti Paketi',
    breadcrumb: 'Chrome Eklentisi (.zip)',
    heading: 'SafEkran Chrome Eklentisi',
    subtitle:
      'Tarayıcıdaki tüm görseller, arka plan medyaları ve videolarda yumuşak kenarlı otomatik bölgesel blurlama yapan Manifest V3 eklentisini yapılandırıp indirin.',
    icon: Puzzle,
  },
  {
    id: 'preview',
    label: 'Tarayıcı Önizleme',
    breadcrumb: 'Chrome Sekme Önizlemesi',
    heading: 'Chrome Tarayıcı ve Popup Önizlemesi',
    subtitle:
      'YouTube, Instagram Web, galeri ve e-ticaret sekmelerinde eklenti menüsünün ve yumuşak bölgesel maskelemenin davranışını canlı test edin.',
    icon: Globe,
  },
  {
    id: 'lab',
    label: 'Canlı Blurlama Testi',
    breadcrumb: 'Canlı Blurlama Laboratuvarı',
    heading: 'Anlık Görsel, Video ve Sekme Testi',
    subtitle:
      'Kendi görsel, video veya açık tarayıcı sekmenizde 0 ms manuel müdahale, açı değişimi ve sessiz video takibini deneyin.',
    icon: ScanSearch,
  },
  {
    id: 'sites',
    label: 'Site Kuralları',
    breadcrumb: 'Site Kuralları ve Kayıtlar',
    heading: 'Web Sitesi Kuralları ve Tarama Kayıtları',
    subtitle:
      'Eklentinin hangi alan adlarında çalışacağını veya hariç tutulacağını yönetin; değişiklikler doğrudan indirilen ZIP paketine yansır.',
    icon: SlidersHorizontal,
  },
];

export default function App() {
  const [activeView, setActiveView] = useState<WorkspaceView>('extension');
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [config, setConfig] = useState<ShieldConfig>(() => ({
    ...DEFAULT_SHIELD_CONFIG,
    ...readStorage<Partial<ShieldConfig>>(STORAGE_KEYS.config, {}),
  }));
  const [siteRules, setSiteRules] = useState<SiteRule[]>(() =>
    readStorage(STORAGE_KEYS.siteRules, DEFAULT_SITE_RULES),
  );
  const [history, setHistory] = useState<ScanHistoryEntry[]>(() =>
    readStorage(STORAGE_KEYS.history, INITIAL_SCAN_HISTORY),
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.config, JSON.stringify(config));
    } catch {
      // ignore storage quota errors
    }
  }, [config]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.siteRules, JSON.stringify(siteRules));
    } catch {
      // ignore storage quota errors
    }
  }, [siteRules]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(history));
    } catch {
      // ignore storage quota errors
    }
  }, [history]);

  const currentNav = NAV_ITEMS.find((item) => item.id === activeView) ?? NAV_ITEMS[0];

  function handleToggleSiteRule(id: string) {
    setSiteRules((prev) =>
      prev.map((rule) => (rule.id === id ? { ...rule, enabled: !rule.enabled } : rule)),
    );
  }

  function handleUpdateSiteRule(id: string, patch: Partial<SiteRule>) {
    setSiteRules((prev) =>
      prev.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
    );
  }

  function handleAddSiteRule(rule: SiteRule) {
    setSiteRules((prev) => [...prev, rule]);
  }

  function handleDeleteSiteRule(id: string) {
    setSiteRules((prev) => prev.filter((rule) => rule.id !== id));
  }

  function handleAddExcludedDomain(domain: string) {
    setSiteRules((prev) => {
      const existing = prev.find((r) => r.domain.toLowerCase() === domain.toLowerCase());
      if (existing) {
        return prev.map((r) => (r.id === existing.id ? { ...r, enabled: false } : r));
      }
      return [
        ...prev,
        {
          id: `site-${Date.now()}`,
          name: domain,
          domain,
          categoryLabel: 'Hariç Tutulan',
          enabled: false,
          sensitivityOverride: 'global',
          mediaScope: 'all',
        },
      ];
    });
  }

  function handleEnableDomainRule(id: string) {
    setSiteRules((prev) =>
      prev.map((rule) => (rule.id === id ? { ...rule, enabled: true } : rule)),
    );
  }

  function handleAddHistory(entry: ScanHistoryEntry) {
    setHistory((prev) => [entry, ...prev].slice(0, 60));
  }

  function handleClearHistory() {
    setHistory([]);
  }

  function selectView(view: WorkspaceView) {
    setActiveView(view);
    setDrawerOpen(false);
  }

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex">
      {/* Desktop Sidebar (256px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-[#0D1424] border-r border-slate-800/90 sticky top-0 h-screen">
        {/* Brand Wordmark */}
        <div className="h-16 px-6 flex items-center border-b border-slate-800/80">
          <button
            type="button"
            onClick={() => selectView('extension')}
            className="text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            SafEkran
          </button>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 px-3 py-5 space-y-1" aria-label="Ana menü">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectView(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-slate-800/90 text-slate-50'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/40'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    active ? 'text-emerald-400' : 'text-slate-500'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Master Chrome Shield Switch */}
        <div className="p-4 border-t border-slate-800/80">
          <button
            type="button"
            onClick={() => setConfig((prev) => ({ ...prev, enabled: !prev.enabled }))}
            className={`w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-lg border transition-colors cursor-pointer ${
              config.enabled
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/15'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {config.enabled ? (
                <Shield className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <ShieldOff className="w-4 h-4 text-slate-500 shrink-0" />
              )}
              <span className="text-xs font-semibold truncate">
                {config.enabled ? 'Eklenti Kalkanı Açık' : 'Eklenti Kalkanı Kapalı'}
              </span>
            </div>
            <span className="text-[11px] font-mono shrink-0">
              {config.enabled ? 'AÇIK' : 'KAPALI'}
            </span>
          </button>
        </div>
      </aside>

      {/* Narrow Window Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-72 max-w-[82vw] bg-[#0D1424] border-r border-slate-800 flex flex-col h-full z-10">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-800/80">
              <span
                className="text-lg font-bold tracking-tight text-slate-50"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                SafEkran
              </span>
              <button
                type="button"
                aria-label="Menüyü kapat"
                onClick={() => setDrawerOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 px-3 py-4 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectView(item.id)}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors cursor-pointer ${
                      active
                        ? 'bg-slate-800 text-slate-50'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        active ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="p-4 border-t border-slate-800/80">
              <button
                type="button"
                onClick={() => setConfig((prev) => ({ ...prev, enabled: !prev.enabled }))}
                className={`w-full flex items-center justify-between px-3.5 py-3 rounded-lg border text-xs font-semibold cursor-pointer ${
                  config.enabled
                    ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                    : 'bg-slate-900 border-slate-800 text-slate-400'
                }`}
              >
                <span>{config.enabled ? 'Eklenti Kalkanı Açık' : 'Eklenti Kalkanı Kapalı'}</span>
                <span className="font-mono">{config.enabled ? 'AÇIK' : 'KAPALI'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left, 1 primary action on right */}
        <header className="h-16 px-6 border-b border-slate-800/90 bg-[#0B1120]/95 sticky top-0 z-30 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Menüyü aç"
              onClick={() => setDrawerOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-300 hover:text-white cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 whitespace-nowrap shrink-0">SafEkran</span>
              <span className="text-slate-600" aria-hidden="true">/</span>
              <span className="font-medium text-slate-100 truncate">{currentNav.breadcrumb}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {activeView !== 'extension' ? (
              <button
                type="button"
                onClick={() => selectView('extension')}
                className="px-4 py-2 text-xs font-semibold text-slate-950 bg-emerald-500 hover:bg-emerald-400 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Eklenti Paketini İndir
              </button>
            ) : (
              <button
                type="button"
                onClick={() => selectView('preview')}
                className="px-4 py-2 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Tarayıcıda Önizle
              </button>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 w-full max-w-[1320px] mx-auto px-6 py-7 space-y-6">
          <div className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-50">
              {currentNav.heading}
            </h1>
            <p className="text-sm text-slate-400 max-w-3xl leading-relaxed">
              {currentNav.subtitle}
            </p>
          </div>

          {activeView === 'extension' && (
            <ChromeExtensionView
              config={config}
              onUpdateConfig={setConfig}
              siteRules={siteRules}
              onAddExcludedDomain={handleAddExcludedDomain}
              onEnableDomainRule={handleEnableDomainRule}
            />
          )}

          {activeView === 'preview' && (
            <BrowserPreviewView
              config={config}
              onUpdateConfig={setConfig}
              siteRules={siteRules}
              onToggleSiteRule={handleToggleSiteRule}
              onAddHistory={handleAddHistory}
            />
          )}

          {activeView === 'lab' && (
            <LiveBlurLabView
              config={config}
              onUpdateConfig={setConfig}
              onAddHistory={handleAddHistory}
            />
          )}

          {activeView === 'sites' && (
            <SiteRulesAndLogsView
              siteRules={siteRules}
              onToggleSiteRule={handleToggleSiteRule}
              onUpdateSiteRule={handleUpdateSiteRule}
              onAddSiteRule={handleAddSiteRule}
              onDeleteSiteRule={handleDeleteSiteRule}
              history={history}
              onClearHistory={handleClearHistory}
              onNavigateToLab={() => selectView('lab')}
            />
          )}
        </main>
      </div>
    </div>
  );
}
