import { useCallback, useEffect, useState } from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  PlatformRole,
  RoleDefinitionSummary,
  UserSummaryRecord,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

interface RolesPayload {
  roles: RoleDefinitionSummary[];
  users: PaginatedResult<UserSummaryRecord>;
}

export default function RolesAccessView() {
  const { apiClient, principal } = usePlatform();

  const [page, setPage] = useState(1);
  const [data, setData] = useState<RolesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadRolesData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<RolesPayload>(
        `/admin/roles?page=${page}&limit=15`,
      );
      setData(res.data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load role definitions and users.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, page]);

  useEffect(() => {
    void loadRolesData();
  }, [loadRolesData]);

  const handleAssignRole = async (userId: string, role: PlatformRole) => {
    setUpdatingUserId(userId);
    setError(null);
    setStatusMessage(null);
    try {
      const updated = await apiClient.post<UserSummaryRecord>(
        '/admin/users/role',
        { userId: Number(userId), role },
      );
      setStatusMessage(
        `Updated role for ${updated.data.email} to ${updated.data.platformRole}.`,
      );
      await loadRolesData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update user role.',
      );
    } finally {
      setUpdatingUserId(null);
    }
  };

  if (loading) {
    return <LoadingState label="Loading roles and permissions..." rows={4} />;
  }

  if (error && !data) {
    return <ErrorState message={error} onRetry={() => void loadRolesData()} />;
  }

  return (
    <div className="space-y-8">
      <header className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6">
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">Roles &amp; Access</h1>
        <p className="mt-1 text-xs sm:text-sm text-blue-100">
          Centralized RBAC definitions and platform role assignments enforced on
          every server endpoint.
        </p>
      </header>

      {statusMessage ? (
        <SuccessBanner
          message={statusMessage}
          onDismiss={() => setStatusMessage(null)}
        />
      ) : null}

      {error ? <ErrorState message={error} /> : null}

      {data ? (
        <>
          <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {data.roles.map((roleDef) => (
              <div
                key={roleDef.code}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
              >
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    {roleDef.displayName}
                  </h2>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                    {roleDef.description}
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-100">
                  <p className="text-xs font-medium text-slate-500 mb-2">
                    Granted permissions ({roleDef.permissions.length})
                  </p>
                  <ul className="space-y-1 text-xs font-mono text-slate-700">
                    {roleDef.permissions.map((perm) => (
                      <li key={perm}>{perm}</li>
                    ))}
                  </ul>
                </div>
              </div>
            ))}
          </section>

          <section className="space-y-4">
            <h2 className="text-base font-semibold text-slate-900">
              Platform User Role Assignments
            </h2>

            {data.users.items.length === 0 ? (
              <EmptyState
                title="No users registered"
                description="User accounts will appear here after authentication."
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                        <th className="py-3 px-4">User</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Last Login</th>
                        <th className="py-3 px-4">Platform Role</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.users.items.map((u) => {
                        const isSelf = principal?.userId === u.id;
                        const isLockedSuper =
                          u.email.toLowerCase() === 'm2premium.bus@gmail.com';
                        return (
                          <tr key={u.id} className="hover:bg-slate-50">
                            <td className="py-3 px-4">
                              <p className="font-medium text-slate-900">
                                {u.displayName || u.loginId || u.email}
                              </p>
                              <p className="text-xs text-slate-500">
                                {u.loginId ? `ID: ${u.loginId} · ` : ''}
                                {u.email}
                              </p>
                            </td>
                            <td className="py-3 px-4 capitalize text-slate-700">
                              {u.accountStatus}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                              {u.lastLoginAt
                                ? new Date(u.lastLoginAt).toLocaleString()
                                : 'Never'}
                            </td>
                            <td className="py-3 px-4">
                              <select
                                aria-label={`Platform role for ${u.email}`}
                                value={u.platformRole}
                                disabled={
                                  isSelf || isLockedSuper || updatingUserId === u.id
                                }
                                onChange={(e) =>
                                  void handleAssignRole(
                                    u.id,
                                    e.target.value as PlatformRole,
                                  )
                                }
                                className="min-h-[38px] px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded-lg disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-blue-700"
                              >
                                {isLockedSuper || u.platformRole === 'super_admin' ? (
                                  <option value="super_admin">
                                    Super Admin (Locked Default)
                                  </option>
                                ) : null}
                                <option value="org_admin">
                                  Team Admin
                                </option>
                                <option value="org_user">
                                  User
                                </option>
                              </select>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                  <span className="font-mono tabular-nums">
                    Page {data.users.page} of {data.users.totalPages}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!data.users.hasPreviousPage}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="min-h-[36px] px-3 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={!data.users.hasNextPage}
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
        </>
      ) : null}
    </div>
  );
}
