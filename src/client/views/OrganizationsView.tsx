import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { NIGERIA_STATES_AND_LGAS } from '../../shared/data/nigeriaLgas.ts';
import type { LgaBoundarySummary } from '../../shared/types/attendanceGps.ts';
import type {
  OrganizationAuditEventRecord,
  PaginatedResult,
} from '../../shared/types/common.ts';
import type {
  EligibleAdminCandidate,
  Organization,
  OrganizationAdminSummary,
  OrganizationDeleteImpact,
  OrganizationMemberRecord,
  OrganizationProfileDetails,
  OrganizationStatus,
  OrganizationType,
  RegistrationNotificationRecord,
  ResetOrganizationAdminCredentialsResult,
} from '../../shared/types/tenant.ts';
import { AdminDirectSubscriptionModal } from '../components/AdminDirectSubscriptionModal.tsx';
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
  const [stateFilter, setStateFilter] = useState<string>('ALL');

  const [data, setData] = useState<PaginatedResult<Organization> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Nigerian Work LGA directory & boundary status
  const [lgaDirectory, setLgaDirectory] = useState<LgaBoundarySummary[]>([]);
  const [lgaDirectoryLoaded, setLgaDirectoryLoaded] = useState(false);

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
  const [country, setCountry] = useState('Nigeria');
  const [stateName, setStateName] = useState('');
  const [lgaName, setLgaName] = useState('');
  const [address, setAddress] = useState('');
  const [organizationType, setOrganizationType] =
    useState<OrganizationType>('enterprise');
  const [subscriptionReference, setSubscriptionReference] = useState('');
  const [workStateFilter, setWorkStateFilter] = useState('');
  const [assignedWorkLgaCode, setAssignedWorkLgaCode] = useState('');
  const [requireBoundaryConfigured, setRequireBoundaryConfigured] =
    useState(false);
  const [initialStatus, setInitialStatus] = useState<'ACTIVE' | 'PENDING'>('ACTIVE');
  const [createInitialAdmin, setCreateInitialAdmin] = useState(true);
  const [initialAdminEmail, setInitialAdminEmail] = useState('');
  const [initialAdminName, setInitialAdminName] = useState('');
  const [initialAdminLoginId, setInitialAdminLoginId] = useState('');
  const [existingAdminUserId, setExistingAdminUserId] = useState('');
  const [adminOnboardingMode, setAdminOnboardingMode] = useState<
    'standard_initial' | 'temp_password' | 'activation_invite'
  >('standard_initial');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [provisionedCredentials, setProvisionedCredentials] = useState<{
    orgName: string;
    orgUid: string | null;
    orgEmail: string | null;
    adminEmail: string;
    adminLoginId: string | null;
    adminUid: string | null;
    initialPassword: string | null;
    optionalPasswordChange: boolean;
    rawInviteToken: string | null;
    activationRequired: boolean;
    workLgaLabel: string | null;
    workLgaGeofenceConfigured: boolean;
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
  const inspectorRef = useRef<HTMLElement | null>(null);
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

  // Credential visibility, clipboard feedback & reset controls
  const [revealedOrgIds, setRevealedOrgIds] = useState<Record<string, boolean>>({});
  const [copiedBadgeKey, setCopiedBadgeKey] = useState<string | null>(null);
  const [resettingCredentialOrgId, setResettingCredentialOrgId] = useState<string | null>(null);
  const [showCustomPasswordReset, setShowCustomPasswordReset] = useState(false);
  const [customResetPassword, setCustomResetPassword] = useState('');

  // Edit profile state in inspector
  const [editName, setEditName] = useState('');
  const [editContactEmail, setEditContactEmail] = useState('');
  const [editSyncAdminEmail, setEditSyncAdminEmail] = useState(true);
  const [editEmailReason, setEditEmailReason] = useState('');
  const [editContactPhone, setEditContactPhone] = useState('');
  const [editCountry, setEditCountry] = useState('');
  const [editStateName, setEditStateName] = useState('');
  const [editLgaName, setEditLgaName] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editType, setEditType] = useState<OrganizationType>('enterprise');
  const [editSubRef, setEditSubRef] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Work LGA management in inspector
  const [editWorkState, setEditWorkState] = useState('');
  const [editWorkLgaCode, setEditWorkLgaCode] = useState('');
  const [savingWorkLga, setSavingWorkLga] = useState(false);

  // Audited email correction modal/panel
  const [showEmailCorrection, setShowEmailCorrection] = useState(false);
  const [correctionNewEmail, setCorrectionNewEmail] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [correctionSyncAdmin, setCorrectionSyncAdmin] = useState(true);
  const [savingEmailCorrection, setSavingEmailCorrection] = useState(false);

  // Status transition & Eligible Team Admin search/assignment in inspector
  const [statusReason, setStatusReason] = useState('');
  const [transitioningStatus, setTransitioningStatus] = useState(false);
  const [adminCandidateSearch, setAdminCandidateSearch] = useState('');
  const [eligibleCandidates, setEligibleCandidates] = useState<
    readonly EligibleAdminCandidate[]
  >([]);
  const [selectedCandidateId, setSelectedCandidateId] = useState('');
  const [assignAdminEmail, setAssignAdminEmail] = useState('');
  const [makePrimaryAdmin, setMakePrimaryAdmin] = useState(true);
  const [assigningAdmin, setAssigningAdmin] = useState(false);

  // Safe Delete / Archival Modal state
  const [deleteTargetOrg, setDeleteTargetOrg] = useState<Organization | null>(
    null,
  );
  const [deleteImpact, setDeleteImpact] =
    useState<OrganizationDeleteImpact | null>(null);
  const [deleteImpactLoading, setDeleteImpactLoading] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [forceDeleteConfirmed, setForceDeleteConfirmed] = useState(false);
  const [executingDeleteAction, setExecutingDeleteAction] = useState(false);
  const [deleteModalError, setDeleteModalError] = useState<string | null>(null);

  // Manual subscription Renew / Change Plan modal state
  const [subActionTarget, setSubActionTarget] = useState<{
    organization: Organization;
    actionType: 'RENEWAL' | 'CHANGE_PLAN';
  } | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery);
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const loadWorkLgaDirectory = useCallback(async () => {
    if (lgaDirectoryLoaded) return;
    try {
      const res = await apiClient.get<{
        lgas: LgaBoundarySummary[];
        configuredCount: number;
        totalNigerianLgaCount: number;
      }>('/organizations/work-lga-directory');
      const items = Array.isArray(res.data)
        ? res.data
        : Array.isArray(res.data?.lgas)
          ? res.data.lgas
          : [];
      if (items.length > 0) {
        setLgaDirectory(items);
        setLgaDirectoryLoaded(true);
      }
    } catch {
      // Non-fatal; fallback to static state/LGA list when needed
    }
  }, [apiClient, lgaDirectoryLoaded]);

  useEffect(() => {
    if (showCreateForm || selectedOrgId) {
      void loadWorkLgaDirectory();
    }
  }, [showCreateForm, selectedOrgId, loadWorkLgaDirectory]);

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
      if (stateFilter !== 'ALL') params.set('stateName', stateFilter);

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
  }, [apiClient, page, debouncedQuery, statusFilter, typeFilter, stateFilter]);

  useEffect(() => {
    void loadOrganizations();
  }, [loadOrganizations]);

  const loadEligibleCandidates = useCallback(
    async (query: string, orgId?: string) => {
      try {
        const params = new URLSearchParams({ limit: '15' });
        if (query.trim()) params.set('q', query.trim());
        if (orgId) params.set('organizationId', orgId);
        const res = await apiClient.get<{ items: EligibleAdminCandidate[] }>(
          `/admin/users/eligible?${params.toString()}`,
        );
        setEligibleCandidates(res.data.items);
      } catch {
        setEligibleCandidates([]);
      }
    },
    [apiClient],
  );

  useEffect(() => {
    if (!showCreateForm && !selectedOrgId) return;
    const timer = window.setTimeout(() => {
      void loadEligibleCandidates(
        adminCandidateSearch,
        selectedOrgId ?? undefined,
      );
    }, 180);
    return () => window.clearTimeout(timer);
  }, [showCreateForm, selectedOrgId, adminCandidateSearch, loadEligibleCandidates]);

  const lgaByCode = useMemo(() => {
    const map = new Map<string, LgaBoundarySummary>();
    for (const entry of lgaDirectory) {
      map.set(entry.lgaCode, entry);
    }
    return map;
  }, [lgaDirectory]);

  const workLgaOptionsForCreate = useMemo(() => {
    if (!workStateFilter) return lgaDirectory;
    return lgaDirectory.filter((l) => l.stateName === workStateFilter);
  }, [lgaDirectory, workStateFilter]);

  const workLgaOptionsForEdit = useMemo(() => {
    if (!editWorkState) return lgaDirectory;
    return lgaDirectory.filter((l) => l.stateName === editWorkState);
  }, [lgaDirectory, editWorkState]);

  const selectedCreateWorkLga = assignedWorkLgaCode
    ? lgaByCode.get(assignedWorkLgaCode) ?? null
    : null;

  const selectedEditWorkLga = editWorkLgaCode
    ? lgaByCode.get(editWorkLgaCode) ?? null
    : null;

  const stateLgaOptionsForCreate = useMemo(() => {
    const match = NIGERIA_STATES_AND_LGAS.find((s) => s.stateName === stateName);
    return match ? match.lgas : [];
  }, [stateName]);

  const stateLgaOptionsForEdit = useMemo(() => {
    const match = NIGERIA_STATES_AND_LGAS.find(
      (s) => s.stateName === editStateName,
    );
    return match ? match.lgas : [];
  }, [editStateName]);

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

  const copyWithFeedback = useCallback(
    async (key: string, text: string, label: string) => {
      try {
        await navigator.clipboard?.writeText(text);
        setCopiedBadgeKey(key);
        setSuccessMessage(`${label} copied to clipboard.`);
        window.setTimeout(() => {
          setCopiedBadgeKey((prev) => (prev === key ? null : prev));
        }, 2000);
      } catch {
        setError('Unable to access clipboard. Please select and copy manually.');
      }
    },
    [],
  );

  const buildOrgLoginSlip = useCallback((org: Organization, explicitPassword?: string | null) => {
    const uid = org.orgUid ?? org.code;
    const email = org.contactEmail ?? org.primaryAdmin?.email ?? '';
    const pwd =
      explicitPassword ??
      (org.primaryAdmin?.usesDefaultPassword
        ? org.primaryAdmin.defaultPassword ?? '123456'
        : null);
    const loginUrl =
      typeof window !== 'undefined' ? `${window.location.origin}/login` : '/login';
    const lines = [
      `Organization: ${org.name}`,
      `Organization UID (Login ID & Server Username): ${uid}`,
      `Organization Email (Record Only): ${email || 'Not set'}`,
      pwd
        ? `Password (Login & Server Password): ${pwd}`
        : org.primaryAdmin?.isProtectedSuperAdmin
          ? 'Password: Protected Super Admin account (sign in via Super Admin portal)'
          : 'Password: Custom password set (use Reset to 123456 if forgotten)',
      `Sign-In Link: ${loginUrl}`,
    ];
    return lines.join('\n');
  }, []);

  const loadOrganizationDetails = useCallback(
    async (orgId: string, scrollIntoView = false) => {
      setSelectedOrgId(orgId);
      setDetailLoading(true);
      setDetailError(null);
      setShowEmailCorrection(false);
      setShowCustomPasswordReset(false);
      setCustomResetPassword('');
      setCorrectionNewEmail('');
      setCorrectionReason('');
      if (scrollIntoView) {
        window.requestAnimationFrame(() => {
          inspectorRef.current?.scrollIntoView({
            behavior: 'smooth',
            block: 'start',
          });
        });
      }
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
        setEditEmailReason('');
        setEditContactPhone(prof.organization.contactPhone ?? '');
        setEditCountry(prof.organization.country ?? '');
        setEditStateName(prof.organization.stateName ?? '');
        setEditLgaName(prof.organization.lgaName ?? '');
        setEditAddress(prof.organization.address ?? '');
        setEditType(prof.organization.organizationType);
        setEditSubRef(prof.organization.subscriptionReference ?? '');
        setEditWorkState(prof.organization.assignedWorkStateName ?? '');
        setEditWorkLgaCode(prof.organization.assignedWorkLgaCode ?? '');
        setSelectedCandidateId('');
        setAssignAdminEmail('');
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
      setFormError(
        'Approved UID prefix must be 2 to 8 uppercase letters or numbers.',
      );
      return;
    }
    if (!contactEmail.trim() || !contactEmail.includes('@')) {
      setFormError('A valid organization email address is required.');
      return;
    }
    if (!assignedWorkLgaCode) {
      setFormError(
        'Please select an Assigned Work LGA from the Nigerian LGA registry.',
      );
      return;
    }
    if (
      createInitialAdmin &&
      adminOnboardingMode === 'activation_invite' &&
      !(initialAdminEmail.trim() || contactEmail.trim()).includes('@')
    ) {
      setFormError(
        'A valid Team Admin email address is required to generate an activation link.',
      );
      return;
    }

    const useTempPassword =
      createInitialAdmin && adminOnboardingMode === 'temp_password';
    const useActivationInvite =
      createInitialAdmin && adminOnboardingMode === 'activation_invite';
    const useOptionalInitialChange =
      createInitialAdmin && adminOnboardingMode === 'standard_initial';

    setSubmitting(true);
    try {
      const created = await apiClient.post<{
        organization: Organization;
        primaryAdmin: OrganizationAdminSummary;
        initialPassword?: string;
        temporaryPassword?: string;
        optionalPasswordChange?: boolean;
        rawInviteToken?: string;
        activationRequired?: boolean;
        workLgaGeofenceConfigured?: boolean;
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
        stateName: stateName.trim() || null,
        lgaName: lgaName.trim() || null,
        address: address.trim() || null,
        assignedWorkLgaCode: assignedWorkLgaCode || null,
        requireBoundaryConfigured,
        organizationType,
        subscriptionReference: subscriptionReference.trim() || null,
        initialStatus,
        createInitialAdmin,
        initialAdminUserId:
          !createInitialAdmin && existingAdminUserId
            ? Number(existingAdminUserId)
            : undefined,
        initialAdminEmail:
          initialAdminEmail.trim() || contactEmail.trim() || undefined,
        initialAdminName: createInitialAdmin
          ? initialAdminName.trim() || undefined
          : undefined,
        initialAdminLoginId: createInitialAdmin
          ? initialAdminLoginId.trim() || undefined
          : undefined,
        issueTemporaryPassword: useTempPassword,
        optionalInitialPasswordChange: useOptionalInitialChange,
        sendActivationInvite: useActivationInvite,
      });

      const adminNotif = created.data.notifications?.companyAdmin ?? null;
      const issuedPwd =
        created.data.initialPassword ?? created.data.temporaryPassword ?? null;
      const org = created.data.organization;
      setProvisionedCredentials({
        orgName: org.name,
        orgUid: org.orgUid ?? null,
        orgEmail: org.contactEmail ?? null,
        adminEmail: created.data.primaryAdmin.email,
        adminLoginId: created.data.primaryAdmin.loginId ?? null,
        adminUid: created.data.primaryAdmin.assignedUid ?? null,
        initialPassword: issuedPwd,
        optionalPasswordChange: Boolean(created.data.optionalPasswordChange),
        rawInviteToken: created.data.rawInviteToken ?? null,
        activationRequired: Boolean(created.data.activationRequired),
        workLgaLabel: org.assignedWorkLgaName
          ? `${org.assignedWorkLgaName}${org.assignedWorkStateName ? `, ${org.assignedWorkStateName}` : ''}`
          : null,
        workLgaGeofenceConfigured: Boolean(
          created.data.workLgaGeofenceConfigured ?? org.geofenceConfigured,
        ),
        notificationStatus: adminNotif?.status ?? null,
        notificationError: adminNotif?.errorMessage ?? null,
        requiresEmailConfig: Boolean(adminNotif?.requiresConfiguration),
      });

      setName('');
      setCode('');
      setCodeEdited(false);
      setOrgPrefix('');
      setOrgPrefixEdited(false);
      setSlug('');
      setSlugEdited(false);
      setContactEmail('');
      setContactPhone('');
      setStateName('');
      setLgaName('');
      setAddress('');
      setSubscriptionReference('');
      setWorkStateFilter('');
      setAssignedWorkLgaCode('');
      setRequireBoundaryConfigured(false);
      setInitialAdminEmail('');
      setInitialAdminName('');
      setInitialAdminLoginId('');
      setExistingAdminUserId('');
      setShowCreateForm(false);
      setSuccessMessage(
        `Organization "${org.name}" registered with permanent UID ${org.orgUid ?? org.code}.`,
      );
      setActiveOrganizationId(org.id);
      await refreshSession();
      await loadOrganizations();
      await loadOrganizationDetails(org.id);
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
    if (!selectedOrgId || !selectedProfile) return;
    setDetailError(null);
    setSuccessMessage(null);
    setSavingEdit(true);
    try {
      const normalizedCurrentEmail = (
        selectedProfile.organization.contactEmail ?? ''
      )
        .trim()
        .toLowerCase();
      const normalizedNextEmail = editContactEmail.trim().toLowerCase();
      const emailChanged =
        normalizedNextEmail.length > 0 &&
        normalizedNextEmail !== normalizedCurrentEmail;

      await apiClient.patch<Organization>(`/organizations/${selectedOrgId}`, {
        name: editName.trim(),
        contactPhone: editContactPhone.trim() || null,
        country: editCountry.trim() || null,
        stateName: editStateName.trim() || null,
        lgaName: editLgaName.trim() || null,
        address: editAddress.trim() || null,
        organizationType: editType,
        subscriptionReference: editSubRef.trim() || null,
      });

      if (emailChanged) {
        await apiClient.post(`/organizations/${selectedOrgId}/email-correction`, {
          newEmail: normalizedNextEmail,
          syncPrimaryAdminEmail: editSyncAdminEmail,
          reason:
            editEmailReason.trim() ||
            'Updated by Super Admin from Organization Edit panel',
        });
      }

      setSuccessMessage(
        emailChanged
          ? `Organization details and email updated to ${normalizedNextEmail}. Permanent Organization UID was preserved.`
          : 'Organization details updated. Permanent Organization UID was preserved.',
      );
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

  const handleResetAdminCredentials = async (
    org: Organization,
    mode: 'default' | 'custom' = 'default',
    newPassword?: string,
  ) => {
    setError(null);
    setDetailError(null);
    setSuccessMessage(null);
    setResettingCredentialOrgId(org.id);
    try {
      const res = await apiClient.post<ResetOrganizationAdminCredentialsResult>(
        `/organizations/${org.id}/reset-admin-credentials`,
        mode === 'custom'
          ? { mode: 'custom', newPassword: newPassword?.trim() }
          : { mode: 'default' },
      );

      setRevealedOrgIds((prev) => ({ ...prev, [org.id]: true }));
      if (mode === 'custom') {
        setShowCustomPasswordReset(false);
        setCustomResetPassword('');
      }

      if (res.data.defaultPassword) {
        const slip = buildOrgLoginSlip(org, res.data.defaultPassword);
        await navigator.clipboard?.writeText(slip).catch(() => undefined);
        setSuccessMessage(
          `Password for "${org.name}" reset to ${res.data.defaultPassword} and login slip copied to clipboard.`,
        );
      } else {
        setSuccessMessage(
          `Custom password applied for "${org.name}". Active stale sessions were cleared.`,
        );
      }

      await loadOrganizations();
      if (selectedOrgId === org.id) {
        await loadOrganizationDetails(org.id);
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Unable to reset organization login credentials.';
      if (selectedOrgId === org.id) {
        setDetailError(msg);
      } else {
        setError(msg);
      }
    } finally {
      setResettingCredentialOrgId(null);
    }
  };

  const handleSaveWorkLga = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedOrgId || !editWorkLgaCode) return;
    setDetailError(null);
    setSuccessMessage(null);
    setSavingWorkLga(true);
    try {
      const res = await apiClient.patch<{
        organization: Organization;
        geofenceConfigured: boolean;
      }>(`/organizations/${selectedOrgId}/work-lga`, {
        assignedWorkLgaCode: editWorkLgaCode,
      });
      setSuccessMessage(
        `Work LGA updated to ${res.data.organization.assignedWorkLgaName ?? editWorkLgaCode} (${res.data.geofenceConfigured ? 'Polygon Ready' : 'Boundary Pending Import'}).`,
      );
      await loadOrganizations();
      await loadOrganizationDetails(selectedOrgId);
    } catch (err) {
      setDetailError(
        err instanceof Error
          ? err.message
          : 'Unable to update Assigned Work LGA.',
      );
    } finally {
      setSavingWorkLga(false);
    }
  };

  const handleSubmitEmailCorrection = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedOrgId) return;
    setDetailError(null);
    setSuccessMessage(null);
    setSavingEmailCorrection(true);
    try {
      const res = await apiClient.post<{
        previousEmail: string | null;
        newEmail: string;
        primaryAdminSynced: boolean;
      }>(`/organizations/${selectedOrgId}/email-correction`, {
        newEmail: correctionNewEmail.trim(),
        syncPrimaryAdminEmail: correctionSyncAdmin,
        reason: correctionReason.trim(),
      });
      setShowEmailCorrection(false);
      setCorrectionNewEmail('');
      setCorrectionReason('');
      setSuccessMessage(
        `Audited email correction applied: ${res.data.newEmail}${res.data.primaryAdminSynced ? ' (primary Team Admin email synchronized)' : ''}.`,
      );
      await loadOrganizations();
      await loadOrganizationDetails(selectedOrgId);
    } catch (err) {
      setDetailError(
        err instanceof Error
          ? err.message
          : 'Unable to complete audited email correction.',
      );
    } finally {
      setSavingEmailCorrection(false);
    }
  };

  const handleAssignAdmin = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedOrgId) return;
    if (!selectedCandidateId && !assignAdminEmail.trim()) return;
    setDetailError(null);
    setSuccessMessage(null);
    setAssigningAdmin(true);
    try {
      const res = await apiClient.post<{
        member: { email: string; role: string };
      }>(`/organizations/${selectedOrgId}/admin`, {
        userId: selectedCandidateId ? Number(selectedCandidateId) : undefined,
        email: !selectedCandidateId ? assignAdminEmail.trim() : undefined,
        role: 'org_admin',
        makePrimaryAdmin,
      });
      setSelectedCandidateId('');
      setAssignAdminEmail('');
      setSuccessMessage(
        `Assigned ${res.data.member.email} as Team Admin.`,
      );
      await refreshSession();
      await loadOrganizations();
      await loadOrganizationDetails(selectedOrgId);
      await loadEligibleCandidates(adminCandidateSearch, selectedOrgId);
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

  const openDeleteImpactModal = async (org: Organization) => {
    setDeleteTargetOrg(org);
    setDeleteImpact(null);
    setDeleteReason('');
    setForceDeleteConfirmed(false);
    setDeleteModalError(null);
    setDeleteImpactLoading(true);
    try {
      const res = await apiClient.get<OrganizationDeleteImpact>(
        `/organizations/${org.id}/delete-impact`,
      );
      setDeleteImpact(res.data);
    } catch (err) {
      setDeleteModalError(
        err instanceof Error
          ? err.message
          : 'Unable to check organization dependencies.',
      );
    } finally {
      setDeleteImpactLoading(false);
    }
  };

  const handleConfirmDeleteOrArchive = async (mode: 'delete' | 'archive') => {
    if (!deleteTargetOrg) return;
    setDeleteModalError(null);
    setExecutingDeleteAction(true);
    try {
      const params = new URLSearchParams({ mode });
      if (mode === 'delete' && deleteImpact && !deleteImpact.canHardDelete && forceDeleteConfirmed) {
        params.set('force', 'true');
      }
      if (deleteReason.trim()) {
        params.set('reason', deleteReason.trim());
      }
      const res = await apiClient.delete<{
        outcome: 'deleted' | 'archived';
        organization: Organization;
      }>(`/organizations/${deleteTargetOrg.id}?${params.toString()}`);
      setSuccessMessage(
        res.data.outcome === 'deleted'
          ? `Organization "${res.data.organization.name}" deleted from active registry (audit records preserved).`
          : `Organization "${res.data.organization.name}" safely archived and closed (all history preserved).`,
      );
      if (selectedOrgId === deleteTargetOrg.id) {
        setSelectedOrgId(null);
        setSelectedProfile(null);
      }
      setDeleteTargetOrg(null);
      setDeleteImpact(null);
      setForceDeleteConfirmed(false);
      await refreshSession();
      await loadOrganizations();
    } catch (err) {
      setDeleteModalError(
        err instanceof Error
          ? err.message
          : 'Action could not be completed.',
      );
    } finally {
      setExecutingDeleteAction(false);
    }
  };

  return (
    <div className="space-y-6">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            Organizations Governance
          </h1>
          <p className="mt-1 text-xs sm:text-sm opacity-90">
            Register multiple organizations with automatic Organization UIDs, assign Nigerian Work LGAs, and manage safe lifecycle governance.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          className="m2-tactile-btn min-h-[44px] px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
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
        <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-4 sm:p-5 space-y-3 text-xs">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="font-bold text-slate-900 text-sm">
                Registration Login Credentials — {provisionedCredentials.orgName}
              </p>
              <p className="text-slate-600 mt-0.5">
                Copy and share these credentials with the Team Admin. Default initial password is <span className="font-mono font-bold">123456</span> until updated by the user.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setProvisionedCredentials(null)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 rounded-md hover:bg-slate-100 shrink-0"
            >
              Dismiss
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 font-mono">
            <p className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              Organization UID:{' '}
              <span className="font-bold select-all text-slate-950">
                {provisionedCredentials.orgUid ?? 'Assigned'}
              </span>
            </p>
            <p className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              Org Login Email:{' '}
              <span className="font-bold select-all text-slate-950">
                {provisionedCredentials.orgEmail ?? provisionedCredentials.adminEmail}
              </span>
            </p>
            <p className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              Admin UID:{' '}
              <span className="font-bold select-all text-slate-950">
                {provisionedCredentials.adminUid ?? 'Assigned'}
              </span>
            </p>
            <p className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              Work LGA:{' '}
              <span className="font-bold text-slate-950">
                {provisionedCredentials.workLgaLabel ?? 'Unassigned'}
              </span>{' '}
              <span className="font-sans text-[11px] text-slate-600">
                ({provisionedCredentials.workLgaGeofenceConfigured ? 'Polygon Ready' : 'Boundary Pending'})
              </span>
            </p>
          </div>
          {provisionedCredentials.initialPassword ? (
            <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="font-mono text-slate-900">
                  Initial Password:{' '}
                  <span className="font-bold select-all">
                    {provisionedCredentials.initialPassword}
                  </span>{' '}
                  <span className="font-sans text-slate-700">
                    (Ready immediately — UID &amp; password login only)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(
                        `Organization: ${provisionedCredentials.orgName}\nOrganization UID (Login ID & Server Username): ${provisionedCredentials.orgUid ?? ''}\nPassword (Login & Server Password): ${provisionedCredentials.initialPassword ?? ''}`,
                      )
                      .catch(() => undefined);
                    setSuccessMessage('Organization login and server credentials copied to clipboard.');
                  }}
                  className="px-3 py-1.5 text-xs font-semibold text-emerald-900 bg-white border border-emerald-300 rounded-md hover:bg-emerald-100 shrink-0"
                >
                  Copy Login &amp; Server Slip
                </button>
              </div>
              <p className="text-[11px] text-emerald-950 font-sans">
                <strong>Team Admin Login &amp; Server Credentials:</strong> Use Organization UID{' '}
                <span className="font-mono font-bold">{provisionedCredentials.orgUid ?? 'Assigned'}</span> as both Login ID and Server Username, and the password above as both Login Password and Server Password. No email notification or first-login email step is required.
              </p>
            </div>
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
            <p className="bg-amber-50 border border-amber-200 rounded-lg p-2.5 text-amber-900 font-medium">
              Email Provider Configuration Required:{' '}
              {provisionedCredentials.notificationError ??
                'Notification delivery is queued/failed until SMTP or an email provider is configured.'}
            </p>
          ) : null}
        </div>
      ) : null}

      {showCreateForm ? (
        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header px-6 py-4">
            <h2 className="text-base font-bold">Register New Organization</h2>
            <p className="mt-0.5 text-xs opacity-90">
              Automatically assigns an immutable Organization UID (e.g. {orgPrefix ? `${toPrefix(orgPrefix)}-001-M2` : 'M2MULTIP-001-M2'}), login credentials, and Nigerian Work LGA assignment.
            </p>
          </div>

          <form
            onSubmit={(e) => void handleCreate(e)}
            className="p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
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
                placeholder="M2 Multi Purpose Centre"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
              />
            </div>

            <div>
              <label
                htmlFor="org-contact-email"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Organization email (login identity)
              </label>
              <input
                id="org-contact-email"
                type="email"
                required
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="ops@organization.org"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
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
                placeholder="+234 800 000 0000"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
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
                placeholder="Nigeria"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
              />
            </div>

            <div>
              <label
                htmlFor="org-state-input"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                State
              </label>
              <select
                id="org-state-input"
                value={stateName}
                onChange={(e) => {
                  const nextState = e.target.value;
                  setStateName(nextState);
                  setLgaName('');
                  if (!workStateFilter && nextState) {
                    setWorkStateFilter(nextState);
                  }
                }}
                className="w-full min-h-[42px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
              >
                <option value="">Select state...</option>
                {NIGERIA_STATES_AND_LGAS.map((st) => (
                  <option key={st.stateCode} value={st.stateName}>
                    {st.stateName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="org-lga-input"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Office LGA
              </label>
              <select
                id="org-lga-input"
                value={lgaName}
                onChange={(e) => setLgaName(e.target.value)}
                disabled={!stateName}
                className="w-full min-h-[42px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg disabled:bg-slate-50 focus:outline-none focus:ring-2"
              >
                <option value="">
                  {stateName ? 'Select LGA...' : 'Select state first'}
                </option>
                {stateLgaOptionsForCreate.map((lga) => (
                  <option key={lga} value={lga}>
                    {lga}
                  </option>
                ))}
              </select>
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
                placeholder="Street address"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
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
                className="w-full min-h-[42px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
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
                htmlFor="org-sub-ref-input"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Subscription reference (optional)
              </label>
              <input
                id="org-sub-ref-input"
                type="text"
                value={subscriptionReference}
                onChange={(e) => setSubscriptionReference(e.target.value)}
                placeholder="PLAN-ENTERPRISE-01"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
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
                placeholder="M2-MULTI-PURPOSE"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
              />
            </div>

            <div>
              <label
                htmlFor="org-prefix-input"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                Approved UID Prefix ({orgPrefix ? `${toPrefix(orgPrefix)}-001-M2` : 'e.g. M2MULTIP-001-M2'})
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
                placeholder="M2MULTIP"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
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
                placeholder="m2-multi-purpose"
                className="w-full min-h-[42px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
              />
            </div>

            {/* Assigned Work LGA Panel */}
            <div className="sm:col-span-2 lg:col-span-3 border-t border-slate-200 pt-4 space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Assigned Work LGA (Nigerian LGA Geofence Registry)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Select the organization&apos;s designated Work LGA. Boundary readiness reflects actual active polygon data loaded in the platform.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="work-lga-state-filter"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Filter Work State
                  </label>
                  <select
                    id="work-lga-state-filter"
                    value={workStateFilter}
                    onChange={(e) => {
                      setWorkStateFilter(e.target.value);
                      setAssignedWorkLgaCode('');
                    }}
                    className="w-full min-h-[42px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  >
                    <option value="">All Nigerian States (774 LGAs)</option>
                    {NIGERIA_STATES_AND_LGAS.map((st) => (
                      <option key={st.stateCode} value={st.stateName}>
                        {st.stateName}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="work-lga-select"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Assigned Work LGA *
                  </label>
                  <select
                    id="work-lga-select"
                    required
                    value={assignedWorkLgaCode}
                    onChange={(e) => setAssignedWorkLgaCode(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  >
                    <option value="">Select Nigerian Work LGA...</option>
                    {workLgaOptionsForCreate.map((entry) => (
                      <option key={entry.lgaCode} value={entry.lgaCode}>
                        {entry.lgaName} — {entry.stateName} (
                        {entry.hasBoundary
                          ? 'Polygon Ready'
                          : 'Boundary Pending'}
                        )
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {selectedCreateWorkLga ? (
                <div
                  className={`rounded-lg border p-2.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                    selectedCreateWorkLga.hasBoundary
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <span>
                    Selected Work LGA:{' '}
                    <strong>
                      {selectedCreateWorkLga.lgaName},{' '}
                      {selectedCreateWorkLga.stateName}
                    </strong>{' '}
                    ({selectedCreateWorkLga.lgaCode}) —{' '}
                    {selectedCreateWorkLga.hasBoundary
                      ? `Valid ${selectedCreateWorkLga.geometryType} boundary (${selectedCreateWorkLga.vertexCount} vertices)`
                      : 'No active polygon boundary imported yet (geofence configuration will remain pending).'}
                  </span>
                  <label className="inline-flex items-center gap-1.5 font-medium shrink-0 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={requireBoundaryConfigured}
                      onChange={(e) =>
                        setRequireBoundaryConfigured(e.target.checked)
                      }
                    />
                    <span>Require polygon ready to register</span>
                  </label>
                </div>
              ) : null}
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
                className="w-full min-h-[42px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="PENDING">PENDING</option>
              </select>
            </div>

            <div className="sm:col-span-2 lg:col-span-3 border-t border-slate-200 pt-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createInitialAdmin}
                    onChange={(e) => setCreateInitialAdmin(e.target.checked)}
                  />
                  <span>
                    Create new initial Team Admin credentials automatically (recommended)
                  </span>
                </label>
              </div>

              {createInitialAdmin ? (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label
                        htmlFor="org-initial-admin"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Team Admin email (defaults to org email)
                      </label>
                      <input
                        id="org-initial-admin"
                        type="email"
                        value={initialAdminEmail}
                        onChange={(e) => setInitialAdminEmail(e.target.value)}
                        placeholder={contactEmail || 'admin@organization.org'}
                        className="w-full min-h-[40px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
                      />
                    </div>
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
                        placeholder="Organization Administrator"
                        className="w-full min-h-[40px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
                      />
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
                        className="w-full min-h-[40px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
                      />
                    </div>
                  </div>

                  <div className="p-3 rounded-lg border border-blue-200 bg-blue-50/50 text-xs text-blue-950">
                    <strong>Direct UID &amp; Password Login:</strong> The Team Admin account is activated immediately with the default initial password (<span className="font-mono font-bold">123456</span>). Team Admins sign in using ONLY their <strong>Organization UID</strong> and password — no email notification or forced password change on first login is required.
                  </div>
                </>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Search existing active user account
                    </label>
                    <input
                      type="search"
                      value={adminCandidateSearch}
                      onChange={(e) => setAdminCandidateSearch(e.target.value)}
                      placeholder="Filter by email, name, or UID..."
                      className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Select existing Team Admin account
                    </label>
                    <select
                      value={existingAdminUserId}
                      onChange={(e) => setExistingAdminUserId(e.target.value)}
                      className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                    >
                      <option value="">Default to current Super Admin or email...</option>
                      {eligibleCandidates.map((cand) => (
                        <option key={cand.userId} value={cand.userId}>
                          {cand.displayName || cand.email} ({cand.email})
                          {cand.assignedUid ? ` · ${cand.assignedUid}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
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
                className="m2-tactile-btn min-h-[44px] px-5 py-2.5 text-sm font-semibold disabled:opacity-60 rounded-lg"
              >
                {submitting ? 'Registering...' : 'Register Organization'}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Search & Filter Controls */}
      <section className="m2-blue-card bg-white border-[1.5px] rounded-xl p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label htmlFor="org-search" className="sr-only">
              Search organizations
            </label>
            <input
              id="org-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, Org UID, email, state, or Work LGA..."
              className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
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
              className="w-full min-h-[42px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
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
              className="w-full min-h-[42px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
            >
              <option value="ALL">All organization types</option>
              {ORGANIZATION_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="org-state-filter" className="sr-only">
              Filter by state
            </label>
            <select
              id="org-state-filter"
              value={stateFilter}
              onChange={(e) => {
                setStateFilter(e.target.value);
                setPage(1);
              }}
              className="w-full min-h-[42px] px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
            >
              <option value="ALL">All states</option>
              {NIGERIA_STATES_AND_LGAS.map((st) => (
                <option key={st.stateCode} value={st.stateName}>
                  {st.stateName}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Organization Registry */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            Organization Registry
          </h2>
          {data ? (
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {data.total} registered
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
            description="Adjust your search or filters, or register a new organization."
          />
        ) : (
          <div className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="m2-gradient-section-header text-xs font-semibold">
                    <th className="py-3 px-4">Organization</th>
                    <th className="py-3 px-4">Organization UID</th>
                    <th className="py-3 px-4">Org Email</th>
                    <th className="py-3 px-4">Login Password</th>
                    <th className="py-3 px-4">Work LGA</th>
                    <th className="py-3 px-4 text-right">Members</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Registered</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {data.items.map((org) => {
                    const isSelected = selectedOrgId === org.id;
                    const isRevealed = Boolean(revealedOrgIds[org.id]);
                    const orgEmail =
                      org.contactEmail ?? org.primaryAdmin?.email ?? '';
                    const orgUidDisplay = org.orgUid ?? org.code;
                    const adminCred = org.primaryAdmin;
                    const defaultPwd = adminCred?.usesDefaultPassword
                      ? adminCred.defaultPassword ?? '123456'
                      : null;
                    const isResettingThis = resettingCredentialOrgId === org.id;

                    return (
                      <tr
                        key={org.id}
                        className={isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50'}
                      >
                        <td className="py-3 px-4">
                          <p className="font-semibold text-sm text-slate-900">
                            {org.name}
                          </p>
                          <p className="text-slate-500 capitalize">
                            {org.organizationType}
                            {org.stateName
                              ? ` · ${org.lgaName ? `${org.lgaName}, ` : ''}${org.stateName}`
                              : org.country
                                ? ` · ${org.country}`
                                : ''}
                          </p>
                        </td>
                        <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <span className="select-all">{orgUidDisplay}</span>
                            <button
                              type="button"
                              title="Copy Organization UID"
                              onClick={() =>
                                void copyWithFeedback(
                                  `uid-${org.id}`,
                                  orgUidDisplay,
                                  'Organization UID',
                                )
                              }
                              className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/60"
                            >
                              {copiedBadgeKey === `uid-${org.id}` ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-700">
                          <div className="flex items-center gap-1">
                            <p className="truncate max-w-[190px] font-medium select-all">
                              {orgEmail || '—'}
                            </p>
                            {orgEmail ? (
                              <button
                                type="button"
                                title="Copy Organization Email"
                                onClick={() =>
                                  void copyWithFeedback(
                                    `email-${org.id}`,
                                    orgEmail,
                                    'Organization Email',
                                  )
                                }
                                className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/60 shrink-0"
                              >
                                {copiedBadgeKey === `email-${org.id}` ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            ) : null}
                          </div>
                          <p className="text-[11px] font-medium text-emerald-700">
                            UID &amp; Password Login
                          </p>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {adminCred?.isProtectedSuperAdmin ? (
                            <div className="space-y-1">
                              <p className="text-[11px] font-semibold text-blue-900">
                                Protected Super Admin
                              </p>
                              <button
                                type="button"
                                onClick={() =>
                                  void loadOrganizationDetails(org.id, true)
                                }
                                className="text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer"
                              >
                                Assign Dedicated Admin
                              </button>
                            </div>
                          ) : defaultPwd ? (
                            <div className="space-y-1">
                              <div className="inline-flex items-center gap-1.5 font-mono">
                                <span className="font-bold text-slate-900 select-all">
                                  {isRevealed ? defaultPwd : '••••••'}
                                </span>
                                <button
                                  type="button"
                                  title={
                                    isRevealed
                                      ? 'Hide password'
                                      : 'Show default password'
                                  }
                                  onClick={() =>
                                    setRevealedOrgIds((prev) => ({
                                      ...prev,
                                      [org.id]: !prev[org.id],
                                    }))
                                  }
                                  className="p-1 text-slate-600 hover:text-slate-900 rounded hover:bg-slate-200/60"
                                >
                                  {isRevealed ? (
                                    <EyeOff className="w-3.5 h-3.5" />
                                  ) : (
                                    <Eye className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void copyWithFeedback(
                                      `slip-${org.id}`,
                                      buildOrgLoginSlip(org, defaultPwd),
                                      'Login credentials',
                                    )
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-sans font-semibold text-blue-800 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100"
                                >
                                  {copiedBadgeKey === `slip-${org.id}` ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-700" />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      Copy Login
                                    </>
                                  )}
                                </button>
                              </div>
                              <p className="text-[11px] text-emerald-700 font-medium">
                                Default Password Active
                              </p>
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <p className="text-[11px] font-medium text-slate-700">
                                {adminCred?.credentialStatus === 'expired'
                                  ? 'Temporary password expired'
                                  : adminCred?.credentialStatus ===
                                      'pending_activation'
                                    ? 'Pending activation link'
                                    : adminCred?.credentialStatus === 'missing'
                                      ? 'No admin credential'
                                      : adminCred
                                        ? 'Custom password set'
                                        : 'No Team Admin assigned'}
                              </p>
                              {adminCred ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isResettingThis}
                                    onClick={() =>
                                      void handleResetAdminCredentials(
                                        org,
                                        'default',
                                      )
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded hover:bg-amber-100 disabled:opacity-50"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    {isResettingThis
                                      ? 'Resetting...'
                                      : 'Reset to 123456 & Copy'}
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void loadOrganizationDetails(org.id, true)
                                  }
                                  className="text-[11px] font-semibold text-blue-700 hover:underline"
                                >
                                  Assign Admin
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          {org.assignedWorkLgaName ? (
                            <div>
                              <p className="font-medium text-slate-900">
                                {org.assignedWorkLgaName}
                              </p>
                              <p
                                className={
                                  org.geofenceConfigured
                                    ? 'text-emerald-700'
                                    : 'text-amber-700'
                                }
                              >
                                {org.assignedWorkStateName ?? ''} ·{' '}
                                {org.geofenceConfigured
                                  ? 'Polygon Ready'
                                  : 'Boundary Pending'}
                              </p>
                            </div>
                          ) : (
                            <span className="text-slate-400">Unassigned</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                          {org.userCount ?? 0}
                        </td>
                        <td
                          className={`py-3 px-4 font-semibold ${statusTextClass(
                            org.status,
                          )}`}
                        >
                          <p>{org.status}</p>
                          <p className="text-[11px] font-normal text-slate-500 capitalize">
                            {org.subscriptionTier}
                          </p>
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {new Date(org.registeredAt).toLocaleDateString()}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setSubActionTarget({
                                  organization: org,
                                  actionType: 'RENEWAL',
                                })
                              }
                              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg whitespace-nowrap cursor-pointer"
                            >
                              <RefreshCw className="w-3 h-3" />
                              Renew Subscription
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setSubActionTarget({
                                  organization: org,
                                  actionType: 'CHANGE_PLAN',
                                })
                              }
                              className="min-h-[34px] px-2.5 py-1 text-xs font-semibold text-indigo-800 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-lg whitespace-nowrap cursor-pointer"
                            >
                              Change Plan
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void loadOrganizationDetails(org.id, true)
                              }
                              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-lg whitespace-nowrap"
                            >
                              <Pencil className="w-3 h-3" />
                              {isSelected ? 'Editing' : 'Edit / Manage'}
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
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-amber-800 bg-white border border-amber-200 hover:bg-amber-50 rounded-lg whitespace-nowrap"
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
                                    'Reactivated by Super Admin',
                                  )
                                }
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-emerald-700 bg-white border border-emerald-200 hover:bg-emerald-50 rounded-lg whitespace-nowrap"
                              >
                                Activate
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => void openDeleteImpactModal(org)}
                              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg whitespace-nowrap"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete
                            </button>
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

      {/* Organization Profile, Work LGA, Audited Email Correction, Lifecycle, Admin Assignment & Audit History */}
      {selectedOrgId ? (
        <section
          ref={inspectorRef}
          id="org-inspector-panel"
          className="m2-blue-card bg-white border-[1.5px] rounded-xl p-6 space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                {selectedProfile?.organization.name ?? 'Organization Details'}
              </h2>
              {selectedProfile ? (
                <p className="text-xs font-mono text-slate-600 mt-0.5">
                  UID: {selectedProfile.organization.orgUid ?? 'Assigned'} (Immutable) · Code:{' '}
                  {selectedProfile.organization.code} · Status:{' '}
                  <span className={statusTextClass(selectedProfile.organization.status)}>
                    {selectedProfile.organization.status}
                  </span>{' '}
                  · Login Mode:{' '}
                  <span className="text-emerald-700 font-semibold">
                    UID &amp; Password Only
                  </span>
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedProfile ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setSubActionTarget({
                        organization: selectedProfile.organization,
                        actionType: 'RENEWAL',
                      })
                    }
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 rounded-lg cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Renew Subscription
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSubActionTarget({
                        organization: selectedProfile.organization,
                        actionType: 'CHANGE_PLAN',
                      })
                    }
                    className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-indigo-900 bg-indigo-50 border border-indigo-300 hover:bg-indigo-100 rounded-lg cursor-pointer"
                  >
                    Change Plan
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setActiveOrganizationId(selectedProfile.organization.id)
                    }
                    className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                  >
                    Switch Workspace Context
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void openDeleteImpactModal(selectedProfile.organization)
                    }
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-lg"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete / Archive Organization
                  </button>
                </>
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
              {/* Team Admin Login Credentials & Quick Copy / Recovery Card */}
              <div className="border border-blue-200 bg-blue-50/40 rounded-xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-blue-700" />
                      Team Admin Login &amp; Server Credentials
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5">
                      This Organization UID and password serve as both Team Admin login details and central server upload credentials (username &amp; password).
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void copyWithFeedback(
                          `inspector-slip-${selectedProfile.organization.id}`,
                          buildOrgLoginSlip({
                            ...selectedProfile.organization,
                            primaryAdmin: selectedProfile.primaryAdmin,
                          }),
                          'Full login slip',
                        )
                      }
                      className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold text-blue-900 bg-white border border-blue-300 rounded-lg hover:bg-blue-50"
                    >
                      {copiedBadgeKey ===
                      `inspector-slip-${selectedProfile.organization.id}` ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-700" />
                          Copied Full Login Slip
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copy Full Login Slip
                        </>
                      )}
                    </button>
                    {selectedProfile.primaryAdmin &&
                    !selectedProfile.primaryAdmin.isProtectedSuperAdmin ? (
                      <button
                        type="button"
                        disabled={
                          resettingCredentialOrgId ===
                          selectedProfile.organization.id
                        }
                        onClick={() =>
                          void handleResetAdminCredentials(
                            {
                              ...selectedProfile.organization,
                              primaryAdmin: selectedProfile.primaryAdmin,
                            },
                            'default',
                          )
                        }
                        className="m2-tactile-btn inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-50"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        {resettingCredentialOrgId ===
                        selectedProfile.organization.id
                          ? 'Resetting...'
                          : 'Reset Password to 123456 & Copy'}
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1">
                    <span className="text-slate-500 block">Organization Name</span>
                    <span className="font-semibold text-slate-900 select-all block truncate">
                      {selectedProfile.organization.name}
                    </span>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1">
                    <span className="text-slate-500 block">Org UID (Login &amp; Server Username)</span>
                    <div className="flex items-center justify-between gap-2 font-mono">
                      <span className="font-bold text-slate-900 select-all">
                        {selectedProfile.organization.orgUid ??
                          selectedProfile.organization.code}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void copyWithFeedback(
                            `ins-uid-${selectedProfile.organization.id}`,
                            selectedProfile.organization.orgUid ??
                              selectedProfile.organization.code,
                            'Organization UID',
                          )
                        }
                        className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100"
                        title="Copy UID"
                      >
                        {copiedBadgeKey ===
                        `ins-uid-${selectedProfile.organization.id}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1">
                    <span className="text-slate-500 block">Organization Login Email</span>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 select-all truncate">
                        {selectedProfile.organization.contactEmail ??
                          selectedProfile.primaryAdmin?.email ??
                          '—'}
                      </span>
                      {selectedProfile.organization.contactEmail ? (
                        <button
                          type="button"
                          onClick={() =>
                            void copyWithFeedback(
                              `ins-email-${selectedProfile.organization.id}`,
                              selectedProfile.organization.contactEmail!,
                              'Organization Email',
                            )
                          }
                          className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100 shrink-0"
                          title="Copy Email"
                        >
                          {copiedBadgeKey ===
                          `ins-email-${selectedProfile.organization.id}` ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1">
                    <span className="text-slate-500 block">Login &amp; Server Password</span>
                    {selectedProfile.primaryAdmin?.isProtectedSuperAdmin ? (
                      <span className="font-semibold text-blue-900 block">
                        Protected Super Admin Account
                      </span>
                    ) : selectedProfile.primaryAdmin?.usesDefaultPassword ? (
                      <div className="flex items-center justify-between gap-2 font-mono">
                        <span className="font-bold text-slate-900 select-all">
                          {revealedOrgIds[selectedProfile.organization.id]
                            ? selectedProfile.primaryAdmin.defaultPassword ??
                              '123456'
                            : '••••••'}
                        </span>
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedOrgIds((prev) => ({
                                ...prev,
                                [selectedProfile.organization.id]:
                                  !prev[selectedProfile.organization.id],
                              }))
                            }
                            className="p-1 text-slate-600 hover:text-slate-900 rounded hover:bg-slate-100"
                            title={
                              revealedOrgIds[selectedProfile.organization.id]
                                ? 'Hide Password'
                                : 'Show Password'
                            }
                          >
                            {revealedOrgIds[selectedProfile.organization.id] ? (
                              <EyeOff className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void copyWithFeedback(
                                `ins-pwd-${selectedProfile.organization.id}`,
                                selectedProfile.primaryAdmin?.defaultPassword ??
                                  '123456',
                                'Password',
                              )
                            }
                            className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100"
                            title="Copy Password"
                          >
                            {copiedBadgeKey ===
                            `ins-pwd-${selectedProfile.organization.id}` ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <span className="font-medium text-amber-800 block">
                        {selectedProfile.primaryAdmin?.credentialStatus ===
                        'expired'
                          ? 'Expired — Reset to 123456'
                          : selectedProfile.primaryAdmin?.credentialStatus ===
                              'pending_activation'
                            ? 'Pending Activation Link'
                            : selectedProfile.primaryAdmin
                              ? 'Custom Password Set'
                              : 'No Admin Assigned'}
                      </span>
                    )}
                  </div>
                </div>

                {selectedProfile.primaryAdmin ? (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1 text-xs">
                    <p className="text-slate-600">
                      Primary Admin:{' '}
                      <span className="font-semibold text-slate-900">
                        {selectedProfile.primaryAdmin.displayName || 'Team Admin'}
                      </span>{' '}
                      · Admin UID:{' '}
                      <span className="font-mono font-semibold text-slate-900">
                        {selectedProfile.primaryAdmin.assignedUid ?? 'Assigned'}
                      </span>{' '}
                      · Email:{' '}
                      <span className="font-mono text-slate-800">
                        {selectedProfile.primaryAdmin.email}
                      </span>
                    </p>
                    {selectedProfile.primaryAdmin.isProtectedSuperAdmin ? (
                      <span className="text-xs font-medium text-blue-800">
                        Assign a dedicated Team Admin below to enable organization password resets.
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setShowCustomPasswordReset((v) => !v)}
                        className="text-xs font-semibold text-blue-700 hover:underline self-start sm:self-auto"
                      >
                        {showCustomPasswordReset
                          ? 'Cancel Custom Password'
                          : 'Set Custom Password Instead'}
                      </button>
                    )}
                  </div>
                ) : null}

                {showCustomPasswordReset &&
                selectedProfile.primaryAdmin &&
                !selectedProfile.primaryAdmin.isProtectedSuperAdmin ? (
                  <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-blue-200/80">
                    <input
                      type="text"
                      value={customResetPassword}
                      onChange={(e) => setCustomResetPassword(e.target.value)}
                      placeholder="Enter custom strong password (min 10 chars, upper, lower, number)"
                      className="flex-1 min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
                    />
                    <button
                      type="button"
                      disabled={
                        resettingCredentialOrgId ===
                          selectedProfile.organization.id ||
                        customResetPassword.trim().length < 10
                      }
                      onClick={() =>
                        void handleResetAdminCredentials(
                          selectedProfile.organization,
                          'custom',
                          customResetPassword,
                        )
                      }
                      className="min-h-[38px] px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg"
                    >
                      Apply Custom Password
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Edit Details (UID immutable, Email synced on change) */}
                <div className="space-y-4">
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
                          Organization UID (Immutable)
                        </label>
                        <input
                          type="text"
                          readOnly
                          disabled
                          value={selectedProfile.organization.orgUid ?? 'Assigned'}
                          className="w-full min-h-[40px] px-3 py-1.5 text-sm font-mono bg-slate-50 text-slate-600 border border-slate-200 rounded-lg cursor-not-allowed"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-xs font-medium text-slate-600">
                            Organization Login Email
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setCorrectionNewEmail(
                                selectedProfile.organization.contactEmail ?? '',
                              );
                              setShowEmailCorrection((v) => !v);
                            }}
                            className="text-[11px] font-semibold text-blue-700 hover:underline"
                          >
                            {showEmailCorrection ? 'Hide Audit Form' : 'Audited Log Form'}
                          </button>
                        </div>
                        <input
                          type="email"
                          required
                          value={editContactEmail}
                          onChange={(e) => setEditContactEmail(e.target.value)}
                          className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>

                      {editContactEmail.trim().toLowerCase() !==
                      (selectedProfile.organization.contactEmail ?? '')
                        .trim()
                        .toLowerCase() ? (
                        <div className="sm:col-span-2 bg-blue-50 border border-blue-200 rounded-lg p-3 space-y-2 text-xs">
                          <label className="flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editSyncAdminEmail}
                              onChange={(e) =>
                                setEditSyncAdminEmail(e.target.checked)
                              }
                            />
                            <span>
                              Also synchronize primary Team Admin email to{' '}
                              <span className="font-mono font-semibold">
                                {editContactEmail.trim()}
                              </span>
                            </span>
                          </label>
                          <input
                            type="text"
                            value={editEmailReason}
                            onChange={(e) => setEditEmailReason(e.target.value)}
                            placeholder="Optional audit reason for email change..."
                            className="w-full min-h-[36px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                          />
                        </div>
                      ) : null}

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
                          State
                        </label>
                        <select
                          value={editStateName}
                          onChange={(e) => {
                            setEditStateName(e.target.value);
                            setEditLgaName('');
                          }}
                          className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                        >
                          <option value="">Select state...</option>
                          {NIGERIA_STATES_AND_LGAS.map((st) => (
                            <option key={st.stateCode} value={st.stateName}>
                              {st.stateName}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Office LGA
                        </label>
                        <select
                          value={editLgaName}
                          onChange={(e) => setEditLgaName(e.target.value)}
                          disabled={!editStateName}
                          className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
                        >
                          <option value="">Select LGA...</option>
                          {stateLgaOptionsForEdit.map((lga) => (
                            <option key={lga} value={lga}>
                              {lga}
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
                          Address
                        </label>
                        <input
                          type="text"
                          value={editAddress}
                          onChange={(e) => setEditAddress(e.target.value)}
                          className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={savingEdit}
                        className="m2-tactile-btn min-h-[40px] px-4 py-2 text-xs font-semibold disabled:opacity-50 rounded-lg"
                      >
                        {savingEdit ? 'Saving...' : 'Save Organization Details'}
                      </button>
                    </div>
                  </form>

                  {showEmailCorrection ? (
                    <form
                      onSubmit={(e) => void handleSubmitEmailCorrection(e)}
                      className="border border-blue-200 bg-blue-50/40 rounded-xl p-4 space-y-3"
                    >
                      <h4 className="text-sm font-semibold text-slate-900">
                        Audited Organization Email Correction (Super Admin)
                      </h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            New Organization Email
                          </label>
                          <input
                            type="email"
                            required
                            value={correctionNewEmail}
                            onChange={(e) => setCorrectionNewEmail(e.target.value)}
                            className="w-full min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            Audit Reason *
                          </label>
                          <input
                            type="text"
                            required
                            minLength={3}
                            value={correctionReason}
                            onChange={(e) => setCorrectionReason(e.target.value)}
                            placeholder="Typo correction verified with admin"
                            className="w-full min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
                          />
                        </div>
                      </div>
                      <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={correctionSyncAdmin}
                          onChange={(e) =>
                            setCorrectionSyncAdmin(e.target.checked)
                          }
                        />
                        <span>
                          Also update primary Team Admin login email if synced
                        </span>
                      </label>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowEmailCorrection(false)}
                          className="min-h-[36px] px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-lg"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingEmailCorrection}
                          className="m2-tactile-btn min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-50"
                        >
                          {savingEmailCorrection
                            ? 'Applying...'
                            : 'Apply Audited Email Correction'}
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>

                {/* Work LGA, Status Transitions & Eligible Admin Assignment */}
                <div className="space-y-5">
                  <form
                    onSubmit={(e) => void handleSaveWorkLga(e)}
                    className="border border-slate-200 rounded-xl p-5 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Assigned Work LGA &amp; Geofence Status
                      </h3>
                      <span
                        className={`text-xs font-semibold px-2 py-0.5 border rounded ${
                          selectedProfile.organization.geofenceConfigured
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-amber-50 border-amber-200 text-amber-900'
                        }`}
                      >
                        {selectedProfile.organization.geofenceConfigured
                          ? 'Polygon Ready'
                          : 'Boundary Pending'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <select
                        value={editWorkState}
                        onChange={(e) => {
                          setEditWorkState(e.target.value);
                          setEditWorkLgaCode('');
                        }}
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      >
                        <option value="">All Nigerian States</option>
                        {NIGERIA_STATES_AND_LGAS.map((st) => (
                          <option key={st.stateCode} value={st.stateName}>
                            {st.stateName}
                          </option>
                        ))}
                      </select>

                      <select
                        required
                        value={editWorkLgaCode}
                        onChange={(e) => setEditWorkLgaCode(e.target.value)}
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      >
                        <option value="">Select Work LGA...</option>
                        {workLgaOptionsForEdit.map((entry) => (
                          <option key={entry.lgaCode} value={entry.lgaCode}>
                            {entry.lgaName} — {entry.stateName} (
                            {entry.hasBoundary
                              ? 'Polygon Ready'
                              : 'Boundary Pending'}
                            )
                          </option>
                        ))}
                      </select>
                    </div>

                    {selectedEditWorkLga ? (
                      <p className="text-xs text-slate-600">
                        {selectedEditWorkLga.lgaName}, {selectedEditWorkLga.stateName}:{' '}
                        {selectedEditWorkLga.hasBoundary
                          ? `Polygon configured (${selectedEditWorkLga.vertexCount} vertices).`
                          : 'Boundary polygon not yet loaded in geofence dataset.'}
                      </p>
                    ) : null}

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={savingWorkLga || !editWorkLgaCode}
                        className="m2-tactile-btn min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-50"
                      >
                        {savingWorkLga ? 'Updating...' : 'Save Work LGA'}
                      </button>
                    </div>
                  </form>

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
                      Assign Team Admin (Search Existing Accounts)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Current primary Team Admin:{' '}
                      <span className="font-medium text-slate-800">
                        {selectedProfile.primaryAdmin?.email ||
                          selectedProfile.primaryAdmin?.loginId ||
                          'None'}
                      </span>
                    </p>

                    <div className="space-y-2">
                      <input
                        type="search"
                        value={adminCandidateSearch}
                        onChange={(e) => setAdminCandidateSearch(e.target.value)}
                        placeholder="Search active users by name, email, or UID..."
                        className="w-full min-h-[38px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      />
                      <select
                        value={selectedCandidateId}
                        onChange={(e) => {
                          setSelectedCandidateId(e.target.value);
                          if (e.target.value) setAssignAdminEmail('');
                        }}
                        className="w-full min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      >
                        <option value="">
                          Select eligible active user ({eligibleCandidates.length} found)...
                        </option>
                        {eligibleCandidates.map((cand) => (
                          <option key={cand.userId} value={cand.userId}>
                            {cand.displayName || cand.email} ({cand.email})
                            {cand.assignedUid ? ` · ${cand.assignedUid}` : ''}
                            {cand.alreadyMember
                              ? ` [Member: ${cand.currentOrgRole}]`
                              : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="email"
                        value={assignAdminEmail}
                        onChange={(e) => {
                          setAssignAdminEmail(e.target.value);
                          if (e.target.value) setSelectedCandidateId('');
                        }}
                        placeholder="Or enter exact existing user email..."
                        className="flex-1 min-h-[40px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                      />
                      <button
                        type="submit"
                        disabled={
                          assigningAdmin ||
                          (!selectedCandidateId && !assignAdminEmail.trim())
                        }
                        className="m2-tactile-btn min-h-[40px] px-4 py-2 text-xs font-semibold disabled:opacity-50 rounded-lg whitespace-nowrap"
                      >
                        {assigningAdmin ? 'Assigning...' : 'Assign Team Admin'}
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
                    <h3 className="text-sm font-bold">Organization Members</h3>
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
                            {m.memberRole === 'org_admin'
                              ? 'Team Admin'
                              : 'User'}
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

      {/* Safe Deletion / Archival Dependency Confirmation Modal */}
      {deleteTargetOrg ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-org-modal-title"
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
        >
          <div className="m2-blue-card bg-white border-[1.5px] rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl">
            <div className="m2-gradient-section-header px-5 py-4 flex items-center justify-between gap-3">
              <div>
                <h2 id="delete-org-modal-title" className="text-base font-bold">
                  Delete or Archive Organization
                </h2>
                <p className="text-xs opacity-90">
                  {deleteTargetOrg.name} ({deleteTargetOrg.orgUid ?? deleteTargetOrg.code})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTargetOrg(null)}
                className="px-2.5 py-1 text-xs font-semibold rounded-md"
              >
                Close
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              {deleteModalError ? <ErrorState message={deleteModalError} /> : null}

              {deleteImpactLoading ? (
                <LoadingState label="Checking protected organization records..." rows={2} />
              ) : deleteImpact ? (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono">
                    <div className="p-2 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-slate-500 block font-sans">Members</span>
                      <span className="font-bold text-slate-900">{deleteImpact.memberCount}</span>
                    </div>
                    <div className="p-2 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-slate-500 block font-sans">Subscriptions / Pay</span>
                      <span className="font-bold text-slate-900">
                        {deleteImpact.subscriptionCount} / {deleteImpact.paymentTransactionCount}
                      </span>
                    </div>
                    <div className="p-2 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-slate-500 block font-sans">Submissions / Files</span>
                      <span className="font-bold text-slate-900">
                        {deleteImpact.submissionCount} / {deleteImpact.storedFileCount}
                      </span>
                    </div>
                    <div className="p-2 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-slate-500 block font-sans">Attendance / GPS</span>
                      <span className="font-bold text-slate-900">
                        {deleteImpact.attendanceSessionCount} / {deleteImpact.gpsCaptureLogCount}
                      </span>
                    </div>
                    <div className="p-2 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-slate-500 block font-sans">Val / Collect / Rep</span>
                      <span className="font-bold text-slate-900">
                        {deleteImpact.validationJobCount +
                          deleteImpact.collectRecordCount +
                          deleteImpact.collectFormCount +
                          deleteImpact.savedAnalysisCount +
                          deleteImpact.savedReportCount}
                      </span>
                    </div>
                    <div className="p-2 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-slate-500 block font-sans">Audit Events</span>
                      <span className="font-bold text-slate-900">{deleteImpact.auditEventCount}</span>
                    </div>
                  </div>

                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
                    <p className="font-semibold text-slate-900">
                      {deleteTargetOrg.name}
                    </p>
                    <p className="text-slate-600 font-mono">
                      UID: {deleteTargetOrg.orgUid ?? deleteTargetOrg.code} · Email:{' '}
                      {deleteTargetOrg.contactEmail ?? '—'}
                    </p>
                  </div>

                  {!deleteImpact.canHardDelete ? (
                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-amber-950 space-y-2">
                      <p className="font-semibold">
                        Protected Records Present
                      </p>
                      <p>
                        {deleteImpact.blockReasons.join('; ')}. You can Safe Archive, Suspend, or confirm removal from the active registry below (historical audit/financial rows are preserved safely).
                      </p>
                      <label className="flex items-start gap-2 pt-1 font-semibold text-red-900 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={forceDeleteConfirmed}
                          onChange={(e) =>
                            setForceDeleteConfirmed(e.target.checked)
                          }
                          className="mt-0.5"
                        />
                        <span>
                          Confirm remove this registered organization from active list and revoke all member sessions.
                        </span>
                      </label>
                    </div>
                  ) : (
                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-blue-950">
                      No operational submissions, billing transactions, attendance logs, or signed-in member history block removal. Audit trail entries will still be preserved safely.
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Governance Reason (recorded in audit log)
                    </label>
                    <input
                      type="text"
                      value={deleteReason}
                      onChange={(e) => setDeleteReason(e.target.value)}
                      placeholder="Duplicate registration or organization closed"
                      className="w-full min-h-[38px] px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>

                  <div className="flex flex-wrap justify-end gap-2 pt-2">
                    {deleteTargetOrg.status !== 'SUSPENDED' &&
                    deleteTargetOrg.status !== 'CLOSED' ? (
                      <button
                        type="button"
                        disabled={executingDeleteAction || transitioningStatus}
                        onClick={async () => {
                          await handleStatusChange(
                            deleteTargetOrg.id,
                            'SUSPENDED',
                            deleteReason || 'Suspended from governance modal',
                          );
                          setDeleteTargetOrg(null);
                        }}
                        className="min-h-[38px] px-3 py-1.5 font-medium text-amber-900 bg-amber-50 border border-amber-300 rounded-lg hover:bg-amber-100"
                      >
                        Suspend Instead
                      </button>
                    ) : null}

                    <button
                      type="button"
                      disabled={executingDeleteAction}
                      onClick={() => void handleConfirmDeleteOrArchive('archive')}
                      className="min-h-[38px] px-3.5 py-1.5 font-semibold text-slate-800 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 disabled:opacity-50"
                    >
                      {executingDeleteAction ? 'Processing...' : 'Safe Archive'}
                    </button>

                    <button
                      type="button"
                      disabled={
                        executingDeleteAction ||
                        (!deleteImpact.canHardDelete && !forceDeleteConfirmed)
                      }
                      onClick={() => void handleConfirmDeleteOrArchive('delete')}
                      className="min-h-[38px] px-3.5 py-1.5 font-semibold text-white bg-red-700 hover:bg-red-800 disabled:opacity-40 rounded-lg"
                    >
                      {executingDeleteAction
                        ? 'Deleting...'
                        : 'Confirm Delete Organization'}
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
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

      {subActionTarget ? (
        <AdminDirectSubscriptionModal
          organization={subActionTarget.organization}
          actionType={subActionTarget.actionType}
          onClose={() => setSubActionTarget(null)}
          onSuccess={(message) => {
            const targetId = subActionTarget.organization.id;
            setSubActionTarget(null);
            setSuccessMessage(message);
            void loadOrganizations();
            if (selectedOrgId === targetId) {
              void loadOrganizationDetails(targetId);
            }
          }}
        />
      ) : null}
    </div>
  );
}
