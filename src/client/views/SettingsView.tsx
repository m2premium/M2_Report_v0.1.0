import {
  Building2,
  Eye,
  EyeOff,
  KeyRound,
  Monitor,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { ExportFormat } from '../../shared/types/common.ts';
import type { DateRangePreset } from '../../shared/types/reporting.ts';
import type {
  ActiveSessionSummary,
  OrganizationDashboardData,
  OrganizationSettings,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { getRoleDisplayLabel, type NavViewId } from '../config/navigation.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

export interface WorkspaceUiPreferences {
  readonly compactSidebar: boolean;
  readonly defaultDashboardPreset: DateRangePreset;
}

const PREFS_KEY_PREFIX = 'm2_workspace_prefs_v1';

export function loadWorkspaceUiPreferences(
  userId: string | undefined,
): WorkspaceUiPreferences {
  const defaults: WorkspaceUiPreferences = {
    compactSidebar: false,
    defaultDashboardPreset: 'last_30_days',
  };
  if (typeof window === 'undefined' || !userId) {
    return defaults;
  }
  try {
    const raw = window.localStorage.getItem(`${PREFS_KEY_PREFIX}:${userId}`);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<WorkspaceUiPreferences>;
    const validPreset: DateRangePreset =
      parsed.defaultDashboardPreset === 'today' ||
      parsed.defaultDashboardPreset === 'last_7_days' ||
      parsed.defaultDashboardPreset === 'last_30_days' ||
      parsed.defaultDashboardPreset === 'this_month' ||
      parsed.defaultDashboardPreset === 'previous_month'
        ? parsed.defaultDashboardPreset
        : 'last_30_days';
    return {
      compactSidebar: Boolean(parsed.compactSidebar),
      defaultDashboardPreset: validPreset,
    };
  } catch {
    return defaults;
  }
}

export function saveWorkspaceUiPreferences(
  userId: string | undefined,
  prefs: WorkspaceUiPreferences,
): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.localStorage.setItem(
      `${PREFS_KEY_PREFIX}:${userId}`,
      JSON.stringify(prefs),
    );
    window.dispatchEvent(new CustomEvent('m2-workspace-prefs-updated'));
  } catch {
    // Ignore storage errors
  }
}

export default function SettingsView({
  onNavigate,
}: {
  onNavigate: (view: NavViewId) => void;
}) {
  const {
    apiClient,
    principal,
    activeOrganizationId,
    activeMembership,
    effectiveRole,
    refreshSession,
  } = usePlatform();

  const [prefs, setPrefs] = useState<WorkspaceUiPreferences>(() =>
    loadWorkspaceUiPreferences(principal?.userId),
  );
  const [sessions, setSessions] = useState<ActiveSessionSummary[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);

  // Org Admin Workspace Defaults
  const [orgDash, setOrgDash] = useState<OrganizationDashboardData | null>(null);
  const [timezone, setTimezone] = useState('UTC');
  const [locale, setLocale] = useState('en-GB');
  const [defaultExportFormat, setDefaultExportFormat] =
    useState<ExportFormat>('csv');
  const [requireAdminApproval, setRequireAdminApproval] = useState(true);
  const [dataRetentionDays, setDataRetentionDays] = useState(365);
  const [savingOrgSettings, setSavingOrgSettings] = useState(false);

  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSettingsData = useCallback(async () => {
    setLoadingSessions(true);
    setError(null);
    try {
      const [sessionsRes, orgRes] = await Promise.all([
        apiClient.get<{ sessions: ActiveSessionSummary[] }>('/auth/sessions'),
        effectiveRole === 'org_admin' && activeOrganizationId
          ? apiClient
              .get<OrganizationDashboardData>('/org/dashboard')
              .catch(() => null)
          : Promise.resolve(null),
      ]);

      setSessions(sessionsRes.data.sessions);

      if (orgRes) {
        const d = orgRes.data;
        setOrgDash(d);
        setTimezone(d.settings.timezone);
        setLocale(d.settings.locale);
        setDefaultExportFormat(d.settings.defaultExportFormat);
        setRequireAdminApproval(d.settings.requireAdminApproval);
        setDataRetentionDays(d.settings.dataRetentionDays);
      } else {
        setOrgDash(null);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load settings.',
      );
    } finally {
      setLoadingSessions(false);
    }
  }, [apiClient, effectiveRole, activeOrganizationId]);

  useEffect(() => {
    void loadSettingsData();
  }, [loadSettingsData]);

  useEffect(() => {
    setPrefs(loadWorkspaceUiPreferences(principal?.userId));
  }, [principal?.userId]);

  const handleUpdatePrefs = (next: WorkspaceUiPreferences) => {
    setPrefs(next);
    saveWorkspaceUiPreferences(principal?.userId, next);
    setBanner('Workspace interface preferences saved.');
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);

    if (!currentPassword) {
      setError('Enter your current password.');
      return;
    }
    if (newPassword.length < 10) {
      setError('New password must be at least 10 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setSavingPassword(true);
    try {
      await apiClient.post('/auth/change-password', {
        currentPassword,
        newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setBanner('Account password updated successfully.');
      await refreshSession();
      await loadSettingsData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update password.',
      );
    } finally {
      setSavingPassword(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setError(null);
    setBanner(null);
    try {
      await apiClient.delete(`/auth/sessions/${encodeURIComponent(sessionId)}`);
      setBanner('Selected sign-in session has been revoked.');
      await loadSettingsData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to revoke session.',
      );
    }
  };

  const handleSaveOrgSettings = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);
    setSavingOrgSettings(true);
    try {
      await apiClient.patch<OrganizationSettings>('/org/settings', {
        timezone: timezone.trim(),
        locale: locale.trim(),
        defaultExportFormat,
        requireAdminApproval,
        dataRetentionDays: Number(dataRetentionDays),
      });
      setBanner('Organization operational settings updated.');
      await loadSettingsData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to update organization settings.',
      );
    } finally {
      setSavingOrgSettings(false);
    }
  };

  return (
    <div className="space-y-6">
      <header className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            Settings
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-blue-100">
            Manage workspace preferences, password security, active sessions, and authorized configuration.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('personnel')}
          className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white rounded-lg inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <UserCheck className="w-4 h-4" aria-hidden="true" />
          <span>Open User Profile</span>
        </button>
      </header>

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
      ) : null}
      {error ? (
        <ErrorState message={error} onRetry={() => void loadSettingsData()} />
      ) : null}

      {/* Account Identity & Workspace UI Preferences */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center gap-2">
            <UserCheck className="w-4 h-4" aria-hidden="true" />
            <h2 className="text-sm font-bold">
              Account Summary
            </h2>
          </div>
          <div className="p-5 sm:p-6 space-y-4">

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <dt className="text-slate-500">Full Name</dt>
              <dd className="mt-1 font-semibold text-slate-900 truncate">
                {principal?.displayName || principal?.loginId || principal?.email}
              </dd>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <dt className="text-slate-500">Assigned UID</dt>
              <dd className="mt-1 font-mono font-semibold text-blue-900">
                {principal?.assignedUid || '—'}
              </dd>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <dt className="text-slate-500">Email</dt>
              <dd className="mt-1 text-slate-900 break-all">
                {principal?.email}
              </dd>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <dt className="text-slate-500">Role &amp; Workspace</dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {getRoleDisplayLabel(effectiveRole)}
                {activeMembership ? ` · ${activeMembership.organizationName}` : ''}
              </dd>
            </div>
          </dl>
          </div>
        </section>

        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center gap-2">
            <Monitor className="w-4 h-4" aria-hidden="true" />
            <h2 className="text-sm font-bold">
              Navigation &amp; Dashboard Preferences
            </h2>
          </div>
          <div className="p-5 sm:p-6 space-y-4">

          <div className="space-y-4 text-sm">
            <div>
              <label
                htmlFor="settings-default-preset"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Default Dashboard Date Range
              </label>
              <select
                id="settings-default-preset"
                value={prefs.defaultDashboardPreset}
                onChange={(e) =>
                  handleUpdatePrefs({
                    ...prefs,
                    defaultDashboardPreset: e.target.value as DateRangePreset,
                  })
                }
                className="w-full min-h-[42px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                <option value="today">Today</option>
                <option value="last_7_days">Last 7 days</option>
                <option value="last_30_days">Last 30 days</option>
                <option value="this_month">This month</option>
                <option value="previous_month">Previous month</option>
              </select>
            </div>

            <label className="flex items-center justify-between gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg cursor-pointer">
              <div>
                <p className="text-xs font-semibold text-slate-900">
                  Compact Left Sidebar by Default
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Collapse the desktop sidebar to icon rail width for wider data tables.
                </p>
              </div>
              <input
                type="checkbox"
                checked={prefs.compactSidebar}
                onChange={(e) =>
                  handleUpdatePrefs({
                    ...prefs,
                    compactSidebar: e.target.checked,
                  })
                }
                className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
              />
            </label>
          </div>
          </div>
        </section>
      </div>

      {/* Password & Sessions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4" aria-hidden="true" />
              <h2 className="text-sm font-bold">
                {principal?.email?.toLowerCase() === 'm2premium.bus@gmail.com'
                  ? 'Locked Super Admin Credentials'
                  : 'Change Password'}
              </h2>
            </div>
            {principal?.email?.toLowerCase() !== 'm2premium.bus@gmail.com' ? (
              <button
                type="button"
                onClick={() => setShowPasswords((v) => !v)}
                className="min-h-[32px] px-2.5 py-1 text-xs font-semibold rounded-lg inline-flex items-center gap-1 cursor-pointer"
              >
                {showPasswords ? (
                  <>
                    <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Hide</span>
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Show</span>
                  </>
                )}
              </button>
            ) : null}
          </div>

          {principal?.email?.toLowerCase() === 'm2premium.bus@gmail.com' ? (
            <div className="p-5 sm:p-6 space-y-3 text-xs text-slate-700">
              <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 space-y-2">
                <p className="font-bold text-blue-950">
                  Permanent Super Admin Policy Active
                </p>
                <p className="leading-relaxed">
                  <strong>m2premium.bus@gmail.com</strong> is the sole authorized Super Admin account. Its role and configured system password are locked by platform policy and cannot be edited, reset, or deleted.
                </p>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => void handleChangePassword(e)}
              className="p-5 sm:p-6 space-y-3"
              noValidate
            >
              <div>
                <label
                  htmlFor="settings-cur-pwd"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Current Password
                </label>
                <input
                  id="settings-cur-pwd"
                  type={showPasswords ? 'text' : 'password'}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  className="w-full min-h-[42px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-new-pwd"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  New Password (minimum 10 characters)
                </label>
                <input
                  id="settings-new-pwd"
                  type={showPasswords ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  autoComplete="new-password"
                  className="w-full min-h-[42px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-confirm-pwd"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Confirm New Password
                </label>
                <input
                  id="settings-confirm-pwd"
                  type={showPasswords ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  className="w-full min-h-[42px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div className="pt-1 flex justify-end">
                <button
                  type="submit"
                  data-role-plain="true"
                  disabled={savingPassword}
                  className="min-h-[42px] px-5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  {savingPassword ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck
                className="w-4 h-4"
                aria-hidden="true"
              />
              <h2 className="text-sm font-bold">
                Active Sign-In Sessions
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('activity')}
              className="min-h-[32px] px-3 py-1 text-xs font-semibold rounded-lg cursor-pointer"
            >
              My Activities
            </button>
          </div>
          <div className="p-5 sm:p-6 space-y-4">

          {loadingSessions ? (
            <LoadingState label="Checking sessions..." rows={2} />
          ) : sessions.length === 0 ? (
            <EmptyState
              title="No active tracked sessions"
              description="Active workspace sign-in sessions appear here."
            />
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {sessions.map((s) => (
                <li
                  key={s.sessionId}
                  className="py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">
                      {s.isCurrent ? 'Current Session' : 'Active Session'} ·{' '}
                      <span className="capitalize text-slate-600">
                        {s.authMethod}
                      </span>
                    </p>
                    <p className="text-slate-500 font-mono tabular-nums mt-0.5">
                      Expires {new Date(s.expiresAt).toLocaleString()}
                    </p>
                  </div>
                  {s.isCurrent ? (
                    <span className="text-emerald-700 font-semibold shrink-0">
                      Active now
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-role-plain="true"
                      onClick={() => void handleRevokeSession(s.sessionId)}
                      className="min-h-[34px] px-3 py-1 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg shrink-0 cursor-pointer"
                    >
                      Revoke
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          </div>
        </section>
      </div>

      {/* Organization Admin Operational Defaults */}
      {effectiveRole === 'org_admin' && orgDash ? (
        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Building2 className="w-4 h-4" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-bold">
                  Organization Workspace Configuration — {orgDash.organization.name}
                </h2>
                <p className="text-xs opacity-90">
                  Timezone, export defaults, and approval enforcement for this organization.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('org_profile')}
              className="min-h-[34px] px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap cursor-pointer"
            >
              Full Organization Profile
            </button>
          </div>

          <form
            onSubmit={(e) => void handleSaveOrgSettings(e)}
            className="p-5 sm:p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm"
          >
            <div>
              <label
                htmlFor="settings-org-tz"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Timezone
              </label>
              <input
                id="settings-org-tz"
                type="text"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                disabled={orgDash.organization.status !== 'ACTIVE'}
                className="w-full min-h-[40px] px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
            </div>
            <div>
              <label
                htmlFor="settings-org-locale"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Locale
              </label>
              <input
                id="settings-org-locale"
                type="text"
                value={locale}
                onChange={(e) => setLocale(e.target.value)}
                disabled={orgDash.organization.status !== 'ACTIVE'}
                className="w-full min-h-[40px] px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
            </div>
            <div>
              <label
                htmlFor="settings-org-export"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Default Export Format
              </label>
              <select
                id="settings-org-export"
                value={defaultExportFormat}
                onChange={(e) =>
                  setDefaultExportFormat(e.target.value as ExportFormat)
                }
                disabled={orgDash.organization.status !== 'ACTIVE'}
                className="w-full min-h-[40px] px-3 py-1.5 text-xs uppercase border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
              >
                <option value="csv">CSV</option>
                <option value="xlsx">XLSX</option>
                <option value="json">JSON</option>
                <option value="pdf">PDF</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="settings-org-retention"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Retention (Days)
              </label>
              <input
                id="settings-org-retention"
                type="number"
                min={30}
                max={3650}
                value={dataRetentionDays}
                onChange={(e) => setDataRetentionDays(Number(e.target.value))}
                disabled={orgDash.organization.status !== 'ACTIVE'}
                className="w-full min-h-[40px] px-3 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3 flex items-center">
              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={requireAdminApproval}
                  onChange={(e) => setRequireAdminApproval(e.target.checked)}
                  disabled={orgDash.organization.status !== 'ACTIVE'}
                  className="w-4 h-4 rounded border-slate-300 text-blue-700"
                />
                <span>Require Team Admin approval on submissions</span>
              </label>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                data-role-plain="true"
                disabled={
                  savingOrgSettings || orgDash.organization.status !== 'ACTIVE'
                }
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50 cursor-pointer"
              >
                {savingOrgSettings ? 'Saving...' : 'Save Organization Settings'}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {effectiveRole === 'super_admin' ? (
        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Building2 className="w-4 h-4" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-bold">
                  Subscription Payment Account Settings
                </h2>
                <p className="text-xs opacity-90">
                  Manage the centralized bank account details displayed to Team Admins during Subscribe, Renew, and Change Plan workflows.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                try {
                  window.sessionStorage.setItem(
                    'm2_pending_admin_billing_tab',
                    'payment_accounts',
                  );
                } catch {
                  // ignore storage errors
                }
                onNavigate('billing');
              }}
              className="min-h-[36px] px-4 py-1.5 text-xs font-semibold rounded-lg bg-white text-slate-900 border border-slate-300 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              Open Account Settings
            </button>
          </div>
        </section>
      ) : null}

    </div>
  );
}
