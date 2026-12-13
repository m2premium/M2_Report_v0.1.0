import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  OrganizationAuditEventRecord,
  PaginatedResult,
} from '../../shared/types/common.ts';
import type {
  Organization,
  OrganizationAdminSummary,
  OrganizationMemberRecord,
  OrganizationProfileDetails,
  OrganizationStatus,
  OrganizationType,
  RegistrationNotificationRecord,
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

function toPrefix(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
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
  const [orgPrefix, setOrgPrefix] = useState('');
  const [orgPrefixEdited, setOrgPrefixEdited] = useState(false);
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [country, setCountry] = useState('');
  const [address, setAddress] = useState('');
  const [organizationType, setOrganizationType] =
    useState<OrganizationType>('enterprise');
  const [initialStatus, setInitialStatus] = useState<'ACTIVE' | 'PENDING'>('ACTIVE');
  const [createInitialAdmin, setCreateInitialAdmin] = useState(true);
  const [initialAdminEmail, setInitialAdminEmail] = useState(
    principal?.email ?? '',
  );
  const [initialAdminName, setInitialAdminName] = useState('');
  const [initialAdminLoginId, setInitialAdminLoginId] = useState('');
  const [adminOnboardingMode, setAdminOnboardingMode] = useState<
    'activation_invite' | 'temp_password'
  >('activation_invite');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [provisionedCredentials, setProvisionedCredentials] = useState<{
    orgName: string;
    orgUid: string | null;
    adminEmail: string;
    adminLoginId: string | null;
    adminUid: string | null;
    temporaryPassword: string | null;
    rawInviteToken: string | null;
    activationRequired: boolean;
    notificationStatus: string | null;
    notificationError: string | null;
    requiresEmailConfig: boolean;
  } | null>(null);

  // Registration Notification Engine state
  const [notifications, setNotifications] = useState<
    RegistrationNotificationRecord[]
  >([]);
  const [emailProviderConfigured, setEmailProviderConfigured] = useState(false);
  const [resendingId, setResendingId] = useState<string | null>(null);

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
  const [editOrgPrefix, setEditOrgPrefix] = useState('');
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

      const [response, notifRes] = await Promise.all([
        apiClient.get<PaginatedResult<Organization>>(
          `/organizations?${params.toString()}`,
        ),
        apiClient
          .get<{
            items: RegistrationNotificationRecord[];
            isEmailProviderConfigured: boolean;
          }>('/admin/notifications/registration')
          .catch(() => null),
      ]);
      setData(response.data);
      if (notifRes) {
        setNotifications(notifRes.data.items);
        setEmailProviderConfigured(notifRes.data.isEmailProviderConfigured);
      }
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

  const handleResendNotification = async (notificationId: string) => {
    setError(null);
    setSuccessMessage(null);
    setResendingId(notificationId);
    try {
      const res = await apiClient.post<{
        notification: RegistrationNotificationRecord;
      }>(`/admin/notifications/registration/${notificationId}/resend`, {});
      setSuccessMessage(
        res.data.notification.status === 'SENT'
          ? 'Notification delivery succeeded.'
          : res.data.notification.errorMessage ||
              'Notification re-attempted (email provider unconfigured).',
      );
      await loadOrganizations();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to resend notification.',
      );
    } finally {
      setResendingId(null);
    }
  };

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
        setEditOrgPrefix(prof.organization.orgPrefix ?? '');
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
    if (!codeEdited) {
      const derivedCode = toCode(value);
      setCode(derivedCode);
      if (!orgPrefixEdited) setOrgPrefix(toPrefix(derivedCode));
    } else if (!orgPrefixEdited) {
      setOrgPrefix(toPrefix(value));
    }
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    setSuccessMessage(null);
    setProvisionedCredentials(null);

    const trimmedName = name.trim();
    const normalizedCode = code.trim().toUpperCase();
    const normalizedPrefix = toPrefix(orgPrefix || normalizedCode);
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
    if (normalizedPrefix.length < 2 || normalizedPrefix.length > 8) {
      setFormError('Organization UID prefix must be 2 to 8 alphanumeric characters.');
      return;
    }
    if (!contactEmail.trim() || !contactEmail.includes('@')) {
      setFormError('A valid contact email is required.');
      return;
    }
    if (
      createInitialAdmin &&
      adminOnboardingMode === 'activation_invite' &&
      (!initialAdminEmail.trim() || !initialAdminEmail.includes('@'))
    ) {
      setFormError(
        'A valid Company Admin email address is required to send an activation link.',
      );
      return;
    }

    const useTempPassword =
      createInitialAdmin && adminOnboardingMode === 'temp_password';
    const useActivationInvite =
      createInitialAdmin && adminOnboardingMode === 'activation_invite';

    setSubmitting(true);
    try {
      const created = await apiClient.post<{
        organization: Organization;
        primaryAdmin: OrganizationAdminSummary;
        temporaryPassword?: string;
        rawInviteToken?: string;
        activationRequired?: boolean;
        notifications?: {
          organization?: RegistrationNotificationRecord | null;
          companyAdmin?: RegistrationNotificationRecord | null;
        };
      }>('/organizations', {
        name: trimmedName,
        code: normalizedCode,
        orgPrefix: normalizedPrefix,
        slug: trimmedSlug || undefined,
        contactEmail: contactEmail.trim(),
        contactPhone: contactPhone.trim() || null,
        country: country.trim() || null,
        address: address.trim() || null,
        organizationType,
        initialStatus,
        createInitialAdmin,
        initialAdminEmail: initialAdminEmail.trim() || undefined,
        initialAdminName: createInitialAdmin
          ? initialAdminName.trim() || undefined
          : undefined,
        initialAdminLoginId: createInitialAdmin
          ? initialAdminLoginId.trim() || undefined
          : undefined,
        issueTemporaryPassword: useTempPassword,
        sendActivationInvite: useActivationInvite,
      });

      const adminNotif = created.data.notifications?.companyAdmin ?? null;
      if (
        created.data.temporaryPassword ||
        created.data.rawInviteToken ||
        created.data.organization.orgUid
      ) {
        setProvisionedCredentials({
          orgName: created.data.organization.name,
          orgUid: created.data.organization.orgUid ?? null,
          adminEmail: created.data.primaryAdmin.email,
          adminLoginId: created.data.primaryAdmin.loginId ?? null,
          adminUid: created.data.primaryAdmin.assignedUid ?? null,
          temporaryPassword: created.data.temporaryPassword ?? null,
          rawInviteToken: created.data.rawInviteToken ?? null,
          activationRequired: Boolean(created.data.activationRequired),
          notificationStatus: adminNotif?.status ?? null,
          notificationError: adminNotif?.errorMessage ?? null,
          requiresEmailConfig: Boolean(adminNotif?.requiresConfiguration),
        });
      }

      setName('');
      setCode('');
      setCodeEdited(false);
      setOrgPrefix('');
      setOrgPrefixEdited(false);
      setSlug('');
      setSlugEdited(false);
      setContactEmail('');
      setContactPhone('');
      setCountry('');
      setAddress('');
      setInitialAdminName('');
      setInitialAdminLoginId('');
      setShowCreateForm(false);
      setSuccessMessage(
        `Organization "${created.data.organization.name}" (${created.data.organization.orgUid ?? created.data.organization.code}) registered.`,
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
        orgPrefix: toPrefix(editOrgPrefix) || undefined,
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
        `Assigned ${res.data.member.email} as Team Admin.`,
      );
      await refreshSession();
      await loadOrganizations();
      await loadOrganizationDetails(selectedOrgId);
    } catch (err) {
      setDetailError(
        err instanceof Error
          ? err.message
          : 'Unable to assign Team Admin.',
      );
    } finally {
      setAssigningAdmin(false);
    }
  };

  return (
    <div className="space-y-6">
      <header className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            Organizations Governance
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-blue-100">
            Register organizations, manage statuses, assign Team Admins, and review activity history.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          className="min-h-[44px] px-4 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          {showCreateForm ? 'Close Registration Form' : 'Register Organization'}
        </button>
      </header>

      {successMessage ? (
        <SuccessBanner
          message={successMessage}
          onDismiss={() => setSuccessMessage(null)}
        />
      ) : null}

      {provisionedCredentials ? (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-3">
            <p className="font-semibold text-blue-950 text-sm">
              Provisioned Organization & Initial Company Admin Identifiers
            </p>
            <button
              type="button"
              onClick={() => setProvisionedCredentials(null)}
              className="px-2.5 py-1 text-xs font-medium text-blue-900 bg-white border border-blue-200 rounded-md"
            >
              Dismiss
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono">
            <p className="bg-white border border-blue-100 rounded-lg p-2">
              Org UID: <span className="font-bold">{provisionedCredentials.orgUid ?? 'Assigned'}</span>
            </p>
            <p className="bg-white border border-blue-100 rounded-lg p-2">
              Admin UID: <span className="font-bold">{provisionedCredentials.adminUid ?? 'Assigned'}</span>
            </p>
            <p className="bg-white border border-blue-100 rounded-lg p-2">
              Login ID: <span className="font-bold">{provisionedCredentials.adminLoginId ?? provisionedCredentials.adminEmail}</span>
            </p>
          </div>
          {provisionedCredentials.temporaryPassword ? (
            <p className="bg-white border border-blue-200 rounded-lg p-2.5 font-mono text-slate-900">
              One-Time Temporary Password: <span className="font-bold select-all">{provisionedCredentials.temporaryPassword}</span>{' '}
              <span className="font-sans text-slate-600">(must be changed on first login; never stored or emailed in plaintext)</span>
            </p>
          ) : null}
          {provisionedCredentials.rawInviteToken ? (
            <div className="bg-white border border-blue-200 rounded-lg p-2.5 space-y-1.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="font-semibold text-blue-950">
                  Single-Use Activation Link (Pending Activation)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const url = `${window.location.origin}/activate?token=${encodeURIComponent(provisionedCredentials.rawInviteToken!)}`;
                    void navigator.clipboard?.writeText(url).catch(() => undefined);
                    setSuccessMessage('Activation link copied to clipboard.');
                  }}
                  className="px-2.5 py-1 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100"
                >
                  Copy Activation URL
                </button>
              </div>
              <p className="font-mono text-[11px] break-all text-slate-800 select-all">
                {`${window.location.origin}/activate?token=${encodeURIComponent(provisionedCredentials.rawInviteToken)}`}
              </p>
            </div>
          ) : null}
          {provisionedCredentials.requiresEmailConfig ||
          provisionedCredentials.notificationStatus === 'FAILED' ? (
            <p className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-amber-900 font-medium">
              Email delivery requires SMTP / provider configuration:{' '}
              {provisionedCredentials.notificationError ??
                'Activation notification recorded as FAILED until an email provider is configured.'}
            </p>
          ) : null}
        </div>
      ) : null}

      {showCreateForm ? (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900">
            Register New Organization
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Server automatically generates collision-resistant organization & Company Admin UIDs (e.g. CRC-001-M2, CRC-002-M2).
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
                placeholder="Clinical Research Centre"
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
                  const next = e.target.value.toUpperCase();
                  setCodeEdited(true);
                  setCode(next);
                  if (!orgPrefixEdited) setOrgPrefix(toPrefix(next));
                }}
                placeholder="CRC"
                className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <div>
              <label
                htmlFor="org-prefix-input"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Approved UID Prefix ({orgPrefix ? `${toPrefix(orgPrefix)}-001-M2` : 'e.g. CRC-001-M2'})
              </label>
              <input
                id="org-prefix-input"
                type="text"
                maxLength={8}
                value={orgPrefix}
                onChange={(e) => {
                  setOrgPrefixEdited(true);
                  setOrgPrefix(toPrefix(e.target.value));
                }}
                placeholder="CRC"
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
                placeholder="clinical-research-centre"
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

            <div className="sm:col-span-2 lg:col-span-3 border-t border-slate-200 pt-4 space-y-3">
              <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createInitialAdmin}
                  onChange={(e) => setCreateInitialAdmin(e.target.checked)}
                />
                <span>Provision new initial Company Admin (Team Admin) with auto UID</span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label
                    htmlFor="org-initial-admin"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Initial Company Admin email
                  </label>
                  <input
                    id="org-initial-admin"
                    type="email"
                    value={initialAdminEmail}
                    onChange={(e) => setInitialAdminEmail(e.target.value)}
                    placeholder="admin@organization.org"
                    className="w-full min-h-[40px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
                {createInitialAdmin ? (
                  <>
                    <div>
                      <label
                        htmlFor="org-initial-admin-name"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Admin full name
                      </label>
                      <input
                        id="org-initial-admin-name"
                        type="text"
                        value={initialAdminName}
                        onChange={(e) => setInitialAdminName(e.target.value)}
                        placeholder="Company Admin"
                        className="w-full min-h-[40px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                      <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Approved UID Prefix (2-8 chars, locked once members exist)
                      </label>
                      <input
                        type="text"
                        maxLength={8}
                        value={editOrgPrefix}
                        onChange={(e) => setEditOrgPrefix(toPrefix(e.target.value))}
                        placeholder="CRC"
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                    <div>
                      <label
                        htmlFor="org-initial-admin-login"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Login ID (optional — defaults to UID)
                      </label>
                      <input
                        id="org-initial-admin-login"
                        type="text"
                        value={initialAdminLoginId}
                        onChange={(e) => setInitialAdminLoginId(e.target.value)}
                        placeholder="Auto from UID"
                        className="w-full min-h-[40px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>
                  </>
                ) : null}
              </div>

              {createInitialAdmin ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <label className="flex items-start gap-2 text-xs text-slate-800 cursor-pointer p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                    <input
                      type="radio"
                      name="org-admin-onboarding-mode"
                      checked={adminOnboardingMode === 'activation_invite'}
                      onChange={() => setAdminOnboardingMode('activation_invite')}
                      className="mt-0.5"
                    />
                    <span>
                      <strong>Send Activation Link (Recommended)</strong> —
                      Creates account in Pending Activation state, sends UID &amp;
                      single-use password setup link; zero plaintext passwords.
                    </span>
                  </label>
                  <label className="flex items-start gap-2 text-xs text-slate-800 cursor-pointer p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                    <input
                      type="radio"
                      name="org-admin-onboarding-mode"
                      checked={adminOnboardingMode === 'temp_password'}
                      onChange={() => setAdminOnboardingMode('temp_password')}
                      className="mt-0.5"
                    />
                    <span>
                      <strong>Issue Temporary Password</strong> — Generates
                      one-time CSPRNG password requiring change on first login.
                    </span>
                  </label>
                </div>
              ) : null}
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
                            {org.orgUid ? `${org.orgUid} · ` : ''}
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
                  {selectedProfile.organization.orgUid ? `UID: ${selectedProfile.organization.orgUid} · ` : ''}
                  Code: {selectedProfile.organization.code} · Status:{' '}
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
                        Subscription reference
                      </label>
                      <input
                        type="text"
                        value={editSubRef}
                        onChange={(e) => setEditSubRef(e.target.value)}
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Approved UID Prefix (2-8 chars, locked once members exist)
                      </label>
                      <input
                        type="text"
                        maxLength={8}
                        value={editOrgPrefix}
                        onChange={(e) => setEditOrgPrefix(toPrefix(e.target.value))}
                        placeholder="CRC"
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
                      Assign Team Admin
                    </h3>
                    <p className="text-xs text-slate-500">
                      Current primary Team Admin:{' '}
                      <span className="font-medium text-slate-800">
                        {selectedProfile.primaryAdmin?.loginId ||
                          selectedProfile.primaryAdmin?.email ||
                          'None'}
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
                      <span>Set as primary Team Admin</span>
                    </label>
                  </form>
                </div>
              </div>

              {/* Members & Organization Audit History */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="m2-blue-card border-[1.5px] rounded-xl overflow-hidden">
                  <div className="m2-gradient-section-header px-4 py-3 flex items-center justify-between">
                    <h3 className="text-sm font-bold">
                      Organization Members
                    </h3>
                    <span className="text-xs font-mono tabular-nums font-semibold">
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
                              {m.loginId || m.email}
                            </p>
                            <p className="text-slate-500 truncate">
                              {m.displayName || m.email}
                            </p>
                          </div>
                          <span className="text-slate-700 font-medium shrink-0">
                            {m.memberRole === 'org_admin' ? 'Team Admin' : 'User'}
                            {m.isPrimaryAdmin ? ' (primary)' : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="m2-blue-card border-[1.5px] rounded-xl overflow-hidden">
                  <div className="m2-gradient-section-header px-4 py-3">
                    <h3 className="text-sm font-bold">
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

      {/* Centralized Registration Notification Engine Audit & Delivery Control */}
      <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
        <div className="m2-gradient-section-header px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold">
              Registration Notification Engine
            </h2>
            <p className="text-xs opacity-90">
              Audited onboarding, activation, first login, and password change lifecycle events.
            </p>
          </div>
          <span
            className={`px-2.5 py-1 text-xs font-mono font-semibold rounded border ${
              emailProviderConfigured
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            {emailProviderConfigured
              ? 'Email Provider Configured'
              : 'Email Provider Configuration Required'}
          </span>
        </div>

        {notifications.length === 0 ? (
          <p className="p-5 text-xs text-slate-600">
            No registration notifications recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-600">
                  <th className="py-2.5 px-4">Event / Recipient</th>
                  <th className="py-2.5 px-4">Assigned UID</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Diagnostic</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {notifications.slice(0, 20).map((n) => (
                  <tr key={n.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <p className="font-semibold text-slate-900">
                        {n.eventType}
                      </p>
                      <p className="text-slate-500">{n.recipientEmail}</p>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-800">
                      {n.assignedUid ?? '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono font-semibold">
                      <span
                        className={
                          n.status === 'SENT' || n.status === 'COMPLETED'
                            ? 'text-emerald-700'
                            : n.status === 'FAILED' || n.status === 'EXPIRED'
                              ? 'text-red-700'
                              : 'text-amber-700'
                        }
                      >
                        {n.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 max-w-xs truncate">
                      {n.errorMessage ?? n.providerMessageId ?? n.providerCode ?? '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      {n.status === 'FAILED' || n.status === 'EXPIRED' ? (
                        <button
                          type="button"
                          disabled={resendingId === n.id}
                          onClick={() => void handleResendNotification(n.id)}
                          className="min-h-[32px] px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 rounded-md hover:bg-blue-50 disabled:opacity-50"
                        >
                          {resendingId === n.id ? 'Retrying...' : 'Resend'}
                        </button>
                      ) : (
                        <span className="text-slate-400">#{n.attemptCount}</span>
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
