import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  History,
  Lock,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PAYROLL_CORE_FIELD_KEYS,
  PAYROLL_EXPORT_FIELDS,
  type PayrollExportFieldKey,
  type PayrollExportFormat,
  type PayrollModuleConfig,
  type PayrollModuleHistoryEntry,
  type PayrollRosterResponse,
} from '../../shared/types/payroll.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

function formatShortDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function SuperAdminPayrollModuleConsole() {
  const { apiClient } = usePlatform();
  const [config, setConfig] = useState<PayrollModuleConfig | null>(null);
  const [history, setHistory] = useState<PayrollModuleHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [enabled, setEnabled] = useState(true);
  const [version, setVersion] = useState('1.0.0');
  const [allowedFormats, setAllowedFormats] = useState<PayrollExportFormat[]>([
    'xlsx',
    'csv',
    'pdf',
  ]);
  const [defaultFields, setDefaultFields] = useState<PayrollExportFieldKey[]>([
    ...PAYROLL_CORE_FIELD_KEYS,
  ]);
  const [requireCompleteBankDetails, setRequireCompleteBankDetails] =
    useState(false);
  const [maintenanceNotice, setMaintenanceNotice] = useState('');
  const [releaseNotes, setReleaseNotes] = useState('');

  const hydrateForm = (cfg: PayrollModuleConfig) => {
    setConfig(cfg);
    setEnabled(cfg.enabled);
    setVersion(cfg.version);
    setAllowedFormats([...cfg.allowedExportFormats]);
    setDefaultFields([...cfg.defaultSelectedFields]);
    setRequireCompleteBankDetails(cfg.requireCompleteBankDetails);
    setMaintenanceNotice(cfg.maintenanceNotice);
    setReleaseNotes(cfg.releaseNotes);
  };

  const loadModuleState = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cfgRes, histRes] = await Promise.all([
        apiClient.get<{ config: PayrollModuleConfig }>('/payroll/config'),
        apiClient.get<{ items: PayrollModuleHistoryEntry[] }>(
          '/payroll/admin/history',
        ),
      ]);
      hydrateForm(cfgRes.data.config);
      setHistory(histRes.data.items);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load Payroll module settings.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadModuleState();
  }, [loadModuleState]);

  const toggleFormat = (fmt: PayrollExportFormat) => {
    setAllowedFormats((prev) =>
      prev.includes(fmt)
        ? prev.length > 1
          ? prev.filter((f) => f !== fmt)
          : prev
        : [...prev, fmt],
    );
  };

  const toggleDefaultField = (key: PayrollExportFieldKey) => {
    setDefaultFields((prev) =>
      prev.includes(key)
        ? prev.length > 1
          ? prev.filter((k) => k !== key)
          : prev
        : [...prev, key],
    );
  };

  const handleSaveUpdate = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.put<{
        config: PayrollModuleConfig;
        history: PayrollModuleHistoryEntry[];
      }>('/payroll/admin/config', {
        enabled,
        version: version.trim(),
        allowedExportFormats: allowedFormats,
        defaultSelectedFields: defaultFields,
        requireCompleteBankDetails,
        maintenanceNotice,
        releaseNotes,
      });
      hydrateForm(res.data.config);
      setHistory(res.data.history);
      setNotice(
        `Payroll module updated to v${res.data.config.version} (${res.data.config.enabled ? 'Enabled' : 'Disabled'}).`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to publish Payroll module update.',
      );
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <LoadingState label="Loading Payroll module settings..." rows={4} />;
  }

  return (
    <div className="space-y-6">
      <div className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <Settings2 className="w-6 h-6 shrink-0" aria-hidden="true" />
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              Payroll Module Updates
            </h1>
          </div>
          <p className="mt-1 text-xs sm:text-sm">
            Super Admin module governance only · Version v{config?.version ?? '1.0.0'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadModuleState()}
          className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-2 shrink-0 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 flex items-start gap-3 text-xs text-amber-950">
        <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
        <p className="leading-relaxed">
          <strong>Team Admin Data Boundary:</strong> Super Admin only manages updates
          and settings for the Payroll module. Organization staff lists, bank account
          numbers, and payroll exports are strictly restricted to each organization&apos;s{' '}
          <strong>Team Admin</strong>.
        </p>
      </div>

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />
      ) : null}

      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label
              htmlFor="payroll-version"
              className="block text-xs font-semibold text-slate-800"
            >
              Module Version
            </label>
            <input
              id="payroll-version"
              type="text"
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              placeholder="e.g. 1.1.0"
              className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2.5 text-sm font-medium text-slate-900 cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="w-4 h-4 accent-blue-700"
              />
              <span>Module Enabled for Team Admins</span>
            </label>
            <label className="flex items-center gap-2.5 text-sm font-medium text-slate-900 cursor-pointer">
              <input
                type="checkbox"
                checked={requireCompleteBankDetails}
                onChange={(e) => setRequireCompleteBankDetails(e.target.checked)}
                className="w-4 h-4 accent-blue-700"
              />
              <span>Require all 5 core fields before export</span>
            </label>
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-semibold text-slate-800">
            Allowed Export Formats for Team Admins
          </p>
          <div className="flex flex-wrap gap-2">
            {(['xlsx', 'csv', 'pdf'] as const).map((fmt) => {
              const active = allowedFormats.includes(fmt);
              return (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => toggleFormat(fmt)}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-semibold uppercase cursor-pointer transition-colors ${
                    active
                      ? 'bg-slate-900 border-slate-900 text-white'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {fmt === 'xlsx' ? 'Excel (.xlsx)' : fmt.toUpperCase()}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-semibold text-slate-800">
            Default Pre-Selected Export Fields
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {PAYROLL_EXPORT_FIELDS.map((field) => {
              const checked = defaultFields.includes(field.key);
              return (
                <label
                  key={field.key}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs cursor-pointer ${
                    checked
                      ? 'border-blue-600 bg-blue-50 text-blue-950 font-medium'
                      : 'border-slate-200 bg-slate-50 text-slate-700'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleDefaultField(field.key)}
                    className="w-3.5 h-3.5 accent-blue-700 shrink-0"
                  />
                  <span className="truncate">{field.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label
              htmlFor="payroll-maintenance-notice"
              className="block text-xs font-semibold text-slate-800"
            >
              Notice Banner for Team Admins (optional)
            </label>
            <textarea
              id="payroll-maintenance-notice"
              rows={2}
              value={maintenanceNotice}
              onChange={(e) => setMaintenanceNotice(e.target.value)}
              placeholder="Optional announcement or update notice shown to Team Admins..."
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="payroll-release-notes"
              className="block text-xs font-semibold text-slate-800"
            >
              Update / Release Notes
            </label>
            <textarea
              id="payroll-release-notes"
              rows={2}
              value={releaseNotes}
              onChange={(e) => setReleaseNotes(e.target.value)}
              placeholder="Describe what changed in this Payroll module update..."
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <p className="text-[11px] text-slate-500">
            {config?.updatedAt
              ? `Last updated ${formatShortDate(config.updatedAt)}${config.updatedByEmail ? ` by ${config.updatedByEmail}` : ''}`
              : 'Using initial default configuration (v1.0.0).'}
          </p>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveUpdate()}
            className="min-h-[42px] px-5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            <span>{saving ? 'Publishing Update...' : 'Publish Module Update'}</span>
          </button>
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center gap-2">
          <History className="w-4 h-4 text-slate-600" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900">
            Module Update History
          </h2>
        </div>
        {history.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No Payroll module updates published yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Version</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                  <th className="py-2.5 px-4 font-semibold">Notes</th>
                  <th className="py-2.5 px-4 font-semibold">Updated By</th>
                  <th className="py-2.5 px-4 font-semibold">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">
                      v{item.toVersion}
                      {item.fromVersion ? (
                        <span className="text-slate-400 font-normal">
                          {' '}
                          (from v{item.fromVersion})
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2.5 px-4">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded font-semibold ${
                          item.enabled
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : 'bg-red-50 text-red-800 border border-red-200'
                        }`}
                      >
                        {item.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 max-w-md">
                      {item.releaseNotes || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {item.actorEmail || 'System'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">
                      {formatShortDate(item.createdAt)}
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

function TeamAdminPayrollWorkspace() {
  const { apiClient, activeOrganizationId } = usePlatform();
  const [roster, setRoster] = useState<PayrollRosterResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'complete' | 'incomplete'>('all');
  const [showAccountNumbers, setShowAccountNumbers] = useState(false);

  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());
  const [selectedFields, setSelectedFields] = useState<PayrollExportFieldKey[]>([
    ...PAYROLL_CORE_FIELD_KEYS,
  ]);
  const [exportFormat, setExportFormat] = useState<PayrollExportFormat>('xlsx');
  const [batchTitle, setBatchTitle] = useState('');
  const [currency, setCurrency] = useState('NGN');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});

  const loadRoster = useCallback(async () => {
    if (!activeOrganizationId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<PayrollRosterResponse>('/payroll/roster');
      setRoster(res.data);

      // Initialize default fields & format from Super Admin module config
      const cfg = res.data.config;
      if (cfg.defaultSelectedFields.length > 0) {
        setSelectedFields([...cfg.defaultSelectedFields]);
      }
      if (
        cfg.allowedExportFormats.length > 0 &&
        !cfg.allowedExportFormats.includes(exportFormat)
      ) {
        setExportFormat(cfg.allowedExportFormats[0]);
      }

      // Select all users by default for quick export
      setSelectedUserIds(new Set(res.data.items.map((u) => u.userId)));

      if (!batchTitle) {
        const monthLabel = new Date().toLocaleDateString(undefined, {
          month: 'long',
          year: 'numeric',
        });
        setBatchTitle(`${res.data.organizationName} Payroll - ${monthLabel}`);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load organization payroll roster.',
      );
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiClient, activeOrganizationId]);

  useEffect(() => {
    void loadRoster();
  }, [loadRoster]);

  const filteredItems = useMemo(() => {
    const items = roster?.items ?? [];
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter === 'complete' && !item.hasCompleteCoreDetails) return false;
      if (statusFilter === 'incomplete' && item.hasCompleteCoreDetails) return false;
      if (!q) return true;
      return (
        item.fullName.toLowerCase().includes(q) ||
        (item.phoneWhatsapp ?? '').toLowerCase().includes(q) ||
        (item.address ?? '').toLowerCase().includes(q) ||
        (item.bankName ?? '').toLowerCase().includes(q) ||
        (item.email ?? '').toLowerCase().includes(q) ||
        (item.assignedUid ?? '').toLowerCase().includes(q) ||
        (item.accountNumberMasked ?? '').toLowerCase().includes(q) ||
        (item.accountNumber ?? '').toLowerCase().includes(q)
      );
    });
  }, [roster?.items, searchQuery, statusFilter]);

  const allFilteredSelected =
    filteredItems.length > 0 &&
    filteredItems.every((item) => selectedUserIds.has(item.userId));

  const toggleSelectAllFiltered = () => {
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const item of filteredItems) next.delete(item.userId);
      } else {
        for (const item of filteredItems) next.add(item.userId);
      }
      return next;
    });
  };

  const toggleUser = (userId: string) => {
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const toggleField = (key: PayrollExportFieldKey) => {
    setSelectedFields((prev) =>
      prev.includes(key)
        ? prev.length > 1
          ? prev.filter((k) => k !== key)
          : prev
        : [...prev, key],
    );
  };

  const includeAmountCol = selectedFields.includes('amount');
  const includeNoteCol = selectedFields.includes('paymentNote');

  const handleExport = async () => {
    if (!roster) return;
    const userIds = Array.from(selectedUserIds);
    if (userIds.length === 0) {
      setError('Select at least one staff member to export.');
      return;
    }
    if (selectedFields.length === 0) {
      setError('Select at least one information column to export.');
      return;
    }

    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob('/payroll/export', {
        method: 'POST',
        body: {
          format: exportFormat,
          fields: selectedFields,
          userIds,
          batchTitle: batchTitle.trim() || undefined,
          currency: currency.trim() || 'NGN',
          amounts: includeAmountCol ? amounts : undefined,
          notes: includeNoteCol ? notes : undefined,
        },
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(
        `Generated and downloaded "${fileName}" with ${userIds.length} staff member(s) and ${selectedFields.length} selected column(s). Ready to send to Finance or Bank.`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to generate payroll export file.',
      );
    } finally {
      setExporting(false);
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No active organization"
        description="Select your organization workspace to manage staff payroll and exports."
      />
    );
  }

  if (loading) {
    return <LoadingState label="Loading organization payroll roster..." rows={5} />;
  }

  const allowedFormats = roster?.config.allowedExportFormats ?? ['xlsx', 'csv', 'pdf'];
  const moduleEnabled = roster?.config.enabled !== false;

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Banknote className="w-6 h-6 shrink-0" aria-hidden="true" />
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              Payroll &amp; Payment Export
            </h1>
            <span className="px-2 py-0.5 rounded bg-white/20 text-[11px] font-mono font-semibold">
              v{roster?.config.version ?? '1.0.0'}
            </span>
          </div>
          <p className="mt-1 text-xs sm:text-sm">
            {roster?.organizationName} · Staff profile bank details synced from User
            Profile. Select users &amp; columns to export for Finance or Bank payments.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadRoster()}
          className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-2 shrink-0 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Refresh Roster</span>
        </button>
      </div>

      {!moduleEnabled ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 flex items-start gap-3 text-xs text-red-900">
          <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">Payroll Module Temporarily Disabled</p>
            <p className="mt-0.5">
              {roster?.config.maintenanceNotice ||
                'Super Admin has paused Payroll exports for a module update. Please check back shortly.'}
            </p>
          </div>
        </div>
      ) : roster?.config.maintenanceNotice ? (
        <div className="rounded-xl border border-blue-200 bg-blue-50 p-3.5 flex items-start gap-2.5 text-xs text-blue-950">
          <AlertTriangle className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{roster.config.maintenanceNotice}</span>
        </div>
      ) : null}

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />
      ) : null}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
            <span>Total Users</span>
          </p>
          <p className="mt-1 text-2xl font-bold text-slate-900">
            {roster?.summary.totalUsers ?? 0}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
            <span>Complete (5/5 Fields)</span>
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">
            {roster?.summary.completeCount ?? 0}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
            <span>Missing Info</span>
          </p>
          <p className="mt-1 text-2xl font-bold text-amber-700">
            {roster?.summary.incompleteCount ?? 0}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500 flex items-center gap-1.5">
            <FileSpreadsheet className="w-3.5 h-3.5 text-blue-700" aria-hidden="true" />
            <span>Selected for Export</span>
          </p>
          <p className="mt-1 text-2xl font-bold text-blue-700">
            {selectedUserIds.size}
          </p>
        </div>
      </div>

      {/* Selective Export Configuration Panel */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              1. Select Information to Export (Finance / Bank File)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Choose the exact columns to include in the generated payroll schedule.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedFields([...PAYROLL_CORE_FIELD_KEYS])}
              className="min-h-[34px] px-3 py-1 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Core 5 Only
            </button>
            <button
              type="button"
              onClick={() =>
                setSelectedFields(PAYROLL_EXPORT_FIELDS.map((f) => f.key))
              }
              className="min-h-[34px] px-3 py-1 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Select All
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
          {PAYROLL_EXPORT_FIELDS.map((field) => {
            const checked = selectedFields.includes(field.key);
            return (
              <label
                key={field.key}
                className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                  checked
                    ? 'border-blue-600 bg-blue-50 text-blue-950 font-semibold'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleField(field.key)}
                  className="w-3.5 h-3.5 accent-blue-700 shrink-0"
                />
                <span className="truncate">{field.label}</span>
              </label>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-3 border-t border-slate-100 items-end">
          <div className="sm:col-span-5">
            <label
              htmlFor="payroll-batch-title"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Export File / Batch Title
            </label>
            <input
              id="payroll-batch-title"
              type="text"
              value={batchTitle}
              onChange={(e) => setBatchTitle(e.target.value)}
              placeholder="e.g. December 2026 Payroll Schedule"
              className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="payroll-currency"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Currency
            </label>
            <input
              id="payroll-currency"
              type="text"
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              maxLength={6}
              className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="payroll-format"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Format
            </label>
            <select
              id="payroll-format"
              value={exportFormat}
              onChange={(e) =>
                setExportFormat(e.target.value as PayrollExportFormat)
              }
              className="w-full min-h-[40px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
            >
              {allowedFormats.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {fmt === 'xlsx'
                    ? 'Excel (.xlsx)'
                    : fmt === 'csv'
                      ? 'CSV (.csv)'
                      : 'PDF (.pdf)'}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-3">
            <button
              type="button"
              disabled={exporting || !moduleEnabled || selectedUserIds.size === 0}
              onClick={() => void handleExport()}
              className="w-full min-h-[40px] px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {exporting
                  ? 'Generating...'
                  : `Generate & Download (${selectedUserIds.size})`}
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* Organization Users Payroll Roster */}
      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              2. Organization Users &amp; Payment Details ({filteredItems.length})
            </h2>
            <p className="text-xs text-slate-500">
              Check the users you want included in your payment file.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name, phone, bank..."
                className="min-h-[38px] pl-8 pr-3 rounded-lg border border-slate-300 text-xs text-slate-900 w-52 focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <select
              aria-label="Filter users by profile completeness"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'all' | 'complete' | 'incomplete')
              }
              className="min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
            >
              <option value="all">All Users</option>
              <option value="complete">Ready (5/5 Complete)</option>
              <option value="incomplete">Missing Info</option>
            </select>

            <button
              type="button"
              onClick={() => setShowAccountNumbers((v) => !v)}
              className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {showAccountNumbers ? (
                <>
                  <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Mask Accounts</span>
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Show Accounts</span>
                </>
              )}
            </button>
          </div>
        </div>

        {filteredItems.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No users match your current filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 whitespace-nowrap">
                <tr>
                  <th className="py-3 px-4 w-10">
                    <input
                      type="checkbox"
                      aria-label="Select all visible users"
                      checked={allFilteredSelected}
                      onChange={toggleSelectAllFiltered}
                      className="w-4 h-4 accent-blue-700"
                    />
                  </th>
                  <th className="py-3 px-4 font-semibold">Full Name</th>
                  <th className="py-3 px-4 font-semibold">Phone / WhatsApp</th>
                  <th className="py-3 px-4 font-semibold">Address</th>
                  <th className="py-3 px-4 font-semibold">Bank Name</th>
                  <th className="py-3 px-4 font-semibold">Account No</th>
                  {includeAmountCol ? (
                    <th className="py-3 px-4 font-semibold">
                      Amount ({currency})
                    </th>
                  ) : null}
                  {includeNoteCol ? (
                    <th className="py-3 px-4 font-semibold">Payment Note</th>
                  ) : null}
                  <th className="py-3 px-4 font-semibold">Profile Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredItems.map((item) => {
                  const isChecked = selectedUserIds.has(item.userId);
                  return (
                    <tr
                      key={item.userId}
                      className={isChecked ? 'bg-blue-50/30' : 'bg-white'}
                    >
                      <td className="py-3 px-4">
                        <input
                          type="checkbox"
                          aria-label={`Select ${item.fullName}`}
                          checked={isChecked}
                          onChange={() => toggleUser(item.userId)}
                          className="w-4 h-4 accent-blue-700"
                        />
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900">
                          {item.fullName}
                        </p>
                        {item.assignedUid ? (
                          <p className="text-[11px] font-mono text-slate-500">
                            {item.assignedUid}
                          </p>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-800 whitespace-nowrap">
                        {item.phoneWhatsapp || (
                          <span className="text-slate-400 font-sans">Missing</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-700 max-w-[220px]">
                        {item.address || (
                          <span className="text-slate-400">Missing</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-800 whitespace-nowrap">
                        {item.bankName || (
                          <span className="text-slate-400">Missing</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-900 whitespace-nowrap">
                        {showAccountNumbers
                          ? item.accountNumber || item.accountNumberMasked || 'Missing'
                          : item.accountNumberMasked || (
                              <span className="text-slate-400 font-sans">Missing</span>
                            )}
                      </td>
                      {includeAmountCol ? (
                        <td className="py-2.5 px-4">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={amounts[item.userId] ?? ''}
                            onChange={(e) =>
                              setAmounts((prev) => ({
                                ...prev,
                                [item.userId]: e.target.value,
                              }))
                            }
                            placeholder="0.00"
                            className="w-28 min-h-[34px] px-2 rounded border border-slate-300 font-mono text-xs bg-white"
                          />
                        </td>
                      ) : null}
                      {includeNoteCol ? (
                        <td className="py-2.5 px-4">
                          <input
                            type="text"
                            value={notes[item.userId] ?? ''}
                            onChange={(e) =>
                              setNotes((prev) => ({
                                ...prev,
                                [item.userId]: e.target.value,
                              }))
                            }
                            placeholder="Optional note"
                            className="w-36 min-h-[34px] px-2 rounded border border-slate-300 text-xs bg-white"
                          />
                        </td>
                      ) : null}
                      <td className="py-3 px-4">
                        {item.hasCompleteCoreDetails ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold whitespace-nowrap">
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                            Ready 5/5
                          </span>
                        ) : (
                          <span
                            title={`Missing: ${item.missingCoreFields.join(', ')}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-900 font-medium whitespace-nowrap"
                          >
                            <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                            Missing {item.missingCoreFields.length}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export default function PayrollView() {
  const { effectiveRole } = usePlatform();

  if (effectiveRole === 'super_admin') {
    return <SuperAdminPayrollModuleConsole />;
  }
  if (effectiveRole === 'org_admin') {
    return <TeamAdminPayrollWorkspace />;
  }
  return (
    <EmptyState
      title="Access Restricted"
      description="The Payroll module is available exclusively to Team Admin. You can update your own personal and bank details under User Profile."
    />
  );
}
