import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, Search } from 'lucide-react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  AccountStatus,
  ModuleUpdateStatusRecord,
  OrgUsersDashboardSummary,
  OrganizationMemberRecord,
  OrganizationMemberRole,
  PlatformUserStatistics,
  UserSummaryRecord,
} from '../../shared/types/tenant.ts';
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
  const [newEmail, setNewEmail] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<OrganizationMemberRole>('org_user');

  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editRole, setEditRole] = useState<OrganizationMemberRole>('org_user');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (isSuperAdmin) {
        const [statsRes, rolesRes, updatesRes] = await Promise.all([
          apiClient.get<PlatformUserStatistics>('/admin/users/stats'),
          apiClient.get<{ users: PaginatedResult<UserSummaryRecord> }>(
            `/admin/roles?page=${page}&limit=12`,
          ),
          apiClient
            .get<UpdateStatusPayload>('/admin/updates/status')
            .catch(() => null),
        ]);
        setPlatformStats(statsRes.data);
        setPlatformUsers(rolesRes.data.users);
        if (updatesRes) {
          setUpdateStatus(updatesRes.data);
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
    setSubmitting(true);
    try {
      const created = await apiClient.post<OrganizationMemberRecord>(
        '/org/users',
        {
          email: newEmail.trim(),
          displayName: newDisplayName.trim() || null,
          password: newPassword,
          memberRole: newRole,
        },
      );
      setBanner(`Added ${created.data.email} to organization.`);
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
        `Updated ${updated.data.email} status to ${updated.data.membershipStatus}.`,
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
          displayName: editDisplayName.trim() || null,
          memberRole: editRole,
        },
      );
      setBanner(`Saved changes for ${updated.data.email}.`);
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

  const handleTriggerPasswordReset = async (userId: string, email: string) => {
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      await apiClient.post(`/org/users/${userId}/password-reset`, {});
      setBanner(`Password reset request recorded for ${email}.`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to initiate password reset.',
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
        `Platform account ${updated.data.email} set to ${updated.data.accountStatus}.`,
      );
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to update platform account status.',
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

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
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

      {/* Direct Add User Form */}
      {showAddForm && activeOrganizationId ? (
        <form
          onSubmit={(e) => void handleCreateUser(e)}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <h2 className="text-base font-semibold text-slate-900">
            Add Organization User
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="add-user-email"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Email
              </label>
              <input
                id="add-user-email"
                type="email"
                required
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
                htmlFor="add-user-password"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Temporary password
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
            <div>
              <label
                htmlFor="add-user-role"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Role
              </label>
              <select
                id="add-user-role"
                value={newRole}
                onChange={(e) =>
                  setNewRole(e.target.value as OrganizationMemberRole)
                }
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                <option value="org_user">Organization User</option>
                <option value="org_admin">Organization Admin</option>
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
                placeholder="Search by name or email"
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
              <option value="org_admin">Organization Admin</option>
              <option value="org_user">Organization User</option>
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
              <option value="suspended">Suspended</option>
              <option value="deactivated">Deactivated</option>
            </select>
          </div>

          {membersPage.items.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No users match"
                description="Try clearing search filters or add an organization user."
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
                    return (
                      <tr key={member.membershipId} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          {isEditing ? (
                            <input
                              type="text"
                              value={editDisplayName}
                              onChange={(e) =>
                                setEditDisplayName(e.target.value)
                              }
                              className="min-h-[34px] px-2 py-1 text-sm border border-slate-300 rounded-md"
                            />
                          ) : (
                            <>
                              <p className="font-medium text-slate-900">
                                {member.displayName || member.email}
                              </p>
                              <p className="text-xs text-slate-500">
                                {member.email}
                              </p>
                            </>
                          )}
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
                                {member.grantedPermissions?.length ?? 0} active
                              </p>
                            </div>
                          </details>
                        </td>

                        <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                          {isEditing ? (
                            <select
                              value={editRole}
                              disabled={member.isPrimaryAdmin || isSelf}
                              onChange={(e) =>
                                setEditRole(
                                  e.target.value as OrganizationMemberRole,
                                )
                              }
                              className="min-h-[34px] px-2 py-1 text-xs bg-white border border-slate-300 rounded-md"
                            >
                              <option value="org_user">Organization User</option>
                              <option value="org_admin">
                                Organization Admin
                              </option>
                            </select>
                          ) : member.memberRole === 'org_admin' ? (
                            'Organization Admin'
                          ) : (
                            'Organization User'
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
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMemberId(member.userId);
                                  setEditDisplayName(member.displayName ?? '');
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
                                onClick={() =>
                                  void handleTriggerPasswordReset(
                                    member.userId,
                                    member.email,
                                  )
                                }
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 rounded-md hover:bg-blue-50"
                              >
                                Reset Password
                              </button>
                            </>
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
                    <th className="py-3 px-4 text-right">Platform Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {platformUsers.items.map((u) => {
                    const isSelf = principal?.userId === u.id;
                    return (
                      <tr key={u.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          <p className="font-medium text-slate-900">
                            {u.displayName || u.email}
                          </p>
                          <p className="text-xs text-slate-500">{u.email}</p>
                        </td>
                        <td className="py-3 px-4 text-slate-700">
                          {u.platformRole}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-700">
                          {u.accountStatus}
                        </td>
                        <td className="py-3 px-4 text-right">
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
                            className="min-h-[36px] px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-lg disabled:opacity-50"
                          >
                            <option value="active">Active</option>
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
                Central Update Engine Compatibility (Core v{updateStatus.coreVersion})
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
