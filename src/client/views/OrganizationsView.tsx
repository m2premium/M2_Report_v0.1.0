import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  OrganizationAuditEventRecord,
  PaginatedResult,
} from '../../shared/types/common.ts';
import type {
  Organization,
  OrganizationMemberRecord,
  OrganizationProfileDetails,
  OrganizationStatus,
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

const STATUS_TRANSITION_MAP: Readonly<
  Record<OrganizationStatus, readonly OrganizationStatus[]>
> = {
  PENDING: ['ACTIVE', 'SUSPENDED', 'INACTIVE', 'CLOSED'],
  ACTIVE: ['SUSPENDED', 'INACTIVE', 'CLOSED'],
  SUSPENDED: ['ACTIVE', 'INACTIVE', 'CLOSED'],
  INACTIVE: ['ACTIVE', 'SUSPENDED', 'CLOSED'],
  CLOSED: [],
};

function toSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function toCode(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

function statusTextClass(status: OrganizationStatus): string {
  switch (status) {
    case 'ACTIVE':
      return 'text-emerald-700';
    case 'PENDING':
      return 'text-amber-700';
    case 'INACTIVE':
      return 'text-slate-600';
    case 'SUSPENDED':
    case 'CLOSED':
      return 'text-red-700';
  }
}

export default function OrganizationsView() {
  const {
    apiClient,
    principal,
    refreshSession,
    setActiveOrganizationId,
  } = usePlatform();

  const [page, setPage] = useState(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');

  const [data, setData] = useState<PaginatedResult<Organization> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Registration form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [codeEdited, setCodeEdited] = useState(false);
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [country, setCountry] = useState('');
  const [address, setAddress] = useState('');
  const [organizationType, setOrganizationType] =
    useState<OrganizationType>('enterprise');
  const [initialStatus, setInitialStatus] = useState<'ACTIVE' | 'PENDING'>('ACTIVE');
  const [initialAdminEmail, setInitialAdminEmail] = useState(
    principal?.email ?? '',
  );
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Selected organization inspector
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [selectedProfile, setSelectedProfile] =
    useState<OrganizationProfileDetails | null>(null);
  const [selectedMembers, setSelectedMembers] = useState<
    readonly OrganizationMemberRecord[]
  >([]);
  const [selectedAuditEvents, setSelectedAuditEvents] = useState<
    readonly OrganizationAuditEventRecord[]
  >([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Edit profile state in inspector
  const [editName, setEditName] = useState('');
  const [editContactEmail, setEditContactEmail] = useState('');
  const [editContactPhone, setEditContactPhone] = useState('');
  const [editCountry, setEditCountry] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editType, setEditType] = useState<OrganizationType>('enterprise');
  const [editSubRef, setEditSubRef] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Status transition & Admin assignment in inspector
  const [statusReason, setStatusReason] = useState('');
  const [transitioningStatus, setTransitioningStatus] = useState(false);
  const [assignAdminEmail, setAssignAdminEmail] = useState('');
  const [makePrimaryAdmin, setMakePrimaryAdmin] = useState(true);
  const [assigningAdmin, setAssigningAdmin] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery);
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const loadOrganizations = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: '10',
      });
      if (debouncedQuery.trim()) params.set('q', debouncedQuery.trim());
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      if (typeFilter !== 'ALL') params.set('organizationType', typeFilter);

      const response = await apiClient.get<PaginatedResult<Organization>>(
        `/organizations?${params.toString()}`,
      );
      setData(response.data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load organizations.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, page, debouncedQuery, statusFilter, typeFilter]);

  useEffect(() => {
    void loadOrganizations();
  }, [loadOrganizations]);

  const loadOrganizationDetails = useCallback(
    async (orgId: string) => {
      setSelectedOrgId(orgId);
      setDetailLoading(true);
      setDetailError(null);
      try {
        const [profileRes, usersRes, auditRes] = await Promise.all([
          apiClient.get<OrganizationProfileDetails>(`/organizations/${orgId}`),
          apiClient.get<PaginatedResult<OrganizationMemberRecord>>(
            `/organizations/${orgId}/users?page=1&limit=15`,
          ),
          apiClient.get<PaginatedResult<OrganizationAuditEventRecord>>(
            `/organizations/${orgId}/audit-events?page=1&limit=15`,
          ),
        ]);

        const prof = profileRes.data;
        setSelectedProfile(prof);
        setSelectedMembers(usersRes.data.items);
        setSelectedAuditEvents(auditRes.data.items);

        setEditName(prof.organization.name);
        setEditContactEmail(prof.organization.contactEmail ?? '');
        setEditContactPhone(prof.organization.contactPhone ?? '');
        setEditCountry(prof.organization.country ?? '');
        setEditAddress(prof.organization.address ?? '');
        setEditType(prof.organization.organizationType);
        setEditSubRef(prof.organization.subscriptionReference ?? '');
      } catch (err) {
        setDetailError(
          err instanceof Error
            ? err.message
            : 'Unable to load organization profile.',
        );
      } finally {
        setDetailLoading(false);
      }
    },
    [apiClient],
  );

  const handleNameChange = (value: string) => {
    setName(value);
    if (!slugEdited) setSlug(toSlug(value));
    if (!codeEdited) setCode(toCode(value));
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    setSuccessMessage(null);

    const trimmedName = name.trim();
    const normalizedCode = code.trim().toUpperCase();
    const trimmedSlug = slug.trim().toLowerCase();

    if (trimmedName.length < 2) {
      setFormError('Organization name must be at least 2 characters.');
      return;
    }
    if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(normalizedCode)) {
      setFormError(
        'Organization code must be 2-32 uppercase letters, numbers, hyphens, or underscores.',
      );
      return;
    }
    if (!contactEmail.trim()) {
      setFormError('Contact email is required.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await apiClient.post<{
        organization: Organization;
      }>('/organizations', {
        name: trimmedName,
        code: normalizedCode,
        slug: trimmedSlug || undefined,
        contactEmail: contactEmail.trim(),
        contactPhone: contactPhone.trim() || null,
        country: country.trim() || null,
        address: address.trim() || null,
        organizationType,
        initialStatus,
        initialAdminEmail: initialAdminEmail.trim() || undefined,
      });

      setName('');
      setCode('');
      setCodeEdited(false);
      setSlug('');
      setSlugEdited(false);
      setContactEmail('');
      setContactPhone('');
      setCountry('');
      setAddress('');
      setShowCreateForm(false);
      setSuccessMessage(
        `Organization "${created.data.organization.name}" (${created.data.organization.code}) registered.`,
      );
      setActiveOrganizationId(created.data.organization.id);
      await refreshSession();
      await loadOrganizations();
      await loadOrganizationDetails(created.data.organization.id);
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : 'Unable to register organization.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (
    orgId: string,
    targetStatus: OrganizationStatus,
    reason?: string,
  ) => {
    setDetailError(null);
    setSuccessMessage(null);
    setTransitioningStatus(true);
    try {
      const res = await apiClient.patch<{
        previousStatus: OrganizationStatus;
        organization: Organization;
      }>(`/organizations/${orgId}/status`, {
        status: targetStatus,
        reason: reason?.trim() || undefined,
      });
      setStatusReason('');
      setSuccessMessage(
        `${res.data.organization.name} transitioned from ${res.data.previousStatus} to ${res.data.organization.status}.`,
      );
      await refreshSession();
      await loadOrganizations();
      if (selectedOrgId === orgId) {
        await loadOrganizationDetails(orgId);
      }
    } catch (err) {
      setDetailError(
        err instanceof Error
          ? err.message
          : 'Unable to update organization status.',
      );
    } finally {
      setTransitioningStatus(false);
    }
  };

  const handleSaveOrgDetails = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedOrgId) return;
    setDetailError(null);
    setSuccessMessage(null);
    setSavingEdit(true);
    try {
      await apiClient.patch<Organization>(`/organizations/${selectedOrgId}`, {
        name: editName.trim(),
        contactEmail: editContactEmail.trim() || null,
        contactPhone: editContactPhone.trim() || null,
        country: editCountry.trim() || null,
        address: editAddress.trim() || null,
        organizationType: editType,
        subscriptionReference: editSubRef.trim() || null,
      });
      setSuccessMessage('Organization details updated.');
      await loadOrganizations();
      await loadOrganizationDetails(selectedOrgId);
    } catch (err) {
      setDetailError(
        err instanceof Error
          ? err.message
          : 'Unable to save organization details.',
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAssignAdmin = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedOrgId || !assignAdminEmail.trim()) return;
    setDetailError(null);
    setSuccessMessage(null);
    setAssigningAdmin(true);
    try {
      const res = await apiClient.post<{
        member: { email: string; role: string };
      }>(`/organizations/${selectedOrgId}/admin`, {
        email: assignAdminEmail.trim(),
        role: 'org_admin',
        makePrimaryAdmin,
      });
      setAssignAdminEmail('');
      setSuccessMessage(
        `Assigned ${res.data.member.email} as Organization Admin.`,
      );
      await refreshSession();
      await loadOrganizations();
      await loadOrganizationDetails(selectedOrgId);
    } catch (err) {
      setDetailError(
        err instanceof Error
          ? err.message
          : 'Unable to assign Organization Admin.',
      );
    } finally {
      setAssigningAdmin(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Organizations Governance
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Register tenant organizations, manage lifecycle statuses, assign Organization Admins, and review organization audit history.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          className="min-h-[44px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          {showCreateForm ? 'Close Registration Form' : 'Register Organization'}
        </button>
      </div>

      {successMessage ? (
        <SuccessBanner
          message={successMessage}
          onDismiss={() => setSuccessMessage(null)}
        />
      ) : null}

      {showCreateForm ? (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900">
            Register New Organization
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Assign an active user account as the initial Organization Admin. Duplicate codes or identifiers are rejected automatically.
          </p>

          <form
            onSubmit={(e) => void handleCreate(e)}
            className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
            noValidate
          >
            <div>
              <label
                htmlFor="org-name-input"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Organization name
              </label>
              <input
                id="org-name-input"
                type="text"
                required
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="Acme Field Operations"
                className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div>
              <label
                htmlFor="org-code-input"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Organization code
              </label>
              <input
                id="org-code-input"
                type="text"
                required
                value={code}
                onChange={(e) => {
                  setCodeEdited(true);
                  setCode(e.target.value.toUpperCase());
                }}
                placeholder="ACME-FIELD"
                className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div>
              <label
                htmlFor="org-slug-input"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Workspace slug
              </label>
              <input
                id="org-slug-input"
                type="text"
                value={slug}
                onChange={(e) => {
                  setSlugEdited(true);
                  setSlug(e.target.value);
                }}
                placeholder="acme-field-operations"
                className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div>
              <label
                htmlFor="org-contact-email"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Contact email
              </label>
              <input
                id="org-contact-email"
                type="email"
                required
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="ops@acme.org"
                className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div>
              <label
                htmlFor="org-contact-phone"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Contact phone
              </label>
              <input
                id="org-contact-phone"
                type="text"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="+44 20 7946 0921"
                className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div>
              <label
                htmlFor="org-country"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Country
              </label>
              <input
                id="org-country"
                type="text"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="United Kingdom"
                className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-1">
              <label
                htmlFor="org-address"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Address
              </label>
              <input
                id="org-address"
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="100 Bishopsgate, London"
                className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div>
              <label
                htmlFor="org-type"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Organization type
              </label>
              <select
                id="org-type"
                value={organizationType}
                onChange={(e) =>
                  setOrganizationType(e.target.value as OrganizationType)
                }
                className="w-full min-h-[44px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                {ORGANIZATION_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="org-initial-status"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Initial status
              </label>
              <select
                id="org-initial-status"
                value={initialStatus}
                onChange={(e) =>
                  setInitialStatus(e.target.value as 'ACTIVE' | 'PENDING')
                }
                className="w-full min-h-[44px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="PENDING">PENDING</option>
              </select>
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label
                htmlFor="org-initial-admin"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Initial Organization Admin account email
              </label>
              <input
                id="org-initial-admin"
                type="email"
                value={initialAdminEmail}
                onChange={(e) => setInitialAdminEmail(e.target.value)}
                placeholder="admin@organization.org"
                className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            {formError ? (
              <p
                role="alert"
                className="sm:col-span-2 lg:col-span-3 text-sm font-medium text-red-700"
              >
                {formError}
              </p>
            ) : null}

            <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="min-h-[44px] px-5 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors"
              >
                {submitting ? 'Registering...' : 'Register Organization'}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Search & Filter Controls */}
      <section className="bg-white border border-slate-200 rounded-xl p-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="org-search" className="sr-only">
              Search organizations
            </label>
            <input
              id="org-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, code, country, or email..."
              className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>

          <div>
            <label htmlFor="org-status-filter" className="sr-only">
              Filter by status
            </label>
            <select
              id="org-status-filter"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="w-full min-h-[44px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
            >
              <option value="ALL">All statuses</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="PENDING">PENDING</option>
              <option value="SUSPENDED">SUSPENDED</option>
              <option value="INACTIVE">INACTIVE</option>
              <option value="CLOSED">CLOSED</option>
            </select>
          </div>

          <div>
            <label htmlFor="org-type-filter" className="sr-only">
              Filter by type
            </label>
            <select
              id="org-type-filter"
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
              className="w-full min-h-[44px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
            >
              <option value="ALL">All organization types</option>
              {ORGANIZATION_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Directory Table */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            Registered Organizations
          </h2>
          {data ? (
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {data.total} total
            </span>
          ) : null}
        </div>

        {loading ? (
          <LoadingState label="Loading organizations..." rows={3} />
        ) : error ? (
          <ErrorState
            message={error}
            onRetry={() => void loadOrganizations()}
          />
        ) : !data || data.items.length === 0 ? (
          <EmptyState
            title="No matching organizations"
            description="Adjust your search or status filter, or register a new organization."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="py-3 px-4">Organization</th>
                    <th className="py-3 px-4">Admin</th>
                    <th className="py-3 px-4 text-right">Users</th>
                    <th className="py-3 px-4">Subscription</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((org) => {
                    const isSelected = selectedOrgId === org.id;
                    return (
                      <tr
                        key={org.id}
                        className={isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50'}
                      >
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900">{org.name}</p>
                          <p className="text-xs font-mono text-slate-500">
                            {org.code} · {org.organizationType}
                            {org.country ? ` · ${org.country}` : ''}
                          </p>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700">
                          {org.primaryAdmin?.email ?? 'Unassigned'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                          {org.userCount ?? 0}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 capitalize">
                          {org.subscriptionTier} · {org.subscriptionStatus.replace(/_/g, ' ')}
                        </td>
                        <td
                          className={`py-3 px-4 text-xs font-semibold ${statusTextClass(
                            org.status,
                          )}`}
                        >
                          {org.status}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void loadOrganizationDetails(org.id)}
                              className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
                            >
                              {isSelected ? 'Refreshing' : 'Manage'}
                            </button>
                            {org.status === 'ACTIVE' ? (
                              <button
                                type="button"
                                disabled={transitioningStatus}
                                onClick={() =>
                                  void handleStatusChange(
                                    org.id,
                                    'SUSPENDED',
                                    'Suspended by Super Admin',
                                  )
                                }
                                className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg whitespace-nowrap"
                              >
                                Suspend
                              </button>
                            ) : org.status === 'PENDING' ||
                              org.status === 'SUSPENDED' ||
                              org.status === 'INACTIVE' ? (
                              <button
                                type="button"
                                disabled={transitioningStatus}
                                onClick={() =>
                                  void handleStatusChange(
                                    org.id,
                                    'ACTIVE',
                                    'Activated by Super Admin',
                                  )
                                }
                                className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-emerald-700 bg-white border border-emerald-200 hover:bg-emerald-50 rounded-lg whitespace-nowrap"
                              >
                                Activate
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span className="font-mono tabular-nums">
                Page {data.page} of {data.totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!data.hasPreviousPage}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="min-h-[36px] px-3 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!data.hasNextPage}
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

      {/* Individual Organization Profile, Lifecycle, Admin Assignment & Audit History */}
      {selectedOrgId ? (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                {selectedProfile?.organization.name ?? 'Organization Profile'}
              </h2>
              {selectedProfile ? (
                <p className="text-xs font-mono text-slate-500 mt-0.5">
                  Code: {selectedProfile.organization.code} · ID #{selectedProfile.organization.id} · Status:{' '}
                  <span className={statusTextClass(selectedProfile.organization.status)}>
                    {selectedProfile.organization.status}
                  </span>
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {selectedProfile ? (
                <button
                  type="button"
                  onClick={() => setActiveOrganizationId(selectedProfile.organization.id)}
                  className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Switch Workspace Context
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setSelectedOrgId(null);
                  setSelectedProfile(null);
                }}
                className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-600 border border-slate-200 hover:bg-slate-50 rounded-lg"
              >
                Close
              </button>
            </div>
          </div>

          {detailError ? <ErrorState message={detailError} /> : null}

          {detailLoading || !selectedProfile ? (
            <LoadingState label="Loading organization profile..." rows={3} />
          ) : (
            <div className="space-y-8">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Edit Details */}
                <form
                  onSubmit={(e) => void handleSaveOrgDetails(e)}
                  className="space-y-4 border border-slate-200 rounded-xl p-5"
                >
                  <h3 className="text-sm font-semibold text-slate-900">
                    Edit Organization Details
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Name
                      </label>
                      <input
                        type="text"
                        required
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Contact email
                      </label>
                      <input
                        type="email"
                        value={editContactEmail}
                        onChange={(e) => setEditContactEmail(e.target.value)}
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Contact phone
                      </label>
                      <input
                        type="text"
                        value={editContactPhone}
                        onChange={(e) => setEditContactPhone(e.target.value)}
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Country
                      </label>
                      <input
                        type="text"
                        value={editCountry}
                        onChange={(e) => setEditCountry(e.target.value)}
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Type
                      </label>
                      <select
                        value={editType}
                        onChange={(e) =>
                          setEditType(e.target.value as OrganizationType)
                        }
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      >
                        {ORGANIZATION_TYPES.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Subscription reference (placeholder)
                      </label>
                      <input
                        type="text"
                        value={editSubRef}
                        onChange={(e) => setEditSubRef(e.target.value)}
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Address
                    </label>
                    <input
                      type="text"
                      value={editAddress}
                      onChange={(e) => setEditAddress(e.target.value)}
                      className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingEdit}
                      className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg"
                    >
                      {savingEdit ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </form>

                {/* Status Transitions & Admin Assignment */}
                <div className="space-y-5">
                  <div className="border border-slate-200 rounded-xl p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-slate-900">
                      Lifecycle Status Control
                    </h3>
                    <input
                      type="text"
                      value={statusReason}
                      onChange={(e) => setStatusReason(e.target.value)}
                      placeholder="Optional audit reason for status change..."
                      className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                    />
                    <div className="flex flex-wrap gap-2">
                      {STATUS_TRANSITION_MAP[selectedProfile.organization.status]
                        .length === 0 ? (
                        <p className="text-xs text-slate-500">
                          CLOSED is a terminal status and cannot transition further.
                        </p>
                      ) : (
                        STATUS_TRANSITION_MAP[
                          selectedProfile.organization.status
                        ].map((nextStatus) => (
                          <button
                            key={nextStatus}
                            type="button"
                            disabled={transitioningStatus}
                            onClick={() =>
                              void handleStatusChange(
                                selectedProfile.organization.id,
                                nextStatus,
                                statusReason,
                              )
                            }
                            className={`min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg border ${
                              nextStatus === 'ACTIVE'
                                ? 'border-emerald-300 text-emerald-800 hover:bg-emerald-50'
                                : nextStatus === 'SUSPENDED' ||
                                    nextStatus === 'CLOSED'
                                  ? 'border-red-300 text-red-800 hover:bg-red-50'
                                  : 'border-slate-300 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            Set {nextStatus}
                          </button>
                        ))
                      )}
                    </div>
                  </div>

                  <form
                    onSubmit={(e) => void handleAssignAdmin(e)}
                    className="border border-slate-200 rounded-xl p-5 space-y-3"
                  >
                    <h3 className="text-sm font-semibold text-slate-900">
                      Assign Organization Admin
                    </h3>
                    <p className="text-xs text-slate-500">
                      Current primary admin:{' '}
                      <span className="font-medium text-slate-800">
                        {selectedProfile.primaryAdmin?.email ?? 'None'}
                      </span>
                    </p>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="email"
                        required
                        value={assignAdminEmail}
                        onChange={(e) => setAssignAdminEmail(e.target.value)}
                        placeholder="existing.user@domain.org"
                        className="flex-1 min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      />
                      <button
                        type="submit"
                        disabled={assigningAdmin}
                        className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg whitespace-nowrap"
                      >
                        {assigningAdmin ? 'Assigning...' : 'Assign Admin'}
                      </button>
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={makePrimaryAdmin}
                        onChange={(e) => setMakePrimaryAdmin(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-300"
                      />
                      <span>Set as primary Organization Admin</span>
                    </label>
                  </form>
                </div>
              </div>

              {/* Members & Organization Audit History */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">
                      Organization Members
                    </h3>
                    <span className="text-xs font-mono tabular-nums text-slate-500">
                      {selectedProfile.userCount} active
                    </span>
                  </div>
                  {selectedMembers.length === 0 ? (
                    <p className="p-4 text-xs text-slate-500">
                      No assigned members yet.
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-100 text-xs">
                      {selectedMembers.map((m) => (
                        <li
                          key={m.membershipId}
                          className="px-4 py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 truncate">
                              {m.email}
                            </p>
                            <p className="text-slate-500 truncate">
                              {m.displayName || 'No display name'}
                            </p>
                          </div>
                          <span className="font-mono text-slate-700 shrink-0">
                            {m.memberRole}
                            {m.isPrimaryAdmin ? ' (primary)' : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
                    <h3 className="text-sm font-semibold text-slate-900">
                      Organization Audit History
                    </h3>
                  </div>
                  {selectedAuditEvents.length === 0 ? (
                    <p className="p-4 text-xs text-slate-500">
                      No organization audit events recorded yet.
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-100 text-xs">
                      {selectedAuditEvents.map((ev) => (
                        <li key={ev.id} className="px-4 py-2.5 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-medium text-slate-900">
                              {ev.action}
                            </span>
                            <span
                              className={
                                ev.result === 'denied'
                                  ? 'text-red-700 font-medium'
                                  : 'text-emerald-700 font-medium'
                              }
                            >
                              {ev.result}
                            </span>
                          </div>
                          <p className="text-slate-500 font-mono tabular-nums">
                            {ev.actorEmail ?? ev.actorRole ?? 'system'} ·{' '}
                            {new Date(ev.createdAt).toLocaleString()}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
