import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Mail,
  RefreshCw,
  Send,
  Shield,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AuditEventRecord, PaginatedResult } from '../../shared/types/common.ts';
import type {
  RegistrationNotificationRecord,
  WorkflowNotificationRecord,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import type { NavViewId } from '../config/navigation.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

type NotificationFilter = 'all' | 'unread';

function deliveryStatusTone(status: string): string {
  switch (status) {
    case 'SENT':
    case 'COMPLETED':
      return 'text-emerald-700';
    case 'FAILED':
    case 'EXPIRED':
      return 'text-red-700';
    default:
      return 'text-amber-700';
  }
}

export default function NotificationsView({
  onNavigate,
}: {
  onNavigate: (view: NavViewId) => void;
}) {
  const {
    apiClient,
    activeOrganizationId,
    effectiveRole,
    isOnline,
    pendingOfflineCount,
    requiresReviewOfflineCount,
  } = usePlatform();

  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [workflowItems, setWorkflowItems] = useState<WorkflowNotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [registrationItems, setRegistrationItems] = useState<
    RegistrationNotificationRecord[]
  >([]);
  const [recentSecurityEvents, setRecentSecurityEvents] = useState<
    AuditEventRecord[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const workflowPromise = activeOrganizationId
        ? apiClient.get<{
            items: WorkflowNotificationRecord[];
            unreadCount: number;
          }>(
            `/org/notifications?limit=40${
              filter === 'unread' ? '&unreadOnly=true' : ''
            }`,
          )
        : Promise.resolve(null);

      const registrationPromise =
        effectiveRole === 'super_admin'
          ? apiClient
              .get<{ items: RegistrationNotificationRecord[] }>(
                '/admin/notifications/registration',
              )
              .catch(() => null)
          : effectiveRole === 'org_admin' && activeOrganizationId
            ? apiClient
                .get<{ items: RegistrationNotificationRecord[] }>(
                  '/org/notifications/registration',
                )
                .catch(() => null)
            : Promise.resolve(null);

      const activityPromise = apiClient
        .get<PaginatedResult<AuditEventRecord>>('/user/activity?page=1&limit=8')
        .catch(() => null);

      const [wfRes, regRes, actRes] = await Promise.all([
        workflowPromise,
        registrationPromise,
        activityPromise,
      ]);

      setWorkflowItems(wfRes ? wfRes.data.items : []);
      setUnreadCount(wfRes ? wfRes.data.unreadCount : 0);
      setRegistrationItems(regRes ? regRes.data.items.slice(0, 15) : []);
      setRecentSecurityEvents(actRes ? [...actRes.data.items] : []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load notifications.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId, effectiveRole, filter]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  const handleMarkRead = async (id: string) => {
    setMarkingId(id);
    try {
      await apiClient.post(`/org/notifications/${encodeURIComponent(id)}/read`, {});
      setUnreadCount((prev) => Math.max(0, prev - 1));
      setWorkflowItems((prev) =>
        filter === 'unread'
          ? prev.filter((item) => item.id !== id)
          : prev.map((item) =>
              item.id === id ? { ...item, isRead: true } : item,
            ),
      );
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('m2-notifications-updated'));
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to mark notification as read.',
      );
    } finally {
      setMarkingId(null);
    }
  };

  const handleResendRegistration = async (id: string) => {
    setResendingId(id);
    setBanner(null);
    setError(null);
    try {
      const endpoint =
        effectiveRole === 'super_admin'
          ? `/admin/notifications/registration/${encodeURIComponent(id)}/resend`
          : `/org/notifications/registration/${encodeURIComponent(id)}/resend`;
      await apiClient.post(endpoint, {});
      setBanner('Registration notification re-dispatched.');
      await loadNotifications();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to resend registration notification.',
      );
    } finally {
      setResendingId(null);
    }
  };

  if (loading && workflowItems.length === 0 && recentSecurityEvents.length === 0) {
    return <LoadingState label="Loading notifications..." rows={4} />;
  }

  return (
    <div className="space-y-6">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            Notifications
          </h1>
          <p className="mt-1 text-xs sm:text-sm">
            Workflow updates, synchronization notices, and account security alerts for your workspace.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {activeOrganizationId ? (
            <div
              role="group"
              aria-label="Filter notifications"
              className="inline-flex rounded-xl border-[1.5px] border-[#1677D2] bg-white/85 p-1 gap-1 shadow-xs"
            >
              <button
                type="button"
                aria-selected={filter === 'all'}
                onClick={() => setFilter('all')}
                className="min-h-[36px] px-3 py-1 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                All
              </button>
              <button
                type="button"
                aria-selected={filter === 'unread'}
                onClick={() => setFilter('unread')}
                className="min-h-[36px] px-3 py-1 text-xs font-semibold rounded-lg transition-colors cursor-pointer tabular-nums"
              >
                Unread ({unreadCount})
              </button>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => void loadNotifications()}
            disabled={loading}
            className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
        </div>
      </header>

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
      ) : null}
      {error ? (
        <ErrorState message={error} onRetry={() => void loadNotifications()} />
      ) : null}

      {/* Synchronization & Connectivity Notices */}
      {!isOnline || pendingOfflineCount > 0 || requiresReviewOfflineCount > 0 ? (
        <section
          aria-label="Synchronization notices"
          className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 text-amber-700 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="text-sm text-amber-950">
              <p className="font-semibold">
                {!isOnline
                  ? 'Offline Mode Active'
                  : 'Pending Synchronization Items'}
              </p>
              <p className="text-xs text-amber-900 mt-0.5 tabular-nums">
                {pendingOfflineCount} queued draft(s) awaiting sync ·{' '}
                {requiresReviewOfflineCount} item(s) requiring conflict or validation review.
              </p>
            </div>
          </div>
          {effectiveRole === 'super_admin' ? (
            <button
              type="button"
              data-role-plain="true"
              onClick={() => onNavigate('sync_jobs')}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-amber-950 bg-amber-200/80 hover:bg-amber-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Synchronization
            </button>
          ) : null}
        </section>
      ) : null}

      {/* Organization Workflow Notifications */}
      <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
        <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4" aria-hidden="true" />
            <h2 className="text-sm font-bold">
              Workflow &amp; Submission Notifications
            </h2>
          </div>
          {activeOrganizationId ? (
            <span className="text-xs font-mono tabular-nums font-semibold">
              {unreadCount} unread
            </span>
          ) : null}
        </div>

        {!activeOrganizationId ? (
          <div className="p-5 text-sm text-slate-600">
            Select an organization workspace to view organization workflow and submission notifications.
          </div>
        ) : workflowItems.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title={
                filter === 'unread'
                  ? 'All caught up'
                  : 'No workflow notifications yet'
              }
              description={
                filter === 'unread'
                  ? 'You have no unread organization workflow notifications.'
                  : 'Approval updates, submission decisions, and forwarding alerts will appear here.'
              }
            />
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {workflowItems.map((item) => (
              <li
                key={item.id}
                className={`p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  item.isRead ? 'bg-white' : 'bg-blue-50/40'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">
                      {item.title}
                    </span>
                    {item.category ? (
                      <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                        {item.category.replace(/_/g, ' ')}
                      </span>
                    ) : null}
                    {!item.isRead ? (
                      <span className="text-[11px] font-semibold text-blue-700">
                        · Unread
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs text-slate-600">{item.message}</p>
                  <p className="text-[11px] font-mono tabular-nums text-slate-400">
                    {new Date(item.createdAt).toLocaleString()}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {item.targetView || item.submissionId ? (
                    <button
                      type="button"
                      data-role-plain="true"
                      onClick={() => {
                        const target = item.targetView as NavViewId | null;
                        if (target) {
                          onNavigate(target);
                          return;
                        }
                        onNavigate(
                          effectiveRole === 'org_admin'
                            ? 'queue'
                            : 'my_submissions',
                        );
                      }}
                      className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      {item.targetView === 'users'
                        ? 'Open Staff & Registrations'
                        : item.targetView === 'attendance_gps'
                          ? 'Open Attendance & GPS'
                          : item.targetView === 'org_profile'
                            ? 'Open Org Settings'
                            : 'Open Submissions'}
                    </button>
                  ) : null}
                  {!item.isRead ? (
                    <button
                      type="button"
                      data-role-plain="true"
                      disabled={markingId === item.id}
                      onClick={() => void handleMarkRead(item.id)}
                      className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{markingId === item.id ? 'Saving...' : 'Mark read'}</span>
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs text-emerald-700 px-2">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Read
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Admin Registration & Invitation Email Engine Audit */}
      {(effectiveRole === 'super_admin' ||
        (effectiveRole === 'org_admin' && activeOrganizationId)) && (
        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Mail className="w-4 h-4" aria-hidden="true" />
              <h2 className="text-sm font-bold">
                Registration &amp; Account Email Notifications
              </h2>
            </div>
            <span className="text-xs font-mono tabular-nums font-semibold">
              {registrationItems.length} recent
            </span>
          </div>

          {registrationItems.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">
              No registration notification dispatches recorded yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
                    <th className="py-2.5 px-4">Event</th>
                    <th className="py-2.5 px-4">Recipient</th>
                    <th className="py-2.5 px-4">UID</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Updated</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {registrationItems.map((reg) => (
                    <tr key={reg.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-medium text-slate-900">
                        {reg.eventType.replace(/[._]/g, ' ')}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700 break-all">
                        {reg.recipientEmail}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-700">
                        {reg.assignedUid || '—'}
                      </td>
                      <td
                        className={`py-2.5 px-4 font-semibold ${deliveryStatusTone(
                          reg.status,
                        )}`}
                      >
                        {reg.status}
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {new Date(reg.updatedAt).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {reg.status === 'FAILED' || reg.status === 'PENDING' ? (
                          <button
                            type="button"
                            data-role-plain="true"
                            disabled={resendingId === reg.id}
                            onClick={() => void handleResendRegistration(reg.id)}
                            className="min-h-[32px] px-2.5 py-1 text-xs font-medium text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Send className="w-3 h-3" aria-hidden="true" />
                            <span>
                              {resendingId === reg.id ? 'Sending...' : 'Resend'}
                            </span>
                          </button>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Personal Security & Account Events */}
      <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
        <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4" aria-hidden="true" />
            <h2 className="text-sm font-bold">
              Account Security Events
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('activity')}
            className="min-h-[32px] px-3 py-1 text-xs font-semibold rounded-lg whitespace-nowrap cursor-pointer"
          >
            View All Activity
          </button>
        </div>

        {recentSecurityEvents.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">
            No personal security events recorded yet.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {recentSecurityEvents.map((ev) => (
              <li
                key={ev.id}
                className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5"
              >
                <div className="min-w-0">
                  <span className="font-mono font-medium text-slate-900">
                    {ev.action}
                  </span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="text-slate-600">{ev.resourceType}</span>
                </div>
                <span className="font-mono tabular-nums text-slate-500 shrink-0">
                  {new Date(ev.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
