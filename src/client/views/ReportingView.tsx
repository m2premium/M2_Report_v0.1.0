import {
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Play,
  RefreshCw,
  Save,
  Send,
  Share2,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  DateRangePreset,
  ReportCategoryId,
  ReportExecutionResult,
  ReportExportResponse,
  ReportFilterInput,
  ReportRunRecord,
  ReportingMetadataResponse,
  ReportingModuleFilter,
  SavedReportRecord,
} from '../../shared/types/reporting.ts';
import type {
  ExportJobRecord,
  FileShareLinkRecord,
} from '../../shared/types/tenant.ts';
import { AnalysisChartCanvas } from '../components/AnalysisChartCanvas.tsx';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

type ReportingTab = 'builder' | 'saved' | 'runs';

const DATE_PRESETS: readonly { id: DateRangePreset; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'last_7_days', label: 'Last 7 days' },
  { id: 'last_30_days', label: 'Last 30 days' },
  { id: 'this_month', label: 'This month' },
  { id: 'previous_month', label: 'Previous month' },
  { id: 'custom', label: 'Custom' },
];

const MODULE_OPTIONS: readonly { id: ReportingModuleFilter; label: string }[] = [
  { id: 'all', label: 'All Modules' },
  { id: 'm2-validation', label: 'M2 Validation' },
  { id: 'm2-collect', label: 'M2 Collect' },
  { id: 'm2-analysis', label: 'M2 Analysis' },
  { id: 'm2-approval', label: 'M2 Approval' },
];

export default function ReportingView() {
  const { apiClient, activeOrganizationId, effectiveRole } = usePlatform();

  const [tab, setTab] = useState<ReportingTab>('builder');
  const [metadata, setMetadata] = useState<ReportingMetadataResponse | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filter State
  const [category, setCategory] = useState<ReportCategoryId>('validation_activities');
  const [preset, setPreset] = useState<DateRangePreset>('last_30_days');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [organizationIdFilter, setOrganizationIdFilter] = useState<string>('all');
  const [userIdFilter, setUserIdFilter] = useState<string>('all');
  const [moduleFilter, setModuleFilter] = useState<ReportingModuleFilter>('all');
  const [validationJobId, setValidationJobId] = useState<string>('');
  const [formId, setFormId] = useState<string>('');
  const [approvalStatus, setApprovalStatus] = useState<string>('ALL');
  const [search, setSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const pageSize = 25;

  // Report Execution State
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ReportExecutionResult | null>(null);
  const [activeBackgroundRunId, setActiveBackgroundRunId] = useState<string | null>(
    null,
  );

  // Save Dialog State
  const [saveTitle, setSaveTitle] = useState('');
  const [saveDescription, setSaveDescription] = useState('');
  const [saveScope, setSaveScope] = useState<'private' | 'organization' | 'platform'>(
    'private',
  );
  const [saving, setSaving] = useState(false);

  // Saved Reports & Runs Lists
  const [savedPage, setSavedPage] =
    useState<PaginatedResult<SavedReportRecord> | null>(null);
  const [savedLoading, setSavedLoading] = useState(false);
  const [runsPage, setRunsPage] =
    useState<PaginatedResult<ReportRunRecord> | null>(null);
  const [runsLoading, setRunsLoading] = useState(false);

  // Export & Share State
  const [exportingFormat, setExportingFormat] = useState<
    'xlsx' | 'csv' | 'pdf' | null
  >(null);
  const [activeExportJob, setActiveExportJob] =
    useState<ExportJobRecord | null>(null);
  const [shareLink, setShareLink] = useState<FileShareLinkRecord | null>(null);
  const [creatingShare, setCreatingShare] = useState(false);
  const [submittingToAdmin, setSubmittingToAdmin] = useState(false);

  const isAdmin = effectiveRole === 'super_admin' || effectiveRole === 'org_admin';

  const loadMetadata = useCallback(async () => {
    setMetaLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<ReportingMetadataResponse>(
        '/reports/metadata',
      );
      setMetadata(res.data);
      if (effectiveRole !== 'super_admin' && activeOrganizationId) {
        setOrganizationIdFilter(activeOrganizationId);
      } else if (effectiveRole === 'super_admin') {
        setOrganizationIdFilter(activeOrganizationId ?? 'all');
      }
      if (res.data.categories.length > 0) {
        setCategory((prev) =>
          res.data.categories.some((c) => c.id === prev)
            ? prev
            : res.data.categories[0].id,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load reporting metadata.',
      );
    } finally {
      setMetaLoading(false);
    }
  }, [apiClient, activeOrganizationId, effectiveRole]);

  useEffect(() => {
    void loadMetadata();
  }, [loadMetadata]);

  const loadSavedReports = useCallback(async () => {
    setSavedLoading(true);
    try {
      const res = await apiClient.get<PaginatedResult<SavedReportRecord>>(
        '/reports/saved?page=1&limit=25',
      );
      setSavedPage(res.data);
    } catch {
      // Handled when user visits tab
    } finally {
      setSavedLoading(false);
    }
  }, [apiClient]);

  const loadReportRuns = useCallback(async () => {
    setRunsLoading(true);
    try {
      const res = await apiClient.get<PaginatedResult<ReportRunRecord>>(
        '/reports/runs?page=1&limit=25',
      );
      setRunsPage(res.data);
    } catch {
      // Handled when user visits tab
    } finally {
      setRunsLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    if (tab === 'saved') {
      void loadSavedReports();
    } else if (tab === 'runs') {
      void loadReportRuns();
    }
  }, [tab, loadSavedReports, loadReportRuns]);

  // Poll background report run until COMPLETED or FAILED
  useEffect(() => {
    if (!activeBackgroundRunId) return;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const res = await apiClient.get<{
            record: ReportRunRecord;
            resultSnapshot: ReportExecutionResult | null;
          }>(`/reports/runs/${activeBackgroundRunId}`);
          if (
            res.data.record.status === 'COMPLETED' &&
            res.data.resultSnapshot
          ) {
            setResult(res.data.resultSnapshot);
            setActiveBackgroundRunId(null);
            setNotice(
              `Background report ${res.data.record.runCode} completed (${res.data.record.rowCount} rows).`,
            );
            void loadReportRuns();
          } else if (res.data.record.status === 'FAILED') {
            setActiveBackgroundRunId(null);
            setError(
              res.data.record.errorMessage || 'Background report run failed.',
            );
          }
        } catch {
          setActiveBackgroundRunId(null);
        }
      })();
    }, 1500);
    return () => clearInterval(timer);
  }, [activeBackgroundRunId, apiClient, loadReportRuns]);

  // Poll Module 006 Export job if still QUEUED or RUNNING
  useEffect(() => {
    if (
      !activeExportJob ||
      (activeExportJob.status !== 'QUEUED' &&
        activeExportJob.status !== 'RUNNING')
    ) {
      return;
    }
    const timer = setInterval(() => {
      void (async () => {
        try {
          const res = await apiClient.get<ExportJobRecord>(
            `/org/exports/${activeExportJob.id}`,
          );
          setActiveExportJob(res.data);
        } catch {
          // Stop polling on error
        }
      })();
    }, 1500);
    return () => clearInterval(timer);
  }, [activeExportJob, apiClient]);

  const buildFilterPayload = (
    overrides: Partial<ReportFilterInput> = {},
  ): ReportFilterInput => ({
    category,
    preset,
    fromDate: preset === 'custom' && fromDate ? fromDate : undefined,
    toDate: preset === 'custom' && toDate ? toDate : undefined,
    organizationId:
      effectiveRole === 'super_admin'
        ? organizationIdFilter
        : activeOrganizationId ?? undefined,
    userId: isAdmin ? userIdFilter : undefined,
    module: moduleFilter,
    validationJobId:
      category === 'validation_activities' && validationJobId
        ? validationJobId
        : undefined,
    formId:
      (category === 'collect_submissions' ||
        category === 'synchronization_activities') &&
      formId
        ? formId
        : undefined,
    approvalStatus:
      approvalStatus && approvalStatus !== 'ALL' ? approvalStatus : undefined,
    search: search.trim() || undefined,
    page: overrides.page ?? page,
    pageSize,
    ...overrides,
  });

  const handleRunReport = async (options?: {
    targetPage?: number;
    asyncBackground?: boolean;
  }) => {
    setRunning(true);
    setError(null);
    setNotice(null);
    const targetPage = options?.targetPage ?? 1;
    setPage(targetPage);

    try {
      const payload = buildFilterPayload({
        page: targetPage,
        asyncBackground: options?.asyncBackground,
      });
      const res = await apiClient.post<ReportExecutionResult>(
        '/reports/generate',
        payload,
      );
      if (res.data.status === 'QUEUED' && res.data.runId) {
        setActiveBackgroundRunId(res.data.runId);
        setNotice(
          `Report run ${res.data.runCode ?? res.data.runId} queued in background.`,
        );
      } else {
        setResult(res.data);
        setActiveBackgroundRunId(null);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to generate report.',
      );
    } finally {
      setRunning(false);
    }
  };

  const handleSaveReport = async (event: FormEvent) => {
    event.preventDefault();
    if (!saveTitle.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);

    try {
      const filterPayload = buildFilterPayload();
      const {
        page: _p,
        pageSize: _ps,
        asyncBackground: _ab,
        savedReportId: _sr,
        ...storableFilters
      } = filterPayload;

      await apiClient.post<SavedReportRecord>('/reports/saved', {
        title: saveTitle.trim(),
        description: saveDescription.trim() || null,
        scope: saveScope,
        filters: storableFilters,
      });
      setSaveTitle('');
      setSaveDescription('');
      setNotice('Report definition saved successfully.');
      void loadSavedReports();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save report.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleLoadSavedReport = async (saved: SavedReportRecord) => {
    const f = saved.filters;
    setCategory(f.category);
    setPreset(f.preset ?? 'last_30_days');
    setFromDate(f.fromDate ?? '');
    setToDate(f.toDate ?? '');
    if (f.organizationId) setOrganizationIdFilter(f.organizationId);
    if (f.userId) setUserIdFilter(f.userId);
    setModuleFilter(f.module ?? 'all');
    setValidationJobId(f.validationJobId ?? '');
    setFormId(f.formId ?? '');
    setApprovalStatus(f.approvalStatus ?? 'ALL');
    setSearch(f.search ?? '');
    setTab('builder');
    setRunning(true);
    setError(null);
    try {
      const res = await apiClient.post<ReportExecutionResult>(
        '/reports/generate',
        {
          ...f,
          page: 1,
          pageSize,
          savedReportId: Number(saved.id),
        },
      );
      setResult(res.data);
      setNotice(`Loaded saved report "${saved.title}".`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to execute saved report.',
      );
    } finally {
      setRunning(false);
    }
  };

  const handleDeleteSavedReport = async (savedReportId: string) => {
    setError(null);
    try {
      await apiClient.delete(`/reports/saved/${savedReportId}`);
      setNotice('Saved report removed.');
      void loadSavedReports();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to delete saved report.',
      );
    }
  };

  const handleLoadRunSnapshot = async (runId: string) => {
    setError(null);
    try {
      const res = await apiClient.get<{
        record: ReportRunRecord;
        resultSnapshot: ReportExecutionResult | null;
      }>(`/reports/runs/${runId}`);
      if (res.data.resultSnapshot) {
        setResult(res.data.resultSnapshot);
        setTab('builder');
        setNotice(`Loaded report snapshot ${res.data.record.runCode}.`);
      } else {
        setNotice(`Run ${res.data.record.runCode} is ${res.data.record.status}.`);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to open report run.',
      );
    }
  };

  const handleExportReport = async (format: 'xlsx' | 'csv' | 'pdf') => {
    setExportingFormat(format);
    setError(null);
    setNotice(null);
    setShareLink(null);

    const catLabel =
      metadata?.categories.find((c) => c.id === category)?.label ??
      'Unified Report';

    try {
      const res = await apiClient.post<ReportExportResponse>('/reports/export', {
        format,
        title: `${catLabel} Report`,
        filters: buildFilterPayload({ page: 1, pageSize: 200 }),
        formattingOptions: {
          orientation: 'landscape',
          includeSummary: true,
          includePageNumbers: true,
          subtitle: catLabel,
        },
        processImmediately: true,
      });
      setActiveExportJob(res.data.exportJob);
      setNotice(
        `Export ${res.data.exportJob.exportCode} (${format.toUpperCase()}) generated.`,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to export report.',
      );
    } finally {
      setExportingFormat(null);
    }
  };

  const handleSubmitReportToTeamAdmin = async () => {
    if (!activeOrganizationId) {
      setError('Select an organization workspace to submit this report to your Team Admin.');
      return;
    }
    if (!result) {
      setError('Run the report first before submitting it to your Team Admin.');
      return;
    }
    setSubmittingToAdmin(true);
    setError(null);
    setNotice(null);
    try {
      const catLabel =
        metadata?.categories.find((c) => c.id === category)?.label ?? category;
      await apiClient.post('/org/submissions', {
        submissionType: 'analysis_report',
        title: saveTitle.trim() || `${catLabel} Report (${preset.replace(/_/g, ' ')})`,
        summary:
          saveDescription.trim() ||
          `Submitted from Reporting (${result.totalRows} row(s), ${preset.replace(/_/g, ' ')}).`,
        action: 'submit',
        payload: {
          source: 'm2-reporting',
          category,
          preset,
          fromDate: fromDate || null,
          toDate: toDate || null,
          moduleFilter,
          totalRows: result.totalRows,
          columns: result.columns,
          sampleRows: result.rows.slice(0, 100),
        },
      });
      setNotice(
        'Report submitted directly to your Team Admin for review. It was not sent to the central server.',
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to submit report to Team Admin.',
      );
    } finally {
      setSubmittingToAdmin(false);
    }
  };

  const handleDownloadExport = async (job: ExportJobRecord) => {
    setError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/exports/${job.id}/download`,
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download =
        fileName || `${job.exportCode.toLowerCase()}.${job.format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export download failed.');
    }
  };

  const handleCreateShareLink = async (job: ExportJobRecord) => {
    if (!job.outputFileId) return;
    setCreatingShare(true);
    setError(null);
    try {
      const res = await apiClient.post<FileShareLinkRecord>(
        `/org/files/${job.outputFileId}/share`,
        {
          permissionScope: 'download',
          expiresInHours: 72,
        },
      );
      setShareLink(res.data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to generate share link.',
      );
    } finally {
      setCreatingShare(false);
    }
  };

  if (metaLoading && !metadata) {
    return <LoadingState label="Loading Unified Analysis Engine..." rows={4} />;
  }

  if (metadata && !metadata.permissions.canViewReports) {
    return (
      <ErrorState
        title="Analysis access disabled"
        message="Your organization permissions do not include analysis report viewing. Contact your Team Admin."
      />
    );
  }

  const canExport = Boolean(metadata?.permissions.canExportReports);
  const needsOrgSelectionForExport =
    effectiveRole === 'super_admin' &&
    (!organizationIdFilter || organizationIdFilter === 'all') &&
    !activeOrganizationId;

  return (
    <div className="space-y-6">
      <section className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            {effectiveRole === 'org_user' ? 'My Analysis' : 'Unified Analysis'}
          </h1>
          <p className="mt-1 text-xs sm:text-sm">
            Generate live, role-scoped analysis and reports across Validation, Collect, Approval, Analysis, and Sync workflows.
          </p>
        </div>

        <div
          className="inline-flex items-center gap-1.5 p-1.5 bg-white/85 border-[1.5px] border-[#1677D2] rounded-xl shrink-0"
          role="tablist"
          aria-label="Analysis workspace tabs"
        >
          {(
            [
              { id: 'builder', label: 'Report Builder' },
              { id: 'saved', label: 'Saved Reports' },
              { id: 'runs', label: 'Background Runs' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className="px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {item.label}
            </button>
          ))}
        </div>
      </section>

      {error ? <ErrorState title="Reporting notice" message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {tab === 'builder' ? (
        <div className="space-y-6">
          {/* Category Selection & Filter Form */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 mb-3">
                1. Report Category
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {(metadata?.categories ?? []).map((cat) => {
                  const selected = category === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setCategory(cat.id);
                        setModuleFilter(cat.defaultModule);
                        setPage(1);
                      }}
                      className="text-left p-3.5 rounded-xl border transition-colors cursor-pointer"
                    >
                      <p className="text-xs font-semibold truncate">{cat.label}</p>
                      <p className="mt-1 text-xs line-clamp-2 opacity-85">
                        {cat.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-slate-100 space-y-4">
              <h2 className="text-sm font-semibold text-slate-900">
                2. Date Range & Filters
              </h2>

              <div className="flex flex-wrap items-center gap-1.5">
                {DATE_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={preset === p.id}
                    onClick={() => setPreset(p.id)}
                    className="min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {preset === 'custom' ? (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        From Date
                      </label>
                      <input
                        type="date"
                        value={fromDate}
                        onChange={(e) => setFromDate(e.target.value)}
                        className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        To Date
                      </label>
                      <input
                        type="date"
                        value={toDate}
                        onChange={(e) => setToDate(e.target.value)}
                        className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-mono"
                      />
                    </div>
                  </>
                ) : null}

                {effectiveRole === 'super_admin' ? (
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Organization Scope
                    </label>
                    <select
                      value={organizationIdFilter}
                      onChange={(e) => setOrganizationIdFilter(e.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="all">All Organizations (Platform-wide)</option>
                      {(metadata?.organizations ?? []).map((org) => (
                        <option key={org.id} value={org.id}>
                          {org.name} ({org.code})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                {isAdmin && (metadata?.users.length ?? 0) > 0 ? (
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Team Member
                    </label>
                    <select
                      value={userIdFilter}
                      onChange={(e) => setUserIdFilter(e.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="all">All Users</option>
                      {metadata?.users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.displayName || u.email}
                          {u.assignedUid ? ` (${u.assignedUid})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Module
                  </label>
                  <select
                    value={moduleFilter}
                    onChange={(e) =>
                      setModuleFilter(e.target.value as ReportingModuleFilter)
                    }
                    className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                  >
                    {MODULE_OPTIONS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                {category === 'validation_activities' ? (
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Validation Batch (Optional)
                    </label>
                    <select
                      value={validationJobId}
                      onChange={(e) => setValidationJobId(e.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="">All Validation Jobs</option>
                      {(metadata?.validationJobs ?? []).map((j) => (
                        <option key={j.id} value={j.id}>
                          {j.jobCode} · {j.fileName}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                {category === 'collect_submissions' ||
                category === 'synchronization_activities' ? (
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Collect Form (Optional)
                    </label>
                    <select
                      value={formId}
                      onChange={(e) => setFormId(e.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="">All Collect Forms</option>
                      {(metadata?.collectForms ?? []).map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.title} ({f.formCode})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                {category === 'collect_submissions' ||
                category === 'analysis_results' ? (
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Approval Status
                    </label>
                    <select
                      value={approvalStatus}
                      onChange={(e) => setApprovalStatus(e.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="SUBMITTED">Submitted</option>
                      <option value="APPROVED">Approved</option>
                      <option value="FORWARDED">Forwarded</option>
                      <option value="REJECTED">Rejected</option>
                    </select>
                  </div>
                ) : null}

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Keyword Search
                  </label>
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter titles, codes, users..."
                    className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => void handleRunReport({ targetPage: 1 })}
                    className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{running ? 'Generating...' : 'Generate Report'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={running}
                    onClick={() =>
                      void handleRunReport({
                        targetPage: 1,
                        asyncBackground: true,
                      })
                    }
                    className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Run in Background</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {activeOrganizationId && result ? (
                    <button
                      type="button"
                      disabled={submittingToAdmin}
                      onClick={() => void handleSubmitReportToTeamAdmin()}
                      className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {submittingToAdmin
                          ? 'Submitting...'
                          : 'Submit to Team Admin'}
                      </span>
                    </button>
                  ) : null}
                  {canExport ? (
                    <>
                    <button
                      type="button"
                      disabled={
                        exportingFormat !== null || needsOrgSelectionForExport
                      }
                      title={
                        needsOrgSelectionForExport
                          ? 'Select an organization above to attach the export file.'
                          : undefined
                      }
                      onClick={() => void handleExportReport('xlsx')}
                      className="min-h-[38px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {exportingFormat === 'xlsx' ? 'Exporting...' : 'Excel (.xlsx)'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={
                        exportingFormat !== null || needsOrgSelectionForExport
                      }
                      onClick={() => void handleExportReport('csv')}
                      className="min-h-[38px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {exportingFormat === 'csv' ? 'Exporting...' : 'CSV (.csv)'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={
                        exportingFormat !== null || needsOrgSelectionForExport
                      }
                      onClick={() => void handleExportReport('pdf')}
                      className="min-h-[38px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {exportingFormat === 'pdf' ? 'Exporting...' : 'PDF (.pdf)'}
                      </span>
                    </button>
                    </>
                  ) : null}
                </div>
              </div>

              {needsOrgSelectionForExport ? (
                <p className="text-xs text-amber-700">
                  Select a specific organization scope above (or switch to an active workspace) to generate downloadable files.
                </p>
              ) : null}
            </div>
          </section>

          {/* Active Export Ready Panel */}
          {activeExportJob ? (
            <section className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 text-xs">
                <p className="font-semibold text-slate-900">
                  Export Job {activeExportJob.exportCode} ·{' '}
                  {activeExportJob.format.toUpperCase()} ·{' '}
                  <span className="font-mono">{activeExportJob.status}</span>
                </p>
                <p className="text-slate-500">
                  Rows exported: {activeExportJob.rowCount ?? 0}
                  {shareLink ? (
                    <>
                      {' · '}Share URL:{' '}
                      <span className="font-mono text-blue-700">
                        {`${window.location.origin}${shareLink.shareUrl ?? ''}`}
                      </span>
                    </>
                  ) : null}
                </p>
              </div>
              {activeExportJob.status === 'COMPLETED' &&
              activeExportJob.outputFileId ? (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleDownloadExport(activeExportJob)}
                    className="min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Download File</span>
                  </button>
                  <button
                    type="button"
                    disabled={creatingShare}
                    onClick={() => void handleCreateShareLink(activeExportJob)}
                    className="min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{creatingShare ? 'Creating...' : 'Create Share Link'}</span>
                  </button>
                </div>
              ) : null}
            </section>
          ) : null}

          {/* Save Report Form */}
          <form
            onSubmit={handleSaveReport}
            className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row md:items-end gap-3"
          >
            <div className="flex-1 min-w-0">
              <label
                htmlFor="save-report-title"
                className="block text-xs font-medium text-slate-600 mb-1"
              >
                Save Current Configuration
              </label>
              <input
                id="save-report-title"
                type="text"
                required
                minLength={2}
                maxLength={140}
                value={saveTitle}
                onChange={(e) => setSaveTitle(e.target.value)}
                placeholder="e.g. Monthly Approved Collect Submissions"
                className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div className="md:w-56">
              <label
                htmlFor="save-report-desc"
                className="block text-xs font-medium text-slate-600 mb-1"
              >
                Notes (optional)
              </label>
              <input
                id="save-report-desc"
                type="text"
                maxLength={400}
                value={saveDescription}
                onChange={(e) => setSaveDescription(e.target.value)}
                placeholder="Summary note..."
                className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
              />
            </div>
            {isAdmin ? (
              <div className="md:w-44">
                <label
                  htmlFor="save-report-scope"
                  className="block text-xs font-medium text-slate-600 mb-1"
                >
                  Visibility
                </label>
                <select
                  id="save-report-scope"
                  value={saveScope}
                  onChange={(e) =>
                    setSaveScope(
                      e.target.value as 'private' | 'organization' | 'platform',
                    )
                  }
                  className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="private">Private (Only me)</option>
                  <option value="organization">Organization Shared</option>
                  {effectiveRole === 'super_admin' ? (
                    <option value="platform">Platform Shared</option>
                  ) : null}
                </select>
              </div>
            ) : null}
            <button
              type="submit"
              disabled={saving || !saveTitle.trim()}
              className="min-h-[38px] px-4 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{saving ? 'Saving...' : 'Save Report'}</span>
            </button>
          </form>

          {/* Report Output Area */}
          {running && !result ? (
            <LoadingState label="Computing live report metrics and rows..." rows={5} />
          ) : !result ? (
            <EmptyState
              title="Ready to generate report"
              description="Choose a report category and date range above, then click Generate Report to view live KPIs, charts, and records."
            />
          ) : (
            <div className="space-y-5">
              {/* Applied Metadata & Summary Strip */}
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      {result.categoryLabel}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {result.appliedFiltersSummary.join(' · ')}
                    </p>
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-500">
                    {result.cached ? 'Cached' : 'Live'} · {result.executionMs}ms ·{' '}
                    {result.totalRows.toLocaleString()} rows
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                  {result.summary.map((s) => (
                    <div key={s.label} className="py-1">
                      <p className="text-xs text-slate-500">{s.label}</p>
                      <p className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                        {s.value}
                      </p>
                    </div>
                  ))}
                </div>
              </section>

              {/* Report Chart */}
              <section className="bg-white border border-slate-200 rounded-xl p-5">
                <AnalysisChartCanvas
                  projection={result.chart}
                  showLegend={true}
                  showDataLabels={false}
                />
              </section>

              {/* Report Data Table */}
              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                {result.rows.length === 0 ? (
                  <p className="p-6 text-sm text-slate-500">
                    No matching records found for the selected date range and filters.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                          {result.columns.map((col) => (
                            <th
                              key={col.key}
                              className={`py-3 px-4 whitespace-nowrap ${
                                col.align === 'right' ? 'text-right' : 'text-left'
                              }`}
                            >
                              {col.header}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {result.rows.map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/60">
                            {result.columns.map((col) => {
                              const raw = row[col.key];
                              const formatted =
                                col.type === 'date' && raw
                                  ? new Date(String(raw)).toLocaleString()
                                  : col.type === 'number' &&
                                      raw !== null &&
                                      raw !== undefined
                                    ? Number(raw).toLocaleString()
                                    : String(raw ?? '—');
                              return (
                                <td
                                  key={col.key}
                                  className={`py-2.5 px-4 ${
                                    col.type === 'number' || col.type === 'date'
                                      ? 'font-mono tabular-nums'
                                      : ''
                                  } ${
                                    col.align === 'right'
                                      ? 'text-right'
                                      : 'text-left'
                                  } text-slate-800`}
                                >
                                  {formatted}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {result.totalPages > 1 ? (
                  <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                    <span className="font-mono tabular-nums">
                      Page {result.page} of {result.totalPages} ({result.totalRows} total)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={result.page <= 1 || running}
                        onClick={() =>
                          void handleRunReport({ targetPage: result.page - 1 })
                        }
                        className="px-3 py-1.5 bg-white border border-slate-300 rounded-md disabled:opacity-40 cursor-pointer"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={result.page >= result.totalPages || running}
                        onClick={() =>
                          void handleRunReport({ targetPage: result.page + 1 })
                        }
                        className="px-3 py-1.5 bg-white border border-slate-300 rounded-md disabled:opacity-40 cursor-pointer"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>
            </div>
          )}
        </div>
      ) : tab === 'saved' ? (
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Saved Reports
            </h2>
            <button
              type="button"
              onClick={() => void loadSavedReports()}
              className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>

          {savedLoading && !savedPage ? (
            <LoadingState label="Loading saved reports..." rows={3} />
          ) : !savedPage || savedPage.items.length === 0 ? (
            <EmptyState
              title="No saved reports yet"
              description="Configure filters in the Report Builder tab and click Save Report to store reusable report definitions."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                      <th className="py-3 px-4">Title</th>
                      <th className="py-3 px-4">Category</th>
                      <th className="py-3 px-4">Scope</th>
                      <th className="py-3 px-4">Updated</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {savedPage.items.map((saved) => (
                      <tr key={saved.id} className="hover:bg-slate-50/60">
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900">
                            {saved.title}
                          </p>
                          {saved.description ? (
                            <p className="text-slate-500 mt-0.5">
                              {saved.description}
                            </p>
                          ) : null}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-700">
                          {saved.reportCategory.replace(/_/g, ' ')}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-600">
                          {saved.scope}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-500">
                          {new Date(saved.updatedAt).toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleLoadSavedReport(saved)}
                              className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md inline-flex items-center gap-1 cursor-pointer"
                            >
                              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Run</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSavedReport(saved.id)}
                              className="px-2.5 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 rounded-md inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      ) : (
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Report Execution History
            </h2>
            <button
              type="button"
              onClick={() => void loadReportRuns()}
              className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>

          {runsLoading && !runsPage ? (
            <LoadingState label="Loading report execution runs..." rows={3} />
          ) : !runsPage || runsPage.items.length === 0 ? (
            <EmptyState
              title="No report runs recorded yet"
              description="Run a report synchronously or in the background from the Report Builder tab."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                      <th className="py-3 px-4">Run Code</th>
                      <th className="py-3 px-4">Category</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Rows</th>
                      <th className="py-3 px-4 text-right">Duration</th>
                      <th className="py-3 px-4">Created</th>
                      <th className="py-3 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {runsPage.items.map((run) => (
                      <tr key={run.id} className="hover:bg-slate-50/60">
                        <td className="py-3 px-4 font-mono font-semibold text-slate-900">
                          {run.runCode}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-700">
                          {run.reportCategory.replace(/_/g, ' ')}
                        </td>
                        <td className="py-3 px-4 font-mono font-medium text-slate-800">
                          {run.status}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                          {run.rowCount.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500">
                          {run.executionMs}ms
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-500">
                          {new Date(run.createdAt).toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {run.status === 'COMPLETED' ? (
                            <button
                              type="button"
                              onClick={() => void handleLoadRunSnapshot(run.id)}
                              className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md cursor-pointer"
                            >
                              Open
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
