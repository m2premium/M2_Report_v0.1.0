import { Download, FileSpreadsheet, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  ExportJobRecord,
  ExportResourceType,
  ExportSourceModuleId,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

const SOURCE_OPTIONS: readonly {
  label: string;
  sourceModuleId: ExportSourceModuleId;
  resourceType: ExportResourceType;
}[] = [
  {
    label: 'Approved Submissions',
    sourceModuleId: 'm2-approval',
    resourceType: 'approved_submissions',
  },
  {
    label: 'Organization Activity Report',
    sourceModuleId: 'm2-storage',
    resourceType: 'organization_reports',
  },
  {
    label: 'M2 Validation Records',
    sourceModuleId: 'm2-validation',
    resourceType: 'validation_datasets',
  },
  {
    label: 'M2 Collect Form Records (Hierarchical)',
    sourceModuleId: 'm2-collect',
    resourceType: 'collect_form_records',
  },
  {
    label: 'M2 Collect Legacy Submissions',
    sourceModuleId: 'm2-collect',
    resourceType: 'collect_records',
  },
  {
    label: 'M2 Analysis Summaries',
    sourceModuleId: 'm2-analysis',
    resourceType: 'analysis_summaries',
  },
  {
    label: 'Attendance & GPS Reports',
    sourceModuleId: 'm2-attendance-gps',
    resourceType: 'attendance_report',
  },
];

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function ExportsView() {
  const { apiClient, activeOrganizationId, permissions } = usePlatform();
  const canCreateExport = permissions.includes('org:exports:create');

  const [jobsPage, setJobsPage] =
    useState<PaginatedResult<ExportJobRecord> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState(1);

  const [selectedSourceIdx, setSelectedSourceIdx] = useState(0);
  const [format, setFormat] = useState<'xlsx' | 'csv' | 'pdf'>('xlsx');
  const [title, setTitle] = useState('Approved Submissions Export');
  const [pdfOrientation, setPdfOrientation] = useState<'portrait' | 'landscape'>(
    'landscape',
  );
  const [pdfSubtitle, setPdfSubtitle] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadExports = useCallback(async () => {
    if (!activeOrganizationId) {
      setJobsPage(null);
      setLoading(false);
      return;
    }
    try {
      const res = await apiClient.get<PaginatedResult<ExportJobRecord>>(
        `/org/exports?page=${page}&limit=15`,
      );
      setJobsPage(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load exports.');
    } finally {
      setLoading(false);
    }
  }, [activeOrganizationId, apiClient, page]);

  useEffect(() => {
    setLoading(true);
    void loadExports();
  }, [loadExports]);

  useEffect(() => {
    const hasPending = jobsPage?.items.some(
      (j) => j.status === 'QUEUED' || j.status === 'RUNNING',
    );
    if (!hasPending) {
      return;
    }
    const timer = setInterval(() => {
      void loadExports();
    }, 2500);
    return () => clearInterval(timer);
  }, [jobsPage, loadExports]);

  const handleRequestExport = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);

    const source = SOURCE_OPTIONS[selectedSourceIdx] ?? SOURCE_OPTIONS[0];
    try {
      const res = await apiClient.post<ExportJobRecord>('/org/exports', {
        sourceModuleId: source.sourceModuleId,
        resourceType: source.resourceType,
        format,
        title: title.trim() || `${source.label} Export`,
        formattingOptions:
          format === 'pdf'
            ? {
                orientation: pdfOrientation,
                subtitle: pdfSubtitle.trim() || undefined,
                includeSummary: true,
                includePageNumbers: true,
              }
            : undefined,
      });
      setNotice(`Export "${res.data.exportCode}" queued for processing.`);
      await loadExports();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to queue export job.',
      );
    } finally {
      setSubmitting(false);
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

  const handleRetryExport = async (job: ExportJobRecord) => {
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/org/exports/${job.id}/retry`, {});
      setNotice(`Export "${job.exportCode}" requeued.`);
      await loadExports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to retry export.');
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No active organization selected"
        description="Select an organization workspace in the sidebar to generate and download exports."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6">
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">Exports</h1>
        <p className="mt-1 text-xs sm:text-sm text-blue-100">
          Generate streaming Excel, CSV, and branded multi-page PDF reports in
          the background.
        </p>
      </div>

      {error ? <ErrorState title="Export notice" message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {canCreateExport ? (
        <form
          onSubmit={handleRequestExport}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-blue-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Generate New Export
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="export-source"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Data Source
              </label>
              <select
                id="export-source"
                value={selectedSourceIdx}
                onChange={(e) => {
                  const idx = Number(e.target.value);
                  setSelectedSourceIdx(idx);
                  const src = SOURCE_OPTIONS[idx];
                  if (src) {
                    setTitle(`${src.label} Export`);
                  }
                }}
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                {SOURCE_OPTIONS.map((opt, idx) => (
                  <option key={opt.resourceType} value={idx}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="export-format"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Format
              </label>
              <select
                id="export-format"
                value={format}
                onChange={(e) =>
                  setFormat(e.target.value as 'xlsx' | 'csv' | 'pdf')
                }
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="xlsx">Excel (.xlsx)</option>
                <option value="csv">CSV (.csv)</option>
                <option value="pdf">PDF Report (.pdf)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="export-title"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Report Title
              </label>
              <input
                id="export-title"
                type="text"
                required
                minLength={3}
                maxLength={140}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          {format === 'pdf' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
              <div>
                <label
                  htmlFor="pdf-orientation"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  PDF Orientation
                </label>
                <select
                  id="pdf-orientation"
                  value={pdfOrientation}
                  onChange={(e) =>
                    setPdfOrientation(
                      e.target.value as 'portrait' | 'landscape',
                    )
                  }
                  className="w-full min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
                >
                  <option value="landscape">Landscape (wide tables)</option>
                  <option value="portrait">Portrait</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="pdf-subtitle"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Subtitle (optional)
                </label>
                <input
                  id="pdf-subtitle"
                  type="text"
                  maxLength={140}
                  placeholder="Quarterly operational export"
                  value={pdfSubtitle}
                  onChange={(e) => setPdfSubtitle(e.target.value)}
                  className="w-full min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          ) : null}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] px-5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg transition-colors"
            >
              {submitting ? 'Queuing Export...' : 'Start Export'}
            </button>
          </div>
        </form>
      ) : null}

      {loading && !jobsPage ? (
        <LoadingState label="Loading exports..." rows={4} />
      ) : !jobsPage || jobsPage.items.length === 0 ? (
        <EmptyState
          title="No exports yet"
          description="Request an Excel, CSV, or PDF export above to generate downloadable reports."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Export</th>
                  <th className="py-3 px-4">Format</th>
                  <th className="py-3 px-4">Rows</th>
                  <th className="py-3 px-4">Size</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {jobsPage.items.map((job) => (
                  <tr key={job.id} className="hover:bg-slate-50/60">
                    <td className="py-3 px-4">
                      <p className="font-medium text-slate-900">{job.title}</p>
                      <p className="text-xs text-slate-500">
                        {job.exportCode} • {job.sourceModuleId}
                      </p>
                      {job.errorMessage ? (
                        <p className="mt-1 text-xs text-red-700">
                          {job.errorMessage}
                        </p>
                      ) : null}
                    </td>
                    <td className="py-3 px-4 uppercase text-xs font-semibold text-slate-700">
                      {job.format}
                    </td>
                    <td className="py-3 px-4 text-slate-600 tabular-nums">
                      {job.rowCount !== null ? job.rowCount : '—'}
                    </td>
                    <td className="py-3 px-4 text-slate-600 tabular-nums">
                      {formatBytes(job.outputFileSizeBytes)}
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold text-slate-700">
                      {job.status}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-2">
                        {job.status === 'COMPLETED' && job.outputFileId ? (
                          <button
                            type="button"
                            onClick={() => void handleDownloadExport(job)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download
                          </button>
                        ) : null}

                        {canCreateExport &&
                        (job.status === 'FAILED' || job.status === 'EXPIRED') ? (
                          <button
                            type="button"
                            onClick={() => void handleRetryExport(job)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            Retry
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {jobsPage.totalPages > 1 ? (
            <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span>
                Page {jobsPage.page} of {jobsPage.totalPages} ({jobsPage.total}{' '}
                exports)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!jobsPage.hasPreviousPage}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 bg-white border border-slate-300 rounded-md disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!jobsPage.hasNextPage}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1.5 bg-white border border-slate-300 rounded-md disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
