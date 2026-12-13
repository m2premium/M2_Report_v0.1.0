import { useCallback, useEffect, useState } from 'react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import {
  MODULE_PERMISSION_DOMAINS,
  type GranularPermissionCode,
  type ModulePermissionDomain,
  type OrgUsersDashboardSummary,
  type OrganizationMemberRecord,
  type OrganizationMemberRole,
  type SubscriptionPlanFeatures,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

interface MemberPermissionsResponse {
  userId: string;
  email: string;
  displayName: string | null;
  memberRole: OrganizationMemberRole;
  allowedCeiling: GranularPermissionCode[];
  grantedPermissions: GranularPermissionCode[];
}

function isDomainEnabledByPlan(
  domain: ModulePermissionDomain,
  features: SubscriptionPlanFeatures | null,
): boolean {
  if (!features) return true;
  if (domain === 'validation') return features.validation;
  if (domain === 'collect') return features.collect;
  if (domain === 'analysis') return features.analysis;
  return true;
}

export default function PermissionsView() {
  const { apiClient, activeOrganizationId, principal, effectiveRole } =
    usePlatform();
  const isSuperAdmin = effectiveRole === 'super_admin';

  const [members, setMembers] = useState<readonly OrganizationMemberRecord[]>([]);
  const [subscriptionFeatures, setSubscriptionFeatures] =
    useState<SubscriptionPlanFeatures | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [memberPerms, setMemberPerms] =
    useState<MemberPermissionsResponse | null>(null);
  const [draftPermissions, setDraftPermissions] = useState<
    GranularPermissionCode[]
  >([]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const loadMembers = useCallback(async () => {
    if (!activeOrganizationId) {
      setMembers([]);
      setSubscriptionFeatures(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [usersRes, summaryRes] = await Promise.all([
        apiClient.get<PaginatedResult<OrganizationMemberRecord>>(
          '/org/users?limit=50',
        ),
        apiClient
          .get<OrgUsersDashboardSummary>('/org/users/summary')
          .catch(() => null),
      ]);
      const eligibleMembers = isSuperAdmin
        ? usersRes.data.items
        : usersRes.data.items.filter((m) => m.memberRole === 'org_user');
      setMembers(eligibleMembers);
      setSubscriptionFeatures(summaryRes?.data.subscriptionFeatures ?? null);
      setSelectedUserId((prev) => {
        if (prev && eligibleMembers.some((m) => m.userId === prev)) {
          return prev;
        }
        const nonSelf = eligibleMembers.find(
          (m) => m.userId !== principal?.userId,
        );
        return nonSelf?.userId ?? eligibleMembers[0]?.userId ?? '';
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load organization users.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId, principal?.userId, isSuperAdmin]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  const loadMemberPermissions = useCallback(async () => {
    if (!activeOrganizationId || !selectedUserId) {
      setMemberPerms(null);
      setDraftPermissions([]);
      return;
    }
    setError(null);
    try {
      const res = await apiClient.get<MemberPermissionsResponse>(
        `/org/users/${selectedUserId}/permissions`,
      );
      setMemberPerms(res.data);
      setDraftPermissions([...res.data.grantedPermissions]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load user permissions.',
      );
    }
  }, [apiClient, activeOrganizationId, selectedUserId]);

  useEffect(() => {
    void loadMemberPermissions();
  }, [loadMemberPermissions]);

  const handleToggle = (code: GranularPermissionCode) => {
    setDraftPermissions((prev) =>
      prev.includes(code) ? prev.filter((p) => p !== code) : [...prev, code],
    );
  };

  const handleSave = async () => {
    if (!selectedUserId) return;
    setSaving(true);
    setError(null);
    setBanner(null);
    try {
      const res = await apiClient.put<{
        grantedPermissions: GranularPermissionCode[];
      }>(`/org/users/${selectedUserId}/permissions`, {
        permissions: draftPermissions,
      });
      setDraftPermissions([...res.data.grantedPermissions]);
      setBanner('Permissions updated and enforced.');
      await loadMemberPermissions();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update permissions.',
      );
    } finally {
      setSaving(false);
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No organization selected"
        description="Select an organization workspace to manage user permissions."
      />
    );
  }

  if (loading && members.length === 0) {
    return <LoadingState label="Loading permissions..." rows={3} />;
  }

  const ceilingSet = new Set(memberPerms?.allowedCeiling ?? []);
  const isSelf = principal?.userId === selectedUserId;

  return (
    <div className="space-y-6">
      <header className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6">
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">Permissions</h1>
        <p className="mt-1 text-xs sm:text-sm text-blue-100">
          Assign or revoke module actions within each member’s role boundary.
        </p>
      </header>

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
      ) : null}
      {error ? <ErrorState message={error} /> : null}

      {members.length === 0 ? (
        <EmptyState
          title="No User accounts available"
          description="Create a User account first before assigning permissions."
        />
      ) : (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="flex-1 max-w-md">
              <label
                htmlFor="perm-member-select"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Select user
              </label>
              <select
                id="perm-member-select"
                value={selectedUserId}
                onChange={(e) => {
                  setBanner(null);
                  setSelectedUserId(e.target.value);
                }}
                className="w-full min-h-[42px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                {members.map((m) => {
                  const idLabel = m.loginId || m.email;
                  return (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName ? `${m.displayName} (${idLabel})` : idLabel}{' '}
                      — {m.memberRole === 'org_admin' ? 'Team Admin' : 'User'}
                    </option>
                  );
                })}
              </select>
            </div>

            <button
              type="button"
              disabled={saving || isSelf || !memberPerms}
              onClick={() => void handleSave()}
              className="min-h-[42px] px-5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg whitespace-nowrap"
            >
              {saving ? 'Saving...' : 'Save Permissions'}
            </button>
          </div>

          {isSelf ? (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5">
              For security, you cannot modify your own active permission set.
            </p>
          ) : null}

          {memberPerms ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {MODULE_PERMISSION_DOMAINS.map((domain) => {
                const enabledByPlan = isDomainEnabledByPlan(
                  domain.domain,
                  subscriptionFeatures,
                );
                return (
                  <div
                    key={domain.domain}
                    className="border border-slate-200 rounded-xl p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-slate-900">
                        {domain.label}
                      </h2>
                      {!enabledByPlan ? (
                        <span className="text-xs text-amber-700">
                          Not in plan
                        </span>
                      ) : null}
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      {domain.actions.map((action) => {
                        const code =
                          `${domain.domain}:${action}` as GranularPermissionCode;
                        const permittedByRole =
                          ceilingSet.has(code) && enabledByPlan;
                        const checked = draftPermissions.includes(code);
                        return (
                          <label
                            key={code}
                            className={`flex items-center gap-2 py-1 ${
                              permittedByRole && !isSelf
                                ? 'cursor-pointer text-slate-800'
                                : 'opacity-45 cursor-not-allowed text-slate-400'
                            }`}
                          >
                            <input
                              type="checkbox"
                              disabled={!permittedByRole || isSelf}
                              checked={checked}
                              onChange={() => handleToggle(code)}
                            />
                            <span className="capitalize">{action}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}
