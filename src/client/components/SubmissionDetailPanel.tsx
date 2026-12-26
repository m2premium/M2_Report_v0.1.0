import { useEffect, useState } from 'react';
import type {
  SubmissionDetailBundle,
  SubmissionStatus,
  SubmissionType,
} from '../../shared/types/tenant.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

export function formatSubmissionTypeLabel(type: SubmissionType): string {
  switch (type) {
    case 'validation_report':
      return 'Validation Report';
    case 'collect_submission':
      return 'Collect Submission';
    case 'analysis_report':
      return 'Analysis Report';
  }
}

export function getStatusBadgeStyle(status: SubmissionStatus): string {
  switch (status) {
    case 'FORWARDED':
    case 'APPROVED':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'SUBMITTED':
    case 'UNDER_REVIEW':
    case 'FORWARDING':
      return 'bg-blue-50 text-blue-800 border-blue-200';
    case 'REJECTED':
    case 'FORWARD_FAILED':
      return 'bg-red-50 text-red-800 border-red-200';
    case 'WITHDRAWN':
    case 'DRAFT':
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

export function formatStatusLabel(status: SubmissionStatus): string {
  switch (status) {
    case 'DRAFT':
      return 'Draft';
    case 'SUBMITTED':
      return 'Submitted';
    case 'UNDER_REVIEW':
      return 'Under Review';
    case 'APPROVED':
      return 'Approved';
    case 'REJECTED':
      return 'Rejected';
    case 'FORWARDING':
      return 'Forwarding';
    case 'FORWARDED':
      return 'Forwarded';
    case 'FORWARD_FAILED':
      return 'Forward Failed';
    case 'WITHDRAWN':
      return 'Withdrawn';
  }
}

export function SubmissionDetailPanel({
  submissionId,
  refreshTrigger = 0,
}: {
  submissionId: string;
  refreshTrigger?: number;
}) {
  const { apiClient } = usePlatform();
  const [detail, setDetail] = useState<SubmissionDetailBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const handleDownloadFile = async (fileId: string, fallbackName: string) => {
    setDownloadError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/files/${fileId}/download`,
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
      setDownloadError(
        err instanceof Error ? err.message : 'Unable to download attached file.',
      );
    }
  };

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await apiClient.get<SubmissionDetailBundle>(
          `/org/submissions/${submissionId}`,
        );
        if (active) {
          setDetail(res.data);
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : 'Unable to load submission details.',
          );
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [apiClient, submissionId, refreshTrigger]);

  if (loading) {
    return (
      <div className="p-4 bg-slate-50 border-t border-slate-200 text-xs text-slate-600">
        Loading submission snapshot and audit history...
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="p-4 bg-red-50 border-t border-red-200 text-xs text-red-800">
        {error ?? 'Submission details unavailable.'}
      </div>
    );
  }

  const latestVersion = detail.versions[0];

  return (
    <div className="bg-slate-50 border-t border-slate-200 p-4 sm:p-5 space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1">
          <p className="font-medium text-slate-500">Source Interface</p>
          <p className="font-semibold text-slate-900">
            {detail.sourceCapability.label}
          </p>
          <p className="text-slate-600">{detail.sourceCapability.note}</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1">
          <p className="font-medium text-slate-500">Submission Status</p>
          <p className="font-semibold text-slate-900">
            {detail.submission.lockedAfterApproval ? 'Locked after approval' : 'Editable'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1">
          <p className="font-medium text-slate-500">Central Server Delivery</p>
          {detail.acknowledgement ? (
            <>
              <p className="font-semibold text-emerald-800">
                Confirmed Receipt: {detail.acknowledgement.centralReceiptId}
              </p>
              <p className="text-slate-600 tabular-nums">
                {new Date(
                  detail.acknowledgement.acknowledgedAt,
                ).toLocaleString()}
              </p>
            </>
          ) : detail.forwardingJob ? (
            <>
              <p className="font-semibold text-slate-900">
                {detail.forwardingJob.status} (Attempt{' '}
                {detail.forwardingJob.attemptCount}/
                {detail.forwardingJob.maxAttempts})
              </p>
              <p className="text-slate-600">
                {detail.forwardingJob.lastError ??
                  'Waiting for central server dispatch.'}
              </p>
            </>
          ) : detail.submission.status === 'APPROVED' ? (
            <p className="text-blue-800 font-medium">
              Accepted and held with Team Admin. Only Team Admin can upload this report to the central server.
            </p>
          ) : (
            <p className="text-slate-600">
              Stopped at Team Admin. Nothing goes to the central server until Team Admin accepts and uploads it.
            </p>
          )}
        </div>
      </div>

      {/* Timestamps, GPS & Archival Metadata */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1">
          <p className="font-semibold text-slate-900">Timestamps &amp; Version</p>
          <p className="text-slate-600 font-mono">
            Version: v{detail.submission.currentVersion}
            {detail.submission.parentSubmissionId
              ? ` (revision of #${detail.submission.parentSubmissionId})`
              : ''}
          </p>
          <p className="text-slate-600">
            Submitted (UTC):{' '}
            <span className="font-mono">
              {detail.submission.submittedAt ?? 'Draft / not yet submitted'}
            </span>
          </p>
          {detail.submission.submittedAt ? (
            <p className="text-slate-600">
              Local Display:{' '}
              <span className="font-mono">
                {new Date(detail.submission.submittedAt).toLocaleString()}
              </span>
              {detail.submission.clientTimezone
                ? ` (${detail.submission.clientTimezone})`
                : ''}
            </p>
          ) : null}
          {detail.submission.clientCapturedAt ? (
            <p className="text-slate-600">
              Device Captured:{' '}
              <span className="font-mono">
                {new Date(detail.submission.clientCapturedAt).toLocaleString()}
              </span>
            </p>
          ) : null}
          {detail.submission.resubmittedAt ? (
            <p className="text-blue-800">
              Last Resubmitted (UTC):{' '}
              <span className="font-mono">{detail.submission.resubmittedAt}</span>
            </p>
          ) : null}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1">
          <p className="font-semibold text-slate-900">Location Metadata (GPS)</p>
          {detail.submission.gpsMetadata?.latitude !== null &&
          detail.submission.gpsMetadata?.latitude !== undefined &&
          detail.submission.gpsMetadata?.longitude !== null &&
          detail.submission.gpsMetadata?.longitude !== undefined ? (
            <>
              <p className="text-emerald-800 font-medium">
                Captured ({detail.submission.gpsMetadata.status})
                {detail.submission.gpsMetadata.consentGranted
                  ? ' · Consent granted'
                  : ''}
              </p>
              <p className="font-mono text-slate-700">
                Lat: {detail.submission.gpsMetadata.latitude} · Lng:{' '}
                {detail.submission.gpsMetadata.longitude}
              </p>
              <p className="text-slate-600 font-mono">
                Accuracy:{' '}
                {detail.submission.gpsMetadata.accuracyMeters !== null &&
                detail.submission.gpsMetadata.accuracyMeters !== undefined
                  ? `±${detail.submission.gpsMetadata.accuracyMeters}m`
                  : '—'}
              </p>
            </>
          ) : (
            <p className="text-slate-500">
              {detail.submission.gpsMetadata?.status === 'denied'
                ? 'Location permission was declined by the user; no coordinates recorded.'
                : 'No GPS coordinates attached to this submission.'}
            </p>
          )}
        </div>
      </div>

      {detail.submission.deletedAt || detail.submission.archivedAt ? (
        <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 text-xs text-amber-950 space-y-1">
          <p className="font-semibold">
            {detail.submission.deletedAt ? 'Soft-Deleted / Archived Record' : 'Archived Record'}
          </p>
          <p>
            {detail.submission.deletedAt
              ? `Soft-deleted on ${new Date(detail.submission.deletedAt).toLocaleString()}`
              : `Archived on ${new Date(detail.submission.archivedAt!).toLocaleString()}`}
            {detail.submission.deletedByUserId
              ? ` by User #${detail.submission.deletedByUserId}`
              : ''}
            . Audit history is preserved.
          </p>
          {detail.submission.deletionReason ? (
            <p>Reason: {detail.submission.deletionReason}</p>
          ) : null}
        </div>
      ) : null}

      {latestVersion ? (
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-900">
              Submitted Data
            </p>
            {detail.submission.sourceRecordRef ? (
              <span className="text-xs font-mono text-slate-600">
                Ref: {detail.submission.sourceRecordRef}
              </span>
            ) : null}
          </div>
          <pre className="text-xs bg-slate-50 border border-slate-200 rounded p-2.5 overflow-x-auto text-slate-800">
            {JSON.stringify(latestVersion.payloadSnapshot, null, 2)}
          </pre>
          {latestVersion.fileReferences.length > 0 ? (
            <div className="pt-1 space-y-1.5">
              <p className="text-xs font-medium text-slate-600">
                Attached File References
              </p>
              {downloadError ? (
                <p className="text-xs text-rose-700">{downloadError}</p>
              ) : null}
              <ul className="text-xs text-slate-700 space-y-1.5">
                {latestVersion.fileReferences.map((file) => (
                  <li
                    key={file.fileId}
                    className="flex flex-wrap items-center justify-between gap-2 font-mono"
                  >
                    <span>
                      {file.fileName} ({file.mimeType}, {file.sizeBytes} bytes)
                    </span>
                    {file.fileId ? (
                      <button
                        type="button"
                        onClick={() =>
                          void handleDownloadFile(file.fileId, file.fileName)
                        }
                        className="px-2 py-1 rounded border border-slate-300 bg-white font-sans text-[11px] font-medium text-slate-700 hover:bg-slate-50"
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
      ) : null}

      {detail.versions.length > 1 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
          <p className="text-xs font-semibold text-slate-900">
            Version History ({detail.versions.length} versions)
          </p>
          <ul className="divide-y divide-slate-100 text-xs">
            {detail.versions.map((ver) => (
              <li
                key={ver.id}
                className="py-1.5 flex flex-wrap items-center justify-between gap-2"
              >
                <span className="font-mono font-semibold text-slate-800">
                  v{ver.versionNumber}
                </span>
                <span className="text-slate-600 flex-1 min-w-0 truncate">
                  {String(
                    (ver.validationSummary as Record<string, unknown> | undefined)
                      ?.changeNotes ?? ver.summary ?? ver.title,
                  )}
                </span>
                <span className="font-mono text-slate-400">
                  {new Date(ver.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {detail.decisions.length > 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
          <p className="text-xs font-semibold text-slate-900">
            Decision History
          </p>
          <div className="space-y-2">
            {detail.decisions.map((decision) => (
              <div
                key={decision.id}
                className="text-xs border-l-2 border-slate-300 pl-3 py-0.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-900">
                    {decision.decision}
                  </span>
                  <span className="text-slate-500">
                    by {decision.reviewerEmail ?? decision.reviewerUserId}
                  </span>
                  <span className="text-slate-400 tabular-nums">
                    {new Date(decision.createdAt).toLocaleString()}
                  </span>
                </div>
                {decision.reason ? (
                  <p className="text-slate-700 mt-0.5">
                    Reason: {decision.reason}
                  </p>
                ) : null}
                {decision.notes ? (
                  <p className="text-slate-600 mt-0.5">Notes: {decision.notes}</p>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {detail.forwardingAttempts.length > 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
          <p className="text-xs font-semibold text-slate-900">
            Central Forwarding Attempts
          </p>
          <div className="space-y-1.5">
            {detail.forwardingAttempts.map((attempt) => (
              <div
                key={attempt.id}
                className="text-xs flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-1 last:border-0 last:pb-0"
              >
                <span className="font-medium text-slate-800 tabular-nums">
                  Attempt #{attempt.attemptNumber} · {attempt.outcome}
                  {attempt.httpStatus ? ` (HTTP ${attempt.httpStatus})` : ''}
                </span>
                <span className="text-slate-500 truncate max-w-md">
                  {attempt.errorMessage ?? attempt.endpointUrl}
                </span>
                <span className="text-slate-400 tabular-nums">
                  {new Date(attempt.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
