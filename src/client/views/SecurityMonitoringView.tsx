import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  HardDrive,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  AuditIntegrityReport,
  DataRetentionRunRecord,
  HealthState,
  PlatformBackupRecord,
  RoleScopedSecurityOverview,
  SecurityAlertRecord,
  SecurityAlertSeverity,
  SecurityAlertStatus,
} from '../../shared/types/security.ts';
import { ErrorState, LoadingState } from '../components/StateViews.tsx';
import type { NavViewId } from '../config/navigation.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

function healthBadgeClass(state: HealthState): string {
  if (state === 'OPERATIONAL') {
    return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  }
  if (state === 'WARNING') {
    return 'bg-amber-50 text-amber-800 border-amber-200';
  }
  return 'bg-red-50 text-red-800 border-red-200';
}

function severityBadgeClass(severity: SecurityAlertSeverity): string {
  if (severity === 'CRITICAL') {
    return 'bg-red-100 text-red-900 border-red-300';
  }
  if (severity === 'HIGH') {
    return 'bg-orange-100 text-orange-900 border-orange-300';
  }
  if (severity === 'WARNING') {
    return 'bg-amber-100 text-amber-900 border-amber-300';
  }
  return 'bg-blue-50 text-blue-800 border-blue-200';
}

function alertStatusBadgeClass(status: SecurityAlertStatus): string {
  if (status === 'RESOLVED') {
    return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  }
  if (status === 'ACKNOWLEDGED') {
    return 'bg-blue-50 text-blue-800 border-blue-200';
  }
  return 'bg-amber-50 text-amber-900 border-amber-300';
}

export default function SecurityMonitoringView({
  onNavigate,
}: {
  onNavigate: (view: NavViewId) => void;
}) {
  const { apiClient, effectiveRole, activeOrganizationId } = usePlatform();

  const [overview, setOverview] = useState<RoleScopedSecurityOverview | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [alertFilter, setAlertFilter] = useState<'ALL' | SecurityAlertStatus>(
    'ALL',
  );
  const [adminTab, setAdminTab] = useState<
    'overview' | 'health' | 'sessions' | 'audit' | 'backups'
  >('overview');
  const [orgTab, setOrgTab] = useState<
    'alerts' | 'sessions' | 'audit' | 'retention'
  >('alerts');

  const loadOverview = useCallback(async () => {
    if (effectiveRole === 'org_admin' && !activeOrganizationId) {
      setOverview(null);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const response =
        await apiClient.get<RoleScopedSecurityOverview>('/security/overview');
      setOverview(response.data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load security overview.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, effectiveRole, activeOrganizationId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleAlertTransition = async (
    alertId: string,
    action: 'acknowledge' | 'resolve',
  ) => {
    setBusyKey(`alert:${alertId}:${action}`);
    setActionNotice(null);
    try {
      const res = await apiClient.post<SecurityAlertRecord>(
        `/security/alerts/${encodeURIComponent(alertId)}/${action}`,
        {},
      );
      setActionNotice({
        type: 'success',
        text: `Alert "${res.data.title}" marked as ${res.data.status}.`,
      });
      await loadOverview();
    } catch (err) {
      setActionNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to update alert status.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRetryAlertEmail = async (alertId: string) => {
    setBusyKey(`alert:${alertId}:email`);
    setActionNotice(null);
    try {
      const res = await apiClient.post<{
        dispatched: boolean;
        requiresConfiguration: boolean;
        message: string;
      }>(`/security/alerts/${encodeURIComponent(alertId)}/retry-email`, {});
      setActionNotice({
        type: res.data.dispatched
          ? 'success'
          : res.data.requiresConfiguration
            ? 'warning'
            : 'error',
        text: res.data.message,
      });
      await loadOverview();
    } catch (err) {
      setActionNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to dispatch alert email.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setBusyKey(`session:${sessionId}`);
    setActionNotice(null);
    try {
      await apiClient.post(
        `/security/sessions/${encodeURIComponent(sessionId)}/revoke`,
        { reason: 'revoked_from_security_workspace' },
      );
      setActionNotice({
        type: 'success',
        text: 'Session signed out successfully.',
      });
      await loadOverview();
    } catch (err) {
      setActionNotice({
        type: 'error',
        text:
          err instanceof Error ? err.message : 'Unable to revoke session.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleVerifyAuditIntegrity = async () => {
    setBusyKey('audit:verify');
    setActionNotice(null);
    try {
      const res = await apiClient.get<AuditIntegrityReport>(
        '/security/audit/integrity',
      );
      setActionNotice({
        type: res.data.verified ? 'success' : 'error',
        text: res.data.verified
          ? `Audit chain verified cleanly (${res.data.chainedCount} hash-chained record(s) checked).`
          : `Integrity mismatch detected on ${res.data.brokenEntryIds.length} record(s).`,
      });
      await loadOverview();
    } catch (err) {
      setActionNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to verify audit integrity.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateBackup = async () => {
    setBusyKey('backup:create');
    setActionNotice(null);
    try {
      const res = await apiClient.post<PlatformBackupRecord>(
        '/security/backups',
        { backupType: 'MANUAL', notes: 'Triggered from Security & Monitoring' },
      );
      setActionNotice({
        type: 'success',
        text: `Snapshot ${res.data.backupCode} created and checksum-verified.`,
      });
      await loadOverview();
    } catch (err) {
      setActionNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to create backup snapshot.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleVerifyBackupRestore = async (backupId: string) => {
    setBusyKey(`backup:verify:${backupId}`);
    setActionNotice(null);
    try {
      const res = await apiClient.post<PlatformBackupRecord>(
        `/security/backups/${encodeURIComponent(backupId)}/verify-restore`,
        {},
      );
      setActionNotice({
        type: res.data.restoreTestPassed ? 'success' : 'error',
        text: res.data.restoreTestPassed
          ? `Restore verification passed for ${res.data.backupCode}.`
          : `Restore verification failed for ${res.data.backupCode}.`,
      });
      await loadOverview();
    } catch (err) {
      setActionNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to verify backup restoration.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunRetention = async (
    scope: 'platform' | 'organization',
    dryRun: boolean,
  ) => {
    setBusyKey(`retention:${scope}:${dryRun ? 'dry' : 'exec'}`);
    setActionNotice(null);
    try {
      const res = await apiClient.post<DataRetentionRunRecord>(
        '/security/retention/run',
        { scope, dryRun },
      );
      const totalEligible =
        res.data.purgedSessions +
        res.data.purgedResetTokens +
        res.data.purgedExpiredInvites +
        res.data.purgedUploadSessions +
        res.data.purgedExpiredExports +
        res.data.purgedVerificationRecords;
      setActionNotice({
        type: 'success',
        text: dryRun
          ? `Retention preview (${res.data.runCode}): ${totalEligible} expired record(s) eligible for cleanup; audit trail preserved.`
          : `Retention cleanup (${res.data.runCode}) completed: ${totalEligible} expired record(s) purged/redacted cleanly.`,
      });
      await loadOverview();
    } catch (err) {
      setActionNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to execute retention policy.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  if (effectiveRole === 'org_admin' && !activeOrganizationId) {
    return (
      <div className="space-y-6">
        <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            Security Center
          </h1>
          <p className="mt-1 text-xs sm:text-sm">
            Select an organization workspace to review security alerts, active sessions, and activity integrity.
          </p>
        </header>
        <ErrorState
          title="Organization workspace required"
          message="Choose an active organization from the top workspace switcher to view organization security monitoring."
        />
      </div>
    );
  }

  if (loading && !overview) {
    return <LoadingState label="Loading security workspace..." rows={4} />;
  }

  if (error && !overview) {
    return (
      <ErrorState
        title="Unable to load security status"
        message={error}
        onRetry={() => void loadOverview()}
      />
    );
  }

  if (!overview) {
    return null;
  }

  // -------------------------------------------------------------------------
  // ORDINARY USER VIEW — Plain, helpful, zero technical/system internals
  // -------------------------------------------------------------------------
  if (overview.scope === 'org_user') {
    return (
      <div className="space-y-6">
        <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              Account Security
            </h1>
            <p className="mt-1 text-xs sm:text-sm">
              Review your account protection status, active sign-in sessions, and recent sign-in activity.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="m2-tactile-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="m2-tactile-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Password Settings</span>
            </button>
          </div>
        </header>

        {actionNotice ? (
          <div
            className={`rounded-xl border px-4 py-3 text-sm ${
              actionNotice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : actionNotice.type === 'warning'
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {actionNotice.text}
          </div>
        ) : null}

        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <article className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Account Protection
              </p>
              <ShieldCheck className="w-5 h-5 text-emerald-600" aria-hidden="true" />
            </div>
            <p className="text-lg font-bold text-slate-900">
              {overview.accountStatusLabel}
            </p>
            <p className="text-xs text-slate-600">
              Your sign-in access and personal workspace data are protected.
            </p>
          </article>

          <article className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Password Status
              </p>
              <Lock className="w-5 h-5 text-blue-600" aria-hidden="true" />
            </div>
            <p className="text-lg font-bold text-slate-900">
              {overview.passwordStatus.mustChangePassword
                ? 'Password update required'
                : 'Password configured'}
            </p>
            <p className="text-xs text-slate-600">
              {overview.passwordStatus.lastChangedLabel}
            </p>
          </article>

          <article className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Active Sessions
              </p>
              <UserCheck className="w-5 h-5 text-blue-600" aria-hidden="true" />
            </div>
            <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {overview.activeSessions.length}
            </p>
            <p className="text-xs text-slate-600">
              Sign out any session you no longer recognize.
            </p>
          </article>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between">
              <h2 className="text-sm font-bold">Active Sign-In Sessions</h2>
              <span className="text-xs font-mono tabular-nums">
                {overview.activeSessions.length} active
              </span>
            </div>
            {overview.activeSessions.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">
                No active sessions found.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {overview.activeSessions.map((s) => (
                  <li
                    key={s.sessionId}
                    className="p-4 flex items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">
                          {s.deviceLabel}
                        </span>
                        {s.isCurrent ? (
                          <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                            Current device
                          </span>
                        ) : null}
                      </div>
                      <p className="text-slate-600">
                        {s.signInMethod} · Last active{' '}
                        {new Date(s.lastActiveAt).toLocaleString()}
                      </p>
                    </div>
                    {!s.isCurrent ? (
                      <button
                        type="button"
                        disabled={busyKey === `session:${s.sessionId}`}
                        onClick={() => void handleRevokeSession(s.sessionId)}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        {busyKey === `session:${s.sessionId}`
                          ? 'Signing out...'
                          : 'Sign out'}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5">
              <h2 className="text-sm font-bold">Recent Sign-In Activity</h2>
            </div>
            {overview.recentSignInActivity.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">
                No recent account activity recorded.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {overview.recentSignInActivity.map((ev) => (
                  <li
                    key={ev.id}
                    className="px-4 py-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 truncate">
                        {ev.eventLabel}
                      </p>
                      <p className="text-slate-600">{ev.deviceLabel}</p>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 shrink-0 tabular-nums">
                      {new Date(ev.timestamp).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {overview.notifications.length > 0 ? (
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5">
              <h2 className="text-sm font-bold">Security Notices</h2>
            </div>
            <ul className="divide-y divide-slate-100 text-xs">
              {overview.notifications.map((n) => (
                <li key={n.id} className="p-4 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {n.title}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      {new Date(n.timestamp).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-slate-600">{n.message}</p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // ORGANIZATION ADMIN VIEW — Scoped strictly to active organization
  // -------------------------------------------------------------------------
  if (overview.scope === 'org_admin') {
    const filteredAlerts =
      alertFilter === 'ALL'
        ? overview.alerts
        : overview.alerts.filter((a) => a.status === alertFilter);

    return (
      <div className="space-y-6">
        <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide">
              {overview.organizationName}
            </p>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight mt-0.5">
              Organization Security Center
            </h1>
            <p className="mt-1 text-xs sm:text-sm">
              Organization-scoped security alerts, active sessions, member access status, audit integrity, and retention controls.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="m2-tactile-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              disabled={busyKey === 'audit:verify'}
              onClick={() => void handleVerifyAuditIntegrity()}
              className="m2-tactile-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {busyKey === 'audit:verify'
                  ? 'Verifying...'
                  : 'Verify Audit Chain'}
              </span>
            </button>
          </div>
        </header>

        {actionNotice ? (
          <div
            className={`rounded-xl border px-4 py-3 text-sm ${
              actionNotice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : actionNotice.type === 'warning'
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {actionNotice.text}
          </div>
        ) : null}

        <section className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-3">
          {[
            { label: 'Open Alerts', value: overview.kpis.openAlerts },
            { label: 'Failed Logins (24h)', value: overview.kpis.failedLogins24h },
            { label: 'Locked Members', value: overview.kpis.lockedMembers },
            { label: 'Suspended Members', value: overview.kpis.suspendedMembers },
            { label: 'Pending Activation', value: overview.kpis.pendingActivations },
            { label: 'Active Sessions', value: overview.kpis.activeSessions },
            {
              label: 'Attendance Flags',
              value: overview.kpis.attendanceExceptions,
            },
          ].map((item) => (
            <article
              key={item.label}
              className="bg-white border border-slate-200 rounded-xl p-4"
            >
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                {item.label}
              </p>
              <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {item.value}
              </p>
            </article>
          ))}
        </section>

        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'alerts', label: 'Alerts & Restricted Members' },
              { id: 'sessions', label: 'Active Sessions' },
              { id: 'audit', label: 'Audit Integrity & Log' },
              { id: 'retention', label: 'Data Retention' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setOrgTab(tab.id)}
              className={`min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg cursor-pointer ${
                orgTab === tab.id ? 'ring-2 ring-[var(--m2-border-focus)]' : 'opacity-85'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {orgTab === 'alerts' ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold">Organization Security Alerts</h2>
                <select
                  aria-label="Filter organization alerts"
                  value={alertFilter}
                  onChange={(e) =>
                    setAlertFilter(
                      e.target.value as 'ALL' | SecurityAlertStatus,
                    )
                  }
                  className="text-xs rounded-md border border-slate-300 bg-white px-2 py-1 text-slate-900"
                >
                  <option value="ALL">All</option>
                  <option value="OPEN">Open</option>
                  <option value="ACKNOWLEDGED">Acknowledged</option>
                  <option value="RESOLVED">Resolved</option>
                </select>
              </div>
              {filteredAlerts.length === 0 ? (
                <p className="p-5 text-xs text-slate-500">
                  No security alerts match this filter for your organization.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100 text-xs">
                  {filteredAlerts.map((alert) => (
                    <li key={alert.id} className="p-4 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${severityBadgeClass(alert.severity)}`}
                          >
                            {alert.severity}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${alertStatusBadgeClass(alert.status)}`}
                          >
                            {alert.status}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500">
                            ×{alert.occurrenceCount}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          {new Date(alert.lastOccurredAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="font-semibold text-slate-900">
                        {alert.title}
                      </p>
                      <p className="text-slate-600">{alert.message}</p>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {alert.status === 'OPEN' ? (
                          <button
                            type="button"
                            disabled={
                              busyKey === `alert:${alert.id}:acknowledge`
                            }
                            onClick={() =>
                              void handleAlertTransition(
                                alert.id,
                                'acknowledge',
                              )
                            }
                            className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer"
                          >
                            Acknowledge
                          </button>
                        ) : null}
                        {alert.status !== 'RESOLVED' ? (
                          <button
                            type="button"
                            disabled={busyKey === `alert:${alert.id}:resolve`}
                            onClick={() =>
                              void handleAlertTransition(alert.id, 'resolve')
                            }
                            className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer"
                          >
                            Resolve
                          </button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="m2-gradient-section-header px-5 py-3.5">
                <h2 className="text-sm font-bold">
                  Locked &amp; Suspended Members
                </h2>
              </div>
              {overview.lockedOrSuspendedMembers.length === 0 ? (
                <p className="p-5 text-xs text-slate-500">
                  All organization members are active and unlocked.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2.5 px-4">Member</th>
                        <th className="py-2.5 px-4">Status</th>
                        <th className="py-2.5 px-4">Failed Attempts</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {overview.lockedOrSuspendedMembers.map((m) => (
                        <tr key={m.userId}>
                          <td className="py-2.5 px-4">
                            <p className="font-semibold text-slate-900">
                              {m.displayName || m.email}
                            </p>
                            <p className="text-slate-500">{m.email}</p>
                          </td>
                          <td className="py-2.5 px-4 font-mono">
                            {m.accountStatus} / {m.membershipStatus}
                          </td>
                          <td className="py-2.5 px-4 font-mono tabular-nums">
                            {m.failedAttempts}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        ) : orgTab === 'sessions' ? (
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between">
              <h2 className="text-sm font-bold">
                Organization Active Sessions
              </h2>
              <span className="text-xs font-mono tabular-nums">
                {overview.activeSessions.length} active
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-4">User</th>
                    <th className="py-2.5 px-4">Role</th>
                    <th className="py-2.5 px-4">Client</th>
                    <th className="py-2.5 px-4">Last Activity</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.activeSessions.map((s) => (
                    <tr key={s.sessionId}>
                      <td className="py-2.5 px-4">
                        <p className="font-semibold text-slate-900">
                          {s.userDisplayName || s.userEmail}
                        </p>
                        <p className="text-slate-500">{s.userEmail}</p>
                      </td>
                      <td className="py-2.5 px-4 font-mono">{s.userRole}</td>
                      <td className="py-2.5 px-4 text-slate-700">
                        {s.deviceSummary || 'Web Client'} ·{' '}
                        {s.ipSummary || 'masked'}
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                        {new Date(s.lastActivityAt).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          disabled={
                            s.isCurrent || busyKey === `session:${s.sessionId}`
                          }
                          onClick={() => void handleRevokeSession(s.sessionId)}
                          className="px-2.5 py-1 rounded text-xs font-semibold cursor-pointer disabled:opacity-45"
                        >
                          {s.isCurrent ? 'Current' : 'Revoke'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : orgTab === 'audit' ? (
          <div className="space-y-4">
            <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Organization Audit Chain Integrity
                </p>
                <p className="text-base font-bold text-slate-900">
                  {overview.auditIntegrity.verified
                    ? 'Tamper-Evident Hash Chain Verified'
                    : 'Chain Integrity Mismatch Detected'}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  {overview.auditIntegrity.chainedCount} hash-chained record(s) ·{' '}
                  {overview.auditIntegrity.legacyUnchainedCount} legacy pre-012 record(s)
                </p>
              </div>
              <button
                type="button"
                disabled={busyKey === 'audit:verify'}
                onClick={() => void handleVerifyAuditIntegrity()}
                className="m2-tactile-btn px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer"
              >
                Re-Verify Integrity
              </button>
            </section>

            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="m2-gradient-section-header px-5 py-3.5">
                <h2 className="text-sm font-bold">
                  Recent Organization Audit Events
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="py-2.5 px-4">Timestamp</th>
                      <th className="py-2.5 px-4">Action</th>
                      <th className="py-2.5 px-4">Target</th>
                      <th className="py-2.5 px-4">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {overview.recentEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                          {new Date(ev.createdAt).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-900">
                          {ev.action}
                        </td>
                        <td className="py-2.5 px-4 text-slate-700">
                          {ev.resourceType}
                          {ev.resourceId ? ` · ${ev.resourceId}` : ''}
                        </td>
                        <td className="py-2.5 px-4 font-mono">{ev.result}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        ) : (
          <section className="space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-sm font-bold text-slate-900">
                  Organization Data Retention Policy
                </h2>
                <p className="text-xs text-slate-600">
                  Purge expired sessions, expired invitations, expired upload buffers, and expired retention-bound verification captures while preserving audit trails.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyKey === 'retention:organization:dry'}
                  onClick={() => void handleRunRetention('organization', true)}
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg cursor-pointer"
                >
                  Preview Dry Run
                </button>
                <button
                  type="button"
                  disabled={busyKey === 'retention:organization:exec'}
                  onClick={() => void handleRunRetention('organization', false)}
                  className="m2-tactile-btn px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Execute Retention Cleanup</span>
                </button>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="m2-gradient-section-header px-5 py-3.5">
                <h3 className="text-sm font-bold">Retention Run History</h3>
              </div>
              {overview.retentionRuns.length === 0 ? (
                <p className="p-5 text-xs text-slate-500">
                  No data retention runs executed for this organization yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2.5 px-4">Run Code</th>
                        <th className="py-2.5 px-4">Mode</th>
                        <th className="py-2.5 px-4">Sessions / Invites / Uploads</th>
                        <th className="py-2.5 px-4">Executed At</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {overview.retentionRuns.map((r) => (
                        <tr key={r.id}>
                          <td className="py-2.5 px-4 font-mono font-semibold">
                            {r.runCode}
                          </td>
                          <td className="py-2.5 px-4">
                            {r.dryRun ? 'Dry Run' : 'Executed'}
                          </td>
                          <td className="py-2.5 px-4 font-mono tabular-nums">
                            {r.purgedSessions} / {r.purgedExpiredInvites} /{' '}
                            {r.purgedUploadSessions}
                          </td>
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                            {new Date(r.createdAt).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // SUPER ADMIN VIEW — Global Security, Health, Audit Integrity, Backups, Retention
  // -------------------------------------------------------------------------
  const filteredAlerts =
    alertFilter === 'ALL'
      ? overview.alerts
      : overview.alerts.filter((a) => a.status === alertFilter);

  return (
    <div className="space-y-6">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`px-2.5 py-0.5 rounded-md border text-[11px] font-bold ${healthBadgeClass(overview.systemHealth.overallStatus)}`}
            >
              System: {overview.systemHealth.overallStatus}
            </span>
            <span
              className={`px-2.5 py-0.5 rounded-md border text-[11px] font-bold ${
                overview.auditIntegrity.verified
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-red-50 text-red-800 border-red-200'
              }`}
            >
              Audit Chain:{' '}
              {overview.auditIntegrity.verified ? 'VERIFIED' : 'MISMATCH'}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            Security, Audit &amp; Monitoring Engine
          </h1>
          <p className="text-xs sm:text-sm max-w-3xl">
            Platform-wide threat monitoring, live infrastructure health, tamper-evident audit chain verification, session governance, backup restore tests, and data retention controls.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="m2-tactile-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh Telemetry</span>
          </button>
          <button
            type="button"
            disabled={busyKey === 'audit:verify'}
            onClick={() => void handleVerifyAuditIntegrity()}
            className="m2-tactile-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            <span>
              {busyKey === 'audit:verify' ? 'Verifying...' : 'Verify Audit Chain'}
            </span>
          </button>
        </div>
      </header>

      {actionNotice ? (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            actionNotice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : actionNotice.type === 'warning'
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {actionNotice.text}
        </div>
      ) : null}

      <section className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          {
            label: 'Open Alerts',
            value: overview.kpis.openAlerts,
            icon: ShieldAlert,
          },
          {
            label: 'Critical / High',
            value: overview.kpis.criticalAlerts,
            icon: AlertTriangle,
          },
          {
            label: 'Failed Logins (24h)',
            value: overview.kpis.failedLogins24h,
            icon: Lock,
          },
          {
            label: 'Locked Accounts',
            value: overview.kpis.lockedAccounts,
            icon: Users,
          },
          {
            label: 'Active Sessions',
            value: overview.kpis.activeSessions,
            icon: Activity,
          },
        ].map((kpi) => {
          const Icon = kpi.icon;
          return (
            <article
              key={kpi.label}
              className="bg-white border border-slate-200 rounded-xl p-4 space-y-1"
            >
              <div className="flex items-center justify-between text-slate-500">
                <span className="text-[11px] font-semibold uppercase tracking-wide">
                  {kpi.label}
                </span>
                <Icon className="w-4 h-4" aria-hidden="true" />
              </div>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                {kpi.value}
              </p>
            </article>
          );
        })}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'overview', label: 'Alerts & Organizations' },
            { id: 'health', label: 'System Health & Config' },
            { id: 'sessions', label: 'Sessions & Lockouts' },
            { id: 'audit', label: 'Audit Chain & Events' },
            { id: 'backups', label: 'Backups & Retention' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setAdminTab(tab.id)}
            className={`min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg cursor-pointer ${
              adminTab === tab.id ? 'ring-2 ring-[var(--m2-border-focus)]' : 'opacity-85'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {adminTab === 'overview' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <section className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold">Security Alerts Center</h2>
              <select
                aria-label="Filter platform alerts"
                value={alertFilter}
                onChange={(e) =>
                  setAlertFilter(e.target.value as 'ALL' | SecurityAlertStatus)
                }
                className="text-xs rounded-md border border-slate-300 bg-white px-2 py-1 text-slate-900"
              >
                <option value="ALL">All Statuses</option>
                <option value="OPEN">Open</option>
                <option value="ACKNOWLEDGED">Acknowledged</option>
                <option value="RESOLVED">Resolved</option>
              </select>
            </div>
            {filteredAlerts.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">
                No platform security alerts match the selected filter.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {filteredAlerts.map((alert) => (
                  <li key={alert.id} className="p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${severityBadgeClass(alert.severity)}`}
                        >
                          {alert.severity}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${alertStatusBadgeClass(alert.status)}`}
                        >
                          {alert.status}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">
                          {alert.alertCode} · ×{alert.occurrenceCount}
                        </span>
                        {alert.organizationName ? (
                          <span className="text-[11px] font-medium text-slate-700">
                            · {alert.organizationName}
                          </span>
                        ) : null}
                      </div>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {new Date(alert.lastOccurredAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="font-semibold text-slate-900">
                      {alert.title}
                    </p>
                    <p className="text-slate-600">{alert.message}</p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {alert.status === 'OPEN' ? (
                        <button
                          type="button"
                          disabled={busyKey === `alert:${alert.id}:acknowledge`}
                          onClick={() =>
                            void handleAlertTransition(alert.id, 'acknowledge')
                          }
                          className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer"
                        >
                          Acknowledge
                        </button>
                      ) : null}
                      {alert.status !== 'RESOLVED' ? (
                        <button
                          type="button"
                          disabled={busyKey === `alert:${alert.id}:resolve`}
                          onClick={() =>
                            void handleAlertTransition(alert.id, 'resolve')
                          }
                          className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer"
                        >
                          Resolve
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={busyKey === `alert:${alert.id}:email`}
                        onClick={() => void handleRetryAlertEmail(alert.id)}
                        className="px-2.5 py-1 rounded text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Mail className="w-3 h-3" aria-hidden="true" />
                        <span>
                          {busyKey === `alert:${alert.id}:email`
                            ? 'Sending...'
                            : 'Dispatch Email'}
                        </span>
                      </button>
                      {alert.emailDispatchStatus ? (
                        <span className="text-[11px] font-mono text-slate-500">
                          Email: {alert.emailDispatchStatus}
                        </span>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between">
              <h2 className="text-sm font-bold">Organization Security State</h2>
              <span className="text-xs font-mono tabular-nums">
                {overview.kpis.suspendedOrganizations} restricted
              </span>
            </div>
            <div className="divide-y divide-slate-100 text-xs max-h-[520px] overflow-y-auto">
              {overview.organizationStatuses.map((org) => (
                <div
                  key={org.organizationId}
                  className="px-4 py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">
                      {org.name}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500">
                      {org.code} · {org.status} · sub:{org.subscriptionStatus}
                    </p>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded font-mono text-[11px] font-semibold shrink-0 ${
                      org.openAlerts > 0
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {org.openAlerts} alert(s)
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : adminTab === 'health' ? (
        <div className="space-y-5">
          <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            {overview.systemHealth.checks.map((chk) => (
              <article
                key={chk.key}
                className="bg-white border border-slate-200 rounded-xl p-4 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900">
                    {chk.label}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded border text-[10px] font-bold ${healthBadgeClass(chk.status)}`}
                  >
                    {chk.status}
                  </span>
                </div>
                <p className="text-xs text-slate-600">{chk.message}</p>
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 pt-1">
                  <span>
                    {chk.latencyMs !== null ? `${chk.latencyMs} ms` : 'Live check'}
                  </span>
                  {chk.requiresConfiguration ? (
                    <span className="text-amber-700 font-semibold">
                      REQUIRES CONFIG
                    </span>
                  ) : (
                    <span className="text-emerald-700 font-semibold">READY</span>
                  )}
                </div>
              </article>
            ))}
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4" aria-hidden="true" />
                <h2 className="text-sm font-bold">
                  Production Security Configuration Readiness
                </h2>
              </div>
              <span className="text-xs font-mono">
                Uptime {overview.systemHealth.uptimeSeconds}s ·{' '}
                {overview.systemHealth.migrationParity.expectedTableCount} tables checked
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-4">Control / Variable</th>
                    <th className="py-2.5 px-4">State</th>
                    <th className="py-2.5 px-4">Assessment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.systemHealth.securityConfiguration.items.map(
                    (cfg) => (
                      <tr key={cfg.key}>
                        <td className="py-2.5 px-4">
                          <p className="font-semibold text-slate-900">
                            {cfg.label}
                          </p>
                          <p className="font-mono text-[11px] text-slate-500">
                            {cfg.key}
                          </p>
                        </td>
                        <td className="py-2.5 px-4">
                          <span
                            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
                              cfg.configured
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : 'bg-amber-50 text-amber-900 border-amber-200'
                            }`}
                          >
                            {cfg.state}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-slate-700">
                          {cfg.note}
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : adminTab === 'sessions' ? (
        <div className="space-y-5">
          {overview.lockedUsers.length > 0 ? (
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="m2-gradient-section-header px-5 py-3.5">
                <h2 className="text-sm font-bold">
                  Currently Locked User Accounts
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="py-2.5 px-4">Account</th>
                      <th className="py-2.5 px-4">Failed Attempts</th>
                      <th className="py-2.5 px-4">Locked Until</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {overview.lockedUsers.map((u) => (
                      <tr key={u.userId}>
                        <td className="py-2.5 px-4">
                          <span className="font-semibold text-slate-900">
                            {u.displayName || u.email}
                          </span>{' '}
                          <span className="text-slate-500">({u.email})</span>
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums">
                          {u.failedAttempts}
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums">
                          {u.lockedUntil
                            ? new Date(u.lockedUntil).toLocaleString()
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between">
              <h2 className="text-sm font-bold">Platform Active Sessions</h2>
              <span className="text-xs font-mono tabular-nums">
                {overview.activeSessions.length} shown
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-4">User</th>
                    <th className="py-2.5 px-4">Scope / Role</th>
                    <th className="py-2.5 px-4">Organization</th>
                    <th className="py-2.5 px-4">Client Summary</th>
                    <th className="py-2.5 px-4">Last Active</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.activeSessions.map((s) => (
                    <tr key={s.sessionId}>
                      <td className="py-2.5 px-4">
                        <p className="font-semibold text-slate-900">
                          {s.userDisplayName || s.userEmail}
                        </p>
                        <p className="text-slate-500">{s.userEmail}</p>
                      </td>
                      <td className="py-2.5 px-4 font-mono">
                        {s.userRole}
                        {s.accessScope ? ` (${s.accessScope})` : ''}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">
                        {s.organizationName || 'Platform'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">
                        {s.deviceSummary || 'Client'} · {s.ipSummary || 'masked'}
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                        {new Date(s.lastActivityAt).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          disabled={
                            s.isCurrent || busyKey === `session:${s.sessionId}`
                          }
                          onClick={() => void handleRevokeSession(s.sessionId)}
                          className="px-2.5 py-1 rounded text-xs font-semibold cursor-pointer disabled:opacity-45"
                        >
                          {s.isCurrent ? 'Current' : 'Revoke'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : adminTab === 'audit' ? (
        <div className="space-y-4">
          <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Cryptographic Hash Chain Integrity
              </p>
              <p className="text-base font-bold text-slate-900 flex items-center gap-2">
                {overview.auditIntegrity.verified ? (
                  <CheckCircle2
                    className="w-5 h-5 text-emerald-600"
                    aria-hidden="true"
                  />
                ) : (
                  <AlertTriangle
                    className="w-5 h-5 text-red-600"
                    aria-hidden="true"
                  />
                )}
                <span>
                  {overview.auditIntegrity.verified
                    ? 'Platform Audit Trail Verified (Tamper-Evident)'
                    : 'Tampered Audit Entry Detected'}
                </span>
              </p>
              <p className="text-xs text-slate-600 font-mono">
                Checked: {overview.auditIntegrity.totalChecked} · Chained:{' '}
                {overview.auditIntegrity.chainedCount} · Legacy:{' '}
                {overview.auditIntegrity.legacyUnchainedCount} · Tip:{' '}
                {overview.auditIntegrity.latestEventHash
                  ? `${overview.auditIntegrity.latestEventHash.slice(0, 16)}...`
                  : 'N/A'}
              </p>
            </div>
            <button
              type="button"
              disabled={busyKey === 'audit:verify'}
              onClick={() => void handleVerifyAuditIntegrity()}
              className="m2-tactile-btn px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer"
            >
              Run Chain Verification
            </button>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5">
              <h2 className="text-sm font-bold">Recent Platform Audit Events</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-4">Action</th>
                    <th className="py-2.5 px-4">Target</th>
                    <th className="py-2.5 px-4">Network / Client</th>
                    <th className="py-2.5 px-4">Event Hash</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.recentEvents.map((ev) => (
                    <tr key={ev.id}>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {new Date(ev.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-900">
                        {ev.action}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">
                        {ev.resourceType}
                        {ev.resourceId ? ` · ${ev.resourceId}` : ''}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">
                        {ev.deviceSummary || '—'} · {ev.ipSummary || '—'}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                        {ev.eventHash ? `${ev.eventHash.slice(0, 12)}...` : 'legacy'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : (
        <div className="space-y-5">
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4" aria-hidden="true" />
                <h2 className="text-sm font-bold">
                  Platform Backup Snapshots &amp; Restore Verification
                </h2>
              </div>
              <button
                type="button"
                disabled={busyKey === 'backup:create'}
                onClick={() => void handleCreateBackup()}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
              >
                {busyKey === 'backup:create'
                  ? 'Creating...'
                  : 'Create Snapshot'}
              </button>
            </div>
            {overview.backups.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">
                No backup snapshots recorded yet. Snapshots are also captured automatically before module updates.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="py-2.5 px-4">Backup Code</th>
                      <th className="py-2.5 px-4">Type</th>
                      <th className="py-2.5 px-4">Checksum</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {overview.backups.map((b) => (
                      <tr key={b.id}>
                        <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">
                          {b.backupCode}
                        </td>
                        <td className="py-2.5 px-4 font-mono">
                          {b.backupType}
                          {b.triggerModuleId ? ` (${b.triggerModuleId})` : ''}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600">
                          {b.checksumSha256.slice(0, 16)}...
                        </td>
                        <td className="py-2.5 px-4 font-mono">{b.status}</td>
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            disabled={busyKey === `backup:verify:${b.id}`}
                            onClick={() => void handleVerifyBackupRestore(b.id)}
                            className="px-2.5 py-1 rounded text-xs font-semibold cursor-pointer"
                          >
                            {busyKey === `backup:verify:${b.id}`
                              ? 'Testing...'
                              : 'Verify Restore'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold">
                Platform Data Retention Enforcement
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyKey === 'retention:platform:dry'}
                  onClick={() => void handleRunRetention('platform', true)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  Dry Run Preview
                </button>
                <button
                  type="button"
                  disabled={busyKey === 'retention:platform:exec'}
                  onClick={() => void handleRunRetention('platform', false)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  Execute Retention
                </button>
              </div>
            </div>
            {overview.retentionRuns.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">
                No retention cleanup runs recorded yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="py-2.5 px-4">Run Code</th>
                      <th className="py-2.5 px-4">Scope / Mode</th>
                      <th className="py-2.5 px-4">Sessions / Tokens / Invites / Uploads</th>
                      <th className="py-2.5 px-4">Executed At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {overview.retentionRuns.map((r) => (
                      <tr key={r.id}>
                        <td className="py-2.5 px-4 font-mono font-semibold">
                          {r.runCode}
                        </td>
                        <td className="py-2.5 px-4">
                          {r.scope} · {r.dryRun ? 'Dry Run' : 'Executed'}
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums">
                          {r.purgedSessions} / {r.purgedResetTokens} /{' '}
                          {r.purgedExpiredInvites} / {r.purgedUploadSessions}
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                          {new Date(r.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
