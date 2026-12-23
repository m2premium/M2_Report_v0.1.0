import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { ExportFormat, PaginatedResult } from '../../shared/types/common.ts';
import type {
  OrgUsersDashboardSummary,
  Organization,
  OrganizationDashboardData,
  OrganizationMemberRecord,
  OrganizationSettings,
  OrganizationType,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

const ORGANIZATION_TYPES: readonly { value: OrganizationType; label: string }[] = [
  { value: 'enterprise', label: 'Enterprise' },
  { value: 'government', label: 'Government' },
  { value: 'ngo', label: 'NGO / Non-Profit' },
  { value: 'healthcare', label: 'Healthcare' },
  { value: 'education', label: 'Education' },
  { value: 'research', label: 'Research' },
  { value: 'other', label: 'Other' },
];

export default function OrgProfileView() {
  const { apiClient, activeOrganizationId, refreshSession } = usePlatform();

  const [dashboard, setDashboard] = useState<OrganizationDashboardData | null>(null);
  const [members, setMembers] = useState<PaginatedResult<OrganizationMemberRecord> | null>(null);
  const [seatSummary, setSeatSummary] = useState<OrgUsersDashboardSummary | null>(null);
  const [membersPage, setMembersPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Editable permitted profile fields
  const [name, setName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [country, setCountry] = useState('');
  const [address, setAddress] = useState('');
  const [organizationType, setOrganizationType] = useState<OrganizationType>('enterprise');
  const [savingProfile, setSavingProfile] = useState(false);

  // Editable organization settings
  const [timezone, setTimezone] = useState('UTC');
  const [locale, setLocale] = useState('en-GB');
  const [defaultExportFormat, setDefaultExportFormat] = useState<ExportFormat>('csv');
  const [requireAdminApproval, setRequireAdminApproval] = useState(true);
  const [dataRetentionDays, setDataRetentionDays] = useState(365);
  const [savingSettings, setSavingSettings] = useState(false);

  const loadOrganizationData = useCallback(async () => {
    if (!activeOrganizationId) {
      setDashboard(null);
      setMembers(null);
      setSeatSummary(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const [dashRes, usersRes, seatRes] = await Promise.all([
        apiClient.get<OrganizationDashboardData>('/org/dashboard'),
        apiClient.get<PaginatedResult<OrganizationMemberRecord>>(
          `/org/users?page=${membersPage}&limit=10`,
        ),
        apiClient
          .get<OrgUsersDashboardSummary>('/org/users/summary')
          .catch(() => null),
      ]);

      const d = dashRes.data;
      setDashboard(d);
      setMembers(usersRes.data);
      setSeatSummary(seatRes ? seatRes.data : null);

      setName(d.organization.name);
      setContactEmail(d.organization.contactEmail ?? '');
      setContactPhone(d.organization.contactPhone ?? '');
      setCountry(d.organization.country ?? '');
      setAddress(d.organization.address ?? '');
      setOrganizationType(d.organization.organizationType);

      setTimezone(d.settings.timezone);
      setLocale(d.settings.locale);
      setDefaultExportFormat(d.settings.defaultExportFormat);
      setRequireAdminApproval(d.settings.requireAdminApproval);
      setDataRetentionDays(d.settings.dataRetentionDays);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load organization profile.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId, membersPage]);

  useEffect(() => {
    void loadOrganizationData();
  }, [loadOrganizationData]);

  const handleSaveProfile = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccessMessage(null);
    setSavingProfile(true);
    try {
      await apiClient.patch<Organization>('/org/profile', {
        name: name.trim(),
        contactPhone: contactPhone.trim() || null,
        country: country.trim() || null,
        address: address.trim() || null,
        organizationType,
      });
      setSuccessMessage('Organization profile details updated.');
      await refreshSession();
      await loadOrganizationData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to update organization profile.',
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveSettings = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccessMessage(null);
    setSavingSettings(true);
    try {
      await apiClient.patch<OrganizationSettings>('/org/settings', {
        timezone: timezone.trim(),
        locale: locale.trim(),
        defaultExportFormat,
        requireAdminApproval,
        dataRetentionDays: Number(dataRetentionDays),
      });
      setSuccessMessage('Organization workspace settings saved.');
      await loadOrganizationData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to update organization settings.',
      );
    } finally {
      setSavingSettings(false);
    }
  };

  if (loading) {
    return <LoadingState label="Loading organization profile..." rows={4} />;
  }

  if (!activeOrganizationId || !dashboard) {
    return error ? (
      <ErrorState message={error} onRetry={() => void loadOrganizationData()} />
    ) : (
      <EmptyState
        title="No organization workspace active"
        description="Select an authorized organization workspace to view and manage its profile and members."
      />
    );
  }

  const org = dashboard.organization;
  const isReadOnlyLifecycle = org.status !== 'ACTIVE';

  return (
    <div className="space-y-8">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-mono font-semibold text-[#0E335E]">
            {org.orgUid ? `${org.orgUid} · ` : ''}
            {org.code}
          </p>
          <h1 className="mt-1 text-xl sm:text-2xl font-bold tracking-tight">{org.name}</h1>
          <p className="mt-1 text-xs sm:text-sm">
            Manage permitted organization details, regional defaults, and review tenant members.
          </p>
        </div>

        <div className="bg-white/90 border-[1.5px] border-[#1677D2] rounded-xl px-4 py-2.5 text-left sm:text-right shrink-0 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#0E335E]">Account status</p>
          <p className="mt-0.5 text-sm font-bold text-[#03152B]">
            {org.status}
          </p>
        </div>
      </header>

      {successMessage ? (
        <SuccessBanner
          message={successMessage}
          onDismiss={() => setSuccessMessage(null)}
        />
      ) : null}

      {error ? <ErrorState message={error} /> : null}

      {isReadOnlyLifecycle ? (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900">
          This organization is currently <strong>{org.status}</strong>. Profile and settings edits require an ACTIVE status from a Super Admin.
        </div>
      ) : null}

      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">
            Org UID (Login &amp; Server Username)
          </p>
          <p className="mt-1.5 font-mono text-base font-semibold text-slate-900">
            {org.orgUid ?? org.code}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Use this UID &amp; your password for Team Admin login and central server upload.
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">Assigned Work LGA</p>
          <p className="mt-1.5 text-sm font-semibold text-slate-900 truncate">
            {org.assignedWorkLgaName
              ? `${org.assignedWorkLgaName}${org.assignedWorkStateName ? `, ${org.assignedWorkStateName}` : ''}`
              : 'Not Assigned'}
          </p>
          <p
            className={`mt-0.5 text-[11px] font-medium ${
              org.geofenceConfigured ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {org.assignedWorkLgaCode
              ? org.geofenceConfigured
                ? 'Geofence Polygon Ready'
                : 'Boundary Not Imported'
              : 'No Work LGA selected'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">Registered Users</p>
          <p className="mt-1.5 font-mono tabular-nums text-base font-semibold text-slate-900">
            {dashboard.userCount}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 truncate">
            Admin: {dashboard.primaryAdmin?.email ?? 'Unassigned'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">
            Subscription &amp; Seat Limits
          </p>
          <p className="mt-1.5 text-sm font-semibold text-slate-900">
            {seatSummary?.seatPolicy.planName ?? org.subscriptionTier} ·{' '}
            <span className="uppercase text-xs">
              {(seatSummary?.seatPolicy.subscriptionStatus ?? org.subscriptionStatus).replace(/_/g, ' ')}
            </span>
          </p>
          <p className="mt-0.5 text-[11px] font-mono text-slate-600">
            {seatSummary
              ? `${seatSummary.seatPolicy.usedSeats} / ${seatSummary.seatPolicy.maxUsers} seats used (${seatSummary.availableSeats} available)`
              : `${dashboard.userCount} registered user(s)`}
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900">
            Permitted Organization Profile
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Organization UID, login identity email, Work LGA geofence, lifecycle status, and subscription references are governed by Super Admins.
          </p>

          <form
            onSubmit={(e) => void handleSaveProfile(e)}
            className="mt-4 space-y-4"
            noValidate
          >
            <div>
              <label
                htmlFor="org-profile-name"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Organization name
              </label>
              <input
                id="org-profile-name"
                type="text"
                required
                disabled={isReadOnlyLifecycle}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="org-profile-email"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Organization login email (immutable)
                </label>
                <input
                  id="org-profile-email"
                  type="email"
                  readOnly
                  disabled
                  value={contactEmail}
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-600 bg-slate-50 border border-slate-300 rounded-lg cursor-not-allowed"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Registered contact email only. Team Admin login and central server upload both use Organization UID + password.
                </p>
              </div>

              <div>
                <label
                  htmlFor="org-profile-phone"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Contact phone
                </label>
                <input
                  id="org-profile-phone"
                  type="text"
                  disabled={isReadOnlyLifecycle}
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="org-profile-country"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Country
                </label>
                <input
                  id="org-profile-country"
                  type="text"
                  disabled={isReadOnlyLifecycle}
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label
                  htmlFor="org-profile-type"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Organization type
                </label>
                <select
                  id="org-profile-type"
                  disabled={isReadOnlyLifecycle}
                  value={organizationType}
                  onChange={(e) =>
                    setOrganizationType(e.target.value as OrganizationType)
                  }
                  className="w-full min-h-[44px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-700"
                >
                  {ORGANIZATION_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="org-profile-address"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Registered address
              </label>
              <input
                id="org-profile-address"
                type="text"
                disabled={isReadOnlyLifecycle}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={savingProfile || isReadOnlyLifecycle}
                className="m2-tactile-btn min-h-[44px] px-5 py-2.5 text-sm font-semibold disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
              >
                {savingProfile ? 'Saving...' : 'Save Organization Profile'}
              </button>
            </div>
          </form>
        </section>

        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900">
            Workspace Configuration
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Operational defaults isolated to {org.name}.
          </p>

          <form
            onSubmit={(e) => void handleSaveSettings(e)}
            className="mt-4 space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="org-settings-timezone"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Timezone
                </label>
                <input
                  id="org-settings-timezone"
                  type="text"
                  disabled={isReadOnlyLifecycle}
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label
                  htmlFor="org-settings-locale"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Locale
                </label>
                <input
                  id="org-settings-locale"
                  type="text"
                  disabled={isReadOnlyLifecycle}
                  value={locale}
                  onChange={(e) => setLocale(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="org-settings-export"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Default export format
                </label>
                <select
                  id="org-settings-export"
                  disabled={isReadOnlyLifecycle}
                  value={defaultExportFormat}
                  onChange={(e) =>
                    setDefaultExportFormat(e.target.value as ExportFormat)
                  }
                  className="w-full min-h-[44px] px-3 py-2 text-sm uppercase text-slate-900 bg-white border border-slate-300 rounded-lg disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-700"
                >
                  <option value="csv">CSV</option>
                  <option value="xlsx">XLSX</option>
                  <option value="json">JSON</option>
                  <option value="pdf">PDF</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="org-settings-retention"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Retention days
                </label>
                <input
                  id="org-settings-retention"
                  type="number"
                  min={30}
                  max={3650}
                  disabled={isReadOnlyLifecycle}
                  value={dataRetentionDays}
                  onChange={(e) => setDataRetentionDays(Number(e.target.value))}
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-lg disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
            </div>

            <label className="flex items-center gap-3 min-h-[44px] text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                disabled={isReadOnlyLifecycle}
                checked={requireAdminApproval}
                onChange={(e) => setRequireAdminApproval(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
              />
              <span>Require Organization Admin approval on data submissions</span>
            </label>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={savingSettings || isReadOnlyLifecycle}
                className="m2-tactile-btn min-h-[44px] px-5 py-2.5 text-sm font-semibold disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
              >
                {savingSettings ? 'Saving...' : 'Save Settings'}
              </button>
            </div>
          </form>
        </section>
      </div>

      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Organization Users
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Verified members assigned to {org.name}. Full user invitation and seat enforcement belong to later modules.
            </p>
          </div>
          {members ? (
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {members.total} total
            </span>
          ) : null}
        </div>

        {!members || members.items.length === 0 ? (
          <div className="p-6 text-sm text-slate-500">
            No organization members recorded.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="py-3 px-4">Member</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Joined</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {members.items.map((m) => (
                    <tr key={m.membershipId} className="hover:bg-slate-50">
                      <td className="py-3 px-4">
                        <p className="font-medium text-slate-900">
                          {m.displayName || m.email}
                        </p>
                        <p className="text-xs text-slate-500">{m.email}</p>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700">
                        {m.memberRole}
                        {m.isPrimaryAdmin ? ' · primary' : ''}
                      </td>
                      <td className="py-3 px-4 text-xs font-medium text-slate-700 capitalize">
                        {m.membershipStatus} ({m.accountStatus})
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-500">
                        {new Date(m.joinedAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span className="font-mono tabular-nums">
                Page {members.page} of {members.totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!members.hasPreviousPage}
                  onClick={() => setMembersPage((p) => Math.max(1, p - 1))}
                  className="min-h-[36px] px-3 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!members.hasNextPage}
                  onClick={() => setMembersPage((p) => p + 1)}
                  className="min-h-[36px] px-3 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
