import {
  Archive,
  Copy,
  Download,
  History,
  RotateCcw,
  Share2,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  FileAccessLogRecord,
  FileShareLinkRecord,
  OrganizationStorageUsageRecord,
  StoragePolicyRecord,
  StoredFileRecord,
  StoredFileStatus,
  UploadSessionInitResult,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

interface FilesListResponse {
  files: PaginatedResult<StoredFileRecord>;
  usage: OrganizationStorageUsageRecord;
  policy: StoragePolicyRecord;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatStatusLabel(status: StoredFileStatus): string {
  switch (status) {
    case 'ACTIVE':
      return 'Active';
    case 'ARCHIVED':
      return 'Archived';
    case 'DELETED':
      return 'Deleted';
    case 'QUARANTINED':
      return 'Quarantined';
    default:
      return 'Uploading';
  }
}

export default function FilesView() {
  const { apiClient, activeOrganizationId, effectiveRole, permissions } =
    usePlatform();

  const canUpload = permissions.includes('org:files:upload');
  const canDelete = permissions.includes('org:files:delete');
  const canShare = permissions.includes('org:files:share');
  const isSuperAdmin = effectiveRole === 'super_admin';

  const [data, setData] = useState<FilesListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<StoredFileStatus | 'ALL'>(
    'ACTIVE',
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);

  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Share panel state
  const [shareTarget, setShareTarget] = useState<StoredFileRecord | null>(null);
  const [shares, setShares] = useState<FileShareLinkRecord[]>([]);
  const [shareLoading, setShareLoading] = useState(false);
  const [shareTtlHours, setShareTtlHours] = useState('24');
  const [shareMaxDownloads, setShareMaxDownloads] = useState('');
  const [shareScope, setShareScope] = useState<'download' | 'preview'>(
    'download',
  );
  const [latestShareUrl, setLatestShareUrl] = useState<string | null>(null);

  // History panel state
  const [historyTarget, setHistoryTarget] = useState<StoredFileRecord | null>(
    null,
  );
  const [historyRows, setHistoryRows] = useState<FileAccessLogRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Super Admin Policy Editor
  const [policyEditorOpen, setPolicyEditorOpen] = useState(false);
  const [maxFileMbInput, setMaxFileMbInput] = useState('25');
  const [quotaMbInput, setQuotaMbInput] = useState('512');
  const [savingPolicy, setSavingPolicy] = useState(false);

  const loadFiles = useCallback(async () => {
    if (!activeOrganizationId) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: '15',
        status: statusFilter,
      });
      if (searchQuery.trim()) {
        params.set('search', searchQuery.trim());
      }
      const res = await apiClient.get<FilesListResponse>(
        `/org/files?${params.toString()}`,
      );
      setData(res.data);
      setMaxFileMbInput(
        String(Math.round(res.data.policy.maxFileSizeBytes / (1024 * 1024))),
      );
      setQuotaMbInput(
        String(
          Math.round(res.data.policy.orgStorageQuotaBytes / (1024 * 1024)),
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load files.');
    } finally {
      setLoading(false);
    }
  }, [activeOrganizationId, apiClient, page, searchQuery, statusFilter]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const handleUploadSelectedFile = async (file: File) => {
    setError(null);
    setNotice(null);
    setUploading(true);
    setUploadProgress(0);
    try {
      const chunkThresholdBytes = 2 * 1024 * 1024;
      if (file.size > chunkThresholdBytes) {
        const initRes = await apiClient.post<UploadSessionInitResult>(
          '/org/files/uploads/init',
          {
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            totalBytes: file.size,
            chunkSizeBytes: 512 * 1024,
            sourceModuleId: 'm2-storage',
          },
        );
        const session = initRes.data;
        for (let idx = 0; idx < session.totalChunks; idx += 1) {
          const start = idx * session.chunkSizeBytes;
          const end = Math.min(file.size, start + session.chunkSizeBytes);
          const slice = file.slice(start, end);
          await apiClient.uploadBinary(
            `/org/files/uploads/${session.sessionId}/chunks/${idx}`,
            slice,
            { 'Content-Type': 'application/octet-stream' },
            'PUT',
          );
          setUploadProgress(
            Math.round(((idx + 1) / session.totalChunks) * 100),
          );
        }
        const finalized = await apiClient.post<StoredFileRecord>(
          `/org/files/uploads/${session.sessionId}/finalize`,
          {},
        );
        setNotice(`Uploaded "${finalized.data.safeName}" securely.`);
      } else {
        const buffer = await file.arrayBuffer();
        const res = await apiClient.uploadBinary<StoredFileRecord>(
          '/org/files/upload',
          buffer,
          {
            'X-File-Name': encodeURIComponent(file.name),
            'X-Mime-Type': file.type || 'application/octet-stream',
            'X-Source-Module-Id': 'm2-storage',
          },
          'POST',
        );
        setUploadProgress(100);
        setNotice(`Uploaded "${res.data.safeName}" securely.`);
      }
      await loadFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setUploading(false);
      setUploadProgress(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleDownload = async (file: StoredFileRecord) => {
    setError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/files/${file.id}/download`,
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName || file.safeName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  const handleLifecycleAction = async (
    file: StoredFileRecord,
    action: 'archive' | 'delete' | 'restore',
  ) => {
    setError(null);
    setNotice(null);
    try {
      if (action === 'delete') {
        await apiClient.delete(`/org/files/${file.id}`);
        setNotice(`"${file.safeName}" moved to deleted files.`);
      } else if (action === 'archive') {
        await apiClient.post(`/org/files/${file.id}/archive`, {});
        setNotice(`"${file.safeName}" archived.`);
      } else {
        await apiClient.post(`/org/files/${file.id}/restore`, {});
        setNotice(`"${file.safeName}" restored to active files.`);
      }
      await loadFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to ${action} file.`);
    }
  };

  const openShareDrawer = async (file: StoredFileRecord) => {
    setShareTarget(file);
    setHistoryTarget(null);
    setLatestShareUrl(null);
    setShareLoading(true);
    try {
      const res = await apiClient.get<{ shares: FileShareLinkRecord[] }>(
        `/org/files/${file.id}/shares`,
      );
      setShares(res.data.shares);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load share links.',
      );
    } finally {
      setShareLoading(false);
    }
  };

  const handleCreateShare = async (event: FormEvent) => {
    event.preventDefault();
    if (!shareTarget) return;
    setError(null);
    try {
      const res = await apiClient.post<FileShareLinkRecord>(
        `/org/files/${shareTarget.id}/share`,
        {
          permissionScope: shareScope,
          expiresInHours: Number(shareTtlHours) || 24,
          maxDownloads: shareMaxDownloads ? Number(shareMaxDownloads) : null,
        },
      );
      if (res.data.shareUrl) {
        setLatestShareUrl(`${window.location.origin}${res.data.shareUrl}`);
      }
      const listRes = await apiClient.get<{ shares: FileShareLinkRecord[] }>(
        `/org/files/${shareTarget.id}/shares`,
      );
      setShares(listRes.data.shares);
      setNotice('Expiring share link generated.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to create share link.',
      );
    }
  };

  const handleRevokeShare = async (shareId: string) => {
    if (!shareTarget) return;
    setError(null);
    try {
      await apiClient.post(`/org/files/shares/${shareId}/revoke`, {});
      const listRes = await apiClient.get<{ shares: FileShareLinkRecord[] }>(
        `/org/files/${shareTarget.id}/shares`,
      );
      setShares(listRes.data.shares);
      setNotice('Share link revoked.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to revoke share link.',
      );
    }
  };

  const openHistoryDrawer = async (file: StoredFileRecord) => {
    setHistoryTarget(file);
    setShareTarget(null);
    setHistoryLoading(true);
    try {
      const res = await apiClient.get<PaginatedResult<FileAccessLogRecord>>(
        `/org/files/${file.id}/history?limit=25`,
      );
      setHistoryRows([...res.data.items]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load file history.',
      );
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleSavePolicy = async (event: FormEvent) => {
    event.preventDefault();
    setSavingPolicy(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.patch('/admin/storage/policies', {
        maxFileSizeBytes: Math.max(1, Number(maxFileMbInput)) * 1024 * 1024,
        orgStorageQuotaBytes: Math.max(10, Number(quotaMbInput)) * 1024 * 1024,
      });
      setNotice('Platform storage limits updated.');
      setPolicyEditorOpen(false);
      await loadFiles();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update storage policy.',
      );
    } finally {
      setSavingPolicy(false);
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No active organization selected"
        description="Select an organization workspace in the sidebar to view and manage files."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">Files</h1>
          <p className="mt-1 text-xs sm:text-sm text-blue-100">
            Secure organization file repository with integrity verification and
            controlled sharing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isSuperAdmin ? (
            <button
              type="button"
              onClick={() => setPolicyEditorOpen((prev) => !prev)}
              className="min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors"
            >
              <Shield className="w-4 h-4" />
              Storage Limits
            </button>
          ) : null}

          {canUpload ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                accept=".xlsx,.csv,.pdf,.png,.jpg,.jpeg,.webp,.txt,.json,.docx"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  if (chosen) {
                    void handleUploadSelectedFile(chosen);
                  }
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg transition-colors"
              >
                <Upload className="w-4 h-4" />
                {uploading
                  ? uploadProgress !== null
                    ? `Uploading (${uploadProgress}%)`
                    : 'Uploading...'
                  : 'Upload File'}
              </button>
            </>
          ) : null}
        </div>
      </div>

      {error ? <ErrorState title="Storage notice" message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {policyEditorOpen && isSuperAdmin ? (
        <form
          onSubmit={handleSavePolicy}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <h2 className="text-base font-semibold text-slate-900">
            Platform Storage Policy Limits
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="max-file-mb"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Max Single File Size (MB)
              </label>
              <input
                id="max-file-mb"
                type="number"
                min={1}
                max={500}
                value={maxFileMbInput}
                onChange={(e) => setMaxFileMbInput(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label
                htmlFor="quota-mb"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Organization Storage Quota (MB)
              </label>
              <input
                id="quota-mb"
                type="number"
                min={10}
                max={102400}
                value={quotaMbInput}
                onChange={(e) => setQuotaMbInput(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPolicyEditorOpen(false)}
              className="min-h-[38px] px-3.5 py-1.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingPolicy}
              className="min-h-[38px] px-4 py-1.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
            >
              {savingPolicy ? 'Saving...' : 'Save Policy'}
            </button>
          </div>
        </form>
      ) : null}

      {data ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Storage Used</p>
            <p className="mt-1 text-xl font-semibold text-slate-900">
              {formatBytes(data.usage.totalBytesUsed)}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              of {formatBytes(data.usage.quotaBytes)} (
              {data.usage.utilizationPercent}%)
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Active Files</p>
            <p className="mt-1 text-xl font-semibold text-slate-900">
              {data.usage.activeFileCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Archived</p>
            <p className="mt-1 text-xl font-semibold text-slate-900">
              {data.usage.archivedFileCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">Max Upload Size</p>
            <p className="mt-1 text-xl font-semibold text-slate-900">
              {formatBytes(data.policy.maxFileSizeBytes)}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Permitted: {data.policy.allowedExtensions.join(', ')}
            </p>
          </div>
        </div>
      ) : null}

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => {
            setPage(1);
            setSearchQuery(e.target.value);
          }}
          placeholder="Search files by name..."
          className="min-h-[40px] flex-1 px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
        />
        <select
          aria-label="Filter files by status"
          value={statusFilter}
          onChange={(e) => {
            setPage(1);
            setStatusFilter(e.target.value as StoredFileStatus | 'ALL');
          }}
          className="min-h-[40px] px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg"
        >
          <option value="ACTIVE">Active files</option>
          <option value="ARCHIVED">Archived files</option>
          <option value="DELETED">Deleted files</option>
          <option value="ALL">All files</option>
        </select>
      </div>

      {loading && !data ? (
        <LoadingState label="Loading files..." rows={4} />
      ) : !data || data.files.items.length === 0 ? (
        <EmptyState
          title="No files found"
          description="Upload a document or generate an export to populate your organization's file storage."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">File Name</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4">Size</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Uploaded</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.files.items.map((file) => (
                  <tr key={file.id} className="hover:bg-slate-50/60">
                    <td className="py-3 px-4">
                      <p className="font-medium text-slate-900">
                        {file.safeName}
                      </p>
                      <p className="text-xs text-slate-500">
                        {file.uploadedByEmail ?? 'System'}
                        {file.retentionProtected ? ' • Retention locked' : ''}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-slate-600 uppercase text-xs font-medium">
                      {file.extension}
                    </td>
                    <td className="py-3 px-4 text-slate-600 tabular-nums">
                      {formatBytes(file.sizeBytes)}
                    </td>
                    <td className="py-3 px-4 text-slate-700 font-medium">
                      {formatStatusLabel(file.status)}
                    </td>
                    <td className="py-3 px-4 text-slate-500 text-xs">
                      {new Date(file.createdAt).toLocaleString()}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center justify-end gap-1.5">
                        {file.status !== 'DELETED' &&
                        file.status !== 'QUARANTINED' ? (
                          <button
                            type="button"
                            onClick={() => void handleDownload(file)}
                            title="Download"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download
                          </button>
                        ) : null}

                        {canShare &&
                        file.status !== 'DELETED' &&
                        file.status !== 'QUARANTINED' ? (
                          <button
                            type="button"
                            onClick={() => void openShareDrawer(file)}
                            title="Share"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                            Share
                          </button>
                        ) : null}

                        <button
                          type="button"
                          onClick={() => void openHistoryDrawer(file)}
                          title="History"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                        >
                          <History className="w-3.5 h-3.5" />
                          History
                        </button>

                        {canDelete && file.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            onClick={() =>
                              void handleLifecycleAction(file, 'archive')
                            }
                            title="Archive"
                            className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-md"
                          >
                            <Archive className="w-3.5 h-3.5" />
                          </button>
                        ) : null}

                        {canDelete &&
                        (file.status === 'ACTIVE' ||
                          file.status === 'ARCHIVED') ? (
                          <button
                            type="button"
                            onClick={() =>
                              void handleLifecycleAction(file, 'delete')
                            }
                            title="Delete"
                            className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        ) : null}

                        {canDelete &&
                        (file.status === 'DELETED' ||
                          file.status === 'ARCHIVED') ? (
                          <button
                            type="button"
                            onClick={() =>
                              void handleLifecycleAction(file, 'restore')
                            }
                            title="Restore"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-md"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            Restore
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {data.files.totalPages > 1 ? (
            <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span>
                Page {data.files.page} of {data.files.totalPages} (
                {data.files.total} files)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!data.files.hasPreviousPage}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 bg-white border border-slate-300 rounded-md disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!data.files.hasNextPage}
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

      {shareTarget ? (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Share "{shareTarget.safeName}"
              </h2>
              <p className="text-xs text-slate-500">
                Create an expiring, revocable access link. Permanent public URLs
                are disabled.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShareTarget(null)}
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              Close
            </button>
          </div>

          <form
            onSubmit={handleCreateShare}
            className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Access Scope
              </label>
              <select
                value={shareScope}
                onChange={(e) =>
                  setShareScope(e.target.value as 'download' | 'preview')
                }
                className="w-full min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="download">Download</option>
                <option value="preview">Preview</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Expires In (hours)
              </label>
              <input
                type="number"
                min={1}
                max={720}
                value={shareTtlHours}
                onChange={(e) => setShareTtlHours(e.target.value)}
                className="w-full min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Max Downloads (optional)
              </label>
              <input
                type="number"
                min={1}
                max={1000}
                placeholder="Unlimited"
                value={shareMaxDownloads}
                onChange={(e) => setShareMaxDownloads(e.target.value)}
                className="w-full min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <button
              type="submit"
              className="min-h-[38px] px-4 py-1.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
            >
              Create Share Link
            </button>
          </form>

          {latestShareUrl ? (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex items-center justify-between gap-3">
              <input
                readOnly
                value={latestShareUrl}
                className="flex-1 bg-transparent text-xs font-mono text-slate-800 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(latestShareUrl);
                  setNotice('Share link copied to clipboard.');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy
              </button>
            </div>
          ) : null}

          {shareLoading ? (
            <LoadingState label="Loading share links..." rows={2} />
          ) : shares.length > 0 ? (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {shares.map((link) => (
                <div
                  key={link.id}
                  className="px-3 py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div>
                    <span className="font-semibold text-slate-800">
                      {link.status}
                    </span>{' '}
                    • {link.permissionScope} • Downloads: {link.downloadCount}
                    {link.maxDownloads ? `/${link.maxDownloads}` : ''} • Expires{' '}
                    {new Date(link.expiresAt).toLocaleString()}
                  </div>
                  {link.status === 'ACTIVE' ? (
                    <button
                      type="button"
                      onClick={() => void handleRevokeShare(link.id)}
                      className="px-2.5 py-1 text-red-700 bg-red-50 hover:bg-red-100 rounded-md font-medium"
                    >
                      Revoke
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {historyTarget ? (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              History for "{historyTarget.safeName}"
            </h2>
            <button
              type="button"
              onClick={() => setHistoryTarget(null)}
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              Close
            </button>
          </div>
          {historyLoading ? (
            <LoadingState label="Loading file history..." rows={3} />
          ) : historyRows.length === 0 ? (
            <p className="text-sm text-slate-500">
              No access events recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {historyRows.map((entry) => (
                <div
                  key={entry.id}
                  className="px-3 py-2 flex items-center justify-between text-xs"
                >
                  <div>
                    <span className="font-semibold text-slate-800">
                      {entry.accessType}
                    </span>{' '}
                    • {entry.actorEmail ?? 'Shared Link'} ({entry.status})
                  </div>
                  <span className="text-slate-500">
                    {new Date(entry.createdAt).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
