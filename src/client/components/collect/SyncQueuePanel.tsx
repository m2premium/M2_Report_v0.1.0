import { AlertTriangle, RefreshCw, Trash2, UploadCloud, X } from 'lucide-react';
import { useState } from 'react';
import type {
  CollectLocalDraft,
  CollectSyncLogRecord,
} from '../../../shared/types/collect.ts';
import type {
  OfflineSyncOperation,
  OfflineSyncProgressSnapshot,
} from '../../../shared/types/syncJobs.ts';
import { EmptyState } from '../StateViews.tsx';

export function SyncQueuePanel({
  queueDrafts,
  syncOperations,
  syncLogs,
  isOnline,
  syncingAll,
  syncProgress,
  onSyncAll,
  onRetrySingle,
  onEditDraft,
  onResolveConflict,
  onDiscardDraft,
}: {
  queueDrafts: readonly CollectLocalDraft[];
  syncOperations?: readonly OfflineSyncOperation[];
  syncLogs: readonly CollectSyncLogRecord[];
  isOnline: boolean;
  syncingAll: boolean;
  syncProgress?: OfflineSyncProgressSnapshot | null;
  onSyncAll: () => Promise<void>;
  onRetrySingle: (localId: string) => Promise<void>;
  onEditDraft: (draft: CollectLocalDraft) => void;
  onResolveConflict: (
    localId: string,
    resolution: 'KEEP_LOCAL_PINNED' | 'UPGRADE_TO_LATEST' | 'DISCARD',
  ) => Promise<void>;
  onDiscardDraft: (localId: string) => Promise<void>;
}) {
  const [conflictModalDraft, setConflictModalDraft] =
    useState<CollectLocalDraft | null>(null);
  const [resolving, setResolving] = useState(false);

  const pendingOrFailed = queueDrafts.filter(
    (d) =>
      d.syncState === 'PENDING' ||
      d.syncState === 'SYNCING' ||
      d.syncState === 'FAILED' ||
      d.syncState === 'REQUIRES_REVIEW' ||
      d.syncState === 'CONFLICT',
  );

  const opBySubmissionRef = new Map<string, OfflineSyncOperation>();
  if (syncOperations) {
    for (const op of syncOperations) {
      opBySubmissionRef.set(op.submissionRef, op);
    }
  }

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">
            Offline Sync Queue ({pendingOrFailed.length} waiting)
          </h3>
          <p className="text-xs text-slate-600">
            Queued submissions retain local data and staged attachments until server confirmation succeeds. Retries use idempotency keys to prevent duplicate records.
          </p>
        </div>

        <button
          type="button"
          disabled={!isOnline || syncingAll || pendingOrFailed.length === 0}
          onClick={() => void onSyncAll()}
          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <UploadCloud className="w-4 h-4" />
          <span>{syncingAll ? 'Syncing Queue...' : 'Sync All Queued'}</span>
        </button>
        {syncingAll && syncProgress && syncProgress.total > 0 ? (
          <div className="w-full sm:w-56 space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-600">
              <span>
                {syncProgress.completed}/{syncProgress.total} processed
              </span>
              <span>{syncProgress.percent}%</span>
            </div>
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-700 transition-all duration-200"
                style={{ width: `${syncProgress.percent}%` }}
              />
            </div>
          </div>
        ) : null}
      </section>

      {/* Local Queue Items */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            Device Queue Status
          </h3>
        </div>

        {queueDrafts.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="Sync queue is clear"
              description="Submitted forms queued while offline or waiting for upload appear here."
            />
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {queueDrafts.map((item) => {
              const matchingOp = opBySubmissionRef.get(item.clientSubmissionId);
              const valErrors = matchingOp?.validationErrors ?? [];
              return (
                <div
                  key={item.localId}
                  className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        {item.title}
                      </span>
                      <span
                        className={`text-xs font-mono font-semibold ${
                          item.syncState === 'SYNCED'
                            ? 'text-emerald-700'
                            : item.syncState === 'CONFLICT' ||
                                item.syncState === 'REQUIRES_REVIEW'
                              ? 'text-amber-700'
                              : item.syncState === 'FAILED'
                                ? 'text-rose-700'
                                : 'text-blue-700'
                        }`}
                      >
                        {item.syncState}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-slate-500">
                      {matchingOp ? `${matchingOp.operationId} · ` : ''}
                      {item.formCode} v{item.formVersionNumber} ·{' '}
                      {item.attachments.length} attachment(s) · Retries:{' '}
                      {item.retryCount}
                      {item.nextRetryAt
                        ? ` · Next Retry: ${new Date(item.nextRetryAt).toLocaleTimeString()}`
                        : ''}
                    </p>
                    {item.lastError ? (
                      <p
                        className={`text-xs ${
                          item.syncState === 'REQUIRES_REVIEW'
                            ? 'text-amber-800'
                            : 'text-rose-700'
                        }`}
                      >
                        {item.lastError}
                      </p>
                    ) : null}
                    {item.syncState === 'REQUIRES_REVIEW' &&
                    valErrors.length > 0 ? (
                      <ul className="mt-1 space-y-0.5 text-xs text-amber-900 list-disc pl-4">
                        {valErrors.slice(0, 4).map((ve, idx) => (
                          <li key={`${ve.path}-${idx}`}>
                            <span className="font-semibold">
                              {ve.label || ve.fieldName}:
                            </span>{' '}
                            {ve.message}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {item.syncState === 'CONFLICT' ? (
                      <button
                        type="button"
                        onClick={() => setConflictModalDraft(item)}
                        className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700"
                      >
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Resolve Conflict</span>
                      </button>
                    ) : null}

                    {item.syncState === 'REQUIRES_REVIEW' ? (
                      <button
                        type="button"
                        onClick={() => onEditDraft(item)}
                        className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700"
                      >
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Edit & Fix</span>
                      </button>
                    ) : null}

                    {item.syncState === 'FAILED' ||
                    item.syncState === 'PENDING' ? (
                      <>
                        <button
                          type="button"
                          disabled={!isOnline}
                          onClick={() => void onRetrySingle(item.localId)}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Retry Sync</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onEditDraft(item)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Edit
                        </button>
                      </>
                    ) : null}

                    {item.syncState !== 'SYNCING' ? (
                      <button
                        type="button"
                        onClick={() => void onDiscardDraft(item.localId)}
                        className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                        title="Remove from local list"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Server Sync Audit Logs */}
      {syncLogs.length > 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">
              Recent Server Sync Audit Log
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-medium">Outcome</th>
                  <th className="px-4 py-3 font-medium">Attempt</th>
                  <th className="px-4 py-3 font-medium">Details</th>
                  <th className="px-4 py-3 font-medium">Duration</th>
                  <th className="px-4 py-3 font-medium">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {syncLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                      {log.outcome}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums">
                      #{log.attemptNumber}
                    </td>
                    <td className="px-4 py-3 text-slate-600 max-w-md truncate">
                      {log.conflictReason || log.errorMessage || `Record #${log.recordId ?? '—'}`}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-500">
                      {log.durationMs ? `${log.durationMs} ms` : '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-500">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Side-by-side Conflict Resolution Modal */}
      {conflictModalDraft ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Resolve Collect Sync Conflict"
        >
          <div className="m2-blue-card w-full max-w-2xl rounded-xl bg-white border-[1.5px] overflow-hidden shadow-2xl">
            <div className="m2-gradient-section-header px-6 py-4 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold">
                  Sync Conflict Detected — {conflictModalDraft.title}
                </h3>
                <p className="text-xs opacity-90 mt-1">
                  {conflictModalDraft.conflictDetails?.reason ??
                    conflictModalDraft.lastError}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConflictModalDraft(null)}
                aria-label="Close sync conflict dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50 space-y-2">
                <p className="font-semibold text-slate-900">
                  Local Device Submission (v{conflictModalDraft.formVersionNumber})
                </p>
                <pre className="max-h-44 overflow-auto font-mono text-[11px] text-slate-700 whitespace-pre-wrap">
                  {JSON.stringify(conflictModalDraft.rootAnswers, null, 2)}
                </pre>
              </div>

              <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50 space-y-2">
                <p className="font-semibold text-slate-900">
                  Server State (v
                  {conflictModalDraft.conflictDetails?.serverFormVersionNumber ??
                    conflictModalDraft.latestKnownVersionNumber}
                  )
                </p>
                <pre className="max-h-44 overflow-auto font-mono text-[11px] text-slate-700 whitespace-pre-wrap">
                  {conflictModalDraft.conflictDetails?.existingServerAnswers
                    ? JSON.stringify(
                        conflictModalDraft.conflictDetails.existingServerAnswers,
                        null,
                        2,
                      )
                    : 'Form schema updated on server since this offline draft started.'}
                </pre>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                disabled={resolving}
                onClick={async () => {
                  setResolving(true);
                  try {
                    await onResolveConflict(
                      conflictModalDraft.localId,
                      'DISCARD',
                    );
                    setConflictModalDraft(null);
                  } finally {
                    setResolving(false);
                  }
                }}
                className="min-h-[40px] px-3.5 rounded-lg border border-rose-200 text-xs font-medium text-rose-700 hover:bg-rose-50"
              >
                Discard Local
              </button>
              <button
                type="button"
                disabled={resolving || !isOnline}
                onClick={async () => {
                  setResolving(true);
                  try {
                    await onResolveConflict(
                      conflictModalDraft.localId,
                      'KEEP_LOCAL_PINNED',
                    );
                    setConflictModalDraft(null);
                  } finally {
                    setResolving(false);
                  }
                }}
                className="min-h-[40px] px-3.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                Submit Using Pinned v{conflictModalDraft.formVersionNumber}
              </button>
              <button
                type="button"
                disabled={resolving || !isOnline}
                onClick={async () => {
                  setResolving(true);
                  try {
                    await onResolveConflict(
                      conflictModalDraft.localId,
                      'UPGRADE_TO_LATEST',
                    );
                    setConflictModalDraft(null);
                  } finally {
                    setResolving(false);
                  }
                }}
                className="min-h-[40px] px-4 rounded-lg bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800"
              >
                Upgrade to Latest & Sync
              </button>
            </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
