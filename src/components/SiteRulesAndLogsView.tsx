import { useMemo, useState } from 'react';
import { Plus, Search, Trash2 } from 'lucide-react';
import { MediaScope, ScanHistoryEntry, SensitivityLevel, SiteRule } from '../types';
import { SENSITIVITY_LABELS } from '../data/presets';

interface SiteRulesAndLogsViewProps {
  siteRules: SiteRule[];
  onToggleSiteRule: (id: string) => void;
  onUpdateSiteRule: (id: string, patch: Partial<SiteRule>) => void;
  onAddSiteRule: (rule: SiteRule) => void;
  onDeleteSiteRule: (id: string) => void;
  history: ScanHistoryEntry[];
  onClearHistory: () => void;
  onNavigateToLab: () => void;
}

const SOURCE_FILTER_TABS: Array<{ id: 'all' | ScanHistoryEntry['sourceType']; label: string }> = [
  { id: 'all', label: 'Tümü' },
  { id: 'browser', label: 'Tarayıcı' },
  { id: 'image', label: 'Görsel' },
  { id: 'video', label: 'Video' },
  { id: 'screen', label: 'Sekme' },
];

export function SiteRulesAndLogsView({
  siteRules,
  onToggleSiteRule,
  onUpdateSiteRule,
  onAddSiteRule,
  onDeleteSiteRule,
  history,
  onClearHistory,
  onNavigateToLab,
}: SiteRulesAndLogsViewProps) {
  const [newName, setNewName] = useState('');
  const [newDomain, setNewDomain] = useState('');
  const [newCategory, setNewCategory] = useState('Sosyal Medya');
  const [formError, setFormError] = useState<string | null>(null);

  const [historySearch, setHistorySearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | ScanHistoryEntry['sourceType']>('all');

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return history.filter((item) => {
      if (sourceFilter !== 'all' && item.sourceType !== sourceFilter) return false;
      if (!q) return true;
      return (
        item.sourceName.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q)
      );
    });
  }, [history, historySearch, sourceFilter]);

  function handleAddSite(e: React.FormEvent) {
    e.preventDefault();
    const cleanedDomain = newDomain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/\/.*$/, '');
    const trimmedName = newName.trim() || cleanedDomain;

    if (!cleanedDomain || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(cleanedDomain)) {
      setFormError('Geçerli bir alan adı girin (ör. reddit.com veya haberler.com).');
      return;
    }
    if (siteRules.some((r) => r.domain.toLowerCase() === cleanedDomain)) {
      setFormError('Bu alan adı zaten kural listesinde bulunuyor.');
      return;
    }

    onAddSiteRule({
      id: `site-${Date.now()}`,
      name: trimmedName,
      domain: cleanedDomain,
      categoryLabel: newCategory,
      enabled: true,
      sensitivityOverride: 'global',
      mediaScope: 'all',
    });

    setNewName('');
    setNewDomain('');
    setFormError(null);
  }

  return (
    <div className="space-y-8">
      {/* Domain Rules Table Synced with Chrome Extension */}
      <section className="bg-[#111827] border border-slate-800/90 rounded-xl overflow-hidden">
        <div className="p-6 border-b border-slate-800/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Web Sitesi ve Alan Adı Kuralları
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Chrome eklentisi tüm açık sitelerde otomatik çalışır. Hariç tutulan (kapalı) alan adları indirilen <code className="font-mono text-slate-300">.zip</code> paketine doğrudan eklenir.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
            {siteRules.filter((r) => r.enabled).length} korunan · {siteRules.filter((r) => !r.enabled).length} hariç
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] text-slate-400 bg-[#0F172A]/60">
                <th className="py-3 pl-6 pr-4 font-medium">Web Sitesi</th>
                <th className="py-3 px-4 font-medium">Alan Adı (Host)</th>
                <th className="py-3 px-4 font-medium">Medya Kapsamı</th>
                <th className="py-3 px-4 font-medium">Hassasiyet</th>
                <th className="py-3 px-4 font-medium">Durum</th>
                <th className="py-3 pl-4 pr-6 font-medium text-right">İşlem</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-xs">
              {siteRules.map((rule) => (
                <tr key={rule.id} className="hover:bg-slate-800/30 transition-colors">
                  <td className="py-3 pl-6 pr-4">
                    <p className="font-medium text-slate-100">{rule.name}</p>
                    <p className="text-[11px] text-slate-500">{rule.categoryLabel}</p>
                  </td>
                  <td className="py-3 px-4 font-mono text-slate-300">{rule.domain}</td>
                  <td className="py-3 px-4">
                    <select
                      aria-label={`${rule.domain} medya kapsamı`}
                      value={rule.mediaScope}
                      onChange={(e) =>
                        onUpdateSiteRule(rule.id, {
                          mediaScope: e.target.value as MediaScope,
                        })
                      }
                      className="bg-[#0B1120] border border-slate-700/80 text-slate-200 rounded-md px-2.5 py-1.5 text-xs cursor-pointer"
                    >
                      <option value="all">Görsel + Video + CSS</option>
                      <option value="images_only">Yalnızca Görseller</option>
                      <option value="videos_only">Yalnızca Videolar</option>
                    </select>
                  </td>
                  <td className="py-3 px-4">
                    <select
                      aria-label={`${rule.domain} hassasiyet profili`}
                      value={rule.sensitivityOverride}
                      onChange={(e) =>
                        onUpdateSiteRule(rule.id, {
                          sensitivityOverride: e.target.value as SensitivityLevel | 'global',
                        })
                      }
                      className="bg-[#0B1120] border border-slate-700/80 text-slate-200 rounded-md px-2.5 py-1.5 text-xs cursor-pointer"
                    >
                      <option value="global">Genel Eklenti Profili</option>
                      <option value="low">{SENSITIVITY_LABELS.low.label}</option>
                      <option value="medium">{SENSITIVITY_LABELS.medium.label}</option>
                      <option value="high">{SENSITIVITY_LABELS.high.label}</option>
                      <option value="strict">{SENSITIVITY_LABELS.strict.label}</option>
                    </select>
                  </td>
                  <td className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => onToggleSiteRule(rule.id)}
                      className={`px-3 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                        rule.enabled
                          ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/20'
                          : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {rule.enabled ? 'Koruma Açık' : 'Hariç Tutuldu'}
                    </button>
                  </td>
                  <td className="py-3 pl-4 pr-6 text-right">
                    {!rule.previewSiteId ? (
                      <button
                        type="button"
                        onClick={() => onDeleteSiteRule(rule.id)}
                        aria-label={`${rule.domain} kuralını kaldır`}
                        className="p-1.5 text-slate-400 hover:text-red-400 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    ) : (
                      <span className="text-[11px] text-slate-500">Önizleme</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Add Custom Domain Rule Form */}
        <form
          onSubmit={handleAddSite}
          className="p-6 border-t border-slate-800/80 bg-[#0F172A]/40 space-y-3"
        >
          <p className="text-xs font-medium text-slate-300">
            Yeni Web Sitesi Kuralı veya Hariç Tutulacak Alan Adı Ekle
          </p>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <input
              type="text"
              placeholder="Site adı (ör. Reddit)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="md:col-span-3 px-3.5 py-2 text-xs bg-[#0B1120] border border-slate-700/80 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
            <input
              type="text"
              placeholder="Alan adı (ör. reddit.com)"
              value={newDomain}
              onChange={(e) => setNewDomain(e.target.value)}
              className="md:col-span-4 px-3.5 py-2 text-xs font-mono bg-[#0B1120] border border-slate-700/80 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
            <select
              aria-label="Site kategorisi"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              className="md:col-span-3 px-3 py-2 text-xs bg-[#0B1120] border border-slate-700/80 rounded-lg text-slate-200 focus:outline-none focus:border-emerald-500"
            >
              <option value="Sosyal Medya">Sosyal Medya</option>
              <option value="Video Akışı">Video Akışı</option>
              <option value="Haber ve Galeri">Haber ve Galeri</option>
              <option value="E-Ticaret">E-Ticaret</option>
              <option value="Ofis / Üretkenlik">Ofis / Üretkenlik</option>
              <option value="Diğer">Diğer</option>
            </select>
            <button
              type="submit"
              className="md:col-span-2 flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-emerald-500 hover:bg-emerald-400 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Ekle</span>
            </button>
          </div>
          {formError && <p className="text-xs text-red-400">{formError}</p>}
        </form>
      </section>

      {/* Scan History Log */}
      <section className="bg-[#111827] border border-slate-800/90 rounded-xl overflow-hidden">
        <div className="p-6 border-b border-slate-800/80 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Tarama Kayıtları
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Yalnızca yerel tarayıcı belleğinde tutulan metinsel özetler; taranan görüntüler saklanmaz.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                placeholder="Site veya özet ara..."
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                className="pl-8 pr-3 py-1.5 text-xs bg-[#0B1120] border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 w-52"
              />
            </div>

            <div className="inline-flex items-center gap-1 p-1 bg-[#0B1120] border border-slate-800 rounded-lg">
              {SOURCE_FILTER_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSourceFilter(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    sourceFilter === tab.id
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {history.length > 0 && (
              <button
                type="button"
                onClick={onClearHistory}
                className="px-3 py-1.5 text-xs font-medium text-slate-400 hover:text-red-300 border border-slate-800 hover:border-red-900/60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                Temizle
              </button>
            )}
          </div>
        </div>

        {filteredHistory.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <p className="text-sm font-medium text-slate-200">
              {history.length === 0
                ? 'Henüz kayıtlı tarama bulunmuyor'
                : 'Arama kriterine uyan tarama kaydı bulunamadı'}
            </p>
            <p className="text-xs text-slate-400">
              Tarayıcı Önizleme veya Canlı Blurlama Testi üzerinden doğrulama çalıştırdığınızda özet kayıtlar burada listelenir.
            </p>
            {history.length === 0 && (
              <button
                type="button"
                onClick={onNavigateToLab}
                className="mt-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-emerald-500 hover:bg-emerald-400 rounded-lg cursor-pointer"
              >
                Canlı Teste Geç
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] text-slate-400 bg-[#0F172A]/60">
                  <th className="py-3 pl-6 pr-4 font-medium">Zaman</th>
                  <th className="py-3 px-4 font-medium">Kaynak</th>
                  <th className="py-3 px-4 font-medium">Özet</th>
                  <th className="py-3 px-4 font-medium text-right">Bölge</th>
                  <th className="py-3 pl-4 pr-6 font-medium text-right">Süre</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-xs">
                {filteredHistory.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 pl-6 pr-4 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {item.timestamp}
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-medium text-slate-200">{item.sourceName}</p>
                      <p className="text-[11px] text-slate-500">
                        {item.sourceType === 'browser'
                          ? 'Tarayıcı'
                          : item.sourceType === 'image'
                            ? 'Görsel'
                            : item.sourceType === 'video'
                              ? 'Video'
                              : 'Canlı Sekme'}
                        {' · '}
                        {SENSITIVITY_LABELS[item.sensitivity].label}
                        {' · '}
                        {item.blurStyle === 'gaussian' ? 'Yumuşak Blur' : 'Mozaik'}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-slate-300 max-w-md">{item.summary}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      <span
                        className={
                          item.regionsDetected > 0
                            ? 'text-amber-400 font-medium'
                            : 'text-emerald-400 font-medium'
                        }
                      >
                        {item.regionsDetected}
                      </span>
                    </td>
                    <td className="py-3 pl-4 pr-6 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {item.elapsedMs ? `${item.elapsedMs} ms` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
