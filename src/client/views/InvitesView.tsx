import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Copy, MailPlus } from 'lucide-react';
import {
  MODULE_PERMISSION_DOMAINS,
  type GranularPermissionCode,
  type OrganizationMemberRole,
  type UserInvitationRecord,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

interface InvitesListResponse {
  items: UserInvitationRecord[];
  defaultUserPermissions: GranularPermissionCode[];
  orgUserCeiling: GranularPermissionCode[];
}

export default function InvitesView() {
  const { apiClient, activeOrganizationId } = usePlatform();

  const [items, setItems] = useState<UserInvitationRecord[]>([]);
  const [defaultPerms, setDefaultPerms] = useState<GranularPermissionCode[]>([]);
  const [orgUserCeiling, setOrgUserCeiling] = useState<GranularPermissionCode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [issuedInviteToken, setIssuedInviteToken] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [invitedRole, setInvitedRole] =
    useState<OrganizationMemberRole>('org_user');
  const [selectedPermissions, setSelectedPermissions] = useState<
    GranularPermissionCode[]
  >([]);

  const loadInvites = useCallback(async () => {
    if (!activeOrganizationId) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<InvitesListResponse>('/org/invites');
      setItems(res.data.items);
      setDefaultPerms(res.data.defaultUserPermissions);
      setOrgUserCeiling(res.data.orgUserCeiling);
      setSelectedPermissions((prev) =>
        prev.length > 0 ? prev : res.data.defaultUserPermissions,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load invitations.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId]);

  useEffect(() => {
    void loadInvites();
  }, [loadInvites]);

  const handleTogglePermission = (code: GranularPermissionCode) => {
    setSelectedPermissions((prev) =>
      prev.includes(code) ? prev.filter((p) => p !== code) : [...prev, code],
    );
  };

  const handleCreateInvite = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);
    setIssuedInviteToken(null);
    setSubmitting(true);

    try {
      const allowedSet = new Set(
        invitedRole === 'org_admin'
          ? MODULE_PERMISSION_DOMAINS.flatMap((d) =>
              d.actions.map((a) => `${d.domain}:${a}` as GranularPermissionCode),
            )
          : orgUserCeiling,
      );

      const filteredPermissions = selectedPermissions.filter((p) =>
        allowedSet.has(p),
      );

      const res = await apiClient.post<{
        invitation: UserInvitationRecord;
        rawInviteToken: string;
      }>('/org/invites', {
        email: email.trim(),
        displayName: displayName.trim() || null,
        invitedRole,
        initialPermissions:
          invitedRole === 'org_user' ? filteredPermissions : undefined,
      });

      setIssuedInviteToken(res.data.rawInviteToken);
      setBanner(`Invitation issued for ${res.data.invitation.email}.`);
      setEmail('');
      setDisplayName('');
      setSelectedPermissions(defaultPerms);
      await loadInvites();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to create invitation.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (invitationId: string, inviteEmail: string) => {
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      await apiClient.post(`/org/invites/${invitationId}/revoke`, {});
      setBanner(`Revoked invitation for ${inviteEmail}.`);
      await loadInvites();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to revoke invitation.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const copyToken = async (token: string) => {
    try {
      const url = `${window.location.origin}/login?inviteToken=${encodeURIComponent(token)}`;
      await navigator.clipboard.writeText(url);
      setBanner('Invitation link copied to clipboard.');
    } catch {
      setBanner('Copy the token manually from the box below.');
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No organization selected"
        description="Select an organization workspace to manage user invitations."
      />
    );
  }

  if (loading && items.length === 0) {
    return <LoadingState label="Loading invitations..." rows={3} />;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Invites</h1>
        <p className="mt-1 text-sm text-slate-600">
          Issue single-use invitation tokens and track acceptance or expiry.
        </p>
      </div>

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
      ) : null}
      {error ? <ErrorState message={error} /> : null}

      {issuedInviteToken ? (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2 text-sm">
          <div className="flex items-center justify-between gap-4">
            <p className="font-semibold text-blue-950">
              One-Time Invitation Token
            </p>
            <button
              type="button"
              onClick={() => void copyToken(issuedInviteToken)}
              className="min-h-[34px] px-3 py-1 text-xs font-medium text-blue-900 bg-white border border-blue-200 rounded-lg inline-flex items-center gap-1.5 hover:bg-blue-100"
            >
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Copy Invite Link</span>
            </button>
          </div>
          <p className="font-mono text-xs break-all bg-white border border-blue-100 rounded-lg p-2.5 text-slate-800">
            {issuedInviteToken}
          </p>
          <p className="text-xs text-blue-900">
            Share this token securely with the user. It is shown only once and
            expires automatically.
          </p>
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleCreateInvite(e)}
        className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
      >
        <div className="flex items-center gap-2">
          <MailPlus className="w-4 h-4 text-blue-700" aria-hidden="true" />
          <h2 className="text-base font-semibold text-slate-900">
            Invite User
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label
              htmlFor="invite-email"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Email
            </label>
            <input
              id="invite-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="colleague@organization.com"
              className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>
          <div>
            <label
              htmlFor="invite-name"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Display name
            </label>
            <input
              id="invite-name"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Optional"
              className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>
          <div>
            <label
              htmlFor="invite-role"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Role
            </label>
            <select
              id="invite-role"
              value={invitedRole}
              onChange={(e) =>
                setInvitedRole(e.target.value as OrganizationMemberRole)
              }
              className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="org_user">Organization User</option>
              <option value="org_admin">Organization Admin</option>
            </select>
          </div>
        </div>

        {invitedRole === 'org_user' ? (
          <details className="text-xs text-slate-700">
            <summary className="cursor-pointer font-medium text-blue-700 hover:underline select-none">
              Configure initial module permissions
            </summary>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
              {MODULE_PERMISSION_DOMAINS.filter(
                (d) => d.orgUserAllowedActions.length > 0,
              ).map((domain) => (
                <div
                  key={domain.domain}
                  className="p-3 border border-slate-200 rounded-lg space-y-1.5"
                >
                  <p className="font-semibold text-slate-900">{domain.label}</p>
                  <div className="flex flex-wrap gap-2">
                    {domain.orgUserAllowedActions.map((action) => {
                      const code =
                        `${domain.domain}:${action}` as GranularPermissionCode;
                      return (
                        <label
                          key={code}
                          className="inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={selectedPermissions.includes(code)}
                            onChange={() => handleTogglePermission(code)}
                          />
                          <span className="capitalize">{action}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </details>
        ) : null}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
          >
            {submitting ? 'Sending...' : 'Send Invite'}
          </button>
        </div>
      </form>

      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {items.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No invitations yet"
              description="Issued organization invitations will appear here."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="py-3 px-4">Invitee</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Expires</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((invite) => (
                  <tr key={invite.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4">
                      <p className="font-medium text-slate-900">
                        {invite.displayName || invite.email}
                      </p>
                      <p className="text-xs text-slate-500">{invite.email}</p>
                    </td>
                    <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                      {invite.invitedRole === 'org_admin'
                        ? 'Organization Admin'
                        : 'Organization User'}
                    </td>
                    <td className="py-3 px-4 font-medium whitespace-nowrap">
                      <span
                        className={
                          invite.status === 'PENDING'
                            ? 'text-amber-700'
                            : invite.status === 'ACCEPTED'
                              ? 'text-emerald-700'
                              : 'text-slate-500'
                        }
                      >
                        {invite.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                      {new Date(invite.expiresAt).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      {invite.status === 'PENDING' ? (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() =>
                            void handleRevoke(invite.id, invite.email)
                          }
                          className="min-h-[34px] px-3 py-1 text-xs font-medium text-red-700 border border-red-200 rounded-md hover:bg-red-50"
                        >
                          Revoke
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
