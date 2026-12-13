import { useCallback, useEffect, useState } from 'react';
import type {
  AuditEventRecord,
  OrganizationAuditEventRecord,
  PaginatedResult,
} from '../../shared/types/common.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

interface UnifiedAuditRow {
  id: string;
  createdAt: string;
  action: string;
  resourceLabel: string;
  actorLabel: string;
  resultLabel: string;
}

export default function AuditTrailView() {
  const { apiClient, activeOrganizationId, effectiveRole } = usePlatform();

  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<UnifiedAuditRow[]>([]);
  const [meta, setMeta] = useState<{
    page: number;
    totalPages: number;
    total: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAuditEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (activeOrganizationId) {
        const response = await apiClient.get<
          PaginatedResult<OrganizationAuditEventRecord>
        >(`/org/audit-events?page=${page}&limit=15`);
        setRows(
          response.data.items.map((ev) => ({
            id: ev.id,
            createdAt: ev.createdAt,
            action: ev.action,
            resourceLabel: `${ev.targetType}${ev.targetId ? ` · #${ev.targetId}` : ''}`,
            actorLabel: ev.actorEmail ?? ev.actorRole ?? 'system',
            resultLabel: ev.result,
          })),
        );
        setMeta({
          page: response.data.page,
          totalPages: response.data.totalPages,
          total: response.data.total,
          hasNextPage: response.data.hasNextPage,
          hasPreviousPage: response.data.hasPreviousPage,
        });
      } else {
        const response = await apiClient.get<PaginatedResult<AuditEventRecord>>(
          `/audit-events?page=${page}&limit=15`,
        );
        setRows(
          response.data.items.map((ev) => ({
            id: ev.id,
            createdAt: ev.createdAt,
            action: ev.action,
            resourceLabel: `${ev.resourceType}${ev.resourceId ? ` · #${ev.resourceId}` : ''}`,
            actorLabel: ev.actorRole ?? 'system',
            resultLabel: 'recorded',
          })),
        );
        setMeta({
          page: response.data.page,
          totalPages: response.data.totalPages,
          total: response.data.total,
          hasNextPage: response.data.hasNextPage,
          hasPreviousPage: response.data.hasPreviousPage,
        });
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load audit events.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, page, activeOrganizationId]);

  useEffect(() => {
    void loadAuditEvents();
  }, [loadAuditEvents]);

  return (
    <div className="space-y-6">
      <header className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6">
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">Audit Trail</h1>
        <p className="mt-1 text-xs sm:text-sm text-blue-100">
          {effectiveRole === 'super_admin' && !activeOrganizationId
            ? 'Viewing platform-wide verified security and organization events.'
            : 'Viewing server-verified audit events scoped strictly to the selected organization.'}
        </p>
      </header>

      {loading ? (
        <LoadingState label="Loading audit trail..." rows={4} />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void loadAuditEvents()} />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No audit events recorded yet"
          description="Verified authentication, organization governance, and access boundary events will appear here."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Target</th>
                  <th className="py-3 px-4">Actor</th>
                  <th className="py-3 px-4">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((event) => (
                  <tr key={event.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                      {new Date(event.createdAt).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-900">
                      {event.action}
                    </td>
                    <td className="py-3 px-4 text-slate-700">
                      {event.resourceLabel}
                    </td>
                    <td className="py-3 px-4 text-slate-600">
                      {event.actorLabel}
                    </td>
                    <td
                      className={`py-3 px-4 text-xs font-medium ${
                        event.resultLabel === 'denied' ||
                        event.resultLabel === 'failure'
                          ? 'text-red-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {event.resultLabel}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {meta ? (
            <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span className="font-mono tabular-nums">
                Page {meta.page} of {meta.totalPages} · {meta.total} events
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!meta.hasPreviousPage}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="min-h-[36px] px-3 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!meta.hasNextPage}
                  onClick={() => setPage((p) => p + 1)}
                  className="min-h-[36px] px-3 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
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
