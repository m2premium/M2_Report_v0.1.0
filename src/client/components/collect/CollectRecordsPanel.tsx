import { Download, Eye, Send, X } from 'lucide-react';
import { useState } from 'react';
import type {
  CollectFormRecord,
  CollectSubmissionRecord,
} from '../../../shared/types/collect.ts';
import type { PaginatedResult } from '../../../shared/types/common.ts';
import type { ExportJobRecord } from '../../../shared/types/tenant.ts';
import { usePlatform } from '../../context/PlatformContext.tsx';
import { EmptyState, ErrorState, SuccessBanner } from '../StateViews.tsx';

export function CollectRecordsPanel({
  recordsPage,
  forms,
  selectedFormFilter,
  onChangeFormFilter,
  page,
  onChangePage,
  onReload,
}: {
  recordsPage: PaginatedResult<CollectSubmissionRecord> | null;
  forms: readonly CollectFormRecord[];
  selectedFormFilter: string;
  onChangeFormFilter: (formId: string) => void;
  page: number;
  onChangePage: (page: number) => void;
  onReload: () => Promise<void>;
}) {
  const { apiClient, permissions } = usePlatform();
  const canExport = permissions.includes('org:exports:create');
  const canSubmit = permissions.includes('org:submissions:submit');

  const [selectedRecordIds, setSelectedRecordIds] = useState<string[]>([]);
  const [exportFormat, setExportFormat] = useState<'xlsx' | 'csv' | 'pdf'>(
    'xlsx',
  );
  const [detailRecord, setDetailRecord] =
    useState<CollectSubmissionRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const items = recordsPage?.items ?? [];

  const handleSubmitForApproval = async () => {
    if (selectedRecordIds.length === 0) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await apiClient.post<{
        submission: { submission: { id: string; submissionCode: string; status: string } };
      }>('/collect/records/submit', {
        recordIds: selectedRecordIds.map(Number),
      });
      setNotice(
        `Submitted batch ${res.data.submission.submission.submissionCode} (${res.data.submission.submission.status}) to Organization Admin review queue.`,
      );
      setSelectedRecordIds([]);
      await onReload();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to submit collected records for approval.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const jobRes = await apiClient.post<ExportJobRecord>('/collect/exports', {
        format: exportFormat,
        ...(selectedFormFilter ? { formId: Number(selectedFormFilter) } : {}),
        ...(selectedRecordIds.length > 0
          ? { recordIds: selectedRecordIds.map(Number) }
          : {}),
        processImmediately: true,
      });

      const job = jobRes.data;
      if (job.status === 'COMPLETED') {
        const { blob, fileName } = await apiClient.downloadBlob(
          `/org/exports/${job.id}/download`,
        );
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName || `${job.exportCode.toLowerCase()}.${exportFormat}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setNotice(`Exported ${job.exportCode} (${exportFormat.toUpperCase()}).`);
      } else {
        setNotice(
          `Export job ${job.exportCode} queued (${job.status}). View status under Organization Exports.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export records.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadAttachment = async (
    storedFileId: string,
    fallbackName: string,
  ) => {
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/files/${storedFileId}/download`,
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || fallbackName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to download attachment.',
      );
    }
  };

  return (
    <div className="space-y-5">
      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />
      ) : null}

      {/* Filter & Action Toolbar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={selectedFormFilter}
            onChange={(e) => onChangeFormFilter(e.target.value)}
            aria-label="Filter records by form"
            className="min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
          >
            <option value="">All Forms</option>
            {forms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.title} ({f.formCode})
              </option>
            ))}
          </select>

          <span className="text-xs font-mono tabular-nums text-slate-500">
            {recordsPage?.total ?? 0} synced record(s)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canSubmit ? (
            <button
              type="button"
              disabled={busy || selectedRecordIds.length === 0}
              onClick={() => void handleSubmitForApproval()}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                Submit Selected for Approval ({selectedRecordIds.length})
              </span>
            </button>
          ) : null}

          {canExport ? (
            <div className="flex items-center gap-1.5">
              <select
                value={exportFormat}
                onChange={(e) =>
                  setExportFormat(e.target.value as 'xlsx' | 'csv' | 'pdf')
                }
                aria-label="Export file format"
                className="min-h-[40px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
              >
                <option value="xlsx">Excel (.xlsx)</option>
                <option value="csv">CSV (.csv)</option>
                <option value="pdf">PDF (.pdf)</option>
              </select>
              <button
                type="button"
                disabled={busy || items.length === 0}
                onClick={() => void handleExport()}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export</span>
              </button>
            </div>
          ) : null}
        </div>
      </section>

      {/* Records Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {items.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No synced collection records found"
              description="Fill a form and sync records from your device to review, export, and submit them for Organization Admin approval."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 w-10">
                    <input
                      type="checkbox"
                      aria-label="Select all records"
                      checked={
                        items.length > 0 &&
                        items.every((r) => selectedRecordIds.includes(r.id))
                      }
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedRecordIds(items.map((r) => r.id));
                        } else {
                          setSelectedRecordIds([]);
                        }
                      }}
                      className="w-4 h-4 rounded border-slate-300"
                    />
                  </th>
                  <th className="px-4 py-3 font-medium">Record Code</th>
                  <th className="px-4 py-3 font-medium">Title / Form</th>
                  <th className="px-4 py-3 font-medium">Repeats</th>
                  <th className="px-4 py-3 font-medium">Approval Status</th>
                  <th className="px-4 py-3 font-medium">Synced</th>
                  <th className="px-4 py-3 font-medium text-right">View</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((rec) => {
                  const isChecked = selectedRecordIds.includes(rec.id);
                  return (
                    <tr key={rec.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) =>
                            setSelectedRecordIds((prev) =>
                              e.target.checked
                                ? [...prev, rec.id]
                                : prev.filter((id) => id !== rec.id),
                            )
                          }
                          className="w-4 h-4 rounded border-slate-300"
                        />
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-800">
                        {rec.recordCode}
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">
                          {rec.title}
                        </p>
                        <p className="text-slate-500">
                          {rec.formTitle ?? rec.formCode} · v
                          {rec.formVersionNumber}
                        </p>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-700">
                        {rec.repeatEntryCount}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-medium ${
                            rec.approvalStatus === 'APPROVED' ||
                            rec.approvalStatus === 'FORWARDED'
                              ? 'text-emerald-700'
                              : rec.approvalStatus === 'REJECTED'
                                ? 'text-rose-700'
                                : rec.approvalStatus === 'NOT_SUBMITTED'
                                  ? 'text-slate-500'
                                  : 'text-blue-700'
                          }`}
                        >
                          {rec.approvalStatus.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-500">
                        {new Date(rec.syncedAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setDetailRecord(rec)}
                          className="min-h-[34px] inline-flex items-center gap-1 px-2.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-50"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Inspect</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {recordsPage && recordsPage.totalPages > 1 ? (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="font-mono tabular-nums">
              Page {recordsPage.page} of {recordsPage.totalPages}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={!recordsPage.hasPreviousPage}
                onClick={() => onChangePage(page - 1)}
                className="min-h-[34px] px-3 rounded border border-slate-300 disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!recordsPage.hasNextPage}
                onClick={() => onChangePage(page + 1)}
                className="min-h-[34px] px-3 rounded border border-slate-300 disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        ) : null}
      </section>

      {/* Record Inspection Drawer */}
      {detailRecord ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-end bg-slate-900/40"
          role="dialog"
          aria-modal="true"
          aria-label="Inspect Collected Record"
        >
          <div className="w-full max-w-xl h-full bg-white shadow-2xl border-l-[1.5px] border-[#1677D2] flex flex-col">
            <div className="m2-gradient-section-header px-5 py-4 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-mono opacity-90">
                  {detailRecord.recordCode} · {detailRecord.approvalStatus}
                </p>
                <h3 className="text-base font-bold">
                  {detailRecord.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDetailRecord(null)}
                aria-label="Close record inspection drawer"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              <div className="space-y-1.5">
                <h4 className="font-semibold text-slate-800">GPS Metadata</h4>
                <p className="font-mono text-slate-600">
                  {detailRecord.gps.latitude !== null
                    ? `${detailRecord.gps.latitude}, ${detailRecord.gps.longitude} (${detailRecord.gps.status})`
                    : `No coordinates (${detailRecord.gps.status})`}
                </p>
              </div>

              <div className="space-y-2">
                <h4 className="font-semibold text-slate-800">
                  Collected Answers & Calculations
                </h4>
                {Object.keys(detailRecord.rootAnswers).length === 0 ? (
                  <p className="text-slate-500">No root answers captured.</p>
                ) : (
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2 font-medium">Column / Field</th>
                          <th className="px-3 py-2 font-medium">Value</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {Object.entries(detailRecord.rootAnswers).map(
                          ([key, value]) => (
                            <tr key={key}>
                              <td className="px-3 py-2 font-mono text-slate-600 align-top">
                                {key}
                              </td>
                              <td className="px-3 py-2 text-slate-900 font-medium tabular-nums break-words">
                                {value === null || value === undefined || value === ''
                                  ? '—'
                                  : Array.isArray(value)
                                    ? value.join(', ')
                                    : typeof value === 'object'
                                      ? JSON.stringify(value)
                                      : String(value)}
                              </td>
                            </tr>
                          ),
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {detailRecord.repeatEntries.length > 0 ? (
                <div className="space-y-2">
                  <h4 className="font-semibold text-slate-800">
                    Nested Repeat Entries ({detailRecord.repeatEntries.length})
                  </h4>
                  {detailRecord.repeatEntries.map((re) => (
                    <div
                      key={re.id}
                      className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-1"
                    >
                      <p className="font-mono font-semibold text-slate-800">
                        {re.groupPath} #{re.repeatIndex + 1} (depth {re.depth})
                      </p>
                      <pre className="font-mono text-[11px] text-slate-700 overflow-x-auto">
                        {JSON.stringify(re.answers, null, 2)}
                      </pre>
                    </div>
                  ))}
                </div>
              ) : null}

              {detailRecord.attachmentRefs.length > 0 ? (
                <div className="space-y-2">
                  <h4 className="font-semibold text-slate-800">
                    Attachments ({detailRecord.attachmentRefs.length})
                  </h4>
                  <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {detailRecord.attachmentRefs.map((att) => (
                      <li
                        key={att.attachmentKey}
                        className="px-3 py-2 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-slate-800 truncate">
                            {att.fileName}
                          </p>
                          <p className="font-mono text-slate-500">
                            {att.fieldPath} · {Math.round(att.sizeBytes / 1024)} KB
                          </p>
                        </div>
                        {att.storedFileId ? (
                          <button
                            type="button"
                            onClick={() =>
                              void handleDownloadAttachment(
                                att.storedFileId!,
                                att.fileName,
                              )
                            }
                            className="min-h-[34px] px-2.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-50 shrink-0"
                          >
                            Download
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
