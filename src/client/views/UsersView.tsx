import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, Search } from 'lucide-react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  AccountStatus,
  ModuleUpdateStatusRecord,
  OrgUsersDashboardSummary,
  Organization,
  OrganizationMemberRecord,
  OrganizationMemberRole,
  PlatformUserStatistics,
  UserSummaryRecord,
} from '../../shared/types/tenant.ts';
import { getRoleDisplayLabel } from '../config/navigation.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

interface UpdateStatusPayload {
  coreVersion: string;
  modules: ModuleUpdateStatusRecord[];
}

export default function UsersView() {
  const { apiClient, effectiveRole, activeOrganizationId, principal } =
    usePlatform();

  const isSuperAdmin = effectiveRole === 'super_admin';

  const [summary, setSummary] = useState<OrgUsersDashboardSummary | null>(null);
  const [membersPage, setMembersPage] =
    useState<PaginatedResult<OrganizationMemberRecord> | null>(null);
  const [platformStats, setPlatformStats] =
    useState<PlatformUserStatistics | null>(null);
  const [platformUsers, setPlatformUsers] =
    useState<PaginatedResult<UserSummaryRecord> | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusPayload | null>(
    null,
  );

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newLoginId, setNewLoginId] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newCredentialMode, setNewCredentialMode] = useState<
    'activation_invite' | 'temp_password' | 'manual_password'
  >('activation_invite');
  const [newRole, setNewRole] = useState<OrganizationMemberRole>('org_user');
  const [issuedCredentialBanner, setIssuedCredentialBanner] = useState<{
    label: string;
    assignedUid: string | null;
    temporaryPassword: string | null;
    rawInviteToken: string | null;
    requiresEmailConfig: boolean;
    notificationError: string | null;
  } | null>(null);

  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editLoginId, setEditLoginId] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editRole, setEditRole] = useState<OrganizationMemberRole>('org_user');

  const [orgResetUserId, setOrgResetUserId] = useState<string | null>(null);
  const [orgResetPassword, setOrgResetPassword] = useState('');
  const [orgResetUseTemp, setOrgResetUseTemp] = useState(true);

  // Super Admin Team Admin Provisioning & Platform Password Reset
  const [adminOrgs, setAdminOrgs] = useState<readonly Organization[]>([]);
  const [showTeamAdminForm, setShowTeamAdminForm] = useState(false);
  const [teamAdminOrgId, setTeamAdminOrgId] = useState('');
  const [teamAdminLoginId, setTeamAdminLoginId] = useState('');
  const [teamAdminEmail, setTeamAdminEmail] = useState('');
  const [teamAdminName, setTeamAdminName] = useState('');
  const [teamAdminPassword, setTeamAdminPassword] = useState('');
  const [teamAdminCredentialMode, setTeamAdminCredentialMode] = useState<
    'activation_invite' | 'temp_password' | 'manual_password'
  >('activation_invite');
  const [teamAdminPrimary, setTeamAdminPrimary] = useState(true);
  const [platformResetUserId, setPlatformResetUserId] = useState<string | null>(null);
  const [platformResetPassword, setPlatformResetPassword] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (isSuperAdmin) {
        const [statsRes, rolesRes, updatesRes, orgsRes] = await Promise.all([
          apiClient.get<PlatformUserStatistics>('/admin/users/stats'),
          apiClient.get<{ users: PaginatedResult<UserSummaryRecord> }>(
            `/admin/roles?page=${page}&limit=12`,
          ),
          apiClient
            .get<UpdateStatusPayload>('/admin/updates/status')
            .catch(() => null),
          apiClient
            .get<PaginatedResult<Organization>>('/organizations?limit=50')
            .catch(() => null),
        ]);
        setPlatformStats(statsRes.data);
        setPlatformUsers(rolesRes.data.users);
        if (updatesRes) {
          setUpdateStatus(updatesRes.data);
        }
        if (orgsRes) {
          setAdminOrgs(orgsRes.data.items);
          setTeamAdminOrgId(
            (prev) =>
              prev ||
              activeOrganizationId ||
              orgsRes.data.items[0]?.id ||
              '',
          );
        }
      }

      if (activeOrganizationId) {
        const params = new URLSearchParams();
        params.set('page', String(page));
        params.set('limit', '12');
        if (search.trim()) params.set('q', search.trim());
        if (roleFilter) params.set('role', roleFilter);
        if (statusFilter) params.set('status', statusFilter);

        const [sumRes, listRes] = await Promise.all([
          apiClient.get<OrgUsersDashboardSummary>('/org/users/summary'),
          apiClient.get<PaginatedResult<OrganizationMemberRecord>>(
            `/org/users?${params.toString()}`,
          ),
        ]);
        setSummary(sumRes.data);
        setMembersPage(listRes.data);
      } else {
        setSummary(null);
        setMembersPage(null);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load users.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    apiClient,
    isSuperAdmin,
    activeOrganizationId,
    page,
    search,
    roleFilter,
    statusFilter,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateUser = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);
    setIssuedCredentialBanner(null);

    if (newCredentialMode === 'activation_invite') {
      if (!newEmail.trim() || !newEmail.includes('@')) {
        setError('A valid email address is required to send an activation link.');
        return;
      }
    } else if (!newLoginId.trim() && !newEmail.trim()) {
      setError('Please enter a Login ID or email address.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await apiClient.post<
        OrganizationMemberRecord & {
          temporaryPassword?: string;
          rawInviteToken?: string;
          notification?: {
            status?: string;
            errorMessage?: string | null;
            requiresConfiguration?: boolean;
          };
        }
      >('/org/users', {
        loginId: newLoginId.trim() || null,
        email: newEmail.trim() || null,
        displayName: newDisplayName.trim() || null,
        password: newCredentialMode === 'manual_password' ? newPassword : null,
        issueTemporaryPassword: newCredentialMode === 'temp_password',
        sendActivationInvite: newCredentialMode === 'activation_invite',
        memberRole: isSuperAdmin ? newRole : 'org_user',
      });
      if (created.data.temporaryPassword || created.data.rawInviteToken) {
        setIssuedCredentialBanner({
          label: created.data.loginId || created.data.email,
          assignedUid: created.data.assignedUid ?? null,
          temporaryPassword: created.data.temporaryPassword ?? null,
          rawInviteToken: created.data.rawInviteToken ?? null,
          requiresEmailConfig: Boolean(
            created.data.notification?.requiresConfiguration ||
              created.data.notification?.status === 'FAILED',
          ),
          notificationError: created.data.notification?.errorMessage ?? null,
        });
      }
      setBanner(
        newCredentialMode === 'activation_invite'
          ? `Created pending account ${created.data.assignedUid ?? created.data.email} with activation link.`
          : `Added ${created.data.assignedUid ?? created.data.loginId ?? created.data.email} to organization.`,
      );
      setNewLoginId('');
      setNewEmail('');
      setNewDisplayName('');
      setNewPassword('');
      setNewRole('org_user');
      setShowAddForm(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add user.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateTeamAdmin = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);
    setIssuedCredentialBanner(null);
    if (!teamAdminOrgId) {
      setError('Select an organization for the Team Admin.');
      return;
    }
    if (
      teamAdminCredentialMode === 'activation_invite' &&
      (!teamAdminEmail.trim() || !teamAdminEmail.includes('@'))
    ) {
      setError(
        'A valid email address is required to send a Team Admin activation link.',
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiClient.post<{
        member: OrganizationMemberRecord;
        temporaryPassword?: string;
        rawInviteToken?: string;
        notification?: {
          status?: string;
          errorMessage?: string | null;
          requiresConfiguration?: boolean;
        };
      }>('/admin/team-admins', {
        organizationId: Number(teamAdminOrgId),
        loginId: teamAdminLoginId.trim() || null,
        email: teamAdminEmail.trim() || null,
        displayName: teamAdminName.trim() || null,
        password:
          teamAdminCredentialMode === 'manual_password'
            ? teamAdminPassword
            : null,
        issueTemporaryPassword: teamAdminCredentialMode === 'temp_password',
        sendActivationInvite: teamAdminCredentialMode === 'activation_invite',
        makePrimaryAdmin: teamAdminPrimary,
      });
      if (res.data.temporaryPassword || res.data.rawInviteToken) {
        setIssuedCredentialBanner({
          label: res.data.member.loginId || res.data.member.email,
          assignedUid: res.data.member.assignedUid ?? null,
          temporaryPassword: res.data.temporaryPassword ?? null,
          rawInviteToken: res.data.rawInviteToken ?? null,
          requiresEmailConfig: Boolean(
            res.data.notification?.requiresConfiguration ||
              res.data.notification?.status === 'FAILED',
          ),
          notificationError: res.data.notification?.errorMessage ?? null,
        });
      }
      setBanner(
        teamAdminCredentialMode === 'activation_invite'
          ? `Created pending Team Admin ${res.data.member.assignedUid ?? res.data.member.email} with activation link.`
          : `Created Team Admin ${res.data.member.assignedUid ?? res.data.member.loginId ?? res.data.member.email}.`,
      );
      setTeamAdminLoginId('');
      setTeamAdminEmail('');
      setTeamAdminName('');
      setTeamAdminPassword('');
      setShowTeamAdminForm(false);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to create Team Admin.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleMemberStatusChange = async (
    userId: string,
    membershipStatus: 'active' | 'suspended' | 'deactivated',
  ) => {
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      const updated = await apiClient.patch<OrganizationMemberRecord>(
        `/org/users/${userId}`,
        { membershipStatus },
      );
      setBanner(
        `Updated ${updated.data.loginId || updated.data.email} status to ${updated.data.membershipStatus}.`,
      );
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update user status.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (userId: string) => {
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      const updated = await apiClient.patch<OrganizationMemberRecord>(
        `/org/users/${userId}`,
        {
          loginId: editLoginId.trim() || null,
          displayName: editDisplayName.trim() || null,
          memberRole: isSuperAdmin ? editRole : undefined,
        },
      );
      setBanner(`Saved changes for ${updated.data.loginId || updated.data.email}.`);
      setEditingMemberId(null);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update member details.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleOrgDirectPasswordReset = async (
    userId: string,
    label: string,
  ) => {
    setError(null);
    setBanner(null);
    setIssuedCredentialBanner(null);
    if (!orgResetUseTemp && orgResetPassword.length < 10) {
      setError('New password must be at least 10 characters.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiClient.post<{ temporaryPassword?: string }>(
        `/org/users/${userId}/password-reset`,
        {
          newPassword: orgResetUseTemp ? null : orgResetPassword,
          issueTemporaryPassword: orgResetUseTemp,
        },
      );
      if (res.data.temporaryPassword) {
        setIssuedCredentialBanner({
          label,
          assignedUid: null,
          temporaryPassword: res.data.temporaryPassword,
          rawInviteToken: null,
          requiresEmailConfig: false,
          notificationError: null,
        });
      }
      setBanner(`Password updated and active sessions cleared for ${label}.`);
      setOrgResetUserId(null);
      setOrgResetPassword('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to reset password.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handlePlatformDirectPasswordReset = async (
    userId: string,
    label: string,
  ) => {
    setError(null);
    setBanner(null);
    if (platformResetPassword.length < 10) {
      setError('New password must be at least 10 characters.');
      return;
    }
    setSubmitting(true);
    try {
      await apiClient.post(`/admin/users/${userId}/reset-password`, {
        newPassword: platformResetPassword,
      });
      setBanner(`Password reset for ${label}.`);
      setPlatformResetUserId(null);
      setPlatformResetPassword('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to reset account password.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handlePlatformStatusChange = async (
    userId: string,
    accountStatus: AccountStatus,
  ) => {
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      const updated = await apiClient.patch<UserSummaryRecord>(
        `/admin/users/${userId}/status`,
        { accountStatus },
      );
      setBanner(
        `Account ${updated.data.loginId || updated.data.email} set to ${updated.data.accountStatus}.`,
      );
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to update account status.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !membersPage && !platformStats) {
    return <LoadingState label="Loading users..." rows={4} />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Users</h1>
          <p className="mt-1 text-sm text-slate-600">
            {isSuperAdmin
              ? 'Platform user oversight and organization accounts.'
              : 'Manage organization members, account status, and seat limits.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isSuperAdmin ? (
            <button
              type="button"
              onClick={() => setShowTeamAdminForm((prev) => !prev)}
              className="min-h-[42px] px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>{showTeamAdminForm ? 'Close Team Admin Form' : 'Create Team Admin'}</span>
            </button>
          ) : null}

          {activeOrganizationId && summary?.seatPolicy.canAddUsers ? (
            <button
              type="button"
              onClick={() => setShowAddForm((prev) => !prev)}
              className="min-h-[42px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>{showAddForm ? 'Close Form' : 'Add User'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
      ) : null}
      {issuedCredentialBanner ? (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-3">
            <p className="font-semibold text-blue-950">
              {issuedCredentialBanner.rawInviteToken
                ? `Account Activation Link for ${issuedCredentialBanner.label}`
                : `One-Time Temporary Password for ${issuedCredentialBanner.label}`}
              {issuedCredentialBanner.assignedUid
                ? ` (${issuedCredentialBanner.assignedUid})`
                : ''}
            </p>
            <button
              type="button"
              onClick={() => setIssuedCredentialBanner(null)}
              className="px-2.5 py-1 text-xs font-medium text-blue-900 bg-white border border-blue-200 rounded-md"
            >
              Dismiss
            </button>
          </div>
          {issuedCredentialBanner.temporaryPassword ? (
            <>
              <p className="font-mono font-bold bg-white border border-blue-100 rounded-lg p-2 text-slate-900 select-all">
                {issuedCredentialBanner.temporaryPassword}
              </p>
              <p className="text-blue-900">
                Requires password change on first login. Not stored in plaintext.
              </p>
            </>
          ) : null}
          {issuedCredentialBanner.rawInviteToken ? (
            <div className="bg-white border border-blue-100 rounded-lg p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-700">
                  Single-use activation URL (no plaintext password generated):
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const url = `${window.location.origin}/activate?token=${encodeURIComponent(issuedCredentialBanner.rawInviteToken!)}`;
                    void navigator.clipboard?.writeText(url).catch(() => undefined);
                    setBanner('Activation link copied to clipboard.');
                  }}
                  className="px-2.5 py-1 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100"
                >
                  Copy Activation URL
                </button>
              </div>
              <p className="font-mono text-[11px] break-all text-slate-800 select-all">
                {`${window.location.origin}/activate?token=${encodeURIComponent(issuedCredentialBanner.rawInviteToken)}`}
              </p>
            </div>
          ) : null}
          {issuedCredentialBanner.requiresEmailConfig ? (
            <p className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-amber-900 font-medium">
              Email provider configuration required:{' '}
              {issuedCredentialBanner.notificationError ??
                'Share the activation link above manually until email delivery is configured.'}
            </p>
          ) : null}
        </div>
      ) : null}
      {error ? <ErrorState message={error} /> : null}

      {/* Super Admin Platform Statistics */}
      {isSuperAdmin && platformStats ? (
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Total Users</p>
            <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {platformStats.totalUsers}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Active Users</p>
            <p className="mt-2 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
              {platformStats.activeUsers}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Pending Invites</p>
            <p className="mt-2 text-2xl font-bold text-amber-700 font-mono tabular-nums">
              {platformStats.pendingInvites}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">
              Suspended / Disabled
            </p>
            <p className="mt-2 text-2xl font-bold text-slate-700 font-mono tabular-nums">
              {platformStats.suspendedUsers + platformStats.disabledUsers}
            </p>
          </div>
        </section>
      ) : null}

      {/* Organization Admin KPI Summary */}
      {activeOrganizationId && summary ? (
        <>
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">Total Users</p>
              <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {summary.totalUsers}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">Active Users</p>
              <p className="mt-2 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
                {summary.activeUsers}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">
                Pending Invites
              </p>
              <p className="mt-2 text-2xl font-bold text-amber-700 font-mono tabular-nums">
                {summary.pendingInvites}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">
                Available Seats
              </p>
              <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {summary.availableSeats}
              </p>
            </div>
          </section>

          {!summary.seatPolicy.canAddUsers && summary.seatPolicy.blockReason ? (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-5 py-3.5 text-sm text-amber-900">
              {summary.seatPolicy.blockReason}
            </div>
          ) : null}
        </>
      ) : !isSuperAdmin ? (
        <EmptyState
          title="No organization selected"
          description="Select an organization workspace to manage users."
        />
      ) : null}

      {/* Super Admin: Provision Team Admin Form */}
      {isSuperAdmin && showTeamAdminForm ? (
        <form
          onSubmit={(e) => void handleCreateTeamAdmin(e)}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <h2 className="text-base font-semibold text-slate-900">
            Create Team Admin
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="ta-org"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Organization
              </label>
              <select
                id="ta-org"
                required
                value={teamAdminOrgId}
                onChange={(e) => setTeamAdminOrgId(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                {adminOrgs.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name} ({org.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="ta-login-id"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Login ID (optional — auto UID)
              </label>
              <input
                id="ta-login-id"
                type="text"
                value={teamAdminLoginId}
                onChange={(e) => setTeamAdminLoginId(e.target.value)}
                placeholder="Auto-generated if blank"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label
                htmlFor="ta-email"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Email
              </label>
              <input
                id="ta-email"
                type="email"
                value={teamAdminEmail}
                onChange={(e) => setTeamAdminEmail(e.target.value)}
                placeholder="admin@organization.com"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label
                htmlFor="ta-name"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Display name
              </label>
              <input
                id="ta-name"
                type="text"
                value={teamAdminName}
                onChange={(e) => setTeamAdminName(e.target.value)}
                placeholder="Full name"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label
                htmlFor="ta-onboarding-mode"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Onboarding method
              </label>
              <select
                id="ta-onboarding-mode"
                value={teamAdminCredentialMode}
                onChange={(e) =>
                  setTeamAdminCredentialMode(
                    e.target.value as
                      | 'activation_invite'
                      | 'temp_password'
                      | 'manual_password',
                  )
                }
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                <option value="activation_invite">
                  Send Activation Link (Pending Activation)
                </option>
                <option value="temp_password">
                  Issue Temporary Password
                </option>
                <option value="manual_password">
                  Set Initial Password
                </option>
              </select>
            </div>
            {teamAdminCredentialMode === 'manual_password' ? (
              <div>
                <label
                  htmlFor="ta-password"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Initial password
                </label>
                <input
                  id="ta-password"
                  type="password"
                  required
                  value={teamAdminPassword}
                  onChange={(e) => setTeamAdminPassword(e.target.value)}
                  placeholder="Min 10 chars, upper, lower, digit"
                  className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
            ) : null}
            <div className="flex flex-col justify-end gap-1.5 pb-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={teamAdminPrimary}
                  onChange={(e) => setTeamAdminPrimary(e.target.checked)}
                />
                <span>Primary Team Admin</span>
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setShowTeamAdminForm(false)}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg"
            >
              {submitting ? 'Creating...' : 'Create Team Admin'}
            </button>
          </div>
        </form>
      ) : null}

      {/* Direct Add User Form */}
      {showAddForm && activeOrganizationId ? (
        <form
          onSubmit={(e) => void handleCreateUser(e)}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <h2 className="text-base font-semibold text-slate-900">
            Add User
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="add-user-login-id"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Login ID
              </label>
              <input
                id="add-user-login-id"
                type="text"
                value={newLoginId}
                onChange={(e) => setNewLoginId(e.target.value)}
                placeholder="e.g. field.user.01"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label
                htmlFor="add-user-email"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Email (optional if Login ID set)
              </label>
              <input
                id="add-user-email"
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="user@organization.com"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label
                htmlFor="add-user-name"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Display name
              </label>
              <input
                id="add-user-name"
                type="text"
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                placeholder="Full name"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label
                htmlFor="add-user-credential-mode"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Activation &amp; credentials
              </label>
              <select
                id="add-user-credential-mode"
                value={newCredentialMode}
                onChange={(e) =>
                  setNewCredentialMode(
                    e.target.value as
                      | 'activation_invite'
                      | 'temp_password'
                      | 'manual_password',
                  )
                }
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                <option value="activation_invite">
                  Send Activation Link (Pending Activation)
                </option>
                <option value="temp_password">
                  Issue Temporary Password
                </option>
                <option value="manual_password">
                  Set Initial Password
                </option>
              </select>
            </div>
            {newCredentialMode === 'manual_password' ? (
              <div>
                <label
                  htmlFor="add-user-password"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Initial password
                </label>
                <input
                  id="add-user-password"
                  type="password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min 10 chars, upper, lower, digit"
                  className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
            ) : null}
            <div>
              <label
                htmlFor="add-user-role"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Role
              </label>
              <select
                id="add-user-role"
                value={isSuperAdmin ? newRole : 'org_user'}
                disabled={!isSuperAdmin}
                onChange={(e) =>
                  setNewRole(e.target.value as OrganizationMemberRole)
                }
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700 disabled:bg-slate-50"
              >
                <option value="org_user">User</option>
                {isSuperAdmin ? (
                  <option value="org_admin">Team Admin</option>
                ) : null}
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
            >
              {submitting ? 'Creating...' : 'Create User'}
            </button>
          </div>
        </form>
      ) : null}

      {/* Organization Users Table */}
      {activeOrganizationId && membersPage ? (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search organization users"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search by name, Login ID, or email"
                className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <select
              aria-label="Filter by role"
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value);
                setPage(1);
              }}
              className="min-h-[40px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="">All roles</option>
              <option value="org_admin">Team Admin</option>
              <option value="org_user">User</option>
            </select>

            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="min-h-[40px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="invited">Invited / Pending Activation</option>
              <option value="suspended">Suspended</option>
              <option value="deactivated">Deactivated</option>
            </select>
          </div>

          {membersPage.items.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No users match"
                description="Try clearing search filters or add a user."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="py-3 px-4">User</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Last Activity</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {membersPage.items.map((member) => {
                    const isSelf = principal?.userId === member.userId;
                    const isEditing = editingMemberId === member.userId;
                    const isResetting = orgResetUserId === member.userId;
                    const canManageMember =
                      isSuperAdmin || member.memberRole === 'org_user';
                    return (
                      <tr key={member.membershipId} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          {isEditing ? (
                            <div className="flex flex-col sm:flex-row gap-2">
                              <input
                                type="text"
                                aria-label="Edit display name"
                                value={editDisplayName}
                                placeholder="Display name"
                                onChange={(e) =>
                                  setEditDisplayName(e.target.value)
                                }
                                className="min-h-[34px] px-2 py-1 text-sm border border-slate-300 rounded-md"
                              />
                              <input
                                type="text"
                                aria-label="Edit Login ID"
                                value={editLoginId}
                                placeholder="Login ID"
                                onChange={(e) => setEditLoginId(e.target.value)}
                                className="min-h-[34px] px-2 py-1 text-sm border border-slate-300 rounded-md"
                              />
                            </div>
                          ) : (
                            <>
                              <p className="font-medium text-slate-900">
                                {member.displayName || member.loginId || member.email}
                                {member.assignedUid ? (
                                  <span className="ml-2 px-1.5 py-0.5 text-[11px] font-mono bg-slate-100 border border-slate-200 rounded text-slate-700">
                                    {member.assignedUid}
                                  </span>
                                ) : null}
                              </p>
                              <p className="text-xs text-slate-500">
                                {member.loginId ? `ID: ${member.loginId} · ` : ''}
                                {member.email}
                              </p>
                            </>
                          )}
                          {isResetting ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <label className="inline-flex items-center gap-1 text-xs text-slate-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={orgResetUseTemp}
                                  onChange={(e) =>
                                    setOrgResetUseTemp(e.target.checked)
                                  }
                                />
                                <span>Temp pwd</span>
                              </label>
                              {!orgResetUseTemp ? (
                                <input
                                  type="password"
                                  aria-label={`New password for ${member.loginId || member.email}`}
                                  value={orgResetPassword}
                                  onChange={(e) => setOrgResetPassword(e.target.value)}
                                  placeholder="New password (min 10 chars)"
                                  className="min-h-[34px] px-2.5 py-1 text-xs border border-slate-300 rounded-md"
                                />
                              ) : null}
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() =>
                                  void handleOrgDirectPasswordReset(
                                    member.userId,
                                    member.loginId || member.email,
                                  )
                                }
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
                              >
                                {orgResetUseTemp ? 'Issue Temp Password' : 'Save Password'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOrgResetUserId(null);
                                  setOrgResetPassword('');
                                }}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-slate-600 border border-slate-200 rounded-md"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : null}
                          <details className="mt-1.5 text-xs text-slate-600">
                            <summary className="cursor-pointer text-blue-700 hover:underline select-none">
                              Details
                            </summary>
                            <div className="mt-1.5 space-y-1 pl-2 border-l-2 border-slate-200">
                              <p>
                                Account:{' '}
                                <span className="capitalize">
                                  {member.accountStatus}
                                </span>
                              </p>
                              <p className="font-mono tabular-nums">
                                Joined:{' '}
                                {new Date(member.joinedAt).toLocaleDateString()}
                              </p>
                              <p className="font-mono tabular-nums">
                                Last Login:{' '}
                                {member.lastLoginAt
                                  ? new Date(
                                      member.lastLoginAt,
                                    ).toLocaleString()
                                  : 'Never'}
                              </p>
                              <p>
                                Permissions:{' '}
                                {member.grantedPermissions?.length ?? 0} assigned
                              </p>
                            </div>
                          </details>
                        </td>

                        <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                          {isEditing ? (
                            <select
                              value={editRole}
                              disabled={
                                member.isPrimaryAdmin || isSelf || !isSuperAdmin
                              }
                              onChange={(e) =>
                                setEditRole(
                                  e.target.value as OrganizationMemberRole,
                                )
                              }
                              className="min-h-[34px] px-2 py-1 text-xs bg-white border border-slate-300 rounded-md"
                            >
                              <option value="org_user">User</option>
                              {isSuperAdmin ? (
                                <option value="org_admin">Team Admin</option>
                              ) : null}
                            </select>
                          ) : member.memberRole === 'org_admin' ? (
                            'Team Admin'
                          ) : (
                            'User'
                          )}
                        </td>

                        <td className="py-3 px-4 capitalize whitespace-nowrap">
                          <span
                            className={
                              member.membershipStatus === 'active'
                                ? 'text-emerald-700 font-medium'
                                : 'text-amber-700 font-medium'
                            }
                          >
                            {member.membershipStatus}
                          </span>
                        </td>

                        <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                          {member.lastActivityAt
                            ? new Date(member.lastActivityAt).toLocaleString()
                            : member.lastLoginAt
                              ? new Date(member.lastLoginAt).toLocaleString()
                              : 'No activity'}
                        </td>

                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                          {isEditing ? (
                            <>
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() =>
                                  void handleSaveEdit(member.userId)
                                }
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingMemberId(null)}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-slate-600 border border-slate-200 rounded-md"
                              >
                                Cancel
                              </button>
                            </>
                          ) : canManageMember ? (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMemberId(member.userId);
                                  setEditDisplayName(member.displayName ?? '');
                                  setEditLoginId(member.loginId ?? '');
                                  setEditRole(member.memberRole);
                                }}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-100"
                              >
                                Edit
                              </button>

                              {!member.isPrimaryAdmin && !isSelf ? (
                                member.membershipStatus === 'active' ? (
                                  <>
                                    <button
                                      type="button"
                                      disabled={submitting}
                                      onClick={() =>
                                        void handleMemberStatusChange(
                                          member.userId,
                                          'suspended',
                                        )
                                      }
                                      className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-amber-800 border border-amber-200 rounded-md hover:bg-amber-50"
                                    >
                                      Suspend
                                    </button>
                                    <button
                                      type="button"
                                      disabled={submitting}
                                      onClick={() =>
                                        void handleMemberStatusChange(
                                          member.userId,
                                          'deactivated',
                                        )
                                      }
                                      className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-red-700 border border-red-200 rounded-md hover:bg-red-50"
                                    >
                                      Deactivate
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={submitting}
                                    onClick={() =>
                                      void handleMemberStatusChange(
                                        member.userId,
                                        'active',
                                      )
                                    }
                                    className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-emerald-700 border border-emerald-200 rounded-md hover:bg-emerald-50"
                                  >
                                    Activate
                                  </button>
                                )
                              ) : null}

                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => {
                                  setOrgResetUserId(member.userId);
                                  setOrgResetPassword('');
                                }}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 rounded-md hover:bg-blue-50"
                              >
                                Reset Password
                              </button>
                            </>
                          ) : (
                            <span className="text-xs text-slate-400">
                              Protected
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="font-mono tabular-nums">
              Page {membersPage.page} of {membersPage.totalPages} (
              {membersPage.total} total)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!membersPage.hasPreviousPage}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="min-h-[34px] px-3 py-1 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!membersPage.hasNextPage}
                onClick={() => setPage((p) => p + 1)}
                className="min-h-[34px] px-3 py-1 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {/* Super Admin Global User Governance & Update Compatibility */}
      {isSuperAdmin && platformUsers ? (
        <section className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">
                Platform User Accounts
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="py-3 px-4">User</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {platformUsers.items.map((u) => {
                    const isSelf = principal?.userId === u.id;
                    const isResetting = platformResetUserId === u.id;
                    return (
                      <tr key={u.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          <p className="font-medium text-slate-900">
                            {u.displayName || u.loginId || u.email}
                            {u.assignedUid ? (
                              <span className="ml-2 px-1.5 py-0.5 text-[11px] font-mono bg-slate-100 border border-slate-200 rounded text-slate-700">
                                {u.assignedUid}
                              </span>
                            ) : null}
                          </p>
                          <p className="text-xs text-slate-500">
                            {u.loginId ? `ID: ${u.loginId} · ` : ''}
                            {u.email}
                          </p>
                          {isResetting ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <input
                                type="password"
                                aria-label={`New password for ${u.loginId || u.email}`}
                                value={platformResetPassword}
                                onChange={(e) =>
                                  setPlatformResetPassword(e.target.value)
                                }
                                placeholder="New password (min 10 chars)"
                                className="min-h-[34px] px-2.5 py-1 text-xs border border-slate-300 rounded-md"
                              />
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() =>
                                  void handlePlatformDirectPasswordReset(
                                    u.id,
                                    u.loginId || u.email,
                                  )
                                }
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
                              >
                                Save Password
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setPlatformResetUserId(null);
                                  setPlatformResetPassword('');
                                }}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-slate-600 border border-slate-200 rounded-md"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : null}
                        </td>
                        <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                          {getRoleDisplayLabel(u.platformRole)}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-700">
                          {u.accountStatus}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                          {!isSelf ? (
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => {
                                setPlatformResetUserId(u.id);
                                setPlatformResetPassword('');
                              }}
                              className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 rounded-md hover:bg-blue-50"
                            >
                              Reset Password
                            </button>
                          ) : null}
                          <select
                            aria-label={`Account status for ${u.email}`}
                            value={u.accountStatus}
                            disabled={isSelf || submitting}
                            onChange={(e) =>
                              void handlePlatformStatusChange(
                                u.id,
                                e.target.value as AccountStatus,
                              )
                            }
                            className="min-h-[34px] px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-lg disabled:opacity-50"
                          >
                            <option value="active">Active</option>
                            {u.accountStatus === 'pending_activation' ? (
                              <option value="pending_activation" disabled>
                                Pending Activation
                              </option>
                            ) : null}
                            {u.accountStatus === 'invited' ? (
                              <option value="invited" disabled>
                                Invited
                              </option>
                            ) : null}
                            <option value="suspended">Suspended</option>
                            <option value="disabled">Disabled</option>
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {updateStatus ? (
            <details className="bg-white border border-slate-200 rounded-xl p-5 text-sm">
              <summary className="cursor-pointer font-semibold text-slate-900 select-none">
                System Compatibility (Core v{updateStatus.coreVersion})
              </summary>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th className="py-2 pr-4">Module</th>
                      <th className="py-2 pr-4">Version</th>
                      <th className="py-2 pr-4">Schema</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {updateStatus.modules.map((mod) => (
                      <tr key={mod.moduleId}>
                        <td className="py-2 pr-4 font-medium text-slate-900">
                          {mod.displayName}
                        </td>
                        <td className="py-2 pr-4 font-mono tabular-nums">
                          {mod.installedVersion}
                        </td>
                        <td className="py-2 pr-4 font-mono tabular-nums">
                          v{mod.schemaVersion}
                        </td>
                        <td className="py-2 capitalize text-emerald-700">
                          {mod.status} ({mod.compatible ? 'compatible' : 'check'})
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
