import type { OrganizationAuditEventRecord } from './common.ts';

export type PlatformRole = 'super_admin' | 'org_admin' | 'org_user';

export type OrganizationMemberRole = 'org_admin' | 'org_user';

export type LoginAccessScope = 'super_admin' | 'team_admin' | 'user';

export type AccountStatus =
  | 'active'
  | 'invited'
  | 'pending_activation'
  | 'locked'
  | 'suspended'
  | 'disabled';

export type OrganizationStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'INACTIVE'
  | 'CLOSED';

export type OrganizationType =
  | 'enterprise'
  | 'government'
  | 'ngo'
  | 'healthcare'
  | 'education'
  | 'research'
  | 'other';

export type PermissionKey =
  | 'platform:manage'
  | 'platform:orgs:read_all'
  | 'platform:orgs:create'
  | 'platform:roles:manage'
  | 'platform:audit:read_all'
  | 'platform:plans:manage'
  | 'platform:subscriptions:manage'
  | 'platform:storage:manage'
  | 'platform:theme:manage'
  | 'platform:security:manage'
  | 'org:read'
  | 'org:manage'
  | 'org:settings:manage'
  | 'org:members:read'
  | 'org:members:manage'
  | 'org:invites:manage'
  | 'org:permissions:manage'
  | 'org:audit:read'
  | 'org:security:read'
  | 'org:billing:read'
  | 'org:billing:manage'
  | 'org:submissions:review'
  | 'org:reports:read'
  | 'org:activity:read_own'
  | 'org:submissions:submit'
  | 'org:files:read'
  | 'org:files:upload'
  | 'org:files:delete'
  | 'org:files:share'
  | 'org:exports:create'
  | 'org:exports:read'
  | 'module:validation:access'
  | 'module:collect:access'
  | 'module:analysis:access'
  | 'module:reporting:access'
  | 'module:sync_jobs:access'
  | 'module:attendance_gps:access'
  | 'module:skin:access'
  | 'module:security:access';

export const ROLE_PERMISSIONS: Readonly<Record<PlatformRole, readonly PermissionKey[]>> = {
  super_admin: [
    'platform:manage',
    'platform:orgs:read_all',
    'platform:orgs:create',
    'platform:roles:manage',
    'platform:audit:read_all',
    'platform:plans:manage',
    'platform:subscriptions:manage',
    'platform:storage:manage',
    'platform:theme:manage',
    'platform:security:manage',
    'org:read',
    'org:manage',
    'org:settings:manage',
    'org:members:read',
    'org:members:manage',
    'org:invites:manage',
    'org:permissions:manage',
    'org:audit:read',
    'org:security:read',
    'org:billing:read',
    'org:billing:manage',
    'org:submissions:review',
    'org:submissions:submit',
    'org:reports:read',
    'org:activity:read_own',
    'org:files:read',
    'org:files:upload',
    'org:files:delete',
    'org:files:share',
    'org:exports:create',
    'org:exports:read',
    'module:validation:access',
    'module:collect:access',
    'module:analysis:access',
    'module:reporting:access',
    'module:sync_jobs:access',
    'module:attendance_gps:access',
    'module:skin:access',
    'module:security:access',
  ],
  org_admin: [
    'org:read',
    'org:manage',
    'org:settings:manage',
    'org:members:read',
    'org:members:manage',
    'org:invites:manage',
    'org:permissions:manage',
    'org:audit:read',
    'org:security:read',
    'org:billing:read',
    'org:billing:manage',
    'org:submissions:review',
    'org:submissions:submit',
    'org:reports:read',
    'org:activity:read_own',
    'org:files:read',
    'org:files:upload',
    'org:files:delete',
    'org:files:share',
    'org:exports:create',
    'org:exports:read',
    'module:validation:access',
    'module:collect:access',
    'module:analysis:access',
    'module:reporting:access',
    'module:attendance_gps:access',
  ],
  org_user: [
    'org:read',
    'org:activity:read_own',
    'org:submissions:submit',
    'org:files:read',
    'org:files:upload',
    'org:exports:create',
    'org:exports:read',
    'module:validation:access',
    'module:collect:access',
    'module:analysis:access',
    'module:reporting:access',
    'module:attendance_gps:access',
  ],
};

export interface AuthenticatedPrincipal {
  userId: string;
  uid: string;
  loginId?: string | null;
  assignedUid?: string | null;
  email: string;
  displayName: string | null;
  platformRole: PlatformRole;
  accountStatus: AccountStatus;
  mustChangePassword?: boolean;
  optionalPasswordChange?: boolean;
  termsAcceptanceRequired?: boolean;
  activeTermsVersionCode?: string | null;
  sessionId?: string;
}

export interface ActiveSessionSummary {
  sessionId: string;
  authMethod: 'password' | 'firebase';
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface RoleDefinitionSummary {
  code: PlatformRole;
  displayName: string;
  description: string;
  permissions: readonly PermissionKey[];
}

export interface UserSummaryRecord {
  id: string;
  loginId?: string | null;
  assignedUid?: string | null;
  email: string;
  displayName: string | null;
  platformRole: PlatformRole;
  accountStatus: AccountStatus;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface TenantContext {
  organizationId: string;
  organizationCode: string;
  organizationSlug: string;
  organizationName: string;
  organizationStatus: OrganizationStatus;
  effectiveRole: PlatformRole;
  membershipRole: OrganizationMemberRole | null;
  verifiedByServer: true;
}

export type SubscriptionTier = 'foundation' | 'team' | 'enterprise';

export type SubscriptionVerificationStatus =
  | 'unverified'
  | 'pending_verification'
  | 'verified_active'
  | 'suspended'
  | 'expired'
  | 'cancelled';

export type PlanDurationType = 'monthly' | 'quarterly' | 'yearly' | 'custom';

export type Module003SubscriptionStatus =
  | 'PENDING_PAYMENT'
  | 'PAYMENT_VERIFIED'
  | 'PENDING_APPROVAL'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'CANCELLED'
  | 'PAYMENT_FAILED';

export type PaymentTransactionStatus =
  | 'PENDING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'REFUNDED';

export type PaymentVerificationState =
  | 'UNVERIFIED'
  | 'VERIFIED'
  | 'FAILED'
  | 'DISPUTED';

export type ApprovalDecisionState = 'PENDING' | 'APPROVED' | 'REJECTED';
export type ApprovalMode = 'MANUAL' | 'AUTO_24H';

export interface SubscriptionPlanFeatures {
  readonly validation: boolean;
  readonly collect: boolean;
  readonly analysis: boolean;
  readonly exportFormats: readonly string[];
  readonly maxMonthlyRecords: number | null;
}

export interface SubscriptionPlanRecord {
  id: string;
  code: string;
  name: string;
  description: string | null;
  priceCents: number;
  currency: string;
  durationType: PlanDurationType;
  durationDays: number;
  tierCode?: 'm2_starter' | 'm2_professional' | 'm2_vip' | null;
  durationMonths?: 1 | 2 | 3 | 6 | 9 | 12 | null;
  durationLabel?: string;
  maxUsers: number;
  features: SubscriptionPlanFeatures;
  isActive: boolean;
  subscribedOrgCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface OfficialTierDurationSlot {
  readonly tierCode: 'm2_starter' | 'm2_professional' | 'm2_vip';
  readonly durationMonths: 1 | 2 | 3 | 6 | 9 | 12;
  readonly durationLabel: string;
  readonly planCode: string;
  readonly defaultMaxUsers: number;
  readonly configured: boolean;
  readonly plan: SubscriptionPlanRecord | null;
}

export interface OfficialTierCatalogEntry {
  readonly tierCode: 'm2_starter' | 'm2_professional' | 'm2_vip';
  readonly name: string;
  readonly tagline: string;
  readonly allowedDurations: readonly [
    1 | 2 | 3 | 6 | 9 | 12,
    1 | 2 | 3 | 6 | 9 | 12,
  ];
  readonly durations: readonly OfficialTierDurationSlot[];
}

export type EffectiveSubscriptionAccessStatus =
  | 'ACTIVE'
  | 'GRACE_PERIOD'
  | 'EXPIRED'
  | 'PENDING_RENEWAL'
  | 'SUSPENDED'
  | 'PENDING_PAYMENT'
  | 'PAYMENT_VERIFIED'
  | 'PENDING_APPROVAL'
  | 'CANCELLED'
  | 'PAYMENT_FAILED'
  | 'NONE';

export interface OrganizationSubscriptionRecord {
  id: string;
  organizationId: string;
  organizationName?: string;
  organizationCode?: string;
  planId: string;
  planCode: string;
  planName: string;
  priceCents: number;
  currency: string;
  maxUsers: number;
  approvedMaxUsers?: number | null;
  features: SubscriptionPlanFeatures;
  status: Module003SubscriptionStatus;
  displayStatus?:
    | 'ACTIVE'
    | 'EXPIRING_SOON'
    | 'GRACE_PERIOD'
    | 'EXPIRED'
    | 'SUSPENDED'
    | 'PENDING_RENEWAL'
    | 'PENDING_PAYMENT'
    | 'PAYMENT_VERIFIED'
    | 'PENDING_APPROVAL'
    | 'CANCELLED'
    | 'PAYMENT_FAILED';
  effectiveAccessStatus?: EffectiveSubscriptionAccessStatus;
  tierCode?: 'm2_starter' | 'm2_professional' | 'm2_vip' | null;
  durationMonths?: 1 | 2 | 3 | 6 | 9 | 12 | null;
  durationLabel?: string | null;
  startsAt: string | null;
  expiresAt: string | null;
  paidStartsAt?: string | null;
  paidExpiresAt?: string | null;
  gracePeriodDays?: number;
  graceExpiresAt?: string | null;
  inGracePeriod?: boolean;
  graceDaysRemaining?: number;
  paymentVerifiedAt: string | null;
  autoApproveAt: string | null;
  approvedAt: string | null;
  approvedByUserId: string | null;
  approvedByEmail?: string | null;
  approvalType: ApprovalMode | null;
  rejectionReason: string | null;
  suspensionReason: string | null;
  renewalOfSubscriptionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TermsSectionRecord {
  readonly id: string;
  readonly order: number;
  readonly heading: string;
  readonly body: string;
}

export interface TermsVersionRecord {
  readonly id: string;
  readonly versionCode: string;
  readonly title: string;
  readonly summary: string | null;
  readonly isMandatory: boolean;
  readonly status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  readonly sections: readonly TermsSectionRecord[];
  readonly documentHash: string;
  readonly privacyPolicyVersion: string;
  readonly locationPolicyVersion: string;
  readonly publishedAt: string | null;
  readonly publishedByUserId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TermsAcceptanceRecord {
  readonly id: string;
  readonly userId: string;
  readonly organizationId: string | null;
  readonly termsVersionId: string;
  readonly versionCode: string;
  readonly documentHash: string;
  readonly status: string;
  readonly privacyConsentVersion: string;
  readonly locationPolicyAcknowledgedVersion: string;
  readonly deviceGpsPermissionGranted: boolean;
  readonly acceptedAt: string;
}

export interface OrganizationTermsMonitoringRow {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly organizationCode: string;
  readonly orgUid: string | null;
  readonly teamAdminUserId: string | null;
  readonly teamAdminDisplayName: string | null;
  readonly teamAdminEmail: string | null;
  readonly acceptanceStatus: 'ACCEPTED' | 'PENDING';
  readonly acceptedVersionCode: string | null;
  readonly acceptedAt: string | null;
}

export interface TermsAdminMonitoringOverview {
  readonly activeVersion: TermsVersionRecord | null;
  readonly organizations: readonly OrganizationTermsMonitoringRow[];
  readonly acceptedCount: number;
  readonly pendingCount: number;
  readonly versions: readonly TermsVersionRecord[];
  readonly recentAcceptances: readonly (TermsAcceptanceRecord & {
    readonly userDisplayName: string | null;
    readonly userEmail: string | null;
    readonly organizationName: string | null;
    readonly organizationCode: string | null;
  })[];
}

export interface PaymentTransactionRecord {
  id: string;
  organizationId: string;
  organizationName?: string;
  organizationCode?: string;
  subscriptionId: string;
  planId: string;
  planName?: string;
  paymentReference: string;
  providerCode: string;
  providerTransactionId: string | null;
  providerMode: 'sandbox_development' | 'live';
  amountCents: number;
  currency: string;
  status: PaymentTransactionStatus;
  verificationStatus: PaymentVerificationState;
  failureReason: string | null;
  paidAt: string | null;
  verifiedAt: string | null;
  refundedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentVerificationRecord {
  id: string;
  paymentTransactionId: string;
  organizationId: string;
  providerCode: string;
  providerEventId: string;
  verificationMethod: 'api' | 'webhook' | 'sandbox_webhook';
  signatureValid: boolean;
  verified: boolean;
  outcome: PaymentVerificationState;
  notes: string | null;
  verifiedAt: string;
}

export interface SubscriptionApprovalRecord {
  id: string;
  subscriptionId: string;
  organizationId: string;
  paymentTransactionId: string | null;
  decision: ApprovalDecisionState;
  approvalType: ApprovalMode | null;
  decidedByUserId: string | null;
  decidedByEmail?: string | null;
  reason: string | null;
  scheduledAutoApproveAt: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface SubscriptionAuditEventRecord {
  id: string;
  organizationId: string;
  subscriptionId: string | null;
  paymentTransactionId: string | null;
  actorUserId: string | null;
  actorEmail?: string | null;
  actorRole: string | null;
  action: string;
  previousStatus: string | null;
  newStatus: string | null;
  details: Record<string, unknown>;
  requestId?: string;
  createdAt: string;
}

export interface PaymentReceipt {
  receiptNumber: string;
  paymentReference: string;
  providerTransactionId: string | null;
  providerCode: string;
  providerMode: 'sandbox_development' | 'live';
  organizationId: string;
  organizationName: string;
  organizationCode: string;
  planName: string;
  planCode: string;
  subscriptionId: string;
  subscriptionStatus: Module003SubscriptionStatus;
  amountCents: number;
  currency: string;
  paymentStatus: PaymentTransactionStatus;
  verificationStatus: PaymentVerificationState;
  paidAt: string | null;
  verifiedAt: string | null;
  issuedAt: string;
}

export interface OrganizationBillingOverview {
  organizationId: string;
  organizationName: string;
  organizationCode: string;
  providerMode: 'sandbox_development' | 'live';
  isLiveProviderConfigured: boolean;
  currentSubscription: OrganizationSubscriptionRecord | null;
  latestPayment: PaymentTransactionRecord | null;
  latestApproval: SubscriptionApprovalRecord | null;
  activeUserCount: number;
  plans: readonly SubscriptionPlanRecord[];
  payments: readonly PaymentTransactionRecord[];
  auditHistory: readonly SubscriptionAuditEventRecord[];
  supportedCurrencies?: readonly ('NGN' | 'USD')[];
  usdToNgnRate?: number;
}

export interface AdminBillingOverview {
  providerMode: 'sandbox_development' | 'live';
  isLiveProviderConfigured: boolean;
  summary: {
    totalOrganizations: number;
    activePlans: number;
    pendingPayments: number;
    pendingApprovals: number;
    activeSubscriptions: number;
  };
  plans: readonly SubscriptionPlanRecord[];
  subscriptions: readonly OrganizationSubscriptionRecord[];
  payments: readonly PaymentTransactionRecord[];
}

export interface OrganizationSubscription {
  organizationId: string;
  tier: SubscriptionTier;
  verificationStatus: SubscriptionVerificationStatus;
  seatLimit: number;
  activeSeats: number;
  verifiedPaymentReference: string | null;
  updatedAt: string;
}

export type AdminCredentialStatus =
  | 'default'
  | 'custom'
  | 'expired'
  | 'pending_activation'
  | 'missing';

export interface OrganizationAdminSummary {
  userId: string;
  loginId?: string | null;
  assignedUid?: string | null;
  email: string;
  displayName: string | null;
  role: OrganizationMemberRole;
  status: 'active' | 'invited' | 'revoked';
  accountStatus?: AccountStatus;
  mustChangePassword?: boolean;
  usesDefaultPassword?: boolean;
  defaultPassword?: string | null;
  credentialStatus?: AdminCredentialStatus;
  isProtectedSuperAdmin?: boolean;
}

export interface ResetOrganizationAdminCredentialsResult {
  organizationId: string;
  organizationName: string;
  orgUid: string | null;
  organizationEmail: string | null;
  primaryAdmin: OrganizationAdminSummary;
  mode: 'default' | 'custom';
  defaultPassword: string | null;
  revokedSessions: number;
}

export interface Organization {
  id: string;
  code: string;
  orgPrefix?: string | null;
  orgUid?: string | null;
  slug: string;
  name: string;
  contactEmail: string | null;
  contactPhone: string | null;
  address: string | null;
  country: string | null;
  stateName?: string | null;
  lgaName?: string | null;
  assignedWorkLgaCode?: string | null;
  assignedWorkStateName?: string | null;
  assignedWorkLgaName?: string | null;
  geofenceConfigured?: boolean;
  organizationType: OrganizationType;
  registeredAt: string;
  firstLoginCompletedAt?: string | null;
  status: OrganizationStatus;
  subscriptionReference: string | null;
  subscriptionTier: SubscriptionTier;
  subscriptionStatus: SubscriptionVerificationStatus;
  seatLimit: number;
  userCount?: number;
  primaryAdmin?: OrganizationAdminSummary | null;
  archivedAt?: string | null;
  deletedAt?: string | null;
  deletionReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationDeleteImpact {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly orgUid: string | null;
  readonly status: OrganizationStatus;
  readonly memberCount: number;
  readonly activeSubscriptionCount: number;
  readonly subscriptionCount: number;
  readonly paymentTransactionCount: number;
  readonly submissionCount: number;
  readonly attendanceSessionCount: number;
  readonly gpsCaptureLogCount: number;
  readonly storedFileCount: number;
  readonly validationJobCount: number;
  readonly collectRecordCount: number;
  readonly collectFormCount: number;
  readonly savedAnalysisCount: number;
  readonly savedReportCount: number;
  readonly auditEventCount: number;
  readonly protectedRecordCount: number;
  readonly canHardDelete: boolean;
  readonly recommendedActions: readonly ('suspend' | 'close' | 'archive')[];
  readonly blockReasons: readonly string[];
}

export interface EligibleAdminCandidate {
  readonly userId: string;
  readonly assignedUid: string | null;
  readonly loginId: string | null;
  readonly email: string;
  readonly displayName: string | null;
  readonly accountStatus: AccountStatus;
  readonly platformRole: PlatformRole;
  readonly alreadyMember: boolean;
  readonly currentOrgRole: OrganizationMemberRole | null;
}

export interface OrganizationSettings {
  organizationId: string;
  timezone: string;
  locale: string;
  defaultExportFormat: 'csv' | 'xlsx' | 'json' | 'pdf';
  requireAdminApproval: boolean;
  dataRetentionDays: number;
  updatedAt: string;
}

export interface OrganizationMemberRecord {
  membershipId: string;
  organizationId: string;
  userId: string;
  loginId?: string | null;
  assignedUid?: string | null;
  email: string;
  displayName: string | null;
  memberRole: OrganizationMemberRole;
  membershipStatus: 'active' | 'invited' | 'suspended' | 'deactivated' | 'revoked';
  accountStatus: AccountStatus;
  isPrimaryAdmin: boolean;
  mustChangePassword?: boolean;
  lastLoginAt?: string | null;
  lastActivityAt?: string | null;
  grantedPermissions?: readonly GranularPermissionCode[];
  joinedAt: string;
}

export interface OrganizationProfileDetails {
  organization: Organization;
  settings: OrganizationSettings;
  userCount: number;
  activeAdminCount: number;
  primaryAdmin: OrganizationAdminSummary | null;
}

export interface OrganizationDashboardData extends OrganizationProfileDetails {
  subscriptionPlaceholder: {
    tier: SubscriptionTier;
    verificationStatus: SubscriptionVerificationStatus;
    reference: string | null;
    seatLimit: number;
    billingConnected: false;
    notice: string;
  };
  recentActivity: readonly OrganizationAuditEventRecord[];
}

export interface OrganizationMembership {
  id: string;
  organizationId: string;
  organizationCode: string;
  organizationUid?: string | null;
  organizationName: string;
  organizationSlug: string;
  organizationStatus: OrganizationStatus;
  firstLoginCompletedAt?: string | null;
  userId: string;
  role: OrganizationMemberRole;
  status: 'active' | 'invited' | 'revoked';
  createdAt: string;
}

export type ModulePermissionDomain =
  | 'validation'
  | 'collect'
  | 'analysis'
  | 'reports'
  | 'user_management'
  | 'org_settings';

export type ModulePermissionAction =
  | 'view'
  | 'create'
  | 'edit'
  | 'delete'
  | 'export'
  | 'approve';

export type GranularPermissionCode = `${ModulePermissionDomain}:${ModulePermissionAction}`;

export const MODULE_PERMISSION_DOMAINS: readonly {
  domain: ModulePermissionDomain;
  label: string;
  actions: readonly ModulePermissionAction[];
  orgUserAllowedActions: readonly ModulePermissionAction[];
}[] = [
  {
    domain: 'validation',
    label: 'Validation',
    actions: ['view', 'create', 'edit', 'delete', 'export', 'approve'],
    orgUserAllowedActions: ['view', 'create', 'edit', 'export'],
  },
  {
    domain: 'collect',
    label: 'Collect',
    actions: ['view', 'create', 'edit', 'delete', 'export', 'approve'],
    orgUserAllowedActions: ['view', 'create', 'edit', 'export'],
  },
  {
    domain: 'analysis',
    label: 'Analysis',
    actions: ['view', 'create', 'edit', 'delete', 'export', 'approve'],
    orgUserAllowedActions: ['view', 'create', 'export'],
  },
  {
    domain: 'reports',
    label: 'Reports',
    actions: ['view', 'create', 'edit', 'delete', 'export', 'approve'],
    orgUserAllowedActions: ['view', 'export'],
  },
  {
    domain: 'user_management',
    label: 'User Management',
    actions: ['view', 'create', 'edit', 'delete', 'approve'],
    orgUserAllowedActions: [],
  },
  {
    domain: 'org_settings',
    label: 'Organization Settings',
    actions: ['view', 'edit'],
    orgUserAllowedActions: [],
  },
] as const;

export const ALL_GRANULAR_PERMISSIONS: readonly GranularPermissionCode[] =
  MODULE_PERMISSION_DOMAINS.flatMap((entry) =>
    entry.actions.map(
      (action) => `${entry.domain}:${action}` as GranularPermissionCode,
    ),
  );

export type InvitationStatus = 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED';

export interface UserInvitationRecord {
  id: string;
  organizationId: string;
  assignedUid?: string | null;
  email: string;
  displayName: string | null;
  invitedRole: OrganizationMemberRole;
  initialPermissions: readonly GranularPermissionCode[];
  status: InvitationStatus;
  invitedByUserId: string | null;
  invitedByEmail?: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  lastSentAt?: string | null;
  resendCount?: number;
  createdAt: string;
}

export interface OrganizationSeatPolicy {
  hasActiveSubscription: boolean;
  subscriptionStatus: Module003SubscriptionStatus | 'NONE';
  planName: string | null;
  maxUsers: number;
  activeUsers: number;
  pendingInvites: number;
  usedSeats: number;
  availableSeats: number;
  canAddUsers: boolean;
  blockReason: string | null;
}

export interface OrgUsersDashboardSummary {
  totalUsers: number;
  activeUsers: number;
  suspendedUsers?: number;
  deactivatedUsers?: number;
  pendingInvites: number;
  pendingRegistrations?: number;
  activeRegistrationLinks?: number;
  availableSeats: number;
  seatPolicy: OrganizationSeatPolicy;
  subscriptionFeatures?: SubscriptionPlanFeatures | null;
}

export interface PlatformUserStatistics {
  totalUsers: number;
  activeUsers: number;
  suspendedUsers: number;
  disabledUsers: number;
  lockedUsers: number;
  pendingInvites: number;
  superAdmins: number;
  orgAdmins: number;
  orgUsers: number;
}

export interface ModuleUpdateManifest {
  moduleId: string;
  version: string;
  minCoreVersion: string;
  targetSchemaVersion: number;
  compatibleApiVersions: readonly string[];
  migrationKeys: readonly string[];
  releaseNotes: string;
  issuedAt: string;
  signature: string;
}

export interface ModuleUpdateStatusRecord {
  moduleId: string;
  displayName: string;
  installedVersion: string;
  previousVersion: string | null;
  schemaVersion: number;
  previousSchemaVersion: number | null;
  status: 'installed' | 'updating' | 'rolled_back' | 'failed';
  lastError: string | null;
  compatible: boolean;
  updatedAt: string;
}

export interface AuthProviderInterface {
  verifyToken(token: string): Promise<AuthenticatedPrincipal>;
}

export interface AuthorizationService {
  getPermissionsForRole(role: PlatformRole): readonly PermissionKey[];
  hasPermission(role: PlatformRole, permission: PermissionKey): boolean;
  assertPermission(role: PlatformRole, permission: PermissionKey): void;
}

// Module 005: Approval & Submission Workflow contracts

export type SubmissionType =
  | 'validation_report'
  | 'collect_submission'
  | 'analysis_report';

export type SubmissionStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'FORWARDING'
  | 'FORWARDED'
  | 'FORWARD_FAILED'
  | 'WITHDRAWN';

export type ForwardingQueueStatus =
  | 'QUEUED'
  | 'IN_PROGRESS'
  | 'SUCCEEDED'
  | 'RETRY_SCHEDULED'
  | 'FAILED';

export type NotificationEventType =
  | 'submission.received'
  | 'submission.awaiting_review'
  | 'submission.approved'
  | 'submission.rejected'
  | 'forwarding.succeeded'
  | 'forwarding.failed'
  | 'user.registration_requested'
  | 'user.registration_approved'
  | 'user.registration_approval_failed'
  | 'user.registration_email_failed'
  | 'attendance.exception'
  | 'attendance.override'
  | 'org.updated'
  | 'chat.message_received';

export interface SubmissionFileRef {
  readonly fileId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly checksumSha256?: string;
  readonly storageRef?: string;
}

export interface SubmissionSourceCapability {
  readonly submissionType: SubmissionType;
  readonly sourceModuleId: 'm2-validation' | 'm2-collect' | 'm2-analysis';
  readonly label: string;
  readonly integrationState: 'active' | 'interface_ready_pending_module';
  readonly allowsPostRejectionEdit: boolean;
  readonly note: string;
}

export interface SubmissionVersionRecord {
  readonly id: string;
  readonly submissionId: string;
  readonly versionNumber: number;
  readonly title: string;
  readonly summary: string | null;
  readonly payloadSnapshot: Record<string, unknown>;
  readonly snapshotSha256: string;
  readonly fileReferences: readonly SubmissionFileRef[];
  readonly validationSummary: Record<string, unknown>;
  readonly createdByUserId: string;
  readonly createdByEmail?: string | null;
  readonly isImmutable: boolean;
  readonly createdAt: string;
}

export interface SubmissionDecisionRecord {
  readonly id: string;
  readonly submissionId: string;
  readonly submissionVersionId: string;
  readonly reviewerUserId: string;
  readonly reviewerEmail?: string | null;
  readonly reviewerDisplayName?: string | null;
  readonly decision: 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
  readonly reason: string | null;
  readonly notes: string | null;
  readonly createdAt: string;
}

export interface ForwardingAttemptRecord {
  readonly id: string;
  readonly attemptNumber: number;
  readonly endpointUrl: string;
  readonly httpStatus: number | null;
  readonly outcome:
    | 'SUCCEEDED'
    | 'RETRYABLE_FAILURE'
    | 'PERMANENT_FAILURE'
    | 'CONFIG_MISSING';
  readonly errorMessage: string | null;
  readonly durationMs: number | null;
  readonly createdAt: string;
}

export interface CentralAcknowledgementRecord {
  readonly id: string;
  readonly centralReceiptId: string;
  readonly idempotencyKey: string;
  readonly statusCode: number;
  readonly responseDigest: string;
  readonly remoteOrganizationVerified: boolean;
  readonly acknowledgedAt: string;
}

export interface ForwardingJobRecord {
  readonly id: string;
  readonly submissionId: string;
  readonly submissionVersionId: string;
  readonly idempotencyKey: string;
  readonly status: ForwardingQueueStatus;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly nextAttemptAt: string;
  readonly lastAttemptAt: string | null;
  readonly lastError: string | null;
  readonly lastHttpStatus: number | null;
  readonly targetEndpoint: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SubmissionGpsMetadata {
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly accuracyMeters: number | null;
  readonly status: 'captured' | 'denied' | 'unavailable' | 'manual' | 'none';
  readonly capturedAt?: string | null;
  readonly timezone?: string | null;
  readonly consentGranted?: boolean;
}

export interface SubmissionRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly organizationName?: string;
  readonly submissionType: SubmissionType;
  readonly sourceModuleId: 'm2-validation' | 'm2-collect' | 'm2-analysis';
  readonly sourceRecordRef: string | null;
  readonly title: string;
  readonly summary: string | null;
  readonly status: SubmissionStatus;
  readonly currentVersion: number;
  readonly submittedByUserId: string;
  readonly submittedByEmail?: string | null;
  readonly submittedByName?: string | null;
  readonly reviewedByUserId: string | null;
  readonly reviewedByEmail?: string | null;
  readonly reviewedByName?: string | null;
  readonly parentSubmissionId: string | null;
  readonly lockedAfterApproval: boolean;
  readonly rejectionReason: string | null;
  readonly forwardingStatus: ForwardingQueueStatus | null;
  readonly forwardingError: string | null;
  readonly centralReceiptId: string | null;
  readonly submittedAt: string | null;
  readonly resubmittedAt?: string | null;
  readonly clientCapturedAt?: string | null;
  readonly clientTimezone?: string | null;
  readonly gpsMetadata?: SubmissionGpsMetadata | null;
  readonly archivedAt?: string | null;
  readonly deletedAt?: string | null;
  readonly deletedByUserId?: string | null;
  readonly deletionReason?: string | null;
  readonly reviewStartedAt: string | null;
  readonly decidedAt: string | null;
  readonly forwardedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SubmissionDetailBundle {
  readonly submission: SubmissionRecord;
  readonly versions: readonly SubmissionVersionRecord[];
  readonly decisions: readonly SubmissionDecisionRecord[];
  readonly forwardingJob: ForwardingJobRecord | null;
  readonly forwardingAttempts: readonly ForwardingAttemptRecord[];
  readonly acknowledgement: CentralAcknowledgementRecord | null;
  readonly centralServerConfigured: boolean;
  readonly sourceCapability: SubmissionSourceCapability;
}

export interface WorkflowNotificationRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly submissionId: string | null;
  readonly category?: string;
  readonly referenceType?: string | null;
  readonly referenceId?: string | null;
  readonly targetView?: string | null;
  readonly eventType: NotificationEventType;
  readonly title: string;
  readonly message: string;
  readonly isRead: boolean;
  readonly readAt: string | null;
  readonly createdAt: string;
}

export interface SubmissionUserSummaryItem {
  readonly userId: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly count: number;
}

export interface SubmissionQueueSummary {
  readonly pendingCount: number;
  readonly underReviewCount: number;
  readonly readyToUploadCount?: number;
  readonly approvedForwardingCount: number;
  readonly forwardedCount: number;
  readonly failedForwardCount: number;
  readonly rejectedCount: number;
  readonly totalCount?: number;
  readonly validationCount?: number;
  readonly collectCount?: number;
  readonly analysisCount?: number;
  readonly resubmittedCount?: number;
  readonly archivedCount?: number;
  readonly byUser?: readonly SubmissionUserSummaryItem[];
}

// Module 006: File Storage & Export Engine contracts

export type StoredFileStatus =
  | 'UPLOADING'
  | 'ACTIVE'
  | 'ARCHIVED'
  | 'DELETED'
  | 'QUARANTINED';

export type FileScanStatus =
  | 'PENDING'
  | 'CLEAN'
  | 'INFECTED'
  | 'SKIPPED_UNCONFIGURED';

export type StorageProviderKind = 'local' | 'cloud_object';

export type ExportJobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'EXPIRED'
  | 'CANCELLED';

export type ExportSourceModuleId =
  | 'm2-approval'
  | 'm2-storage'
  | 'm2-validation'
  | 'm2-collect'
  | 'm2-analysis'
  | 'm2-reporting'
  | 'm2-attendance-gps';

export type ExportResourceType =
  | 'approved_submissions'
  | 'organization_reports'
  | 'validation_datasets'
  | 'validation_job_records'
  | 'collect_records'
  | 'collect_form_records'
  | 'analysis_summaries'
  | 'analysis_pivot_report'
  | 'unified_report'
  | 'attendance_report';

export interface StoragePolicyRecord {
  readonly id: string;
  readonly organizationId: string | null;
  readonly maxFileSizeBytes: number;
  readonly orgStorageQuotaBytes: number;
  readonly allowedExtensions: readonly string[];
  readonly defaultShareTtlHours: number;
  readonly exportRetentionHours: number;
  readonly storageProviderMode: StorageProviderKind;
  readonly isMalwareScannerConfigured: boolean;
  readonly updatedAt: string;
}

export interface OrganizationStorageUsageRecord {
  readonly organizationId: string;
  readonly activeFileCount: number;
  readonly archivedFileCount: number;
  readonly totalBytesUsed: number;
  readonly exportBytesUsed: number;
  readonly quotaBytes: number;
  readonly maxFileSizeBytes: number;
  readonly utilizationPercent: number;
  readonly lastCalculatedAt: string;
}

export interface StoredFileRecord {
  readonly id: string;
  readonly fileKey: string;
  readonly organizationId: string;
  readonly uploadedByUserId: string;
  readonly uploadedByEmail?: string | null;
  readonly uploadedByName?: string | null;
  readonly originalName: string;
  readonly safeName: string;
  readonly extension: string;
  readonly mimeType: string;
  readonly detectedMimeType: string | null;
  readonly sizeBytes: number;
  readonly checksumSha256: string;
  readonly status: StoredFileStatus;
  readonly scanStatus: FileScanStatus;
  readonly scanMessage: string | null;
  readonly sourceModuleId: string | null;
  readonly linkedSubmissionId: string | null;
  readonly retentionProtected: boolean;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly restoredAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface FileShareLinkRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly fileId: string;
  readonly createdByUserId: string;
  readonly createdByEmail?: string | null;
  readonly permissionScope: 'download' | 'preview';
  readonly maxDownloads: number | null;
  readonly downloadCount: number;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly shareUrl?: string;
  readonly status: 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'EXHAUSTED';
  readonly createdAt: string;
}

export interface FileAccessLogRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly fileId: string;
  readonly shareLinkId: string | null;
  readonly actorUserId: string | null;
  readonly actorEmail?: string | null;
  readonly accessType:
    | 'UPLOAD'
    | 'DOWNLOAD'
    | 'PREVIEW'
    | 'SHARE_DOWNLOAD'
    | 'ARCHIVE'
    | 'DELETE'
    | 'RESTORE';
  readonly status: 'SUCCESS' | 'DENIED' | 'FAILED';
  readonly createdAt: string;
}

export interface UploadSessionInitResult {
  readonly sessionId: string;
  readonly sessionToken: string;
  readonly organizationId: string;
  readonly safeName: string;
  readonly totalBytes: number;
  readonly chunkSizeBytes: number;
  readonly totalChunks: number;
  readonly expiresAt: string;
}

export interface PdfFormattingOptions {
  readonly orientation?: 'portrait' | 'landscape';
  readonly subtitle?: string;
  readonly includeSummary?: boolean;
  readonly includePageNumbers?: boolean;
}

export interface ExportJobRecord {
  readonly id: string;
  readonly exportCode: string;
  readonly organizationId: string;
  readonly requestedByUserId: string;
  readonly requestedByEmail?: string | null;
  readonly sourceModuleId: ExportSourceModuleId;
  readonly resourceType: ExportResourceType;
  readonly format: 'xlsx' | 'csv' | 'pdf';
  readonly title: string;
  readonly status: ExportJobStatus;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly rowCount: number | null;
  readonly outputFileId: string | null;
  readonly outputFileName?: string | null;
  readonly outputFileSizeBytes?: number | null;
  readonly errorMessage: string | null;
  readonly expiresAt: string | null;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// Module 007: M2 Validation Engine contracts

export type ValidationJobStatus =
  | 'UPLOADED'
  | 'MAPPED'
  | 'QUEUED'
  | 'PARSING'
  | 'VALIDATING'
  | 'REVALIDATING'
  | 'COMPLETED'
  | 'PARTIAL_FAILURE'
  | 'FAILED'
  | 'CANCELLED';

export type ValidationJobPhase =
  | 'UPLOAD'
  | 'MAP'
  | 'PARSE'
  | 'VALIDATE'
  | 'REVALIDATE'
  | 'DONE';

export type ValidationRecordOverallStatus =
  | 'VALID'
  | 'FAILED'
  | 'PENDING'
  | 'VERIFICATION_UNAVAILABLE';

export type ValidationFormatStatus =
  | 'PENDING'
  | 'FORMAT_VALID'
  | 'FORMAT_INVALID';

export type ValidationVerificationStatus =
  | 'PENDING'
  | 'BANK_VERIFIED'
  | 'NAME_MATCHED'
  | 'NAME_MISMATCH'
  | 'NOT_FOUND'
  | 'VERIFICATION_UNAVAILABLE'
  | 'SKIPPED';

export type ValidationCorrectionStatus =
  | 'NONE'
  | 'CORRECTED_PENDING_REVALIDATION'
  | 'REVALIDATED';

export type BankVerificationProviderMode = 'sandbox_development' | 'live';

export type NameMatchMode = 'normalized' | 'fuzzy' | 'exact';

export interface NameMatchConfig {
  readonly mode: NameMatchMode;
  readonly minSimilarity: number;
}

export interface ValidationColumnMappingConfig {
  readonly accountNumberColumn: string;
  readonly accountNameColumn: string;
  readonly bankNameColumn: string;
  readonly bankCodeColumn?: string | null;
}

export interface WorksheetSummary {
  readonly sheetIndex: number;
  readonly sheetName: string;
  readonly estimatedRowCount: number;
  readonly headers: readonly string[];
}

export interface WorkbookInspectionResult {
  readonly fileId: string;
  readonly fileName: string;
  readonly sheets: readonly WorksheetSummary[];
  readonly selectedSheetIndex: number;
  readonly selectedSheetName: string;
  readonly headers: readonly string[];
  readonly autoDetectedMapping: Partial<ValidationColumnMappingConfig>;
  readonly previewRows: readonly Record<string, string>[];
}

export interface ValidationJobRecord {
  readonly id: string;
  readonly jobCode: string;
  readonly organizationId: string;
  readonly createdByUserId: string;
  readonly createdByEmail?: string | null;
  readonly storedFileId: string;
  readonly fileName: string;
  readonly sheetName: string | null;
  readonly sheetIndex: number;
  readonly status: ValidationJobStatus;
  readonly phase: ValidationJobPhase;
  readonly providerMode: BankVerificationProviderMode;
  readonly nameMatchConfig: NameMatchConfig;
  readonly totalRecords: number;
  readonly processedRecords: number;
  readonly validCount: number;
  readonly failedCount: number;
  readonly pendingCount: number;
  readonly unavailableCount: number;
  readonly duplicateCount: number;
  readonly cancellationRequested: boolean;
  readonly errorMessage: string | null;
  readonly linkedSubmissionId: string | null;
  readonly linkedSubmissionStatus?: SubmissionStatus | null;
  readonly mapping: (ValidationColumnMappingConfig & {
    readonly detectedHeaders: readonly string[];
    readonly previewRows: readonly Record<string, string>[];
    readonly confirmedAt: string | null;
  }) | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ValidationRecordItem {
  readonly id: string;
  readonly validationJobId: string;
  readonly organizationId: string;
  readonly rowNumber: number;
  readonly originalAccountNumberMasked: string;
  readonly originalAccountName: string;
  readonly originalBankName: string;
  readonly originalBankCode: string | null;
  readonly originalRowData: Record<string, string>;
  readonly currentAccountNumberMasked: string;
  readonly currentAccountName: string;
  readonly currentBankName: string;
  readonly currentBankCode: string | null;
  readonly overallStatus: ValidationRecordOverallStatus;
  readonly formatStatus: ValidationFormatStatus;
  readonly verificationStatus: ValidationVerificationStatus;
  readonly bankVerified: boolean;
  readonly verifiedAccountName: string | null;
  readonly nameMatchScore: number | null;
  readonly providerName: string | null;
  readonly providerReference: string | null;
  readonly isDuplicate: boolean;
  readonly failureCode: string | null;
  readonly failureReason: string | null;
  readonly correctionStatus: ValidationCorrectionStatus;
  readonly correctionCount: number;
  readonly requiresRevalidation: boolean;
  readonly lastValidatedAt: string | null;
  readonly updatedAt: string;
}

export interface ValidationRecordCorrectionItem {
  readonly id: string;
  readonly editedByUserId: string;
  readonly editedByEmail?: string | null;
  readonly previousAccountNumberMasked: string;
  readonly newAccountNumberMasked: string;
  readonly previousAccountName: string;
  readonly newAccountName: string;
  readonly previousBankName: string;
  readonly newBankName: string;
  readonly previousBankCode: string | null;
  readonly newBankCode: string | null;
  readonly reason: string | null;
  readonly createdAt: string;
}

export interface ValidationRecordHistoryItem {
  readonly id: string;
  readonly attemptNumber: number;
  readonly triggerType: 'INITIAL' | 'SINGLE_REVALIDATION' | 'BULK_REVALIDATION';
  readonly accountNumberMasked: string;
  readonly accountName: string;
  readonly bankName: string;
  readonly bankCode: string | null;
  readonly overallStatus: ValidationRecordOverallStatus;
  readonly formatStatus: ValidationFormatStatus;
  readonly verificationStatus: ValidationVerificationStatus;
  readonly verifiedAccountName: string | null;
  readonly nameMatchScore: number | null;
  readonly failureReason: string | null;
  readonly providerReference: string | null;
  readonly triggeredByEmail?: string | null;
  readonly validatedAt: string;
}

export interface ValidationRecordDetailBundle {
  readonly record: ValidationRecordItem;
  readonly corrections: readonly ValidationRecordCorrectionItem[];
  readonly history: readonly ValidationRecordHistoryItem[];
}

export interface BankDirectoryEntry {
  readonly code: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly accountNumberLength: number;
}

export type RegistrationNotificationStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'SENT'
  | 'FAILED'
  | 'EXPIRED'
  | 'COMPLETED';

export type RegistrationNotificationEventType =
  | 'org.registered'
  | 'company_admin.created'
  | 'user.created'
  | 'account.activated'
  | 'login.first_succeeded'
  | 'password.changed_after_initial'
  | 'password.reset_requested'
  | 'activation.failed_or_expired';

export interface RegistrationNotificationRecord {
  readonly id: string;
  readonly organizationId: string | null;
  readonly organizationName?: string | null;
  readonly userId: string | null;
  readonly invitationId: string | null;
  readonly eventType: RegistrationNotificationEventType;
  readonly recipientEmail: string;
  readonly subject: string;
  readonly assignedUid: string | null;
  readonly status: RegistrationNotificationStatus;
  readonly providerCode: string | null;
  readonly providerMessageId: string | null;
  readonly errorMessage: string | null;
  readonly attemptCount: number;
  readonly requiresConfiguration: boolean;
  readonly metadata: Record<string, unknown>;
  readonly processedAt: string | null;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type FaceCaptureStatus = 'NOT_CAPTURED' | 'FACE_CAPTURE_ONLY';
export type VerificationOverallStatus = 'NOT_VERIFIED';

export interface UserVerificationRecordSummary {
  readonly id: string;
  readonly userId: string;
  readonly userEmail?: string | null;
  readonly userDisplayName?: string | null;
  readonly userAssignedUid?: string | null;
  readonly organizationId: string;
  readonly faceCaptureReference: string | null;
  readonly faceCaptureStatus: FaceCaptureStatus;
  readonly hasFaceCapture: boolean;
  readonly gpsLatitude: number | null;
  readonly gpsLongitude: number | null;
  readonly gpsAccuracyMeters: number | null;
  readonly gpsCaptureTimestamp: string | null;
  readonly consentGranted: boolean;
  readonly consentTimestamp: string | null;
  readonly verificationStatus: VerificationOverallStatus;
  readonly verificationNote: string;
  readonly retentionExpiresAt: string | null;
  readonly deletedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PersonnelProfileCompletion {
  readonly completedFields: number;
  readonly totalFields: number;
  readonly percentage: number;
  readonly missingFields: readonly string[];
}

export interface PersonnelFinancialSummary {
  readonly hasBankDetails: boolean;
  readonly bankName: string | null;
  readonly bankCode: string | null;
  readonly bankAccountName: string | null;
  readonly maskedAccountNumber: string | null;
  readonly bankAccountLast4: string | null;
  readonly updatedAt: string | null;
}

export interface PersonnelProfileBundle {
  readonly userId: string;
  readonly organizationId: string | null;
  readonly organizationName: string | null;
  readonly organizationUid: string | null;
  readonly assignedUid: string | null;
  readonly loginId: string | null;
  readonly email: string;
  readonly displayName: string | null;
  readonly role: PlatformRole;
  readonly roleLabel: string;
  readonly accountStatus: AccountStatus;
  readonly membershipStatus: string | null;
  readonly registrationDate: string;
  readonly lastLoginAt: string | null;
  readonly primaryPhone: string | null;
  readonly departmentTeam: string | null;
  readonly address: string | null;
  readonly dateOfBirth: string | null;
  readonly gender: string | null;
  readonly qualifications: string | null;
  readonly emergencyContactName: string | null;
  readonly emergencyContactPhone: string | null;
  readonly bio: string | null;
  readonly avatarDataUrl: string | null;
  readonly completion: PersonnelProfileCompletion;
  readonly financial: PersonnelFinancialSummary;
  readonly canEditProfile: boolean;
  readonly canManageFinancial: boolean;
  readonly canRevealFinancial: boolean;
  readonly updatedAt: string | null;
}

export interface PersonnelDirectoryEntry {
  readonly userId: string;
  readonly organizationId: string | null;
  readonly organizationName: string | null;
  readonly assignedUid: string | null;
  readonly loginId: string | null;
  readonly email: string;
  readonly displayName: string | null;
  readonly role: PlatformRole;
  readonly accountStatus: AccountStatus;
  readonly departmentTeam: string | null;
  readonly hasBankDetails: boolean;
  readonly completionPercentage: number;
}

export type UserRegistrationRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export type StaffRegistrationLinkStatus =
  | 'ACTIVE'
  | 'REVOKED'
  | 'EXPIRED'
  | 'LIMIT_REACHED';

export interface StaffRegistrationLinkRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly linkCode: string;
  readonly description: string | null;
  readonly status: StaffRegistrationLinkStatus;
  readonly effectiveStatus: StaffRegistrationLinkStatus;
  readonly maxRegistrations: number | null;
  readonly registrationsCount: number;
  readonly remainingRegistrations: number | null;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly createdByUserId: string | null;
  readonly createdByName: string | null;
  readonly registrationUrl: string;
  readonly isUsable: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StaffRegistrationLinkDetailBundle {
  readonly link: StaffRegistrationLinkRecord;
  readonly requests: readonly UserRegistrationRequestRecord[];
}

export interface PublicRegistrationOrganizationInfo {
  readonly organizationName: string;
  readonly organizationUid: string | null;
  readonly registrationCode: string;
  readonly status: OrganizationStatus;
  readonly linkCode?: string | null;
  readonly linkDescription?: string | null;
  readonly expiresAt?: string | null;
  readonly maxRegistrations?: number | null;
  readonly registrationsCount?: number | null;
  readonly remainingRegistrations?: number | null;
}

export interface PublicUserRegistrationConfirmation {
  readonly requestReference: string;
  readonly fullName: string;
  readonly email: string;
  readonly phoneNumber: string;
  readonly organizationName: string;
  readonly organizationUid: string | null;
  readonly linkCode?: string | null;
  readonly status: 'PENDING';
  readonly submittedAt: string;
}

export interface UserRegistrationRequestRecord {
  readonly id: string;
  readonly requestReference: string;
  readonly organizationId: string;
  readonly organizationName: string;
  readonly organizationUid: string | null;
  readonly registrationLinkId?: string | null;
  readonly registrationLinkCode?: string | null;
  readonly fullName: string;
  readonly email: string;
  readonly phoneNumber: string;
  readonly status: UserRegistrationRequestStatus;
  readonly rejectionReason: string | null;
  readonly assignedUid: string | null;
  readonly createdUserId: string | null;
  readonly reviewedByUserId: string | null;
  readonly reviewedByName: string | null;
  readonly reviewedAt: string | null;
  readonly submittedAt: string;
  readonly updatedAt: string;
  readonly emailNotification: {
    readonly id: string;
    readonly status: RegistrationNotificationStatus;
    readonly errorMessage: string | null;
    readonly attemptCount: number;
    readonly requiresConfiguration: boolean;
    readonly sentAt: string | null;
  } | null;
}

export interface UserRegistrationSummaryCounts {
  readonly pending: number;
  readonly approved: number;
  readonly rejected: number;
  readonly total: number;
}

export interface ApproveUserRegistrationResult {
  readonly request: UserRegistrationRequestRecord;
  readonly member: OrganizationMemberRecord;
  readonly credentials: {
    readonly assignedUid: string;
    readonly initialPassword: string;
  };
  readonly notification: RegistrationNotificationRecord;
}

