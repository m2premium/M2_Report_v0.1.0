import {
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  History,
  Play,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  BankDirectoryEntry,
  ExportJobRecord,
  NameMatchMode,
  StoredFileRecord,
  UploadSessionInitResult,
  ValidationJobRecord,
  ValidationRecordDetailBundle,
  ValidationRecordItem,
  ValidationRecordOverallStatus,
  WorkbookInspectionResult,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { InteractiveSheetValidator } from '../components/validation/InteractiveSheetValidator.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

type RecordTabFilter =
  | 'ALL'
  | 'FAILED'
  | 'VALID'
  | 'VERIFICATION_UNAVAILABLE'
  | 'PENDING';

function statusText(status: string): string {
  return status
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function statusColorClass(status: string): string {
  switch (status) {
    case 'VALID':
    case 'COMPLETED':
      return 'text-emerald-700 bg-emerald-50 border-emerald-200';
    case 'FAILED':
    case 'PARTIAL_FAILURE':
      return 'text-rose-700 bg-rose-50 border-rose-200';
    case 'VERIFICATION_UNAVAILABLE':
    case 'CANCELLED':
      return 'text-amber-700 bg-amber-50 border-amber-200';
    case 'QUEUED':
    case 'PARSING':
    case 'VALIDATING':
    case 'REVALIDATING':
      return 'text-blue-700 bg-blue-50 border-blue-200';
    default:
      return 'text-slate-700 bg-slate-100 border-slate-200';
  }
}

export default function ValidationView() {
  const { apiClient, activeOrganizationId } = usePlatform();

  const [jobs, setJobs] = useState<ValidationJobRecord[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<ValidationJobRecord | null>(null);
  const [inspection, setInspection] = useState<WorkbookInspectionResult | null>(
    null,
  );
  const [banks, setBanks] = useState<BankDirectoryEntry[]>([]);

  const [records, setRecords] =
    useState<PaginatedResult<ValidationRecordItem> | null>(null);
  const [exportsList, setExportsList] = useState<ExportJobRecord[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Upload state
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Mapping form state
  const [accountNumberCol, setAccountNumberCol] = useState('');
  const [accountNameCol, setAccountNameCol] = useState('');
  const [bankNameCol, setBankNameCol] = useState('');
  const [bankCodeCol, setBankCodeCol] = useState('');
  const [matchMode, setMatchMode] = useState<NameMatchMode>('normalized');
  const [savingMapping, setSavingMapping] = useState(false);
  const [startingJob, setStartingJob] = useState(false);

  // Records grid filter & selection
  const [tabFilter, setTabFilter] = useState<RecordTabFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Row edit drawer
  const [editRecord, setEditRecord] = useState<ValidationRecordItem | null>(
    null,
  );
  const [editAcctNumber, setEditAcctNumber] = useState('');
  const [editAcctName, setEditAcctName] = useState('');
  const [editBankName, setEditBankName] = useState('');
  const [editBankCode, setEditBankCode] = useState('');
  const [editReason, setEditReason] = useState('');
  const [forceOverride, setForceOverride] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  // Row detail/history drawer
  const [detailBundle, setDetailBundle] =
    useState<ValidationRecordDetailBundle | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Export & submit state
  const [exportFormat, setExportFormat] = useState<'xlsx' | 'csv' | 'pdf'>(
    'xlsx',
  );
  const [exporting, setExporting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDeleteJobId, setConfirmDeleteJobId] = useState<string | null>(
    null,
  );
  const [deletingJob, setDeletingJob] = useState(false);

  const isJobRunning = Boolean(
    activeJob &&
      ['QUEUED', 'PARSING', 'VALIDATING', 'REVALIDATING'].includes(
        activeJob.status,
      ),
  );

  const isLockedBySubmission = Boolean(
    activeJob?.linkedSubmissionStatus &&
      [
        'SUBMITTED',
        'UNDER_REVIEW',
        'APPROVED',
        'FORWARDING',
        'FORWARDED',
        'FORWARD_FAILED',
      ].includes(activeJob.linkedSubmissionStatus),
  );

  const syncMappingInputsFromJob = useCallback(
    (job: ValidationJobRecord, insp?: WorkbookInspectionResult | null) => {
      const m = job.mapping;
      if (m) {
        setAccountNumberCol(
          m.accountNumberColumn ||
            insp?.autoDetectedMapping.accountNumberColumn ||
            '',
        );
        setAccountNameCol(
          m.accountNameColumn ||
            insp?.autoDetectedMapping.accountNameColumn ||
            '',
        );
        setBankNameCol(
          m.bankNameColumn || insp?.autoDetectedMapping.bankNameColumn || '',
        );
        setBankCodeCol(
          m.bankCodeColumn || insp?.autoDetectedMapping.bankCodeColumn || '',
        );
      }
      setMatchMode(job.nameMatchConfig.mode);
    },
    [],
  );

  const loadJobsAndBanks = useCallback(async () => {
    if (!activeOrganizationId) {
      setJobs([]);
      setActiveJob(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [jobsRes, banksRes] = await Promise.all([
        apiClient.get<PaginatedResult<ValidationJobRecord>>(
          '/validation/jobs?page=1&limit=20',
        ),
        apiClient.get<{ banks: BankDirectoryEntry[] }>('/validation/banks'),
      ]);
      setJobs([...jobsRes.data.items]);
      setBanks(banksRes.data.banks);
      if (!selectedJobId && jobsRes.data.items.length > 0) {
        setSelectedJobId(jobsRes.data.items[0].id);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load validation workspace.',
      );
    } finally {
      setLoading(false);
    }
  }, [activeOrganizationId, apiClient, selectedJobId]);

  const loadJobDetails = useCallback(
    async (jobId: string) => {
      try {
        const jobRes = await apiClient.get<ValidationJobRecord>(
          `/validation/jobs/${jobId}`,
        );
        const job = jobRes.data;
        setActiveJob(job);
        syncMappingInputsFromJob(job);

        if (['UPLOADED', 'MAPPED'].includes(job.status)) {
          const inspRes = await apiClient.get<{
            job: ValidationJobRecord;
            inspection: WorkbookInspectionResult;
          }>(`/validation/jobs/${jobId}/inspect?sheetIndex=${job.sheetIndex}`);
          setInspection(inspRes.data.inspection);
        } else {
          setInspection(null);
        }

        const params = new URLSearchParams({
          page: String(page),
          limit: '25',
          status: tabFilter,
        });
        if (searchQuery.trim()) {
          params.set('search', searchQuery.trim());
        }

        const [recRes, expRes] = await Promise.all([
          apiClient.get<PaginatedResult<ValidationRecordItem>>(
            `/validation/jobs/${jobId}/records?${params.toString()}`,
          ),
          apiClient.get<{ items: ExportJobRecord[] }>(
            `/validation/jobs/${jobId}/exports`,
          ),
        ]);
        setRecords(recRes.data);
        setExportsList(expRes.data.items);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load validation job details.',
        );
      }
    },
    [apiClient, page, searchQuery, syncMappingInputsFromJob, tabFilter],
  );

  useEffect(() => {
    void loadJobsAndBanks();
  }, [loadJobsAndBanks]);

  useEffect(() => {
    if (selectedJobId) {
      void loadJobDetails(selectedJobId);
    } else {
      setActiveJob(null);
      setRecords(null);
    }
  }, [loadJobDetails, selectedJobId]);

  // Poll active background jobs every 1.5 seconds
  useEffect(() => {
    if (!selectedJobId || !isJobRunning) {
      return;
    }
    const timer = setInterval(() => {
      void loadJobDetails(selectedJobId);
    }, 1500);
    return () => clearInterval(timer);
  }, [isJobRunning, loadJobDetails, selectedJobId]);

  const handleUploadExcel = async (file: File) => {
    setError(null);
    setNotice(null);
    setUploading(true);
    setUploadProgress(0);
    try {
      const chunkThreshold = 2 * 1024 * 1024;
      let createdJob: ValidationJobRecord;
      let insp: WorkbookInspectionResult;

      if (file.size > chunkThreshold) {
        const initRes = await apiClient.post<UploadSessionInitResult>(
          '/org/files/uploads/init',
          {
            fileName: file.name,
            mimeType:
              file.type ||
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            totalBytes: file.size,
            chunkSizeBytes: 512 * 1024,
            sourceModuleId: 'm2-validation',
          },
        );
        const session = initRes.data;
        for (let idx = 0; idx < session.totalChunks; idx += 1) {
          const start = idx * session.chunkSizeBytes;
          const end = Math.min(file.size, start + session.chunkSizeBytes);
          await apiClient.uploadBinary(
            `/org/files/uploads/${session.sessionId}/chunks/${idx}`,
            file.slice(start, end),
            { 'Content-Type': 'application/octet-stream' },
            'PUT',
          );
          setUploadProgress(
            Math.round(((idx + 1) / session.totalChunks) * 100),
          );
        }
        const stored = await apiClient.post<StoredFileRecord>(
          `/org/files/uploads/${session.sessionId}/finalize`,
          {},
        );
        const jobRes = await apiClient.post<{
          job: ValidationJobRecord;
          inspection: WorkbookInspectionResult;
        }>('/validation/jobs/from-file', {
          storedFileId: Number(stored.data.id),
        });
        createdJob = jobRes.data.job;
        insp = jobRes.data.inspection;
      } else {
        const buffer = await file.arrayBuffer();
        const res = await apiClient.uploadBinary<{
          job: ValidationJobRecord;
          inspection: WorkbookInspectionResult;
        }>(
          '/validation/upload',
          buffer,
          {
            'X-File-Name': encodeURIComponent(file.name),
            'X-Mime-Type':
              file.type ||
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          },
          'POST',
        );
        createdJob = res.data.job;
        insp = res.data.inspection;
        setUploadProgress(100);
      }

      setNotice(`Uploaded "${createdJob.fileName}" (${createdJob.jobCode}).`);
      setJobs((prev) => [createdJob, ...prev]);
      setSelectedJobId(createdJob.id);
      setActiveJob(createdJob);
      setInspection(insp);
      syncMappingInputsFromJob(createdJob, insp);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Excel workbook upload failed.',
      );
    } finally {
      setUploading(false);
      setUploadProgress(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleSheetChange = async (sheetIndex: number) => {
    if (!activeJob) return;
    setError(null);
    try {
      const res = await apiClient.get<{
        job: ValidationJobRecord;
        inspection: WorkbookInspectionResult;
      }>(`/validation/jobs/${activeJob.id}/inspect?sheetIndex=${sheetIndex}`);
      setActiveJob(res.data.job);
      setInspection(res.data.inspection);
      syncMappingInputsFromJob(res.data.job, res.data.inspection);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to switch worksheet.',
      );
    }
  };

  const handleSaveAndStart = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeJob) return;
    setError(null);
    setNotice(null);
    setSavingMapping(true);
    try {
      await apiClient.put<ValidationJobRecord>(
        `/validation/jobs/${activeJob.id}/mapping`,
        {
          accountNumberColumn: accountNumberCol,
          accountNameColumn: accountNameCol,
          bankNameColumn: bankNameCol,
          bankCodeColumn: bankCodeCol || null,
          nameMatchConfig: {
            mode: matchMode,
            minSimilarity: matchMode === 'fuzzy' ? 0.8 : 0.85,
          },
        },
      );
      setStartingJob(true);
      const started = await apiClient.post<ValidationJobRecord>(
        `/validation/jobs/${activeJob.id}/start`,
        {},
      );
      setActiveJob(started.data);
      setNotice('Validation started in background worker.');
      void loadJobDetails(activeJob.id);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to start validation.',
      );
    } finally {
      setSavingMapping(false);
      setStartingJob(false);
    }
  };

  const handleCancelOrResume = async (action: 'cancel' | 'resume') => {
    if (!activeJob) return;
    setError(null);
    try {
      const res = await apiClient.post<ValidationJobRecord>(
        `/validation/jobs/${activeJob.id}/${action}`,
        {},
      );
      setActiveJob(res.data);
      setNotice(
        action === 'cancel'
          ? 'Cancellation requested.'
          : 'Validation job resumed.',
      );
      void loadJobDetails(activeJob.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to ${action} job.`);
    }
  };

  const openEditDrawer = (rec: ValidationRecordItem) => {
    setEditRecord(rec);
    setEditAcctNumber('');
    setEditAcctName(rec.currentAccountName);
    setEditBankName(rec.currentBankName);
    setEditBankCode(rec.currentBankCode ?? '');
    setEditReason('');
    setForceOverride(false);
  };

  const handleSaveRecordEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeJob || !editRecord) return;
    setError(null);
    setSavingEdit(true);
    try {
      await apiClient.patch<ValidationRecordItem>(
        `/validation/jobs/${activeJob.id}/records/${editRecord.id}`,
        {
          ...(editAcctNumber.trim()
            ? { accountNumber: editAcctNumber.trim() }
            : {}),
          accountName: editAcctName.trim(),
          bankName: editBankName.trim(),
          bankCode: editBankCode.trim() || null,
          reason: editReason.trim() || undefined,
          forceOverride,
        },
      );
      setNotice(`Row #${editRecord.rowNumber} updated and marked for revalidation.`);
      setEditRecord(null);
      await loadJobDetails(activeJob.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save edit.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSingleRevalidate = async (recId: string) => {
    if (!activeJob) return;
    setError(null);
    try {
      await apiClient.post<ValidationRecordDetailBundle>(
        `/validation/jobs/${activeJob.id}/records/${recId}/revalidate`,
        {},
      );
      setNotice('Row revalidated.');
      await loadJobDetails(activeJob.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Revalidation failed.');
    }
  };

  const handleBulkRevalidate = async (
    filter?: 'corrected' | 'failed' | 'unavailable',
  ) => {
    if (!activeJob) return;
    setError(null);
    try {
      const payload =
        selectedIds.length > 0 && !filter
          ? { recordIds: selectedIds.map(Number) }
          : { filter: filter ?? 'failed' };
      const res = await apiClient.post<{ queuedCount: number }>(
        `/validation/jobs/${activeJob.id}/revalidate`,
        payload,
      );
      setSelectedIds([]);
      setNotice(`Queued ${res.data.queuedCount} record(s) for revalidation.`);
      await loadJobDetails(activeJob.id);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Bulk revalidation failed.',
      );
    }
  };

  const handleExport = async () => {
    if (!activeJob) return;
    setError(null);
    setExporting(true);
    try {
      await apiClient.post<ExportJobRecord>(
        `/validation/jobs/${activeJob.id}/export`,
        {
          format: exportFormat,
          statusFilter:
            tabFilter === 'VERIFICATION_UNAVAILABLE'
              ? 'VERIFICATION_UNAVAILABLE'
              : (tabFilter as ValidationRecordOverallStatus | 'ALL'),
          processImmediately: true,
        },
      );
      setNotice(`Generated ${exportFormat.toUpperCase()} export report.`);
      await loadJobDetails(activeJob.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadExport = async (exp: ExportJobRecord) => {
    if (!exp.outputFileId) return;
    setError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/files/${exp.outputFileId}/download`,
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || exp.outputFileName || `${exp.exportCode}.${exp.format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export download failed.');
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    setError(null);
    setNotice(null);
    setDeletingJob(true);
    try {
      const res = await apiClient.delete<{
        deletedJobId: string;
        jobCode: string;
        fileName: string;
      }>(`/validation/jobs/${jobId}`);
      setConfirmDeleteJobId(null);
      setJobs((prev) => {
        const remaining = prev.filter((j) => j.id !== jobId);
        if (selectedJobId === jobId) {
          setSelectedJobId(remaining[0]?.id ?? null);
          setActiveJob(null);
          setRecords(null);
          setInspection(null);
        }
        return remaining;
      });
      setNotice(
        `Deleted uploaded file "${res.data.fileName}" (${res.data.jobCode}).`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to delete uploaded validation file.',
      );
    } finally {
      setDeletingJob(false);
    }
  };

  const handleSubmitForApproval = async () => {
    if (!activeJob) return;
    setError(null);
    setSubmitting(true);
    try {
      await apiClient.post(
        `/validation/jobs/${activeJob.id}/submit`,
        {},
      );
      setNotice('Validation report submitted to Organization Admin for review.');
      await loadJobDetails(activeJob.id);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to submit validation report.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const openRecordHistory = async (rec: ValidationRecordItem) => {
    if (!activeJob) return;
    setLoadingDetail(true);
    setError(null);
    try {
      const res = await apiClient.get<ValidationRecordDetailBundle>(
        `/validation/jobs/${activeJob.id}/records/${rec.id}`,
      );
      setDetailBundle(res.data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load row history.',
      );
    } finally {
      setLoadingDetail(false);
    }
  };

  const progressPct = useMemo(() => {
    if (!activeJob || activeJob.totalRecords === 0) return 0;
    return Math.min(
      100,
      Math.round((activeJob.processedRecords / activeJob.totalRecords) * 100),
    );
  }, [activeJob]);

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="Select an organization workspace"
        description="M2 Validation operates strictly inside an active organization workspace."
      />
    );
  }

  if (loading && !activeJob) {
    return <LoadingState label="Loading M2 Validation workspace..." rows={4} />;
  }

  const detectedHeaders =
    inspection?.headers ?? activeJob?.mapping?.detectedHeaders ?? [];

  return (
    <div className="space-y-6">
      <div className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">M2 Validation</h1>
          <p className="mt-1 text-xs sm:text-sm text-blue-100">
            Open uploaded files in any format, edit/add/delete rows, delete
            unwanted uploads, and highlight account &amp; bank errors in red.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void handleUploadExcel(file);
              }
            }}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[42px] px-4 py-2 inline-flex items-center gap-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors"
          >
            <Upload className="w-4 h-4" aria-hidden="true" />
            <span>
              {uploading
                ? `Upload ${uploadProgress ?? 0}%`
                : 'Upload Excel (.xlsx)'}
            </span>
          </button>
        </div>
      </div>

      {error ? <ErrorState title="Validation notice" message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      <InteractiveSheetValidator
        apiClient={apiClient}
        onSendXlsxToServerJob={(file) => void handleUploadExcel(file)}
      />

      {/* Job Selector Strip */}
      {jobs.length > 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <FileSpreadsheet
              className="w-5 h-5 text-blue-700 shrink-0"
              aria-hidden="true"
            />
            <select
              aria-label="Select validation job"
              value={selectedJobId ?? ''}
              onChange={(e) => {
                setSelectedJobId(e.target.value);
                setPage(1);
                setSelectedIds([]);
              }}
              className="w-full sm:w-auto min-w-[260px] text-sm font-medium text-slate-900 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2"
            >
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.jobCode} · {j.fileName} ({statusText(j.status)})
                </option>
              ))}
            </select>
          </div>

          {activeJob ? (
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
              <span
                className={`px-2.5 py-1 rounded-md border ${statusColorClass(activeJob.status)}`}
              >
                {statusText(activeJob.status)}
              </span>
              <span className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-slate-700">
                {activeJob.providerMode === 'live'
                  ? 'Live Bank Verification'
                  : 'Sandbox Development Mode'}
              </span>
              {activeJob.linkedSubmissionStatus ? (
                <span className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-slate-800">
                  Submission: {statusText(activeJob.linkedSubmissionStatus)}
                </span>
              ) : null}

              {!isLockedBySubmission ? (
                confirmDeleteJobId === activeJob.id ? (
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1">
                    <span className="text-rose-800 font-semibold">
                      Delete this file?
                    </span>
                    <button
                      type="button"
                      disabled={deletingJob}
                      onClick={() => void handleDeleteJob(activeJob.id)}
                      className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-semibold disabled:opacity-50"
                    >
                      {deletingJob ? 'Deleting...' : 'Yes, Delete'}
                    </button>
                    <button
                      type="button"
                      disabled={deletingJob}
                      onClick={() => setConfirmDeleteJobId(null)}
                      className="px-2 py-0.5 rounded border border-slate-300 bg-white text-slate-700"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteJobId(activeJob.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Delete File</span>
                  </button>
                )
              ) : null}
            </div>
          ) : null}
        </section>
      ) : (
        <EmptyState
          title="No validation jobs yet"
          description="Upload an .xlsx workbook containing account numbers, account names, and bank details to begin."
        />
      )}

      {activeJob ? (
        <>
          {/* Summary KPI Strip */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">Total Records</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
                {activeJob.totalRecords.toLocaleString()}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">Valid</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-emerald-700">
                {activeJob.validCount.toLocaleString()}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">Failed</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-rose-700">
                {activeJob.failedCount.toLocaleString()}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">Unavailable</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-amber-700">
                {activeJob.unavailableCount.toLocaleString()}
              </p>
            </div>
          </section>

          {/* Column Mapping & Preview (Before Processing Starts) */}
          {['UPLOADED', 'MAPPED'].includes(activeJob.status) ? (
            <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">
                    Worksheet & Column Mapping
                  </h2>
                  <p className="text-sm text-slate-600">
                    Select the worksheet and verify mapped columns before
                    validation.
                  </p>
                </div>

                {inspection && inspection.sheets.length > 0 ? (
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="sheet-select"
                      className="text-sm font-medium text-slate-700"
                    >
                      Worksheet
                    </label>
                    <select
                      id="sheet-select"
                      value={activeJob.sheetIndex}
                      onChange={(e) =>
                        void handleSheetChange(Number(e.target.value))
                      }
                      className="text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white text-slate-900"
                    >
                      {inspection.sheets.map((s) => (
                        <option key={s.sheetIndex} value={s.sheetIndex}>
                          {s.sheetName} (~{s.estimatedRowCount.toLocaleString()}{' '}
                          rows)
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
              </div>

              <form onSubmit={handleSaveAndStart} className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Account Number *
                    </label>
                    <select
                      required
                      value={accountNumberCol}
                      onChange={(e) => setAccountNumberCol(e.target.value)}
                      className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white"
                    >
                      <option value="">Select column</option>
                      {detectedHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Account Name *
                    </label>
                    <select
                      required
                      value={accountNameCol}
                      onChange={(e) => setAccountNameCol(e.target.value)}
                      className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white"
                    >
                      <option value="">Select column</option>
                      {detectedHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Bank Name *
                    </label>
                    <select
                      required
                      value={bankNameCol}
                      onChange={(e) => setBankNameCol(e.target.value)}
                      className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white"
                    >
                      <option value="">Select column</option>
                      {detectedHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Bank Code (Optional)
                    </label>
                    <select
                      value={bankCodeCol}
                      onChange={(e) => setBankCodeCol(e.target.value)}
                      className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white"
                    >
                      <option value="">None</option>
                      {detectedHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Name Match Rule
                    </label>
                    <select
                      value={matchMode}
                      onChange={(e) =>
                        setMatchMode(e.target.value as NameMatchMode)
                      }
                      className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white"
                    >
                      <option value="normalized">Normalized</option>
                      <option value="fuzzy">Fuzzy Similarity</option>
                      <option value="exact">Exact Match</option>
                    </select>
                  </div>
                </div>

                {inspection && inspection.previewRows.length > 0 ? (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Sample Preview (First {inspection.previewRows.length} rows)
                    </h3>
                    <div className="overflow-x-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <tr>
                            {detectedHeaders.map((h) => (
                              <th key={h} className="px-3 py-2 font-medium">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {inspection.previewRows.map((row, idx) => (
                            <tr key={idx}>
                              {detectedHeaders.map((h) => (
                                <td
                                  key={h}
                                  className="px-3 py-2 text-slate-700 whitespace-nowrap"
                                >
                                  {row[h] || '—'}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingMapping || startingJob}
                    className="min-h-[42px] px-5 py-2 inline-flex items-center gap-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors"
                  >
                    <Play className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {savingMapping || startingJob
                        ? 'Starting...'
                        : 'Validate'}
                    </span>
                  </button>
                </div>
              </form>
            </section>
          ) : null}

          {/* Background Progress Bar & Controls */}
          {isJobRunning ||
          ['FAILED', 'CANCELLED', 'PARTIAL_FAILURE'].includes(
            activeJob.status,
          ) ? (
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-sm font-medium text-slate-900">
                  {isJobRunning
                    ? `Processing (${statusText(activeJob.phase)}) · ${activeJob.processedRecords.toLocaleString()} of ${activeJob.totalRecords.toLocaleString()} records`
                    : activeJob.errorMessage ||
                      `Job state: ${statusText(activeJob.status)}`}
                </div>
                <div className="flex items-center gap-2">
                  {isJobRunning ? (
                    <button
                      type="button"
                      onClick={() => void handleCancelOrResume('cancel')}
                      className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg"
                    >
                      <Square className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Cancel</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleCancelOrResume('resume')}
                      className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Resume</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-700 transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </section>
          ) : null}

          {/* Results, Export & Submission Toolbar */}
          {!['UPLOADED', 'MAPPED'].includes(activeJob.status) ? (
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      ['ALL', 'Results'],
                      ['FAILED', 'Failed'],
                      ['VALID', 'Valid'],
                      ['VERIFICATION_UNAVAILABLE', 'Unavailable'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setTabFilter(key);
                        setPage(1);
                      }}
                      className={`min-h-[36px] px-3 py-1.5 text-sm font-medium rounded-lg border transition-colors ${
                        tabFilter === key
                          ? 'bg-blue-700 text-white border-blue-700'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  <input
                    type="search"
                    placeholder="Search account, name, bank, reason..."
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setPage(1);
                    }}
                    className="min-h-[36px] px-3 py-1.5 text-sm border border-slate-200 rounded-lg bg-slate-50 w-full sm:w-64"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedIds.length > 0 && !isLockedBySubmission ? (
                    <button
                      type="button"
                      onClick={() => void handleBulkRevalidate()}
                      className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Revalidate Selected ({selectedIds.length})</span>
                    </button>
                  ) : null}

                  {activeJob.failedCount > 0 &&
                  !isJobRunning &&
                  !isLockedBySubmission ? (
                    <button
                      type="button"
                      onClick={() => void handleBulkRevalidate('failed')}
                      className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Revalidate Failed</span>
                    </button>
                  ) : null}

                  <div className="inline-flex items-center border border-slate-200 rounded-lg overflow-hidden">
                    <select
                      aria-label="Export format"
                      value={exportFormat}
                      onChange={(e) =>
                        setExportFormat(
                          e.target.value as 'xlsx' | 'csv' | 'pdf',
                        )
                      }
                      className="min-h-[36px] px-2.5 text-xs font-medium bg-white text-slate-700 border-r border-slate-200"
                    >
                      <option value="xlsx">Excel (.xlsx)</option>
                      <option value="csv">CSV (.csv)</option>
                      <option value="pdf">PDF (.pdf)</option>
                    </select>
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={() => void handleExport()}
                      className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 bg-slate-50 hover:bg-slate-100 disabled:opacity-60"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{exporting ? 'Exporting...' : 'Export'}</span>
                    </button>
                  </div>

                  {['COMPLETED', 'PARTIAL_FAILURE'].includes(
                    activeJob.status,
                  ) && !isLockedBySubmission ? (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleSubmitForApproval()}
                      className="min-h-[36px] px-3.5 py-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg"
                    >
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{submitting ? 'Submitting...' : 'Submit'}</span>
                    </button>
                  ) : null}
                </div>
              </div>

              {isLockedBySubmission ? (
                <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs text-blue-900 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    This dataset is locked under an active or approved workflow
                    submission ({statusText(activeJob.linkedSubmissionStatus!)}
                    ). Edits unlock automatically if the Organization Admin
                    rejects it.
                  </span>
                </div>
              ) : null}

              {/* Validation Records Table */}
              {records && records.items.length > 0 ? (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left text-xs sm:text-sm">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2.5 w-8">
                          <input
                            type="checkbox"
                            aria-label="Select all rows on page"
                            checked={
                              records.items.length > 0 &&
                              records.items.every((r) =>
                                selectedIds.includes(r.id),
                              )
                            }
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedIds(records.items.map((r) => r.id));
                              } else {
                                setSelectedIds([]);
                              }
                            }}
                          />
                        </th>
                        <th className="px-3 py-2.5 font-medium">Row</th>
                        <th className="px-3 py-2.5 font-medium">
                          Account Number
                        </th>
                        <th className="px-3 py-2.5 font-medium">Account Name</th>
                        <th className="px-3 py-2.5 font-medium">Bank</th>
                        <th className="px-3 py-2.5 font-medium">Status</th>
                        <th className="px-3 py-2.5 font-medium">
                          Verified Holder / Reason
                        </th>
                        <th className="px-3 py-2.5 font-medium text-right">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {records.items.map((rec) => (
                        <tr key={rec.id} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2.5">
                            <input
                              type="checkbox"
                              aria-label={`Select row ${rec.rowNumber}`}
                              checked={selectedIds.includes(rec.id)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedIds((prev) => [...prev, rec.id]);
                                } else {
                                  setSelectedIds((prev) =>
                                    prev.filter((id) => id !== rec.id),
                                  );
                                }
                              }}
                            />
                          </td>
                          <td className="px-3 py-2.5 tabular-nums text-slate-500">
                            {rec.rowNumber}
                          </td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-slate-900">
                            {rec.currentAccountNumberMasked}
                            {rec.isDuplicate ? (
                              <span className="ml-1.5 text-[11px] font-sans text-amber-700 font-medium">
                                (Dup)
                              </span>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5 text-slate-900">
                            {rec.currentAccountName || '—'}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700">
                            {rec.currentBankName || '—'}
                            {rec.currentBankCode
                              ? ` (${rec.currentBankCode})`
                              : ''}
                          </td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`inline-block px-2 py-0.5 text-xs font-medium rounded border ${statusColorClass(rec.overallStatus)}`}
                            >
                              {statusText(rec.overallStatus)}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-xs text-slate-600 max-w-xs">
                            {rec.overallStatus === 'VALID'
                              ? rec.verifiedAccountName || 'Verified'
                              : rec.failureReason ||
                                statusText(rec.verificationStatus)}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {!isLockedBySubmission && !isJobRunning ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => openEditDrawer(rec)}
                                    className="px-2 py-1 text-xs font-medium text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded"
                                    title="Edit record"
                                  >
                                    <Edit3
                                      className="w-3.5 h-3.5 inline mr-1"
                                      aria-hidden="true"
                                    />
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleSingleRevalidate(rec.id)
                                    }
                                    className="px-2 py-1 text-xs font-medium text-blue-700 hover:text-blue-900 bg-blue-50 hover:bg-blue-100 rounded"
                                    title="Revalidate row"
                                  >
                                    <RefreshCw
                                      className="w-3.5 h-3.5 inline"
                                      aria-hidden="true"
                                    />
                                  </button>
                                </>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => void openRecordHistory(rec)}
                                className="px-2 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded"
                                title="View validation history"
                              >
                                <History
                                  className="w-3.5 h-3.5 inline"
                                  aria-hidden="true"
                                />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState
                  title="No matching records"
                  description="Adjust your status tab or search term to view validation records."
                />
              )}

              {/* Pagination */}
              {records && records.totalPages > 1 ? (
                <div className="flex items-center justify-between text-xs text-slate-600 pt-2">
                  <span>
                    Page {records.page} of {records.totalPages} (
                    {records.total.toLocaleString()} records)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1.5 border border-slate-200 rounded-lg disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={page >= records.totalPages}
                      onClick={() =>
                        setPage((p) => Math.min(records.totalPages, p + 1))
                      }
                      className="px-3 py-1.5 border border-slate-200 rounded-lg disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Linked Exports List */}
              {exportsList.length > 0 ? (
                <div className="pt-4 border-t border-slate-100 space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Generated Reports
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {exportsList.map((exp) => (
                      <div
                        key={exp.id}
                        className="flex items-center justify-between gap-3 border border-slate-200 rounded-lg px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 truncate">
                            {exp.outputFileName || exp.title}
                          </p>
                          <p className="text-slate-500">
                            {exp.format.toUpperCase()} · {statusText(exp.status)}
                            {exp.rowCount !== null
                              ? ` · ${exp.rowCount.toLocaleString()} rows`
                              : ''}
                          </p>
                        </div>
                        {exp.status === 'COMPLETED' && exp.outputFileId ? (
                          <button
                            type="button"
                            onClick={() => void handleDownloadExport(exp)}
                            className="px-2.5 py-1.5 font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md shrink-0"
                          >
                            Download
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}

      {/* Edit Record Modal / Drawer */}
      {editRecord ? (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="m2-blue-card bg-white rounded-xl border-[1.5px] max-w-lg w-full overflow-hidden shadow-xl">
            <div className="m2-gradient-section-header px-6 py-4 flex items-center justify-between">
              <h2 className="text-base font-bold">
                Edit Row #{editRecord.rowNumber}
              </h2>
              <button
                type="button"
                onClick={() => setEditRecord(null)}
                aria-label="Close edit dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSaveRecordEdit} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  New Account Number (Leave blank to keep{' '}
                  {editRecord.currentAccountNumberMasked})
                </label>
                <input
                  type="text"
                  value={editAcctNumber}
                  onChange={(e) => setEditAcctNumber(e.target.value)}
                  placeholder="Enter replacement 10-digit account number"
                  className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Account Name
                </label>
                <input
                  type="text"
                  required
                  value={editAcctName}
                  onChange={(e) => setEditAcctName(e.target.value)}
                  className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Bank Name
                  </label>
                  <select
                    value={editBankName}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      setEditBankName(nextName);
                      const matched = banks.find((b) => b.name === nextName);
                      if (matched) {
                        setEditBankCode(matched.code);
                      }
                    }}
                    className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white"
                  >
                    {!banks.some((b) => b.name === editBankName) ? (
                      <option value={editBankName}>{editBankName}</option>
                    ) : null}
                    {banks.map((b) => (
                      <option key={b.code} value={b.name}>
                        {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Bank Code
                  </label>
                  <input
                    type="text"
                    value={editBankCode}
                    onChange={(e) => setEditBankCode(e.target.value)}
                    className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Correction Reason
                </label>
                <input
                  type="text"
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="Describe why this record was updated"
                  className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2"
                />
              </div>

              {editRecord.overallStatus === 'VALID' ? (
                <label className="flex items-start gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                  <input
                    type="checkbox"
                    checked={forceOverride}
                    onChange={(e) => setForceOverride(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    Confirm override of an already verified VALID record
                    (requires a correction reason).
                  </span>
                </label>
              ) : null}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditRecord(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
                >
                  {savingEdit ? 'Saving...' : 'Save Correction'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* History Drawer */}
      {detailBundle || loadingDetail ? (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="m2-blue-card bg-white rounded-xl border-[1.5px] max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden shadow-xl">
            <div className="m2-gradient-section-header px-6 py-4 flex items-center justify-between shrink-0">
              <h2 className="text-base font-bold">
                {detailBundle
                  ? `Row #${detailBundle.record.rowNumber} History`
                  : 'Loading History...'}
              </h2>
              <button
                type="button"
                onClick={() => setDetailBundle(null)}
                aria-label="Close history dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
            {detailBundle ? (
              <div className="space-y-5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div>
                    <p className="text-slate-500 font-medium">Original Input</p>
                    <p className="mt-1 font-mono text-slate-900">
                      {detailBundle.record.originalAccountNumberMasked}
                    </p>
                    <p className="text-slate-700">
                      {detailBundle.record.originalAccountName} ·{' '}
                      {detailBundle.record.originalBankName}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500 font-medium">Current Value</p>
                    <p className="mt-1 font-mono text-slate-900">
                      {detailBundle.record.currentAccountNumberMasked}
                    </p>
                    <p className="text-slate-700">
                      {detailBundle.record.currentAccountName} ·{' '}
                      {detailBundle.record.currentBankName}
                    </p>
                  </div>
                </div>

                <div>
                  <h3 className="font-semibold text-slate-900 mb-2">
                    Validation Attempts ({detailBundle.history.length})
                  </h3>
                  <div className="space-y-2">
                    {detailBundle.history.map((h) => (
                      <div
                        key={h.id}
                        className="border border-slate-200 rounded-lg p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div>
                          <span className="font-medium text-slate-900">
                            Attempt #{h.attemptNumber} ({statusText(h.triggerType)})
                          </span>
                          <p className="text-slate-600 mt-0.5">
                            {h.accountNumberMasked} · {h.accountName} ·{' '}
                            {h.bankName}
                          </p>
                          {h.failureReason ? (
                            <p className="text-rose-700 mt-0.5">
                              {h.failureReason}
                            </p>
                          ) : null}
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded border self-start ${statusColorClass(h.overallStatus)}`}
                        >
                          {statusText(h.overallStatus)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {detailBundle.corrections.length > 0 ? (
                  <div>
                    <h3 className="font-semibold text-slate-900 mb-2">
                      Correction Log ({detailBundle.corrections.length})
                    </h3>
                    <div className="space-y-2">
                      {detailBundle.corrections.map((c) => (
                        <div
                          key={c.id}
                          className="border border-slate-200 rounded-lg p-2.5 space-y-1"
                        >
                          <p className="font-medium text-slate-900">
                            {c.previousAccountNumberMasked} →{' '}
                            {c.newAccountNumberMasked} · {c.previousAccountName}{' '}
                            → {c.newAccountName}
                          </p>
                          <p className="text-slate-500">
                            By {c.editedByEmail || c.editedByUserId}
                            {c.reason ? ` · Reason: ${c.reason}` : ''}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <LoadingState label="Fetching history..." rows={3} />
            )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
