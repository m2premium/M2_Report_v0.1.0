import { useCallback, useEffect, useState } from 'react';
import type {
  AuditEventRecord,
  PaginatedResult,
} from '../../shared/types/common.ts';
import type {
  ActiveSessionSummary,
  GranularPermissionCode,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

export default function PersonalActivityView() {
  const { apiClient, activeOrganizationId } = usePlatform();

  const [sessions, setSessions] = useState<ActiveSessionSummary[]>([]);
  const [myPermissions, setMyPermissions] = useState<GranularPermissionCode[]>(
    [],
  );
  const [activity, setActivity] =
    useState<PaginatedResult<AuditEventRecord> | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sessionsRes, activityRes, permsRes] = await Promise.all([
        apiClient.get<{ sessions: ActiveSessionSummary[] }>('/auth/sessions'),
        apiClient.get<PaginatedResult<AuditEventRecord>>(
          `/user/activity?page=${page}&limit=10`,
        ),
        activeOrganizationId
          ? apiClient
              .get<{ grantedPermissions: GranularPermissionCode[] }>(
                '/org/users/me/permissions',
              )
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      setSessions(sessionsRes.data.sessions);
      setActivity(activityRes.data);
      setMyPermissions(permsRes ? permsRes.data.grantedPermissions : []);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load your activity and sessions.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId, page]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleRevokeSession = async (sessionId: string) => {
    setStatusMessage(null);
    setError(null);
    try {
      await apiClient.delete(`/auth/sessions/${encodeURIComponent(sessionId)}`);
      setStatusMessage('Session terminated.');
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to revoke session.',
      );
    }
  };

  if (loading) {
    return (
      <LoadingState label="Loading your sessions and activity..." rows={3} />
    );
  }

  return (
    <div className="space-y-8">
      <header className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6">
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
          My Activity & Sessions
        </h1>
        <p className="mt-1 text-xs sm:text-sm text-blue-100">
          Review active sign-in sessions and personal security activity for your
          account.
        </p>
      </header>

      {statusMessage ? (
        <SuccessBanner
          message={statusMessage}
          onDismiss={() => setStatusMessage(null)}
        />
      ) : null}

      {error ? (
        <ErrorState message={error} onRetry={() => void loadData()} />
      ) : null}

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">
          Active Sessions
        </h2>
        {sessions.length === 0 ? (
          <EmptyState
            title="No tracked sessions"
            description="Password-authenticated sessions appear here with their expiration window."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
            {sessions.map((s) => (
              <div
                key={s.sessionId}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
              >
                <div className="space-y-1">
                  <p className="font-medium text-slate-900">
                    {s.isCurrent ? 'Current session' : 'Active session'} ·{' '}
                    <span className="capitalize text-slate-600">
                      {s.authMethod}
                    </span>
                  </p>
                  <p className="text-xs text-slate-500 font-mono tabular-nums">
                    Expires {new Date(s.expiresAt).toLocaleString()}
                  </p>
                </div>

                {!s.isCurrent ? (
                  <button
                    type="button"
                    onClick={() => void handleRevokeSession(s.sessionId)}
                    className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Revoke Session
                  </button>
                ) : (
                  <span className="text-xs font-medium text-emerald-700">
                    Active now
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {myPermissions.length > 0 ? (
        <details className="bg-white border border-slate-200 rounded-xl p-4 text-sm">
          <summary className="cursor-pointer font-semibold text-slate-900 select-none">
            My Organization Permissions ({myPermissions.length})
          </summary>
          <div className="mt-3 flex flex-wrap gap-2 text-xs font-mono text-slate-700">
            {myPermissions.map((perm) => (
              <span
                key={perm}
                className="px-2 py-1 bg-slate-100 border border-slate-200 rounded-md"
              >
                {perm}
              </span>
            ))}
          </div>
        </details>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">
          Personal Security & Activity Log
        </h2>
        {!activity || activity.items.length === 0 ? (
          <EmptyState
            title="No personal activity recorded"
            description="Your sign-in and workspace events will appear here."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Event</th>
                    <th className="py-3 px-4">Resource</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activity.items.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {new Date(item.createdAt).toLocaleString()}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-900">
                        {item.action}
                      </td>
                      <td className="py-3 px-4 text-slate-700">
                        {item.resourceType}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span className="font-mono tabular-nums">
                Page {activity.page} of {activity.totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!activity.hasPreviousPage}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="min-h-[36px] px-3 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!activity.hasNextPage}
                  onClick={() => setPage((p) => p + 1)}
                  className="min-h-[36px] px-3 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
