import {
  CheckCircle2,
  Copy,
  Eye,
  Link2,
  Plus,
  RefreshCw,
  Share2,
  ShieldOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  StaffRegistrationLinkDetailBundle,
  StaffRegistrationLinkRecord,
  StaffRegistrationLinkStatus,
} from '../../shared/types/tenant.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

function linkStatusBadgeClass(status: StaffRegistrationLinkStatus): string {
  switch (status) {
    case 'ACTIVE':
      return 'bg-emerald-100 text-emerald-900 border-emerald-200';
    case 'REVOKED':
      return 'bg-red-100 text-red-900 border-red-200';
    case 'EXPIRED':
      return 'bg-amber-100 text-amber-900 border-amber-200';
    case 'LIMIT_REACHED':
      return 'bg-slate-200 text-slate-800 border-slate-300';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

export function StaffRegistrationLinksSection({
  onBanner,
  onLinksChanged,
}: {
  onBanner: (message: string) => void;
  onLinksChanged?: () => void;
}) {
  const { apiClient, activeOrganizationId } = usePlatform();

  const [links, setLinks] = useState<readonly StaffRegistrationLinkRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [description, setDescription] = useState('');
  const [expiresAtInput, setExpiresAtInput] = useState('');
  const [maxRegistrationsInput, setMaxRegistrationsInput] = useState('');
  const [creating, setCreating] = useState(false);

  // Detail modal state
  const [detailBundle, setDetailBundle] =
    useState<StaffRegistrationLinkDetailBundle | null>(null);
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);

  const loadLinks = useCallback(async () => {
    if (!activeOrganizationId) {
      setLinks([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{
        items: StaffRegistrationLinkRecord[];
      }>('/org/registration-links');
      setLinks(res.data.items);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load staff registration links.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  const handleCopyLink = (url: string, label = 'Registration link') => {
    void navigator.clipboard?.writeText(url).catch(() => undefined);
    onBanner(`${label} copied to clipboard.`);
  };

  const handleShareLink = async (link: StaffRegistrationLinkRecord) => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Staff Registration Link (${link.linkCode})`,
          text: link.description
            ? `${link.description} — Register using this official link:`
            : 'Complete your staff registration request using this official link:',
          url: link.registrationUrl,
        });
        onBanner(`Shared registration link ${link.linkCode}.`);
        return;
      } catch (shareErr) {
        if (shareErr instanceof Error && shareErr.name === 'AbortError') {
          return;
        }
      }
    }
    handleCopyLink(link.registrationUrl, `Shareable link (${link.linkCode})`);
  };

  const applyExpiryPreset = (hours: number | null) => {
    if (hours === null) {
      setExpiresAtInput('');
      return;
    }
    const dt = new Date(Date.now() + hours * 3600_000);
    const localIso = new Date(dt.getTime() - dt.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16);
    setExpiresAtInput(localIso);
  };

  const handleCreateSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const payload: {
        description?: string | null;
        expiresAt?: string | null;
        maxRegistrations?: number | null;
      } = {};
      if (description.trim()) payload.description = description.trim();
      if (expiresAtInput.trim()) {
        const dt = new Date(expiresAtInput);
        if (Number.isNaN(dt.getTime())) {
          setError('Please enter a valid expiration date and time.');
          setCreating(false);
          return;
        }
        payload.expiresAt = dt.toISOString();
      }
      if (maxRegistrationsInput.trim()) {
        const parsedMax = Number(maxRegistrationsInput);
        if (!Number.isInteger(parsedMax) || parsedMax < 1) {
          setError('Maximum registrations must be a positive whole number.');
          setCreating(false);
          return;
        }
        payload.maxRegistrations = parsedMax;
      }

      const res = await apiClient.post<{ link: StaffRegistrationLinkRecord }>(
        '/org/registration-links',
        payload,
      );
      setDescription('');
      setExpiresAtInput('');
      setMaxRegistrationsInput('');
      setShowCreateForm(false);
      onBanner(
        `Created staff registration link ${res.data.link.linkCode}.`,
      );
      await loadLinks();
      onLinksChanged?.();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to create staff registration link.',
      );
    } finally {
      setCreating(false);
    }
  };

  const handleViewDetails = async (linkId: string) => {
    setLoadingDetailId(linkId);
    setError(null);
    try {
      const res = await apiClient.get<StaffRegistrationLinkDetailBundle>(
        `/org/registration-links/${encodeURIComponent(linkId)}`,
      );
      setDetailBundle(res.data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load registration link details.',
      );
    } finally {
      setLoadingDetailId(null);
    }
  };

  const handleRevoke = async (link: StaffRegistrationLinkRecord) => {
    setBusyId(link.id);
    setError(null);
    try {
      await apiClient.post(
        `/org/registration-links/${encodeURIComponent(link.id)}/revoke`,
        {},
      );
      onBanner(`Revoked staff registration link ${link.linkCode}.`);
      if (detailBundle?.link.id === link.id) {
        void handleViewDetails(link.id);
      }
      await loadLinks();
      onLinksChanged?.();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to revoke staff registration link.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleRegenerate = async (link: StaffRegistrationLinkRecord) => {
    setBusyId(link.id);
    setError(null);
    try {
      const res = await apiClient.post<{
        revokedPreviousLink: StaffRegistrationLinkRecord;
        newLink: StaffRegistrationLinkRecord;
      }>(
        `/org/registration-links/${encodeURIComponent(link.id)}/regenerate`,
        {},
      );
      onBanner(
        `Generated new link ${res.data.newLink.linkCode} and revoked ${res.data.revokedPreviousLink.linkCode}.`,
      );
      setDetailBundle(null);
      await loadLinks();
      onLinksChanged?.();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to generate replacement registration link.',
      );
    } finally {
      setBusyId(null);
    }
  };

  if (!activeOrganizationId) {
    return null;
  }

  return (
    <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
      <div className="m2-gradient-section-header px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Link2 className="w-5 h-5 shrink-0" aria-hidden="true" />
          <div>
            <h2 className="text-base font-bold">
              Staff Registration Links
            </h2>
            <p className="text-xs opacity-90">
              Generate, share, monitor, revoke, or regenerate controlled registration links for staff onboarding
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateForm((prev) => !prev)}
          className="m2-tactile-btn min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>
            {showCreateForm ? 'Close Form' : 'Create Staff Registration Link'}
          </span>
        </button>
      </div>

      <div className="p-4 sm:p-5 space-y-4">
        {error ? (
          <div
            role="alert"
            className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-900"
          >
            {error}
          </div>
        ) : null}

        {showCreateForm ? (
          <form
            onSubmit={(e) => void handleCreateSubmit(e)}
            className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                Create New Staff Registration Link
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                aria-label="Close registration link creator"
                className="p-1 rounded hover:bg-slate-200 text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="reg-link-desc"
                  className="block font-semibold text-slate-700 mb-1"
                >
                  Description (optional)
                </label>
                <input
                  id="reg-link-desc"
                  type="text"
                  maxLength={200}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="e.g. Lagos Field Enumerators Batch A"
                  className="w-full min-h-[38px] px-3 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label
                  htmlFor="reg-link-expiry"
                  className="block font-semibold text-slate-700 mb-1"
                >
                  Expiration Date &amp; Time (optional)
                </label>
                <input
                  id="reg-link-expiry"
                  type="datetime-local"
                  value={expiresAtInput}
                  onChange={(e) => setExpiresAtInput(e.target.value)}
                  className="w-full min-h-[38px] px-3 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-lg"
                />
                <div className="mt-1 flex flex-wrap gap-1">
                  {[
                    ['24h', 24],
                    ['7d', 24 * 7],
                    ['30d', 24 * 30],
                    ['No expiry', null],
                  ].map(([label, hrs]) => (
                    <button
                      key={String(label)}
                      type="button"
                      data-role-plain="true"
                      onClick={() => applyExpiryPreset(hrs as number | null)}
                      className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label
                  htmlFor="reg-link-max"
                  className="block font-semibold text-slate-700 mb-1"
                >
                  Max Registrations Limit (optional)
                </label>
                <input
                  id="reg-link-max"
                  type="number"
                  min={1}
                  max={10000}
                  value={maxRegistrationsInput}
                  onChange={(e) => setMaxRegistrationsInput(e.target.value)}
                  placeholder="Unlimited if blank"
                  className="w-full min-h-[38px] px-3 py-1.5 text-xs font-mono text-slate-900 bg-white border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                data-role-plain="true"
                onClick={() => setShowCreateForm(false)}
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-white border border-slate-300 font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="m2-tactile-btn min-h-[36px] px-4 py-1.5 rounded-lg font-semibold disabled:opacity-50 cursor-pointer"
              >
                {creating ? 'Generating...' : 'Generate Registration Link'}
              </button>
            </div>
          </form>
        ) : null}

        {detailBundle ? (
          <div className="bg-blue-50/60 border border-blue-200 rounded-xl p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-bold text-sm text-slate-900">
                  Link Details — {detailBundle.link.linkCode}
                </h3>
                <p className="text-slate-600">
                  {detailBundle.link.description || 'No description provided'} · Created{' '}
                  {new Date(detailBundle.link.createdAt).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                data-role-plain="true"
                onClick={() => setDetailBundle(null)}
                aria-label="Close link details"
                className="p-1.5 rounded-md bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-white border border-blue-100 rounded-lg p-3">
              <div>
                <p className="text-slate-500">Status</p>
                <p className="font-semibold text-slate-900">
                  {detailBundle.link.effectiveStatus}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Registrations</p>
                <p className="font-mono font-bold text-slate-900">
                  {detailBundle.link.registrationsCount}
                  {detailBundle.link.maxRegistrations !== null
                    ? ` / ${detailBundle.link.maxRegistrations}`
                    : ' (Unlimited)'}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Expires</p>
                <p className="font-medium text-slate-900">
                  {detailBundle.link.expiresAt
                    ? new Date(detailBundle.link.expiresAt).toLocaleString()
                    : 'No expiration'}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Created By</p>
                <p className="font-medium text-slate-900 truncate">
                  {detailBundle.link.createdByName || 'Org Admin'}
                </p>
              </div>
            </div>

            {detailBundle.link.registrationUrl ? (
              <div className="bg-white border border-blue-100 rounded-lg p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-slate-800 break-all select-all">
                  {detailBundle.link.registrationUrl}
                </span>
                <button
                  type="button"
                  data-role-plain="true"
                  onClick={() =>
                    handleCopyLink(
                      detailBundle.link.registrationUrl,
                      `Link ${detailBundle.link.linkCode}`,
                    )
                  }
                  className="min-h-[32px] px-3 py-1 rounded bg-blue-50 border border-blue-200 font-semibold text-blue-900 hover:bg-blue-100 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy Link</span>
                </button>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <p className="font-bold text-slate-900">
                Registration Requests Submitted via {detailBundle.link.linkCode} (
                {detailBundle.requests.length})
              </p>
              {detailBundle.requests.length === 0 ? (
                <p className="text-slate-600 bg-white border border-slate-200 rounded-lg p-3">
                  No staff registration requests have been submitted through this link yet.
                </p>
              ) : (
                <div className="overflow-x-auto bg-white border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                        <th className="py-2 px-3">Applicant</th>
                        <th className="py-2 px-3">Email</th>
                        <th className="py-2 px-3">Ref</th>
                        <th className="py-2 px-3">Status</th>
                        <th className="py-2 px-3">Submitted</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailBundle.requests.map((req) => (
                        <tr key={req.id}>
                          <td className="py-2 px-3 font-medium text-slate-900">
                            {req.fullName}
                            {req.assignedUid ? (
                              <span className="ml-1.5 font-mono text-[11px] text-blue-800">
                                ({req.assignedUid})
                              </span>
                            ) : null}
                          </td>
                          <td className="py-2 px-3 text-slate-700">{req.email}</td>
                          <td className="py-2 px-3 font-mono text-[11px] text-slate-600">
                            {req.requestReference}
                          </td>
                          <td className="py-2 px-3 font-semibold text-slate-800">
                            {req.status}
                          </td>
                          <td className="py-2 px-3 text-slate-500 whitespace-nowrap">
                            {new Date(req.submittedAt).toLocaleDateString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : null}

        {loading ? (
          <p className="py-5 text-center text-xs text-slate-500">
            Loading staff registration links...
          </p>
        ) : links.length === 0 ? (
          <div className="py-6 text-center space-y-2">
            <p className="text-xs text-slate-600">
              No staff registration links have been created yet.
            </p>
            <button
              type="button"
              onClick={() => setShowCreateForm(true)}
              className="m2-tactile-btn min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Create Staff Registration Link</span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
                  <th className="py-2.5 px-3">Link &amp; Description</th>
                  <th className="py-2.5 px-3">Usage</th>
                  <th className="py-2.5 px-3">Created</th>
                  <th className="py-2.5 px-3">Expires</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {links.map((link) => {
                  const isBusy = busyId === link.id;
                  const isLoadingDetail = loadingDetailId === link.id;
                  return (
                    <tr key={link.id} className="hover:bg-slate-50 align-top">
                      <td className="py-2.5 px-3 max-w-[260px]">
                        <p className="font-mono font-bold text-slate-900">
                          {link.linkCode}
                        </p>
                        <p className="text-slate-600 truncate">
                          {link.description || 'General staff onboarding link'}
                        </p>
                        {link.registrationUrl ? (
                          <p className="font-mono text-[10px] text-slate-500 truncate select-all mt-0.5">
                            {link.registrationUrl}
                          </p>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                        {link.registrationsCount} /{' '}
                        {link.maxRegistrations !== null
                          ? link.maxRegistrations
                          : 'Unlimited'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        {new Date(link.createdAt).toLocaleDateString()}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        {link.expiresAt
                          ? new Date(link.expiresAt).toLocaleString()
                          : 'No expiry'}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-semibold ${linkStatusBadgeClass(
                            link.effectiveStatus,
                          )}`}
                        >
                          {link.isUsable ? (
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                          ) : null}
                          <span>{link.effectiveStatus}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          {link.registrationUrl && link.isUsable ? (
                            <>
                              <button
                                type="button"
                                data-role-plain="true"
                                onClick={() =>
                                  handleCopyLink(
                                    link.registrationUrl,
                                    `Link ${link.linkCode}`,
                                  )
                                }
                                className="min-h-[30px] px-2.5 py-1 rounded bg-blue-50 border border-blue-200 text-blue-900 font-semibold hover:bg-blue-100 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Copy className="w-3 h-3" aria-hidden="true" />
                                <span>Copy Link</span>
                              </button>
                              <button
                                type="button"
                                data-role-plain="true"
                                onClick={() => void handleShareLink(link)}
                                className="min-h-[30px] px-2.5 py-1 rounded bg-white border border-slate-200 text-slate-700 font-semibold hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Share2 className="w-3 h-3" aria-hidden="true" />
                                <span>Share Link</span>
                              </button>
                            </>
                          ) : null}

                          <button
                            type="button"
                            data-role-plain="true"
                            disabled={isLoadingDetail}
                            onClick={() => void handleViewDetails(link.id)}
                            className="min-h-[30px] px-2.5 py-1 rounded bg-white border border-slate-200 text-slate-700 font-semibold hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3 h-3" aria-hidden="true" />
                            <span>
                              {isLoadingDetail ? 'Loading...' : 'View Link Details'}
                            </span>
                          </button>

                          {link.effectiveStatus !== 'REVOKED' ? (
                            <button
                              type="button"
                              data-role-plain="true"
                              disabled={isBusy}
                              onClick={() => void handleRevoke(link)}
                              className="min-h-[30px] px-2.5 py-1 rounded bg-white border border-red-200 text-red-700 font-semibold hover:bg-red-50 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <ShieldOff className="w-3 h-3" aria-hidden="true" />
                              <span>Revoke Link</span>
                            </button>
                          ) : null}

                          <button
                            type="button"
                            data-role-plain="true"
                            disabled={isBusy}
                            onClick={() => void handleRegenerate(link)}
                            className="min-h-[30px] px-2.5 py-1 rounded bg-white border border-slate-200 text-slate-800 font-semibold hover:bg-slate-100 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" aria-hidden="true" />
                            <span>Generate New Link</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
