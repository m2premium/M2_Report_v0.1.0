import { relations } from 'drizzle-orm';
import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  AnalysisChartConfig,
  AnalysisExecutionResult,
  AnalysisFilterConfig,
  AnalysisPivotConfig,
  AnalysisStatisticalSummary,
} from '../shared/types/analysis.ts';
import type {
  GeoJsonMultiPolygonCoordinates,
  GeoJsonPolygonCoordinates,
} from '../shared/types/attendanceGps.ts';
import type {
  CollectAttachmentRef,
  CollectConflictDetails,
  CollectFormSchema,
} from '../shared/types/collect.ts';
import type {
  ReportExecutionResult,
  ReportFilterInput,
  ReportSummaryMetric,
} from '../shared/types/reporting.ts';
import type {
  NameMatchConfig,
  PdfFormattingOptions,
  SubmissionFileRef,
  SubmissionGpsMetadata,
  SubscriptionPlanFeatures,
  ValidationColumnMappingConfig,
} from '../shared/types/tenant.ts';
import type {
  AlphaAttachmentMeta,
  AlphaCitation,
} from '../shared/types/alpha.ts';

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').notNull().unique(),
    loginId: text('login_id'),
    assignedUid: text('assigned_uid'),
    email: text('email').notNull(),
    displayName: text('display_name'),
    platformRole: text('platform_role').notNull().default('org_user'), // super_admin | org_admin | org_user
    accountStatus: text('account_status').notNull().default('active'), // active | invited | pending_activation | locked | suspended | disabled
    lastLoginAt: timestamp('last_login_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('users_email_unique_idx').on(table.email),
    uniqueIndex('users_login_id_unique_idx').on(table.loginId),
    uniqueIndex('users_assigned_uid_unique_idx').on(table.assignedUid),
    index('users_email_idx').on(table.email),
  ],
);

export const organizations = pgTable(
  'organizations',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull(),
    orgPrefix: text('org_prefix'),
    orgUid: text('org_uid'),
    uidNextSerial: integer('uid_next_serial').notNull().default(1),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    address: text('address'),
    country: text('country'),
    stateName: text('state_name'),
    lgaName: text('lga_name'),
    assignedWorkLgaCode: text('assigned_work_lga_code'),
    assignedWorkStateName: text('assigned_work_state_name'),
    assignedWorkLgaName: text('assigned_work_lga_name'),
    geofenceConfigured: boolean('geofence_configured').notNull().default(false),
    organizationType: text('organization_type').notNull().default('enterprise'),
    registeredAt: timestamp('registered_at').defaultNow().notNull(),
    firstLoginCompletedAt: timestamp('first_login_completed_at'),
    status: text('status').notNull().default('PENDING'), // PENDING | ACTIVE | SUSPENDED | INACTIVE | CLOSED
    subscriptionReference: text('subscription_reference'),
    subscriptionTier: text('subscription_tier').notNull().default('foundation'),
    subscriptionStatus: text('subscription_status').notNull().default('unverified'),
    organizationCreatedAt: timestamp('organization_created_at'),
    subscriptionCompletionDeadline: timestamp('subscription_completion_deadline'),
    restrictedNotificationStartAt: timestamp('restricted_notification_start_at'),
    onboardingSubscriptionStatus: text('onboarding_subscription_status')
      .notNull()
      .default('NOT_APPLICABLE'), // PENDING_SUBSCRIPTION | RESTRICTED_NOTIFICATION_PERIOD | SUBSCRIPTION_REQUIRED | COMPLETED | NOT_APPLICABLE
    seatLimit: integer('seat_limit').notNull().default(10),
    primaryAdminUserId: integer('primary_admin_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    archivedAt: timestamp('archived_at'),
    deletedAt: timestamp('deleted_at'),
    deletedByUserId: integer('deleted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    deletionReason: text('deletion_reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('organizations_code_idx').on(table.code),
    uniqueIndex('organizations_org_uid_idx').on(table.orgUid),
    uniqueIndex('organizations_slug_idx').on(table.slug),
    index('organizations_status_idx').on(table.status),
    index('organizations_country_idx').on(table.country),
    index('organizations_type_idx').on(table.organizationType),
    index('organizations_work_lga_idx').on(table.assignedWorkLgaCode),
    index('organizations_deleted_at_idx').on(table.deletedAt),
    index('organizations_contact_email_idx').on(table.contactEmail),
  ],
);

export const userCredentials = pgTable('user_credentials', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  passwordHash: text('password_hash').notNull(),
  algorithm: text('algorithm').notNull().default('scrypt'),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until'),
  lastFailedAt: timestamp('last_failed_at'),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  optionalPasswordChange: boolean('optional_password_change')
    .notNull()
    .default(false),
  tempPasswordExpiresAt: timestamp('temp_password_expires_at'),
  passwordChangedAt: timestamp('password_changed_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: serial('id').primaryKey(),
    sessionId: text('session_id').notNull().unique(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    activeOrganizationId: integer('active_organization_id').references(
      () => organizations.id,
      { onDelete: 'set null' },
    ),
    authMethod: text('auth_method').notNull().default('password'), // password | firebase
    accessScope: text('access_scope'), // super_admin | team_admin | user
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at').notNull(),
    lastActivityAt: timestamp('last_activity_at').defaultNow().notNull(),
    revokedAt: timestamp('revoked_at'),
    revokedReason: text('revoked_reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('auth_sessions_user_idx').on(table.userId),
    index('auth_sessions_expires_idx').on(table.expiresAt),
  ],
);

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at').notNull(),
    usedAt: timestamp('used_at'),
    requestedIp: text('requested_ip'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('password_reset_tokens_user_idx').on(table.userId)],
);

export const roleDefinitions = pgTable('role_definitions', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // super_admin | org_admin | org_user
  displayName: text('display_name').notNull(),
  description: text('description').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const permissionDefinitions = pgTable('permission_definitions', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  description: text('description').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const rolePermissions = pgTable(
  'role_permissions',
  {
    id: serial('id').primaryKey(),
    roleId: integer('role_id')
      .references(() => roleDefinitions.id, { onDelete: 'cascade' })
      .notNull(),
    permissionId: integer('permission_id')
      .references(() => permissionDefinitions.id, { onDelete: 'cascade' })
      .notNull(),
  },
  (table) => [
    uniqueIndex('role_permissions_role_perm_idx').on(
      table.roleId,
      table.permissionId,
    ),
  ],
);

export const userRoleAssignments = pgTable(
  'user_role_assignments',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    roleId: integer('role_id')
      .references(() => roleDefinitions.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    assignedByUserId: integer('assigned_by_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('user_role_assignments_user_idx').on(table.userId),
    index('user_role_assignments_org_idx').on(table.organizationId),
  ],
);

export const organizationMemberships = pgTable(
  'organization_memberships',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull().default('org_user'), // org_admin | org_user
    status: text('status').notNull().default('active'), // active | invited | suspended | deactivated | revoked
    invitedByUserId: integer('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    lastActivityAt: timestamp('last_activity_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('org_memberships_org_user_idx').on(
      table.organizationId,
      table.userId,
    ),
    index('org_memberships_user_idx').on(table.userId),
    index('org_memberships_org_status_idx').on(table.organizationId, table.status),
  ],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'set null' },
    ),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    requestId: text('request_id'),
    ipSummary: text('ip_summary'),
    deviceSummary: text('device_summary'),
    previousHash: text('previous_hash'),
    eventHash: text('event_hash'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('audit_events_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('audit_events_action_idx').on(table.action),
    index('audit_events_actor_idx').on(table.actorUserId),
  ],
);

export const backgroundJobs = pgTable(
  'background_jobs',
  {
    id: serial('id').primaryKey(),
    jobCode: text('job_code'),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    moduleId: text('module_id').notNull(),
    jobType: text('job_type').notNull(),
    status: text('status').notNull().default('QUEUED'),
    idempotencyKey: text('idempotency_key'),
    priority: integer('priority').notNull().default(5),
    progressPercent: integer('progress_percent').notNull().default(0),
    progressMessage: text('progress_message'),
    processedItems: integer('processed_items').notNull().default(0),
    totalItems: integer('total_items').notNull().default(0),
    retryCount: integer('retry_count').notNull().default(0),
    maxRetries: integer('max_retries').notNull().default(3),
    nextAttemptAt: timestamp('next_attempt_at').defaultNow().notNull(),
    lockedAt: timestamp('locked_at'),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    cancelledAt: timestamp('cancelled_at'),
    cancellationRequested: boolean('cancellation_requested')
      .notNull()
      .default(false),
    errorMessage: text('error_message'),
    resultRefType: text('result_ref_type'),
    resultRefId: text('result_ref_id'),
    outputFileId: integer('output_file_id'),
    resultSummary: jsonb('result_summary').$type<Record<string, unknown>>(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('background_jobs_org_status_idx').on(
      table.organizationId,
      table.status,
    ),
    index('background_jobs_queue_idx').on(
      table.status,
      table.nextAttemptAt,
      table.priority,
    ),
    index('background_jobs_code_idx').on(table.jobCode),
    index('background_jobs_idempotency_idx').on(
      table.organizationId,
      table.jobType,
      table.idempotencyKey,
    ),
  ],
);

export const organizationSettings = pgTable('organization_settings', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  timezone: text('timezone').notNull().default('UTC'),
  locale: text('locale').notNull().default('en-GB'),
  defaultExportFormat: text('default_export_format').notNull().default('csv'),
  requireAdminApproval: boolean('require_admin_approval').notNull().default(true),
  dataRetentionDays: integer('data_retention_days').notNull().default(365),
  updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const organizationAuditEvents = pgTable(
  'organization_audit_events',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    result: text('result').notNull().default('success'), // success | denied | failure
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    details: jsonb('details').$type<Record<string, unknown>>(),
    requestId: text('request_id'),
    previousHash: text('previous_hash'),
    eventHash: text('event_hash'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('org_audit_events_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('org_audit_events_action_idx').on(table.action),
    index('org_audit_events_actor_idx').on(table.actorUserId),
  ],
);

export const subscriptionPlans = pgTable(
  'subscription_plans',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    priceCents: integer('price_cents').notNull(),
    currency: text('currency').notNull().default('GBP'),
    durationType: text('duration_type').notNull().default('monthly'), // monthly | quarterly | yearly | custom
    durationDays: integer('duration_days').notNull().default(30),
    tierCode: text('tier_code'), // m2_starter | m2_professional | m2_vip | null (legacy)
    durationMonths: integer('duration_months'), // 1 | 2 | 3 | 6 | 9 | 12 | null (legacy)
    maxUsers: integer('max_users').notNull().default(10),
    features: jsonb('features').$type<SubscriptionPlanFeatures>().notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('subscription_plans_code_idx').on(table.code),
    index('subscription_plans_active_idx').on(table.isActive),
    index('subscription_plans_tier_duration_idx').on(
      table.tierCode,
      table.durationMonths,
    ),
  ],
);

export const organizationSubscriptions = pgTable(
  'organization_subscriptions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    planId: integer('plan_id')
      .references(() => subscriptionPlans.id, { onDelete: 'restrict' })
      .notNull(),
    status: text('status').notNull().default('PENDING_PAYMENT'),
    startsAt: timestamp('starts_at'),
    expiresAt: timestamp('expires_at'),
    approvedMaxUsers: integer('approved_max_users'),
    gracePeriodDays: integer('grace_period_days').notNull().default(25),
    graceExpiresAt: timestamp('grace_expires_at'),
    paymentVerifiedAt: timestamp('payment_verified_at'),
    autoApproveAt: timestamp('auto_approve_at'),
    approvedAt: timestamp('approved_at'),
    approvedByUserId: integer('approved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    approvalType: text('approval_type'), // MANUAL | AUTO_24H
    rejectionReason: text('rejection_reason'),
    suspensionReason: text('suspension_reason'),
    renewalOfSubscriptionId: integer('renewal_of_subscription_id'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('org_subs_org_status_idx').on(table.organizationId, table.status),
    index('org_subs_auto_approve_idx').on(table.status, table.autoApproveAt),
    index('org_subs_expires_idx').on(table.status, table.expiresAt),
  ],
);

export const paymentTransactions = pgTable(
  'payment_transactions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    subscriptionId: integer('subscription_id')
      .references(() => organizationSubscriptions.id, { onDelete: 'cascade' })
      .notNull(),
    planId: integer('plan_id')
      .references(() => subscriptionPlans.id, { onDelete: 'restrict' })
      .notNull(),
    initiatedByUserId: integer('initiated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    paymentReference: text('payment_reference').notNull(),
    providerCode: text('provider_code').notNull().default('sandbox'),
    providerTransactionId: text('provider_transaction_id'),
    providerMode: text('provider_mode').notNull().default('sandbox_development'),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('GBP'),
    status: text('status').notNull().default('PENDING'), // PENDING | SUCCEEDED | FAILED | REFUNDED
    verificationStatus: text('verification_status').notNull().default('UNVERIFIED'), // UNVERIFIED | VERIFIED | FAILED | DISPUTED
    idempotencyKey: text('idempotency_key'),
    failureReason: text('failure_reason'),
    paidAt: timestamp('paid_at'),
    verifiedAt: timestamp('verified_at'),
    refundedAt: timestamp('refunded_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('payment_tx_reference_idx').on(table.paymentReference),
    uniqueIndex('payment_tx_idempotency_idx').on(table.idempotencyKey),
    index('payment_tx_org_created_idx').on(table.organizationId, table.createdAt),
    index('payment_tx_sub_idx').on(table.subscriptionId),
    index('payment_tx_status_idx').on(table.status, table.verificationStatus),
  ],
);

export const paymentVerificationRecords = pgTable(
  'payment_verification_records',
  {
    id: serial('id').primaryKey(),
    paymentTransactionId: integer('payment_transaction_id')
      .references(() => paymentTransactions.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    providerCode: text('provider_code').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    verificationMethod: text('verification_method').notNull(), // api | webhook | sandbox_webhook
    signatureValid: boolean('signature_valid').notNull().default(false),
    verified: boolean('verified').notNull().default(false),
    outcome: text('outcome').notNull(), // UNVERIFIED | VERIFIED | FAILED | DISPUTED
    notes: text('notes'),
    rawSummary: jsonb('raw_summary').$type<Record<string, unknown>>(),
    verifiedAt: timestamp('verified_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('payment_verif_provider_event_idx').on(
      table.providerCode,
      table.providerEventId,
    ),
    index('payment_verif_tx_idx').on(table.paymentTransactionId),
  ],
);

export const subscriptionApprovals = pgTable(
  'subscription_approvals',
  {
    id: serial('id').primaryKey(),
    subscriptionId: integer('subscription_id')
      .references(() => organizationSubscriptions.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    paymentTransactionId: integer('payment_transaction_id').references(
      () => paymentTransactions.id,
      { onDelete: 'set null' },
    ),
    decision: text('decision').notNull().default('PENDING'), // PENDING | APPROVED | REJECTED
    approvalType: text('approval_type'), // MANUAL | AUTO_24H
    decidedByUserId: integer('decided_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reason: text('reason'),
    scheduledAutoApproveAt: timestamp('scheduled_auto_approve_at'),
    decidedAt: timestamp('decided_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('sub_approvals_sub_idx').on(table.subscriptionId),
    index('sub_approvals_decision_idx').on(
      table.decision,
      table.scheduledAutoApproveAt,
    ),
  ],
);

export const subscriptionAuditEvents = pgTable(
  'subscription_audit_events',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    subscriptionId: integer('subscription_id').references(
      () => organizationSubscriptions.id,
      { onDelete: 'set null' },
    ),
    paymentTransactionId: integer('payment_transaction_id').references(
      () => paymentTransactions.id,
      { onDelete: 'set null' },
    ),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    previousStatus: text('previous_status'),
    newStatus: text('new_status'),
    details: jsonb('details').$type<Record<string, unknown>>(),
    requestId: text('request_id'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('sub_audit_org_created_idx').on(table.organizationId, table.createdAt),
    index('sub_audit_sub_idx').on(table.subscriptionId),
  ],
);

export const userInvitations = pgTable(
  'user_invitations',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    email: text('email').notNull(),
    displayName: text('display_name'),
    invitedRole: text('invited_role').notNull().default('org_user'), // org_admin | org_user
    initialPermissions: jsonb('initial_permissions')
      .$type<string[]>()
      .notNull()
      .default([]),
    tokenHash: text('token_hash').notNull(),
    assignedUid: text('assigned_uid'),
    status: text('status').notNull().default('PENDING'), // PENDING | ACCEPTED | EXPIRED | REVOKED
    invitedByUserId: integer('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    acceptedByUserId: integer('accepted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at').notNull(),
    acceptedAt: timestamp('accepted_at'),
    revokedAt: timestamp('revoked_at'),
    lastSentAt: timestamp('last_sent_at'),
    resendCount: integer('resend_count').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('user_invitations_token_hash_idx').on(table.tokenHash),
    index('user_invitations_org_status_idx').on(table.organizationId, table.status),
    index('user_invitations_org_email_idx').on(table.organizationId, table.email),
    index('user_invitations_expiry_idx').on(table.status, table.expiresAt),
  ],
);

export const organizationMemberPermissions = pgTable(
  'organization_member_permissions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    permissionCode: text('permission_code').notNull(),
    granted: boolean('granted').notNull().default(true),
    updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('org_member_perm_unique_idx').on(
      table.organizationId,
      table.userId,
      table.permissionCode,
    ),
    index('org_member_perm_org_user_idx').on(table.organizationId, table.userId),
  ],
);

export const moduleRegistryStates = pgTable('module_registry_states', {
  id: serial('id').primaryKey(),
  moduleId: text('module_id').notNull().unique(),
  installedVersion: text('installed_version').notNull(),
  previousVersion: text('previous_version'),
  schemaVersion: integer('schema_version').notNull(),
  previousSchemaVersion: integer('previous_schema_version'),
  status: text('status').notNull().default('installed'), // installed | updating | rolled_back | failed
  lastError: text('last_error'),
  manifestDigest: text('manifest_digest'),
  updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const moduleUpdateHistory = pgTable(
  'module_update_history',
  {
    id: serial('id').primaryKey(),
    moduleId: text('module_id').notNull(),
    fromVersion: text('from_version'),
    toVersion: text('to_version').notNull(),
    fromSchemaVersion: integer('from_schema_version'),
    toSchemaVersion: integer('to_schema_version').notNull(),
    action: text('action').notNull(), // verify | install | rollback
    status: text('status').notNull(), // succeeded | failed
    details: jsonb('details').$type<Record<string, unknown>>(),
    errorMessage: text('error_message'),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('module_update_history_mod_idx').on(
      table.moduleId,
      table.createdAt,
    ),
  ],
);

// --- Module 005: Approval & Submission Workflow Tables ---

export const submissions = pgTable(
  'submissions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    submissionType: text('submission_type').notNull(), // validation_report | collect_submission | analysis_report
    sourceModuleId: text('source_module_id').notNull(), // m2-validation | m2-collect | m2-analysis
    sourceRecordRef: text('source_record_ref'),
    title: text('title').notNull(),
    summary: text('summary'),
    status: text('status').notNull().default('DRAFT'), // DRAFT | SUBMITTED | UNDER_REVIEW | APPROVED | REJECTED | FORWARDING | FORWARDED | FORWARD_FAILED | WITHDRAWN
    currentVersion: integer('current_version').notNull().default(1),
    submittedByUserId: integer('submitted_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    parentSubmissionId: integer('parent_submission_id'),
    allowSelfApprovalOverride: boolean('allow_self_approval_override')
      .notNull()
      .default(false),
    lockedAfterApproval: boolean('locked_after_approval')
      .notNull()
      .default(false),
    rejectionReason: text('rejection_reason'),
    idempotencyKey: text('idempotency_key'),
    submittedAt: timestamp('submitted_at'),
    resubmittedAt: timestamp('resubmitted_at'),
    clientCapturedAt: timestamp('client_captured_at'),
    clientTimezone: text('client_timezone'),
    gpsMetadata: jsonb('gps_metadata').$type<SubmissionGpsMetadata | null>(),
    archivedAt: timestamp('archived_at'),
    deletedAt: timestamp('deleted_at'),
    deletedByUserId: integer('deleted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    deletionReason: text('deletion_reason'),
    reviewStartedAt: timestamp('review_started_at'),
    decidedAt: timestamp('decided_at'),
    forwardedAt: timestamp('forwarded_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('submissions_org_status_idx').on(table.organizationId, table.status),
    index('submissions_org_type_idx').on(
      table.organizationId,
      table.submissionType,
    ),
    index('submissions_org_submitter_idx').on(
      table.organizationId,
      table.submittedByUserId,
    ),
    index('submissions_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('submissions_org_archived_idx').on(
      table.organizationId,
      table.archivedAt,
    ),
    index('submissions_org_deleted_idx').on(
      table.organizationId,
      table.deletedAt,
    ),
    uniqueIndex('submissions_org_idemp_idx').on(
      table.organizationId,
      table.idempotencyKey,
    ),
  ],
);

export const submissionVersions = pgTable(
  'submission_versions',
  {
    id: serial('id').primaryKey(),
    submissionId: integer('submission_id')
      .references(() => submissions.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    versionNumber: integer('version_number').notNull(),
    title: text('title').notNull(),
    summary: text('summary'),
    payloadSnapshot: jsonb('payload_snapshot')
      .$type<Record<string, unknown>>()
      .notNull(),
    snapshotSha256: text('snapshot_sha256').notNull(),
    fileReferences: jsonb('file_references')
      .$type<SubmissionFileRef[]>()
      .notNull()
      .default([]),
    validationSummary: jsonb('validation_summary')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    isImmutable: boolean('is_immutable').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('submission_versions_sub_ver_idx').on(
      table.submissionId,
      table.versionNumber,
    ),
    index('submission_versions_org_sub_idx').on(
      table.organizationId,
      table.submissionId,
    ),
  ],
);

export const submissionDecisions = pgTable(
  'submission_decisions',
  {
    id: serial('id').primaryKey(),
    submissionId: integer('submission_id')
      .references(() => submissions.id, { onDelete: 'cascade' })
      .notNull(),
    submissionVersionId: integer('submission_version_id')
      .references(() => submissionVersions.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    reviewerUserId: integer('reviewer_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    decision: text('decision').notNull(), // UNDER_REVIEW | APPROVED | REJECTED | WITHDRAWN
    reason: text('reason'),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('submission_decisions_org_sub_idx').on(
      table.organizationId,
      table.submissionId,
      table.createdAt,
    ),
    index('submission_decisions_reviewer_idx').on(table.reviewerUserId),
  ],
);

export const submissionForwardingQueue = pgTable(
  'submission_forwarding_queue',
  {
    id: serial('id').primaryKey(),
    submissionId: integer('submission_id')
      .references(() => submissions.id, { onDelete: 'cascade' })
      .notNull(),
    submissionVersionId: integer('submission_version_id')
      .references(() => submissionVersions.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    status: text('status').notNull().default('QUEUED'), // QUEUED | IN_PROGRESS | SUCCEEDED | RETRY_SCHEDULED | FAILED
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(4),
    nextAttemptAt: timestamp('next_attempt_at').defaultNow().notNull(),
    lastAttemptAt: timestamp('last_attempt_at'),
    lastError: text('last_error'),
    lastHttpStatus: integer('last_http_status'),
    targetEndpoint: text('target_endpoint'),
    lockedAt: timestamp('locked_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sub_fwd_queue_sub_idx').on(table.submissionId),
    uniqueIndex('sub_fwd_queue_idemp_idx').on(table.idempotencyKey),
    index('sub_fwd_queue_status_next_idx').on(
      table.status,
      table.nextAttemptAt,
    ),
    index('sub_fwd_queue_org_status_idx').on(table.organizationId, table.status),
  ],
);

export const forwardingAttempts = pgTable(
  'forwarding_attempts',
  {
    id: serial('id').primaryKey(),
    forwardingJobId: integer('forwarding_job_id')
      .references(() => submissionForwardingQueue.id, { onDelete: 'cascade' })
      .notNull(),
    submissionId: integer('submission_id')
      .references(() => submissions.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    attemptNumber: integer('attempt_number').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    endpointUrl: text('endpoint_url').notNull(),
    httpStatus: integer('http_status'),
    outcome: text('outcome').notNull(), // SUCCEEDED | RETRYABLE_FAILURE | PERMANENT_FAILURE | CONFIG_MISSING
    errorMessage: text('error_message'),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('fwd_attempts_job_idx').on(
      table.forwardingJobId,
      table.attemptNumber,
    ),
    index('fwd_attempts_org_sub_idx').on(
      table.organizationId,
      table.submissionId,
    ),
  ],
);

export const centralServerAcknowledgements = pgTable(
  'central_server_acknowledgements',
  {
    id: serial('id').primaryKey(),
    forwardingJobId: integer('forwarding_job_id')
      .references(() => submissionForwardingQueue.id, { onDelete: 'cascade' })
      .notNull(),
    submissionId: integer('submission_id')
      .references(() => submissions.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    centralReceiptId: text('central_receipt_id').notNull(),
    remoteOrganizationVerified: boolean('remote_organization_verified')
      .notNull()
      .default(true),
    statusCode: integer('status_code').notNull(),
    responseDigest: text('response_digest').notNull(),
    rawAckMetadata: jsonb('raw_ack_metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    acknowledgedAt: timestamp('acknowledged_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('central_ack_job_idx').on(table.forwardingJobId),
    uniqueIndex('central_ack_receipt_idx').on(table.centralReceiptId),
    index('central_ack_org_sub_idx').on(
      table.organizationId,
      table.submissionId,
    ),
  ],
);

export const workflowNotifications = pgTable(
  'workflow_notifications',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    recipientUserId: integer('recipient_user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    submissionId: integer('submission_id').references(() => submissions.id, {
      onDelete: 'cascade',
    }),
    category: text('category').notNull().default('submission'),
    referenceType: text('reference_type'),
    referenceId: text('reference_id'),
    targetView: text('target_view'),
    eventType: text('event_type').notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    dedupeKey: text('dedupe_key'),
    isRead: boolean('is_read').notNull().default(false),
    readAt: timestamp('read_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('workflow_notif_dedupe_idx').on(table.dedupeKey),
    index('workflow_notif_recipient_idx').on(
      table.organizationId,
      table.recipientUserId,
      table.isRead,
      table.createdAt,
    ),
  ],
);

// --- Module 006: File Storage & Export Engine Tables ---

export const storagePolicies = pgTable(
  'storage_policies',
  {
    id: serial('id').primaryKey(),
    policyScope: text('policy_scope').notNull().default('platform'), // platform | organization
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    maxFileSizeBytes: bigint('max_file_size_bytes', { mode: 'number' })
      .notNull()
      .default(26214400),
    orgStorageQuotaBytes: bigint('org_storage_quota_bytes', { mode: 'number' })
      .notNull()
      .default(536870912),
    allowedExtensions: jsonb('allowed_extensions')
      .$type<string[]>()
      .notNull()
      .default(['xlsx', 'csv', 'pdf', 'png', 'jpg', 'jpeg', 'webp', 'txt', 'json', 'docx']),
    defaultShareTtlHours: integer('default_share_ttl_hours').notNull().default(24),
    exportRetentionHours: integer('export_retention_hours').notNull().default(72),
    updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('storage_policies_org_unique_idx').on(table.organizationId),
    index('storage_policies_scope_idx').on(table.policyScope),
  ],
);

export const storedFiles = pgTable(
  'stored_files',
  {
    id: serial('id').primaryKey(),
    fileKey: text('file_key').notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    uploadedByUserId: integer('uploaded_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    originalName: text('original_name').notNull(),
    safeName: text('safe_name').notNull(),
    extension: text('extension').notNull(),
    mimeType: text('mime_type').notNull(),
    detectedMimeType: text('detected_mime_type'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    checksumSha256: text('checksum_sha256').notNull(),
    storageProvider: text('storage_provider').notNull().default('local'), // local | cloud_object
    bucketName: text('bucket_name'),
    objectKey: text('object_key').notNull(),
    status: text('status').notNull().default('ACTIVE'), // UPLOADING | ACTIVE | ARCHIVED | DELETED | QUARANTINED
    scanStatus: text('scan_status').notNull().default('PENDING'), // PENDING | CLEAN | INFECTED | SKIPPED_UNCONFIGURED
    scanDetails: text('scan_details'),
    sourceModuleId: text('source_module_id'),
    linkedSubmissionId: integer('linked_submission_id').references(
      () => submissions.id,
      { onDelete: 'set null' },
    ),
    retentionProtected: boolean('retention_protected').notNull().default(false),
    archivedAt: timestamp('archived_at'),
    deletedAt: timestamp('deleted_at'),
    deletedByUserId: integer('deleted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    restoredAt: timestamp('restored_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('stored_files_file_key_idx').on(table.fileKey),
    uniqueIndex('stored_files_object_key_idx').on(table.objectKey),
    index('stored_files_org_status_idx').on(table.organizationId, table.status),
    index('stored_files_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('stored_files_linked_sub_idx').on(table.linkedSubmissionId),
  ],
);

export const fileUploadSessions = pgTable(
  'file_upload_sessions',
  {
    id: serial('id').primaryKey(),
    sessionToken: text('session_token').notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    sourceModuleId: text('source_module_id'),
    originalName: text('original_name').notNull(),
    safeName: text('safe_name').notNull(),
    declaredMimeType: text('declared_mime_type').notNull(),
    totalBytes: bigint('total_bytes', { mode: 'number' }).notNull(),
    chunkSizeBytes: integer('chunk_size_bytes').notNull(),
    totalChunks: integer('total_chunks').notNull(),
    receivedChunks: integer('received_chunks').notNull().default(0),
    chunkMap: jsonb('chunk_map').$type<Record<string, number>>().notNull().default({}),
    tempObjectKey: text('temp_object_key').notNull(),
    status: text('status').notNull().default('UPLOADING'), // UPLOADING | FINALIZING | COMPLETED | FAILED | EXPIRED
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('file_upload_sessions_token_idx').on(table.sessionToken),
    index('file_upload_sessions_org_status_idx').on(
      table.organizationId,
      table.status,
    ),
    index('file_upload_sessions_expires_idx').on(table.status, table.expiresAt),
  ],
);

export const organizationStorageUsage = pgTable('organization_storage_usage', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id')
    .references(() => organizations.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  activeFileCount: integer('active_file_count').notNull().default(0),
  archivedFileCount: integer('archived_file_count').notNull().default(0),
  totalBytesUsed: bigint('total_bytes_used', { mode: 'number' })
    .notNull()
    .default(0),
  exportBytesUsed: bigint('export_bytes_used', { mode: 'number' })
    .notNull()
    .default(0),
  lastCalculatedAt: timestamp('last_calculated_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const fileShareLinks = pgTable(
  'file_share_links',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    fileId: integer('file_id')
      .references(() => storedFiles.id, { onDelete: 'cascade' })
      .notNull(),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    tokenHash: text('token_hash').notNull(),
    permissionScope: text('permission_scope').notNull().default('download'), // download | preview
    maxDownloads: integer('max_downloads'),
    downloadCount: integer('download_count').notNull().default(0),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    revokedByUserId: integer('revoked_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('file_share_links_token_hash_idx').on(table.tokenHash),
    index('file_share_links_org_file_idx').on(
      table.organizationId,
      table.fileId,
      table.createdAt,
    ),
    index('file_share_links_expires_idx').on(table.expiresAt),
  ],
);

export const fileAccessLogs = pgTable(
  'file_access_logs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    fileId: integer('file_id')
      .references(() => storedFiles.id, { onDelete: 'cascade' })
      .notNull(),
    shareLinkId: integer('share_link_id').references(() => fileShareLinks.id, {
      onDelete: 'set null',
    }),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    accessType: text('access_type').notNull(), // UPLOAD | DOWNLOAD | PREVIEW | SHARE_DOWNLOAD | ARCHIVE | DELETE | RESTORE
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    status: text('status').notNull().default('SUCCESS'), // SUCCESS | DENIED | FAILED
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('file_access_logs_org_file_idx').on(
      table.organizationId,
      table.fileId,
      table.createdAt,
    ),
  ],
);

export const exportJobs = pgTable(
  'export_jobs',
  {
    id: serial('id').primaryKey(),
    exportCode: text('export_code').notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    requestedByUserId: integer('requested_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    sourceModuleId: text('source_module_id').notNull(),
    resourceType: text('resource_type').notNull(),
    format: text('format').notNull(), // xlsx | csv | pdf
    title: text('title').notNull(),
    filters: jsonb('filters').$type<Record<string, unknown>>().notNull().default({}),
    formattingOptions: jsonb('formatting_options')
      .$type<PdfFormattingOptions>()
      .notNull()
      .default({}),
    status: text('status').notNull().default('QUEUED'), // QUEUED | RUNNING | COMPLETED | FAILED | EXPIRED | CANCELLED
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    rowCount: integer('row_count'),
    outputFileId: integer('output_file_id').references(() => storedFiles.id, {
      onDelete: 'set null',
    }),
    errorMessage: text('error_message'),
    lockedAt: timestamp('locked_at'),
    expiresAt: timestamp('expires_at'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('export_jobs_code_idx').on(table.exportCode),
    index('export_jobs_org_status_idx').on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
    index('export_jobs_status_locked_idx').on(table.status, table.lockedAt),
    index('export_jobs_expires_idx').on(table.status, table.expiresAt),
  ],
);

export const organizationsRelations = relations(organizations, ({ one, many }) => ({
  primaryAdmin: one(users, {
    fields: [organizations.primaryAdminUserId],
    references: [users.id],
  }),
  settings: one(organizationSettings, {
    fields: [organizations.id],
    references: [organizationSettings.organizationId],
  }),
  memberships: many(organizationMemberships),
  auditEvents: many(auditEvents),
  organizationAuditEvents: many(organizationAuditEvents),
  backgroundJobs: many(backgroundJobs),
  sessions: many(authSessions),
  roleAssignments: many(userRoleAssignments),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  credentials: one(userCredentials, {
    fields: [users.id],
    references: [userCredentials.userId],
  }),
  sessions: many(authSessions),
  passwordResetTokens: many(passwordResetTokens),
  roleAssignments: many(userRoleAssignments),
  memberships: many(organizationMemberships),
  auditEvents: many(auditEvents),
  backgroundJobs: many(backgroundJobs),
}));

export const userCredentialsRelations = relations(
  userCredentials,
  ({ one }) => ({
    user: one(users, {
      fields: [userCredentials.userId],
      references: [users.id],
    }),
  }),
);

export const authSessionsRelations = relations(authSessions, ({ one }) => ({
  user: one(users, {
    fields: [authSessions.userId],
    references: [users.id],
  }),
  activeOrganization: one(organizations, {
    fields: [authSessions.activeOrganizationId],
    references: [organizations.id],
  }),
}));

export const passwordResetTokensRelations = relations(
  passwordResetTokens,
  ({ one }) => ({
    user: one(users, {
      fields: [passwordResetTokens.userId],
      references: [users.id],
    }),
  }),
);

export const roleDefinitionsRelations = relations(
  roleDefinitions,
  ({ many }) => ({
    rolePermissions: many(rolePermissions),
    userAssignments: many(userRoleAssignments),
  }),
);

export const permissionDefinitionsRelations = relations(
  permissionDefinitions,
  ({ many }) => ({
    rolePermissions: many(rolePermissions),
  }),
);

export const rolePermissionsRelations = relations(
  rolePermissions,
  ({ one }) => ({
    role: one(roleDefinitions, {
      fields: [rolePermissions.roleId],
      references: [roleDefinitions.id],
    }),
    permission: one(permissionDefinitions, {
      fields: [rolePermissions.permissionId],
      references: [permissionDefinitions.id],
    }),
  }),
);

export const userRoleAssignmentsRelations = relations(
  userRoleAssignments,
  ({ one }) => ({
    user: one(users, {
      fields: [userRoleAssignments.userId],
      references: [users.id],
    }),
    role: one(roleDefinitions, {
      fields: [userRoleAssignments.roleId],
      references: [roleDefinitions.id],
    }),
    organization: one(organizations, {
      fields: [userRoleAssignments.organizationId],
      references: [organizations.id],
    }),
  }),
);

export const organizationMembershipsRelations = relations(
  organizationMemberships,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [organizationMemberships.organizationId],
      references: [organizations.id],
    }),
    user: one(users, {
      fields: [organizationMemberships.userId],
      references: [users.id],
    }),
  }),
);

export const auditEventsRelations = relations(auditEvents, ({ one }) => ({
  organization: one(organizations, {
    fields: [auditEvents.organizationId],
    references: [organizations.id],
  }),
  actor: one(users, {
    fields: [auditEvents.actorUserId],
    references: [users.id],
  }),
}));

export const organizationSettingsRelations = relations(
  organizationSettings,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [organizationSettings.organizationId],
      references: [organizations.id],
    }),
    updatedBy: one(users, {
      fields: [organizationSettings.updatedByUserId],
      references: [users.id],
    }),
  }),
);

export const organizationAuditEventsRelations = relations(
  organizationAuditEvents,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [organizationAuditEvents.organizationId],
      references: [organizations.id],
    }),
    actor: one(users, {
      fields: [organizationAuditEvents.actorUserId],
      references: [users.id],
    }),
  }),
);

export const backgroundJobsRelations = relations(backgroundJobs, ({ one }) => ({
  organization: one(organizations, {
    fields: [backgroundJobs.organizationId],
    references: [organizations.id],
  }),
  createdBy: one(users, {
    fields: [backgroundJobs.createdByUserId],
    references: [users.id],
  }),
}));

export const subscriptionPlansRelations = relations(
  subscriptionPlans,
  ({ one, many }) => ({
    createdBy: one(users, {
      fields: [subscriptionPlans.createdByUserId],
      references: [users.id],
    }),
    subscriptions: many(organizationSubscriptions),
    transactions: many(paymentTransactions),
  }),
);

export const organizationSubscriptionsRelations = relations(
  organizationSubscriptions,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [organizationSubscriptions.organizationId],
      references: [organizations.id],
    }),
    plan: one(subscriptionPlans, {
      fields: [organizationSubscriptions.planId],
      references: [subscriptionPlans.id],
    }),
    approvedBy: one(users, {
      fields: [organizationSubscriptions.approvedByUserId],
      references: [users.id],
    }),
    transactions: many(paymentTransactions),
    approvals: many(subscriptionApprovals),
    auditEvents: many(subscriptionAuditEvents),
  }),
);

export const paymentTransactionsRelations = relations(
  paymentTransactions,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [paymentTransactions.organizationId],
      references: [organizations.id],
    }),
    subscription: one(organizationSubscriptions, {
      fields: [paymentTransactions.subscriptionId],
      references: [organizationSubscriptions.id],
    }),
    plan: one(subscriptionPlans, {
      fields: [paymentTransactions.planId],
      references: [subscriptionPlans.id],
    }),
    initiatedBy: one(users, {
      fields: [paymentTransactions.initiatedByUserId],
      references: [users.id],
    }),
    verifications: many(paymentVerificationRecords),
    approvals: many(subscriptionApprovals),
  }),
);

export const paymentVerificationRecordsRelations = relations(
  paymentVerificationRecords,
  ({ one }) => ({
    paymentTransaction: one(paymentTransactions, {
      fields: [paymentVerificationRecords.paymentTransactionId],
      references: [paymentTransactions.id],
    }),
    organization: one(organizations, {
      fields: [paymentVerificationRecords.organizationId],
      references: [organizations.id],
    }),
  }),
);

export const subscriptionApprovalsRelations = relations(
  subscriptionApprovals,
  ({ one }) => ({
    subscription: one(organizationSubscriptions, {
      fields: [subscriptionApprovals.subscriptionId],
      references: [organizationSubscriptions.id],
    }),
    organization: one(organizations, {
      fields: [subscriptionApprovals.organizationId],
      references: [organizations.id],
    }),
    paymentTransaction: one(paymentTransactions, {
      fields: [subscriptionApprovals.paymentTransactionId],
      references: [paymentTransactions.id],
    }),
    decidedBy: one(users, {
      fields: [subscriptionApprovals.decidedByUserId],
      references: [users.id],
    }),
  }),
);

export const subscriptionAuditEventsRelations = relations(
  subscriptionAuditEvents,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [subscriptionAuditEvents.organizationId],
      references: [organizations.id],
    }),
    subscription: one(organizationSubscriptions, {
      fields: [subscriptionAuditEvents.subscriptionId],
      references: [organizationSubscriptions.id],
    }),
    paymentTransaction: one(paymentTransactions, {
      fields: [subscriptionAuditEvents.paymentTransactionId],
      references: [paymentTransactions.id],
    }),
    actor: one(users, {
      fields: [subscriptionAuditEvents.actorUserId],
      references: [users.id],
    }),
  }),
);

export const userInvitationsRelations = relations(userInvitations, ({ one }) => ({
  organization: one(organizations, {
    fields: [userInvitations.organizationId],
    references: [organizations.id],
  }),
  invitedBy: one(users, {
    fields: [userInvitations.invitedByUserId],
    references: [users.id],
  }),
  acceptedBy: one(users, {
    fields: [userInvitations.acceptedByUserId],
    references: [users.id],
  }),
}));

export const organizationMemberPermissionsRelations = relations(
  organizationMemberPermissions,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [organizationMemberPermissions.organizationId],
      references: [organizations.id],
    }),
    user: one(users, {
      fields: [organizationMemberPermissions.userId],
      references: [users.id],
    }),
    updatedBy: one(users, {
      fields: [organizationMemberPermissions.updatedByUserId],
      references: [users.id],
    }),
  }),
);

export const moduleRegistryStatesRelations = relations(
  moduleRegistryStates,
  ({ one }) => ({
    updatedBy: one(users, {
      fields: [moduleRegistryStates.updatedByUserId],
      references: [users.id],
    }),
  }),
);

export const moduleUpdateHistoryRelations = relations(
  moduleUpdateHistory,
  ({ one }) => ({
    actor: one(users, {
      fields: [moduleUpdateHistory.actorUserId],
      references: [users.id],
    }),
  }),
);

export const submissionsRelations = relations(submissions, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [submissions.organizationId],
    references: [organizations.id],
  }),
  submitter: one(users, {
    fields: [submissions.submittedByUserId],
    references: [users.id],
  }),
  reviewer: one(users, {
    fields: [submissions.reviewedByUserId],
    references: [users.id],
  }),
  versions: many(submissionVersions),
  decisions: many(submissionDecisions),
  forwardingQueue: one(submissionForwardingQueue, {
    fields: [submissions.id],
    references: [submissionForwardingQueue.submissionId],
  }),
}));

export const submissionVersionsRelations = relations(
  submissionVersions,
  ({ one }) => ({
    submission: one(submissions, {
      fields: [submissionVersions.submissionId],
      references: [submissions.id],
    }),
  }),
);

export const submissionDecisionsRelations = relations(
  submissionDecisions,
  ({ one }) => ({
    submission: one(submissions, {
      fields: [submissionDecisions.submissionId],
      references: [submissions.id],
    }),
    version: one(submissionVersions, {
      fields: [submissionDecisions.submissionVersionId],
      references: [submissionVersions.id],
    }),
    reviewer: one(users, {
      fields: [submissionDecisions.reviewerUserId],
      references: [users.id],
    }),
  }),
);

export const submissionForwardingQueueRelations = relations(
  submissionForwardingQueue,
  ({ one, many }) => ({
    submission: one(submissions, {
      fields: [submissionForwardingQueue.submissionId],
      references: [submissions.id],
    }),
    attempts: many(forwardingAttempts),
    acknowledgement: one(centralServerAcknowledgements, {
      fields: [submissionForwardingQueue.id],
      references: [centralServerAcknowledgements.forwardingJobId],
    }),
  }),
);

export const storedFilesRelations = relations(storedFiles, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [storedFiles.organizationId],
    references: [organizations.id],
  }),
  uploadedBy: one(users, {
    fields: [storedFiles.uploadedByUserId],
    references: [users.id],
  }),
  linkedSubmission: one(submissions, {
    fields: [storedFiles.linkedSubmissionId],
    references: [submissions.id],
  }),
  shareLinks: many(fileShareLinks),
  accessLogs: many(fileAccessLogs),
}));

export const fileShareLinksRelations = relations(fileShareLinks, ({ one }) => ({
  organization: one(organizations, {
    fields: [fileShareLinks.organizationId],
    references: [organizations.id],
  }),
  file: one(storedFiles, {
    fields: [fileShareLinks.fileId],
    references: [storedFiles.id],
  }),
  createdBy: one(users, {
    fields: [fileShareLinks.createdByUserId],
    references: [users.id],
  }),
}));

export const fileAccessLogsRelations = relations(fileAccessLogs, ({ one }) => ({
  organization: one(organizations, {
    fields: [fileAccessLogs.organizationId],
    references: [organizations.id],
  }),
  file: one(storedFiles, {
    fields: [fileAccessLogs.fileId],
    references: [storedFiles.id],
  }),
  actor: one(users, {
    fields: [fileAccessLogs.actorUserId],
    references: [users.id],
  }),
}));

export const exportJobsRelations = relations(exportJobs, ({ one }) => ({
  organization: one(organizations, {
    fields: [exportJobs.organizationId],
    references: [organizations.id],
  }),
  requestedBy: one(users, {
    fields: [exportJobs.requestedByUserId],
    references: [users.id],
  }),
  outputFile: one(storedFiles, {
    fields: [exportJobs.outputFileId],
    references: [storedFiles.id],
  }),
}));

// --- Module 007: M2 Validation Engine Tables ---

export const validationJobs = pgTable(
  'validation_jobs',
  {
    id: serial('id').primaryKey(),
    jobCode: text('job_code').notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    storedFileId: integer('stored_file_id')
      .references(() => storedFiles.id, { onDelete: 'restrict' })
      .notNull(),
    fileName: text('file_name').notNull(),
    sheetName: text('sheet_name'),
    sheetIndex: integer('sheet_index').notNull().default(0),
    status: text('status').notNull().default('UPLOADED'), // UPLOADED | MAPPED | QUEUED | PARSING | VALIDATING | REVALIDATING | COMPLETED | PARTIAL_FAILURE | FAILED | CANCELLED
    phase: text('phase').notNull().default('UPLOAD'), // UPLOAD | MAP | PARSE | VALIDATE | REVALIDATE | DONE
    providerMode: text('provider_mode')
      .notNull()
      .default('sandbox_development'),
    nameMatchConfig: jsonb('name_match_config')
      .$type<NameMatchConfig>()
      .notNull()
      .default({ mode: 'normalized', minSimilarity: 0.85 }),
    totalRecords: integer('total_records').notNull().default(0),
    processedRecords: integer('processed_records').notNull().default(0),
    validCount: integer('valid_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    pendingCount: integer('pending_count').notNull().default(0),
    unavailableCount: integer('unavailable_count').notNull().default(0),
    duplicateCount: integer('duplicate_count').notNull().default(0),
    lastProcessedRecordId: integer('last_processed_record_id')
      .notNull()
      .default(0),
    cancellationRequested: boolean('cancellation_requested')
      .notNull()
      .default(false),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    errorMessage: text('error_message'),
    lockedAt: timestamp('locked_at'),
    linkedSubmissionId: integer('linked_submission_id').references(
      () => submissions.id,
      { onDelete: 'set null' },
    ),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('validation_jobs_code_idx').on(table.jobCode),
    index('validation_jobs_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('validation_jobs_status_locked_idx').on(table.status, table.lockedAt),
    index('validation_jobs_stored_file_idx').on(table.storedFileId),
  ],
);

export const validationColumnMappings = pgTable(
  'validation_column_mappings',
  {
    id: serial('id').primaryKey(),
    validationJobId: integer('validation_job_id')
      .references(() => validationJobs.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    detectedHeaders: jsonb('detected_headers').$type<string[]>().notNull(),
    accountNumberColumn: text('account_number_column').notNull(),
    accountNameColumn: text('account_name_column').notNull(),
    bankNameColumn: text('bank_name_column').notNull(),
    bankCodeColumn: text('bank_code_column'),
    autoDetectedMap: jsonb('auto_detected_map')
      .$type<Partial<ValidationColumnMappingConfig>>()
      .notNull()
      .default({}),
    previewRows: jsonb('preview_rows')
      .$type<Record<string, string>[]>()
      .notNull()
      .default([]),
    confirmedByUserId: integer('confirmed_by_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    confirmedAt: timestamp('confirmed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('val_col_map_job_unique_idx').on(table.validationJobId),
    index('val_col_map_org_idx').on(table.organizationId),
  ],
);

export const validationRecords = pgTable(
  'validation_records',
  {
    id: serial('id').primaryKey(),
    validationJobId: integer('validation_job_id')
      .references(() => validationJobs.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    rowNumber: integer('row_number').notNull(),
    originalRowData: jsonb('original_row_data')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    originalAccountNumberEncrypted: text('original_account_number_encrypted')
      .notNull()
      .default(''),
    originalAccountNumberMasked: text('original_account_number_masked')
      .notNull()
      .default(''),
    originalAccountName: text('original_account_name').notNull().default(''),
    originalBankName: text('original_bank_name').notNull().default(''),
    originalBankCode: text('original_bank_code'),
    currentAccountNumberEncrypted: text('current_account_number_encrypted')
      .notNull()
      .default(''),
    currentAccountNumberMasked: text('current_account_number_masked')
      .notNull()
      .default(''),
    currentAccountNumberHash: text('current_account_number_hash')
      .notNull()
      .default(''),
    currentAccountName: text('current_account_name').notNull().default(''),
    currentBankName: text('current_bank_name').notNull().default(''),
    currentBankCode: text('current_bank_code'),
    overallStatus: text('overall_status').notNull().default('PENDING'), // VALID | FAILED | PENDING | VERIFICATION_UNAVAILABLE
    formatStatus: text('format_status').notNull().default('PENDING'), // PENDING | FORMAT_VALID | FORMAT_INVALID
    verificationStatus: text('verification_status')
      .notNull()
      .default('PENDING'), // PENDING | BANK_VERIFIED | NAME_MATCHED | NAME_MISMATCH | NOT_FOUND | VERIFICATION_UNAVAILABLE | SKIPPED
    bankVerified: boolean('bank_verified').notNull().default(false),
    verifiedAccountName: text('verified_account_name'),
    nameMatchScore: integer('name_match_score'),
    providerName: text('provider_name'),
    providerReference: text('provider_reference'),
    isDuplicate: boolean('is_duplicate').notNull().default(false),
    failureCode: text('failure_code'),
    failureReason: text('failure_reason'),
    correctionStatus: text('correction_status').notNull().default('NONE'), // NONE | CORRECTED_PENDING_REVALIDATION | REVALIDATED
    correctionCount: integer('correction_count').notNull().default(0),
    requiresRevalidation: boolean('requires_revalidation')
      .notNull()
      .default(false),
    lastValidatedAt: timestamp('last_validated_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('val_records_job_row_idx').on(
      table.validationJobId,
      table.rowNumber,
    ),
    index('val_records_job_status_idx').on(
      table.validationJobId,
      table.overallStatus,
      table.id,
    ),
    index('val_records_job_reval_idx').on(
      table.validationJobId,
      table.requiresRevalidation,
      table.id,
    ),
    index('val_records_job_hash_idx').on(
      table.validationJobId,
      table.currentAccountNumberHash,
    ),
    index('val_records_org_job_idx').on(
      table.organizationId,
      table.validationJobId,
      table.id,
    ),
  ],
);

export const validationRecordCorrections = pgTable(
  'validation_record_corrections',
  {
    id: serial('id').primaryKey(),
    validationRecordId: integer('validation_record_id')
      .references(() => validationRecords.id, { onDelete: 'cascade' })
      .notNull(),
    validationJobId: integer('validation_job_id')
      .references(() => validationJobs.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    editedByUserId: integer('edited_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    previousAccountNumberMasked: text('previous_account_number_masked').notNull(),
    newAccountNumberMasked: text('new_account_number_masked').notNull(),
    previousAccountName: text('previous_account_name').notNull(),
    newAccountName: text('new_account_name').notNull(),
    previousBankName: text('previous_bank_name').notNull(),
    newBankName: text('new_bank_name').notNull(),
    previousBankCode: text('previous_bank_code'),
    newBankCode: text('new_bank_code'),
    reason: text('reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('val_corr_record_idx').on(
      table.validationRecordId,
      table.createdAt,
    ),
    index('val_corr_org_job_idx').on(
      table.organizationId,
      table.validationJobId,
    ),
  ],
);

export const validationRecordHistory = pgTable(
  'validation_record_history',
  {
    id: serial('id').primaryKey(),
    validationRecordId: integer('validation_record_id')
      .references(() => validationRecords.id, { onDelete: 'cascade' })
      .notNull(),
    validationJobId: integer('validation_job_id')
      .references(() => validationJobs.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    attemptNumber: integer('attempt_number').notNull(),
    triggerType: text('trigger_type').notNull(), // INITIAL | SINGLE_REVALIDATION | BULK_REVALIDATION
    accountNumberMasked: text('account_number_masked').notNull(),
    accountName: text('account_name').notNull(),
    bankName: text('bank_name').notNull(),
    bankCode: text('bank_code'),
    overallStatus: text('overall_status').notNull(),
    formatStatus: text('format_status').notNull(),
    verificationStatus: text('verification_status').notNull(),
    verifiedAccountName: text('verified_account_name'),
    nameMatchScore: integer('name_match_score'),
    failureReason: text('failure_reason'),
    providerReference: text('provider_reference'),
    triggeredByUserId: integer('triggered_by_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    validatedAt: timestamp('validated_at').defaultNow().notNull(),
  },
  (table) => [
    index('val_hist_record_idx').on(
      table.validationRecordId,
      table.validatedAt,
    ),
    index('val_hist_org_job_idx').on(
      table.organizationId,
      table.validationJobId,
    ),
  ],
);

export const bankVerificationCache = pgTable(
  'bank_verification_cache',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    bankCode: text('bank_code').notNull(),
    accountNumberHash: text('account_number_hash').notNull(),
    providerName: text('provider_name').notNull(),
    providerMode: text('provider_mode').notNull(),
    accountExists: boolean('account_exists').notNull(),
    verifiedAccountName: text('verified_account_name'),
    providerReference: text('provider_reference'),
    rawSummary: jsonb('raw_summary')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('bank_verif_cache_key_idx').on(
      table.organizationId,
      table.bankCode,
      table.accountNumberHash,
      table.providerMode,
    ),
    index('bank_verif_cache_expires_idx').on(table.expiresAt),
  ],
);

export const validationExportRefs = pgTable(
  'validation_export_refs',
  {
    id: serial('id').primaryKey(),
    validationJobId: integer('validation_job_id')
      .references(() => validationJobs.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    exportJobId: integer('export_job_id')
      .references(() => exportJobs.id, { onDelete: 'cascade' })
      .notNull(),
    format: text('format').notNull(),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('val_export_refs_export_idx').on(table.exportJobId),
    index('val_export_refs_job_idx').on(
      table.organizationId,
      table.validationJobId,
      table.createdAt,
    ),
  ],
);

export const validationJobsRelations = relations(
  validationJobs,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [validationJobs.organizationId],
      references: [organizations.id],
    }),
    storedFile: one(storedFiles, {
      fields: [validationJobs.storedFileId],
      references: [storedFiles.id],
    }),
    mapping: one(validationColumnMappings, {
      fields: [validationJobs.id],
      references: [validationColumnMappings.validationJobId],
    }),
    records: many(validationRecords),
    exportRefs: many(validationExportRefs),
  }),
);

// --- Module 008: M2 Collect Engine Tables ---

export const collectFormSources = pgTable(
  'collect_form_sources',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    sourceType: text('source_type').notNull(), // internal | odk | kobo | google_forms
    baseUrl: text('base_url'),
    projectIdentifier: text('project_identifier'),
    authType: text('auth_type').notNull().default('none'), // none | bearer_token | basic | google_oauth
    encryptedCredentials: text('encrypted_credentials'),
    credentialHint: text('credential_hint'),
    status: text('status').notNull().default('UNVERIFIED'), // CONNECTED | UNVERIFIED | ERROR | DISABLED
    lastTestedAt: timestamp('last_tested_at'),
    lastSyncedAt: timestamp('last_synced_at'),
    lastError: text('last_error'),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('collect_sources_org_type_idx').on(
      table.organizationId,
      table.sourceType,
    ),
    index('collect_sources_org_status_idx').on(
      table.organizationId,
      table.status,
    ),
  ],
);

export const collectForms = pgTable(
  'collect_forms',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    formCode: text('form_code').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    sourceType: text('source_type').notNull().default('internal'), // internal | odk | kobo | google_forms
    sourceId: integer('source_id').references(() => collectFormSources.id, {
      onDelete: 'set null',
    }),
    externalFormId: text('external_form_id'),
    externalUrl: text('external_url'),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | DISABLED | ARCHIVED
    currentVersionNumber: integer('current_version_number').notNull().default(1),
    latestVersionId: integer('latest_version_id'),
    allowAnonymousGps: boolean('allow_anonymous_gps').notNull().default(true),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('collect_forms_org_code_idx').on(
      table.organizationId,
      table.formCode,
    ),
    index('collect_forms_org_status_idx').on(table.organizationId, table.status),
    index('collect_forms_source_ext_idx').on(
      table.organizationId,
      table.sourceType,
      table.externalFormId,
    ),
  ],
);

export const collectFormVersions = pgTable(
  'collect_form_versions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    formId: integer('form_id')
      .references(() => collectForms.id, { onDelete: 'cascade' })
      .notNull(),
    versionNumber: integer('version_number').notNull(),
    versionLabel: text('version_label').notNull(),
    sourceVersionHash: text('source_version_hash').notNull(),
    schemaJson: jsonb('schema_json').$type<CollectFormSchema>().notNull(),
    fieldCount: integer('field_count').notNull().default(0),
    hasRepeatGroups: boolean('has_repeat_groups').notNull().default(false),
    isPublished: boolean('is_published').notNull().default(true),
    changelog: text('changelog'),
    publishedByUserId: integer('published_by_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    publishedAt: timestamp('published_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('collect_form_versions_form_ver_idx').on(
      table.formId,
      table.versionNumber,
    ),
    index('collect_form_versions_org_form_idx').on(
      table.organizationId,
      table.formId,
      table.versionNumber,
    ),
  ],
);

export const collectFormAssignments = pgTable(
  'collect_form_assignments',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    formId: integer('form_id')
      .references(() => collectForms.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    assignmentScope: text('assignment_scope').notNull().default('user'), // user | all_org_users
    canCollect: boolean('can_collect').notNull().default(true),
    canViewAllRecords: boolean('can_view_all_records').notNull().default(false),
    assignedByUserId: integer('assigned_by_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('collect_assignments_org_form_idx').on(
      table.organizationId,
      table.formId,
    ),
    index('collect_assignments_org_user_idx').on(
      table.organizationId,
      table.userId,
    ),
  ],
);

export const collectRecords = pgTable(
  'collect_records',
  {
    id: serial('id').primaryKey(),
    recordCode: text('record_code').notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    formId: integer('form_id')
      .references(() => collectForms.id, { onDelete: 'restrict' })
      .notNull(),
    formVersionId: integer('form_version_id')
      .references(() => collectFormVersions.id, { onDelete: 'restrict' })
      .notNull(),
    formVersionNumber: integer('form_version_number').notNull(),
    collectorUserId: integer('collector_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    clientSubmissionId: text('client_submission_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    title: text('title').notNull(),
    status: text('status').notNull().default('SYNCED'), // SYNCED | CONFLICT | DELETED
    syncState: text('sync_state').notNull().default('SYNCED'),
    gpsLatitude: doublePrecision('gps_latitude'),
    gpsLongitude: doublePrecision('gps_longitude'),
    gpsAccuracyMeters: doublePrecision('gps_accuracy_meters'),
    gpsStatus: text('gps_status').notNull().default('none'), // captured | denied | unavailable | manual | none
    gpsCapturedAt: timestamp('gps_captured_at'),
    clientTimezone: text('client_timezone'),
    serverReceivedAt: timestamp('server_received_at').defaultNow().notNull(),
    rootAnswers: jsonb('root_answers')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    attachmentRefs: jsonb('attachment_refs')
      .$type<CollectAttachmentRef[]>()
      .notNull()
      .default([]),
    repeatEntryCount: integer('repeat_entry_count').notNull().default(0),
    linkedSubmissionId: integer('linked_submission_id').references(
      () => submissions.id,
      { onDelete: 'set null' },
    ),
    approvalStatusSnapshot: text('approval_status_snapshot')
      .notNull()
      .default('NOT_SUBMITTED'),
    conflictDetails: jsonb('conflict_details').$type<CollectConflictDetails | null>(),
    clientCreatedAt: timestamp('client_created_at').defaultNow().notNull(),
    clientUpdatedAt: timestamp('client_updated_at').defaultNow().notNull(),
    syncedAt: timestamp('synced_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('collect_records_code_idx').on(table.recordCode),
    uniqueIndex('collect_records_org_client_sub_idx').on(
      table.organizationId,
      table.clientSubmissionId,
    ),
    uniqueIndex('collect_records_org_idemp_idx').on(
      table.organizationId,
      table.idempotencyKey,
    ),
    index('collect_records_org_form_idx').on(
      table.organizationId,
      table.formId,
      table.createdAt,
    ),
    index('collect_records_org_collector_idx').on(
      table.organizationId,
      table.collectorUserId,
      table.createdAt,
    ),
    index('collect_records_linked_sub_idx').on(table.linkedSubmissionId),
  ],
);

export const collectRepeatEntries = pgTable(
  'collect_repeat_entries',
  {
    id: serial('id').primaryKey(),
    recordId: integer('record_id')
      .references(() => collectRecords.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    entryKey: text('entry_key').notNull(),
    parentEntryKey: text('parent_entry_key'),
    groupPath: text('group_path').notNull(),
    groupLabel: text('group_label').notNull(),
    repeatIndex: integer('repeat_index').notNull(),
    depth: integer('depth').notNull().default(1),
    answers: jsonb('answers')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('collect_repeat_entries_record_key_idx').on(
      table.recordId,
      table.entryKey,
    ),
    index('collect_repeat_entries_record_path_idx').on(
      table.recordId,
      table.groupPath,
      table.repeatIndex,
    ),
    index('collect_repeat_entries_org_record_idx').on(
      table.organizationId,
      table.recordId,
    ),
  ],
);

export const collectSyncLogs = pgTable(
  'collect_sync_logs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    collectorUserId: integer('collector_user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    formId: integer('form_id')
      .references(() => collectForms.id, { onDelete: 'cascade' })
      .notNull(),
    formVersionId: integer('form_version_id')
      .references(() => collectFormVersions.id, { onDelete: 'cascade' })
      .notNull(),
    recordId: integer('record_id').references(() => collectRecords.id, {
      onDelete: 'set null',
    }),
    clientSubmissionId: text('client_submission_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    operationId: text('operation_id'),
    operationType: text('operation_type'),
    payloadRef: text('payload_ref'),
    attemptNumber: integer('attempt_number').notNull().default(1),
    outcome: text('outcome').notNull(), // SYNCED | DEDUPLICATED | CONFLICT | VALIDATION_FAILED | ATTACHMENT_PENDING | FAILED
    conflictReason: text('conflict_reason'),
    errorMessage: text('error_message'),
    clientOfflineCreatedAt: timestamp('client_offline_created_at'),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('collect_sync_logs_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('collect_sync_logs_collector_idx').on(
      table.organizationId,
      table.collectorUserId,
      table.createdAt,
    ),
    index('collect_sync_logs_client_sub_idx').on(
      table.organizationId,
      table.clientSubmissionId,
    ),
  ],
);

export const collectFormsRelations = relations(collectForms, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [collectForms.organizationId],
    references: [organizations.id],
  }),
  source: one(collectFormSources, {
    fields: [collectForms.sourceId],
    references: [collectFormSources.id],
  }),
  versions: many(collectFormVersions),
  assignments: many(collectFormAssignments),
  records: many(collectRecords),
}));

export const collectFormVersionsRelations = relations(
  collectFormVersions,
  ({ one }) => ({
    form: one(collectForms, {
      fields: [collectFormVersions.formId],
      references: [collectForms.id],
    }),
  }),
);

export const collectRecordsRelations = relations(
  collectRecords,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [collectRecords.organizationId],
      references: [organizations.id],
    }),
    form: one(collectForms, {
      fields: [collectRecords.formId],
      references: [collectForms.id],
    }),
    formVersion: one(collectFormVersions, {
      fields: [collectRecords.formVersionId],
      references: [collectFormVersions.id],
    }),
    collector: one(users, {
      fields: [collectRecords.collectorUserId],
      references: [users.id],
    }),
    linkedSubmission: one(submissions, {
      fields: [collectRecords.linkedSubmissionId],
      references: [submissions.id],
    }),
    repeatEntries: many(collectRepeatEntries),
  }),
);

export const collectRepeatEntriesRelations = relations(
  collectRepeatEntries,
  ({ one }) => ({
    record: one(collectRecords, {
      fields: [collectRepeatEntries.recordId],
      references: [collectRecords.id],
    }),
  }),
);

// --- Registration Notification & Geo-Biometric Security Tables ---

export const registrationNotifications = pgTable(
  'registration_notifications',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    userId: integer('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    invitationId: integer('invitation_id').references(
      () => userInvitations.id,
      { onDelete: 'cascade' },
    ),
    eventType: text('event_type').notNull(), // org.registered | company_admin.created | user.created | account.activated | login.first_succeeded | password.changed_after_initial | activation.failed_or_expired
    recipientEmail: text('recipient_email').notNull(),
    subject: text('subject').notNull(),
    assignedUid: text('assigned_uid'),
    status: text('status').notNull().default('PENDING'), // PENDING | PROCESSING | SENT | FAILED | EXPIRED | COMPLETED
    providerCode: text('provider_code'),
    providerMessageId: text('provider_message_id'),
    errorMessage: text('error_message'),
    attemptCount: integer('attempt_count').notNull().default(1),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    processedAt: timestamp('processed_at'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('reg_notif_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('reg_notif_status_created_idx').on(table.status, table.createdAt),
    index('reg_notif_user_idx').on(table.userId),
    index('reg_notif_invite_idx').on(table.invitationId),
  ],
);

export const userVerificationRecords = pgTable(
  'user_verification_records',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    faceCaptureReference: text('face_capture_reference'),
    faceCaptureEncryptedPayload: text('face_capture_encrypted_payload'),
    faceCaptureStatus: text('face_capture_status')
      .notNull()
      .default('NOT_CAPTURED'), // NOT_CAPTURED | FACE_CAPTURE_ONLY
    gpsLatitudeEncrypted: text('gps_latitude_encrypted'),
    gpsLongitudeEncrypted: text('gps_longitude_encrypted'),
    gpsAccuracyMeters: doublePrecision('gps_accuracy_meters'),
    gpsCaptureTimestamp: timestamp('gps_capture_timestamp'),
    consentGranted: boolean('consent_granted').notNull().default(false),
    consentTimestamp: timestamp('consent_timestamp'),
    verificationStatus: text('verification_status')
      .notNull()
      .default('NOT_VERIFIED'), // NOT_VERIFIED
    retentionExpiresAt: timestamp('retention_expires_at'),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('user_verification_org_user_idx').on(
      table.organizationId,
      table.userId,
    ),
    index('user_verification_user_idx').on(table.userId),
    index('user_verification_retention_idx').on(table.retentionExpiresAt),
  ],
);

// --- Module 009: M2 Analysis Engine Tables ---

export const savedAnalyses = pgTable(
  'saved_analyses',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    title: text('title').notNull(),
    description: text('description'),
    scope: text('scope').notNull().default('private'), // private | organization
    datasetSourceType: text('dataset_source_type').notNull(), // collect_form | approved_submissions | validation_job | stored_excel | stored_csv | saved_analysis
    datasetRefId: text('dataset_ref_id').notNull(),
    datasetName: text('dataset_name').notNull(),
    datasetVersion: text('dataset_version').notNull(),
    pivotConfig: jsonb('pivot_config').$type<AnalysisPivotConfig>().notNull(),
    filterConfig: jsonb('filter_config').$type<AnalysisFilterConfig>().notNull(),
    chartConfig: jsonb('chart_config').$type<AnalysisChartConfig>().notNull(),
    lastSummary: jsonb('last_summary').$type<AnalysisStatisticalSummary | null>(),
    approvalStatus: text('approval_status').notNull().default('DRAFT'), // DRAFT | APPROVED
    approvedByUserId: integer('approved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    approvedAt: timestamp('approved_at'),
    linkedSubmissionId: integer('linked_submission_id').references(
      () => submissions.id,
      { onDelete: 'set null' },
    ),
    lastRunAt: timestamp('last_run_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('saved_analyses_org_updated_idx').on(
      table.organizationId,
      table.updatedAt,
    ),
    index('saved_analyses_org_creator_idx').on(
      table.organizationId,
      table.createdByUserId,
    ),
    index('saved_analyses_org_scope_idx').on(table.organizationId, table.scope),
  ],
);

export const analysisRuns = pgTable(
  'analysis_runs',
  {
    id: serial('id').primaryKey(),
    runCode: text('run_code').notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    savedAnalysisId: integer('saved_analysis_id').references(
      () => savedAnalyses.id,
      { onDelete: 'set null' },
    ),
    requestedByUserId: integer('requested_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    datasetSourceType: text('dataset_source_type').notNull(),
    datasetRefId: text('dataset_ref_id').notNull(),
    datasetVersion: text('dataset_version').notNull(),
    cacheKey: text('cache_key').notNull(),
    status: text('status').notNull().default('COMPLETED'), // QUEUED | RUNNING | COMPLETED | FAILED
    totalSourceRows: integer('total_source_rows').notNull().default(0),
    filteredRows: integer('filtered_rows').notNull().default(0),
    resultRowsCount: integer('result_rows_count').notNull().default(0),
    executionMs: integer('execution_ms').notNull().default(0),
    configSnapshot: jsonb('config_snapshot')
      .$type<{
        pivotConfig: AnalysisPivotConfig;
        filterConfig: AnalysisFilterConfig;
        chartConfig: AnalysisChartConfig;
      }>()
      .notNull(),
    resultSnapshot: jsonb('result_snapshot').$type<AnalysisExecutionResult | null>(),
    errorMessage: text('error_message'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
  },
  (table) => [
    uniqueIndex('analysis_runs_code_idx').on(table.runCode),
    index('analysis_runs_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('analysis_runs_cache_idx').on(
      table.organizationId,
      table.cacheKey,
      table.status,
      table.expiresAt,
    ),
    index('analysis_runs_saved_idx').on(table.savedAnalysisId),
  ],
);

export const savedAnalysesRelations = relations(savedAnalyses, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [savedAnalyses.organizationId],
    references: [organizations.id],
  }),
  createdBy: one(users, {
    fields: [savedAnalyses.createdByUserId],
    references: [users.id],
  }),
  runs: many(analysisRuns),
}));

export const analysisRunsRelations = relations(analysisRuns, ({ one }) => ({
  organization: one(organizations, {
    fields: [analysisRuns.organizationId],
    references: [organizations.id],
  }),
  savedAnalysis: one(savedAnalyses, {
    fields: [analysisRuns.savedAnalysisId],
    references: [savedAnalyses.id],
  }),
  requestedBy: one(users, {
    fields: [analysisRuns.requestedByUserId],
    references: [users.id],
  }),
}));

// --- Module 010: Dashboard & Reporting Engine Tables ---

export const savedReports = pgTable(
  'saved_reports',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    scope: text('scope').notNull().default('private'), // platform | organization | private
    title: text('title').notNull(),
    description: text('description'),
    reportCategory: text('report_category').notNull(),
    filters: jsonb('filters')
      .$type<Omit<ReportFilterInput, 'page' | 'pageSize' | 'asyncBackground' | 'savedReportId'>>()
      .notNull(),
    lastSummary: jsonb('last_summary')
      .$type<ReportSummaryMetric[]>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('saved_reports_org_updated_idx').on(
      table.organizationId,
      table.updatedAt,
    ),
    index('saved_reports_creator_idx').on(
      table.createdByUserId,
      table.updatedAt,
    ),
    index('saved_reports_scope_cat_idx').on(table.scope, table.reportCategory),
  ],
);

export const reportRuns = pgTable(
  'report_runs',
  {
    id: serial('id').primaryKey(),
    runCode: text('run_code').notNull(),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    savedReportId: integer('saved_report_id').references(
      () => savedReports.id,
      { onDelete: 'set null' },
    ),
    requestedByUserId: integer('requested_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    actorScope: text('actor_scope').notNull(), // platform | org_all | user_<id>
    reportCategory: text('report_category').notNull(),
    cacheKey: text('cache_key').notNull(),
    filtersSnapshot: jsonb('filters_snapshot')
      .$type<ReportFilterInput>()
      .notNull(),
    status: text('status').notNull().default('COMPLETED'), // QUEUED | RUNNING | COMPLETED | FAILED
    rowCount: integer('row_count').notNull().default(0),
    executionMs: integer('execution_ms').notNull().default(0),
    resultSnapshot: jsonb('result_snapshot').$type<ReportExecutionResult | null>(),
    errorMessage: text('error_message'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
  },
  (table) => [
    uniqueIndex('report_runs_code_idx').on(table.runCode),
    index('report_runs_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('report_runs_req_created_idx').on(
      table.requestedByUserId,
      table.createdAt,
    ),
    index('report_runs_cache_idx').on(
      table.actorScope,
      table.cacheKey,
      table.status,
      table.expiresAt,
    ),
  ],
);

export const savedReportsRelations = relations(savedReports, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [savedReports.organizationId],
    references: [organizations.id],
  }),
  createdBy: one(users, {
    fields: [savedReports.createdByUserId],
    references: [users.id],
  }),
  runs: many(reportRuns),
}));

export const reportRunsRelations = relations(reportRuns, ({ one }) => ({
  organization: one(organizations, {
    fields: [reportRuns.organizationId],
    references: [organizations.id],
  }),
  savedAnalysis: one(savedReports, {
    fields: [reportRuns.savedReportId],
    references: [savedReports.id],
  }),
  requestedBy: one(users, {
    fields: [reportRuns.requestedByUserId],
    references: [users.id],
  }),
}));

// --- Personnel Credentials & Protected Bank Details ---

export const personnelProfiles = pgTable(
  'personnel_profiles',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    primaryPhone: text('primary_phone'),
    departmentTeam: text('department_team'),
    address: text('address'),
    dateOfBirth: text('date_of_birth'),
    gender: text('gender'),
    qualifications: text('qualifications'),
    emergencyContactName: text('emergency_contact_name'),
    emergencyContactPhone: text('emergency_contact_phone'),
    bio: text('bio'),
    avatarDataUrl: text('avatar_data_url'),
    bankName: text('bank_name'),
    bankCode: text('bank_code'),
    bankAccountName: text('bank_account_name'),
    bankAccountNumberEncrypted: text('bank_account_number_encrypted'),
    bankAccountLast4: text('bank_account_last4'),
    bankUpdatedAt: timestamp('bank_updated_at'),
    updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('personnel_profiles_user_unique_idx').on(table.userId),
    index('personnel_profiles_dept_idx').on(table.departmentTeam),
  ],
);

export const personnelProfilesRelations = relations(
  personnelProfiles,
  ({ one }) => ({
    user: one(users, {
      fields: [personnelProfiles.userId],
      references: [users.id],
    }),
    updatedBy: one(users, {
      fields: [personnelProfiles.updatedByUserId],
      references: [users.id],
    }),
  }),
);

// --- Independent Attendance & GPS & Geofencing Module Tables ---

export const lgaBoundaries = pgTable(
  'lga_boundaries',
  {
    id: serial('id').primaryKey(),
    lgaCode: text('lga_code').notNull(),
    stateCode: text('state_code').notNull(),
    stateName: text('state_name').notNull(),
    lgaName: text('lga_name').notNull(),
    lgaNormalized: text('lga_normalized').notNull(),
    geometryType: text('geometry_type').notNull(), // Polygon | MultiPolygon
    coordinatesJson: jsonb('coordinates_json')
      .$type<GeoJsonPolygonCoordinates | GeoJsonMultiPolygonCoordinates>()
      .notNull(),
    boundingBox: jsonb('bounding_box')
      .$type<[number, number, number, number]>()
      .notNull(), // [southLat, northLat, westLng, eastLng]
    vertexCount: integer('vertex_count').notNull().default(0),
    sourceName: text('source_name').notNull(),
    boundaryReference: text('boundary_reference').notNull(),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | INCOMPLETE
    importedByUserId: integer('imported_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('lga_boundaries_code_unique_idx').on(table.lgaCode),
    index('lga_boundaries_state_idx').on(table.stateName, table.lgaNormalized),
  ],
);

export const organizationAttendancePolicies = pgTable(
  'organization_attendance_policies',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    defaultLgaCode: text('default_lga_code'),
    defaultStateName: text('default_state_name'),
    defaultLgaName: text('default_lga_name'),
    maxGpsAccuracyMeters: integer('max_gps_accuracy_meters')
      .notNull()
      .default(150),
    expectedClockInTime: text('expected_clock_in_time'), // HH:mm
    maxSpeedKmh: integer('max_speed_kmh').notNull().default(250),
    requireExplicitConsent: boolean('require_explicit_consent')
      .notNull()
      .default(true),
    updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('org_attendance_policies_org_unique_idx').on(
      table.organizationId,
    ),
  ],
);

export const userLgaAssignments = pgTable(
  'user_lga_assignments',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    lgaCode: text('lga_code').notNull(),
    stateName: text('state_name').notNull(),
    lgaName: text('lga_name').notNull(),
    notes: text('notes'),
    assignedByUserId: integer('assigned_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    assignedAt: timestamp('assigned_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('user_lga_assignments_org_user_unique_idx').on(
      table.organizationId,
      table.userId,
    ),
    index('user_lga_assignments_lga_idx').on(table.lgaCode),
  ],
);

export const gpsCaptureLogs = pgTable(
  'gps_capture_logs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    latitudeEncrypted: text('latitude_encrypted'),
    longitudeEncrypted: text('longitude_encrypted'),
    accuracyMeters: doublePrecision('accuracy_meters'),
    lgaCode: text('lga_code'),
    lgaName: text('lga_name').notNull(),
    lgaNormalized: text('lga_normalized').notNull(),
    townName: text('town_name'),
    stateName: text('state_name'),
    countryCode: text('country_code'),
    displayAddress: text('display_address').notNull(),
    boundingBox: jsonb('bounding_box').$type<
      [number, number, number, number] | null
    >(),
    resolutionSource: text('resolution_source').notNull().default('polygon_geofence'),
    purpose: text('purpose').notNull().default('gps_capture'),
    verificationStatus: text('verification_status')
      .notNull()
      .default('VERIFIED_IN_LGA'),
    capturedAt: timestamp('captured_at').defaultNow().notNull(),
  },
  (table) => [
    index('gps_capture_logs_org_user_idx').on(
      table.organizationId,
      table.userId,
      table.capturedAt,
    ),
  ],
);

export const attendanceSessions = pgTable(
  'attendance_sessions',
  {
    id: serial('id').primaryKey(),
    attendanceRef: text('attendance_ref'),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    workDate: text('work_date').notNull(), // YYYY-MM-DD
    status: text('status').notNull().default('CLOCKED_IN'), // CLOCKED_IN | CLOCKED_OUT | ADMIN_OVERRIDE
    clockInAt: timestamp('clock_in_at').defaultNow().notNull(),
    expectedClockOutAt: timestamp('expected_clock_out_at'),
    clockOutAt: timestamp('clock_out_at'),
    targetShiftSeconds: integer('target_shift_seconds').notNull().default(28800), // 8 hours/day
    workedSeconds: integer('worked_seconds').notNull().default(0),
    clockInLatitude: doublePrecision('clock_in_latitude').notNull(),
    clockInLongitude: doublePrecision('clock_in_longitude').notNull(),
    clockInLatitudeEncrypted: text('clock_in_latitude_encrypted'),
    clockInLongitudeEncrypted: text('clock_in_longitude_encrypted'),
    clockInAccuracyMeters: doublePrecision('clock_in_accuracy_meters'),
    clockInGpsStatus: text('clock_in_gps_status')
      .notNull()
      .default('VERIFIED_IN_LGA'),
    clockInLgaCode: text('clock_in_lga_code'),
    clockInLga: text('clock_in_lga').notNull(),
    clockInLgaNormalized: text('clock_in_lga_normalized').notNull(),
    clockInTown: text('clock_in_town'),
    clockInState: text('clock_in_state'),
    clockInCountryCode: text('clock_in_country_code'),
    clockInDisplayAddress: text('clock_in_display_address'),
    clockInBoundingBox: jsonb('clock_in_bounding_box').$type<
      [number, number, number, number] | null
    >(),
    clockInBoundaryRef: text('clock_in_boundary_ref'),
    clockInResolutionSource: text('clock_in_resolution_source')
      .notNull()
      .default('polygon_geofence'),
    clockOutLatitude: doublePrecision('clock_out_latitude'),
    clockOutLongitude: doublePrecision('clock_out_longitude'),
    clockOutLatitudeEncrypted: text('clock_out_latitude_encrypted'),
    clockOutLongitudeEncrypted: text('clock_out_longitude_encrypted'),
    clockOutAccuracyMeters: doublePrecision('clock_out_accuracy_meters'),
    clockOutGpsStatus: text('clock_out_gps_status').default('PENDING'),
    clockOutLgaCode: text('clock_out_lga_code'),
    clockOutLga: text('clock_out_lga'),
    clockOutLgaNormalized: text('clock_out_lga_normalized'),
    clockOutTown: text('clock_out_town'),
    clockOutState: text('clock_out_state'),
    clockOutDisplayAddress: text('clock_out_display_address'),
    clockOutBoundaryRef: text('clock_out_boundary_ref'),
    isLateArrival: boolean('is_late_arrival').notNull().default(false),
    lateMinutes: integer('late_minutes').notNull().default(0),
    overrideApplied: boolean('override_applied').notNull().default(false),
    overrideReason: text('override_reason'),
    overrideByUserId: integer('override_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    overrideAt: timestamp('override_at'),
    consentGranted: boolean('consent_granted').notNull().default(true),
    consentTimestamp: timestamp('consent_timestamp'),
    lastBlockedClockOutAt: timestamp('last_blocked_clock_out_at'),
    lastBlockedClockOutLga: text('last_blocked_clock_out_lga'),
    lastBlockedClockOutReason: text('last_blocked_clock_out_reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('attendance_org_user_date_idx').on(
      table.organizationId,
      table.userId,
      table.workDate,
    ),
    index('attendance_org_status_idx').on(
      table.organizationId,
      table.status,
      table.clockInAt,
    ),
    index('attendance_ref_idx').on(table.attendanceRef),
  ],
);

export const attendanceExceptions = pgTable(
  'attendance_exceptions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    sessionId: integer('session_id').references(() => attendanceSessions.id, {
      onDelete: 'set null',
    }),
    eventType: text('event_type').notNull(),
    operationalStatus: text('operational_status').notNull(),
    lgaCode: text('lga_code'),
    lgaName: text('lga_name'),
    message: text('message').notNull(),
    accuracyMeters: doublePrecision('accuracy_meters'),
    latitudeEncrypted: text('latitude_encrypted'),
    longitudeEncrypted: text('longitude_encrypted'),
    metadata: jsonb('metadata').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('attendance_exceptions_org_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    index('attendance_exceptions_user_idx').on(
      table.organizationId,
      table.userId,
      table.createdAt,
    ),
  ],
);

export const attendanceIdempotencyKeys = pgTable(
  'attendance_idempotency_keys',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    action: text('action').notNull(), // clock_in | clock_out
    idempotencyKey: text('idempotency_key').notNull(),
    sessionId: integer('session_id').references(() => attendanceSessions.id, {
      onDelete: 'set null',
    }),
    responsePayload: jsonb('response_payload').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('attendance_idempotency_unique_idx').on(
      table.organizationId,
      table.userId,
      table.action,
      table.idempotencyKey,
    ),
  ],
);

export const lgaBoundariesRelations = relations(lgaBoundaries, ({ one }) => ({
  importedBy: one(users, {
    fields: [lgaBoundaries.importedByUserId],
    references: [users.id],
  }),
}));

export const organizationAttendancePoliciesRelations = relations(
  organizationAttendancePolicies,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [organizationAttendancePolicies.organizationId],
      references: [organizations.id],
    }),
    updatedBy: one(users, {
      fields: [organizationAttendancePolicies.updatedByUserId],
      references: [users.id],
    }),
  }),
);

export const userLgaAssignmentsRelations = relations(
  userLgaAssignments,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [userLgaAssignments.organizationId],
      references: [organizations.id],
    }),
    user: one(users, {
      fields: [userLgaAssignments.userId],
      references: [users.id],
    }),
    assignedBy: one(users, {
      fields: [userLgaAssignments.assignedByUserId],
      references: [users.id],
    }),
  }),
);

export const gpsCaptureLogsRelations = relations(gpsCaptureLogs, ({ one }) => ({
  organization: one(organizations, {
    fields: [gpsCaptureLogs.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [gpsCaptureLogs.userId],
    references: [users.id],
  }),
}));

export const attendanceSessionsRelations = relations(
  attendanceSessions,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [attendanceSessions.organizationId],
      references: [organizations.id],
    }),
    user: one(users, {
      fields: [attendanceSessions.userId],
      references: [users.id],
    }),
    overrideBy: one(users, {
      fields: [attendanceSessions.overrideByUserId],
      references: [users.id],
    }),
  }),
);

export const attendanceExceptionsRelations = relations(
  attendanceExceptions,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [attendanceExceptions.organizationId],
      references: [organizations.id],
    }),
    user: one(users, {
      fields: [attendanceExceptions.userId],
      references: [users.id],
    }),
    session: one(attendanceSessions, {
      fields: [attendanceExceptions.sessionId],
      references: [attendanceSessions.id],
    }),
  }),
);

export const attendanceIdempotencyKeysRelations = relations(
  attendanceIdempotencyKeys,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [attendanceIdempotencyKeys.organizationId],
      references: [organizations.id],
    }),
    user: one(users, {
      fields: [attendanceIdempotencyKeys.userId],
      references: [users.id],
    }),
    session: one(attendanceSessions, {
      fields: [attendanceIdempotencyKeys.sessionId],
      references: [attendanceSessions.id],
    }),
  }),
);

// M2 Skin: Authoritative Global Application Theme Engine tables

export const m2GlobalThemes = pgTable('m2_global_themes', {
  id: serial('id').primaryKey(),
  singletonKey: text('singleton_key').notNull().unique().default('global'),
  activeThemeId: text('active_theme_id').notNull().default('arctic_white'),
  previousThemeId: text('previous_theme_id'),
  lastValidThemeId: text('last_valid_theme_id').notNull().default('arctic_white'),
  revision: integer('revision').notNull().default(1),
  status: text('status').notNull().default('DEFAULT'),
  updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  updatedByEmail: text('updated_by_email'),
  updatedByRole: text('updated_by_role'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const m2ThemeHistory = pgTable(
  'm2_theme_history',
  {
    id: serial('id').primaryKey(),
    themeId: text('theme_id').notNull(),
    previousThemeId: text('previous_theme_id'),
    action: text('action').notNull(), // PUBLISHED | RESET_TO_DEFAULT | ROLLED_BACK
    revision: integer('revision').notNull(),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorEmail: text('actor_email'),
    actorRole: text('actor_role'),
    reason: text('reason'),
    snapshotJson: jsonb('snapshot_json').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('m2_theme_history_created_idx').on(table.createdAt)],
);

export const m2ThemeAdminGrants = pgTable('m2_theme_admin_grants', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  grantedByUserId: integer('granted_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const m2GlobalThemesRelations = relations(m2GlobalThemes, ({ one }) => ({
  updatedBy: one(users, {
    fields: [m2GlobalThemes.updatedByUserId],
    references: [users.id],
  }),
}));

export const m2ThemeHistoryRelations = relations(m2ThemeHistory, ({ one }) => ({
  actor: one(users, {
    fields: [m2ThemeHistory.actorUserId],
    references: [users.id],
  }),
}));

export const m2ThemeAdminGrantsRelations = relations(
  m2ThemeAdminGrants,
  ({ one }) => ({
    user: one(users, {
      fields: [m2ThemeAdminGrants.userId],
      references: [users.id],
    }),
    grantedBy: one(users, {
      fields: [m2ThemeAdminGrants.grantedByUserId],
      references: [users.id],
    }),
  }),
);

// Module 012: Security, Audit & Monitoring Engine tables

export const securityAlerts = pgTable(
  'security_alerts',
  {
    id: serial('id').primaryKey(),
    alertCode: text('alert_code').notNull(),
    severity: text('severity').notNull().default('WARNING'), // INFO | WARNING | HIGH | CRITICAL
    category: text('category').notNull(), // auth | rbac | tenant | job | sync | export | email | storage | database | update | retention | config
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    targetUserId: integer('target_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    message: text('message').notNull(),
    status: text('status').notNull().default('OPEN'), // OPEN | ACKNOWLEDGED | RESOLVED
    dedupeKey: text('dedupe_key').notNull(),
    occurrenceCount: integer('occurrence_count').notNull().default(1),
    sourceRef: text('source_ref'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    emailDispatched: boolean('email_dispatched').notNull().default(false),
    emailDispatchStatus: text('email_dispatch_status'), // SENT | FAILED | REQUIRES_CONFIGURATION | NOT_APPLICABLE
    acknowledgedByUserId: integer('acknowledged_by_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    acknowledgedAt: timestamp('acknowledged_at'),
    resolvedByUserId: integer('resolved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resolvedAt: timestamp('resolved_at'),
    lastOccurredAt: timestamp('last_occurred_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('security_alerts_status_severity_idx').on(
      table.status,
      table.severity,
      table.lastOccurredAt,
    ),
    index('security_alerts_org_status_idx').on(
      table.organizationId,
      table.status,
      table.lastOccurredAt,
    ),
    index('security_alerts_dedupe_status_idx').on(table.dedupeKey, table.status),
  ],
);

export const platformBackups = pgTable(
  'platform_backups',
  {
    id: serial('id').primaryKey(),
    backupCode: text('backup_code').notNull(),
    backupType: text('backup_type').notNull().default('MANUAL'), // PRE_UPDATE | MANUAL | SCHEDULED
    triggerModuleId: text('trigger_module_id'),
    triggeredByUserId: integer('triggered_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    manifestSnapshot: jsonb('manifest_snapshot')
      .$type<Record<string, unknown>>()
      .notNull(),
    tableCounts: jsonb('table_counts')
      .$type<Record<string, number>>()
      .notNull(),
    checksumSha256: text('checksum_sha256').notNull(),
    status: text('status').notNull().default('CREATED'), // CREATED | VERIFIED | RESTORE_TESTED | FAILED
    restoreTestedAt: timestamp('restore_tested_at'),
    restoreTestPassed: boolean('restore_test_passed'),
    restoreTestDetails: jsonb('restore_test_details').$type<
      Record<string, unknown>
    >(),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('platform_backups_code_idx').on(table.backupCode),
    index('platform_backups_status_created_idx').on(table.status, table.createdAt),
  ],
);

export const dataRetentionRuns = pgTable(
  'data_retention_runs',
  {
    id: serial('id').primaryKey(),
    runCode: text('run_code').notNull(),
    scope: text('scope').notNull().default('platform'), // platform | organization
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    triggeredByUserId: integer('triggered_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    dryRun: boolean('dry_run').notNull().default(false),
    status: text('status').notNull().default('COMPLETED'), // COMPLETED | FAILED
    purgedSessions: integer('purged_sessions').notNull().default(0),
    purgedResetTokens: integer('purged_reset_tokens').notNull().default(0),
    purgedExpiredInvites: integer('purged_expired_invites').notNull().default(0),
    purgedUploadSessions: integer('purged_upload_sessions').notNull().default(0),
    purgedExpiredExports: integer('purged_expired_exports').notNull().default(0),
    purgedVerificationRecords: integer('purged_verification_records')
      .notNull()
      .default(0),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('data_retention_runs_code_idx').on(table.runCode),
    index('data_retention_runs_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
  ],
);

export const securityAlertsRelations = relations(securityAlerts, ({ one }) => ({
  organization: one(organizations, {
    fields: [securityAlerts.organizationId],
    references: [organizations.id],
  }),
  targetUser: one(users, {
    fields: [securityAlerts.targetUserId],
    references: [users.id],
  }),
  acknowledgedBy: one(users, {
    fields: [securityAlerts.acknowledgedByUserId],
    references: [users.id],
  }),
  resolvedBy: one(users, {
    fields: [securityAlerts.resolvedByUserId],
    references: [users.id],
  }),
}));

export const platformBackupsRelations = relations(platformBackups, ({ one }) => ({
  triggeredBy: one(users, {
    fields: [platformBackups.triggeredByUserId],
    references: [users.id],
  }),
}));

export const dataRetentionRunsRelations = relations(
  dataRetentionRuns,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [dataRetentionRuns.organizationId],
      references: [organizations.id],
    }),
    triggeredBy: one(users, {
      fields: [dataRetentionRuns.triggeredByUserId],
      references: [users.id],
    }),
  }),
);

// --- Module 006 / 007: Staff Registration Links & Self-Registration Approval ---

export const staffRegistrationLinks = pgTable(
  'staff_registration_links',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    linkCode: text('link_code').notNull(),
    tokenHash: text('token_hash').notNull(),
    tokenEncrypted: text('token_encrypted').notNull(),
    description: text('description'),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | REVOKED | EXPIRED | LIMIT_REACHED
    maxRegistrations: integer('max_registrations'),
    registrationsCount: integer('registrations_count').notNull().default(0),
    expiresAt: timestamp('expires_at'),
    revokedAt: timestamp('revoked_at'),
    revokedByUserId: integer('revoked_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('staff_reg_links_code_unique_idx').on(table.linkCode),
    uniqueIndex('staff_reg_links_token_hash_unique_idx').on(table.tokenHash),
    index('staff_reg_links_org_status_created_idx').on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
  ],
);

export const staffRegistrationLinksRelations = relations(
  staffRegistrationLinks,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [staffRegistrationLinks.organizationId],
      references: [organizations.id],
    }),
    createdByUser: one(users, {
      fields: [staffRegistrationLinks.createdByUserId],
      references: [users.id],
    }),
    revokedByUser: one(users, {
      fields: [staffRegistrationLinks.revokedByUserId],
      references: [users.id],
    }),
  }),
);

export const userRegistrationRequests = pgTable(
  'user_registration_requests',
  {
    id: serial('id').primaryKey(),
    requestReference: text('request_reference').notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    registrationLinkId: integer('registration_link_id').references(
      () => staffRegistrationLinks.id,
      { onDelete: 'set null' },
    ),
    fullName: text('full_name').notNull(),
    email: text('email').notNull(),
    phoneNumber: text('phone_number').notNull(),
    status: text('status').notNull().default('PENDING'), // PENDING | APPROVED | REJECTED
    rejectionReason: text('rejection_reason'),
    assignedUid: text('assigned_uid'),
    createdUserId: integer('created_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewedAt: timestamp('reviewed_at'),
    lastNotificationId: integer('last_notification_id').references(
      () => registrationNotifications.id,
      { onDelete: 'set null' },
    ),
    submittedIp: text('submitted_ip'),
    submittedUserAgent: text('submitted_user_agent'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('user_reg_req_ref_unique_idx').on(table.requestReference),
    index('user_reg_req_org_status_created_idx').on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
    index('user_reg_req_link_idx').on(table.registrationLinkId),
    index('user_reg_req_org_email_idx').on(table.organizationId, table.email),
    index('user_reg_req_created_user_idx').on(table.createdUserId),
  ],
);

export const userRegistrationRequestsRelations = relations(
  userRegistrationRequests,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [userRegistrationRequests.organizationId],
      references: [organizations.id],
    }),
    registrationLink: one(staffRegistrationLinks, {
      fields: [userRegistrationRequests.registrationLinkId],
      references: [staffRegistrationLinks.id],
    }),
    createdUser: one(users, {
      fields: [userRegistrationRequests.createdUserId],
      references: [users.id],
    }),
    reviewedByUser: one(users, {
      fields: [userRegistrationRequests.reviewedByUserId],
      references: [users.id],
    }),
    lastNotification: one(registrationNotifications, {
      fields: [userRegistrationRequests.lastNotificationId],
      references: [registrationNotifications.id],
    }),
  }),
);

// --- Module 013: M2 Alpha Support Background Service Tables ---

export const alphaConversations = pgTable(
  'alpha_conversations',
  {
    id: serial('id').primaryKey(),
    conversationCode: text('conversation_code').notNull(),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    conversationType: text('conversation_type').notNull().default('private_direct'), // private_direct | org_broadcast | org_support | platform_support
    directPairKey: text('direct_pair_key'),
    title: text('title').notNull(),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    status: text('status').notNull().default('OPEN'), // OPEN | ARCHIVED
    lastMessageAt: timestamp('last_message_at'),
    lastMessagePreview: text('last_message_preview'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('alpha_conv_code_unique_idx').on(table.conversationCode),
    uniqueIndex('alpha_conv_direct_pair_unique_idx').on(table.directPairKey),
    index('alpha_conv_org_last_msg_idx').on(
      table.organizationId,
      table.lastMessageAt,
    ),
    index('alpha_conv_type_last_msg_idx').on(
      table.conversationType,
      table.lastMessageAt,
    ),
  ],
);

export const alphaConversationParticipants = pgTable(
  'alpha_conversation_participants',
  {
    id: serial('id').primaryKey(),
    conversationId: integer('conversation_id')
      .references(() => alphaConversations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    participantRole: text('participant_role').notNull().default('member'), // member | admin | support
    lastReadMessageId: integer('last_read_message_id'),
    lastReadAt: timestamp('last_read_at'),
    unreadCount: integer('unread_count').notNull().default(0),
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('alpha_part_conv_user_unique_idx').on(
      table.conversationId,
      table.userId,
    ),
    index('alpha_part_user_unread_idx').on(table.userId, table.unreadCount),
  ],
);

export const alphaAttachments = pgTable(
  'alpha_attachments',
  {
    id: serial('id').primaryKey(),
    attachmentCode: text('attachment_code').notNull(),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    conversationId: integer('conversation_id')
      .references(() => alphaConversations.id, { onDelete: 'cascade' })
      .notNull(),
    uploadedByUserId: integer('uploaded_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    storedFileId: integer('stored_file_id').references(() => storedFiles.id, {
      onDelete: 'set null',
    }),
    originalName: text('original_name').notNull(),
    safeName: text('safe_name').notNull(),
    extension: text('extension').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    checksumSha256: text('checksum_sha256').notNull(),
    storageProvider: text('storage_provider').notNull().default('local'),
    objectKey: text('object_key').notNull(),
    previewKind: text('preview_kind').notNull().default('document'), // voice | image | document
    durationSeconds: integer('duration_seconds'),
    scanStatus: text('scan_status').notNull().default('SKIPPED_UNCONFIGURED'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('alpha_att_code_unique_idx').on(table.attachmentCode),
    index('alpha_att_conv_created_idx').on(table.conversationId, table.createdAt),
    index('alpha_att_stored_file_idx').on(table.storedFileId),
  ],
);

export const alphaMessages = pgTable(
  'alpha_messages',
  {
    id: serial('id').primaryKey(),
    conversationId: integer('conversation_id')
      .references(() => alphaConversations.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    senderUserId: integer('sender_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    clientMessageId: text('client_message_id').notNull(),
    messageType: text('message_type').notNull().default('text'), // text | voice | image | document | system
    body: text('body').notNull().default(''),
    attachmentFileId: integer('attachment_file_id').references(
      () => storedFiles.id,
      { onDelete: 'set null' },
    ),
    alphaAttachmentId: integer('alpha_attachment_id').references(
      () => alphaAttachments.id,
      { onDelete: 'set null' },
    ),
    attachmentMeta: jsonb('attachment_meta').$type<AlphaAttachmentMeta | null>(),
    deliveryStatus: text('delivery_status').notNull().default('SENT'), // SENT | DELIVERED | READ
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('alpha_msg_conv_sender_client_idx').on(
      table.conversationId,
      table.senderUserId,
      table.clientMessageId,
    ),
    index('alpha_msg_conv_created_idx').on(table.conversationId, table.createdAt),
    index('alpha_msg_org_created_idx').on(table.organizationId, table.createdAt),
  ],
);

export const alphaMessageReceipts = pgTable(
  'alpha_message_receipts',
  {
    id: serial('id').primaryKey(),
    messageId: integer('message_id')
      .references(() => alphaMessages.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    status: text('status').notNull().default('DELIVERED'), // DELIVERED | READ
    deliveredAt: timestamp('delivered_at').defaultNow().notNull(),
    readAt: timestamp('read_at'),
  },
  (table) => [
    uniqueIndex('alpha_receipt_msg_user_unique_idx').on(
      table.messageId,
      table.userId,
    ),
    index('alpha_receipt_user_status_idx').on(table.userId, table.status),
  ],
);

export const alphaAiSessions = pgTable(
  'alpha_ai_sessions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull().default('Ask Alpha'),
    languageHint: text('language_hint').notNull().default('auto'), // auto | en | ha
    lastInteractionId: text('last_interaction_id'),
    lastMessageAt: timestamp('last_message_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('alpha_ai_sess_user_last_idx').on(table.userId, table.lastMessageAt),
    index('alpha_ai_sess_org_user_idx').on(table.organizationId, table.userId),
  ],
);

export const alphaAiMessages = pgTable(
  'alpha_ai_messages',
  {
    id: serial('id').primaryKey(),
    sessionId: integer('session_id')
      .references(() => alphaAiSessions.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull(), // user | assistant
    content: text('content').notNull(),
    language: text('language').notNull().default('en'), // en | ha
    citations: jsonb('citations').$type<AlphaCitation[]>().notNull().default([]),
    proposalId: integer('proposal_id'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('alpha_ai_msg_sess_created_idx').on(table.sessionId, table.createdAt),
  ],
);

export const alphaActionProposals = pgTable(
  'alpha_action_proposals',
  {
    id: serial('id').primaryKey(),
    proposalCode: text('proposal_code').notNull(),
    sessionId: integer('session_id')
      .references(() => alphaAiSessions.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    actionType: text('action_type').notNull(), // create_report | prepare_export | search_records | prepare_summary | draft_message | prepare_record_update
    actionHash: text('action_hash').notNull(),
    title: text('title').notNull(),
    explanation: text('explanation').notNull(),
    targetDescription: text('target_description').notNull(),
    expectedResult: text('expected_result').notNull(),
    payloadJson: jsonb('payload_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text('status').notNull().default('PENDING_APPROVAL'), // PENDING_APPROVAL | APPROVED_EXECUTED | REJECTED | EXPIRED | FAILED
    executionResultJson: jsonb('execution_result_json').$type<
      Record<string, unknown> | null
    >(),
    expiresAt: timestamp('expires_at').notNull(),
    approvedAt: timestamp('approved_at'),
    executedAt: timestamp('executed_at'),
    rejectedAt: timestamp('rejected_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('alpha_prop_code_unique_idx').on(table.proposalCode),
    index('alpha_prop_user_status_idx').on(
      table.userId,
      table.status,
      table.createdAt,
    ),
    index('alpha_prop_sess_idx').on(table.sessionId),
  ],
);

export const alphaConversationsRelations = relations(
  alphaConversations,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [alphaConversations.organizationId],
      references: [organizations.id],
    }),
    createdBy: one(users, {
      fields: [alphaConversations.createdByUserId],
      references: [users.id],
    }),
    participants: many(alphaConversationParticipants),
    messages: many(alphaMessages),
  }),
);

export const alphaConversationParticipantsRelations = relations(
  alphaConversationParticipants,
  ({ one }) => ({
    conversation: one(alphaConversations, {
      fields: [alphaConversationParticipants.conversationId],
      references: [alphaConversations.id],
    }),
    user: one(users, {
      fields: [alphaConversationParticipants.userId],
      references: [users.id],
    }),
  }),
);

export const alphaMessagesRelations = relations(
  alphaMessages,
  ({ one, many }) => ({
    conversation: one(alphaConversations, {
      fields: [alphaMessages.conversationId],
      references: [alphaConversations.id],
    }),
    sender: one(users, {
      fields: [alphaMessages.senderUserId],
      references: [users.id],
    }),
    storedFile: one(storedFiles, {
      fields: [alphaMessages.attachmentFileId],
      references: [storedFiles.id],
    }),
    alphaAttachment: one(alphaAttachments, {
      fields: [alphaMessages.alphaAttachmentId],
      references: [alphaAttachments.id],
    }),
    receipts: many(alphaMessageReceipts),
  }),
);

export const alphaAiSessionsRelations = relations(
  alphaAiSessions,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [alphaAiSessions.organizationId],
      references: [organizations.id],
    }),
    user: one(users, {
      fields: [alphaAiSessions.userId],
      references: [users.id],
    }),
    messages: many(alphaAiMessages),
    proposals: many(alphaActionProposals),
  }),
);

// --- M2R-SUBSCRIPTION-TERMS-018: Centralized Terms & Conditions & Versioned Consent ---

export const termsVersions = pgTable(
  'terms_versions',
  {
    id: serial('id').primaryKey(),
    versionCode: text('version_code').notNull(),
    title: text('title').notNull(),
    summary: text('summary'),
    isMandatory: boolean('is_mandatory').notNull().default(true),
    status: text('status').notNull().default('DRAFT'), // DRAFT | PUBLISHED | ARCHIVED
    sectionsJson: jsonb('sections_json')
      .$type<Array<{ id: string; order: number; heading: string; body: string }>>()
      .notNull(),
    documentHash: text('document_hash').notNull(),
    privacyPolicyVersion: text('privacy_policy_version')
      .notNull()
      .default('M2-PRIV-2026-V1'),
    locationPolicyVersion: text('location_policy_version')
      .notNull()
      .default('M2-LOC-2026-V1'),
    publishedAt: timestamp('published_at'),
    publishedByUserId: integer('published_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('terms_versions_code_idx').on(table.versionCode),
    index('terms_versions_status_idx').on(table.status),
  ],
);

export const termsAcceptances = pgTable(
  'terms_acceptances',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    termsVersionId: integer('terms_version_id')
      .references(() => termsVersions.id, { onDelete: 'restrict' })
      .notNull(),
    versionCode: text('version_code').notNull(),
    documentHash: text('document_hash').notNull(),
    status: text('status').notNull().default('ACCEPTED'),
    privacyConsentVersion: text('privacy_consent_version').notNull(),
    locationPolicyAcknowledgedVersion: text(
      'location_policy_acknowledged_version',
    ).notNull(),
    deviceGpsPermissionGranted: boolean('device_gps_permission_granted')
      .notNull()
      .default(false),
    acceptedAt: timestamp('accepted_at').defaultNow().notNull(),
    requestId: text('request_id'),
    ipAddressHash: text('ip_address_hash'),
  },
  (table) => [
    uniqueIndex('terms_acceptances_user_version_idx').on(
      table.userId,
      table.termsVersionId,
    ),
    index('terms_acceptances_org_idx').on(table.organizationId),
    index('terms_acceptances_version_idx').on(table.termsVersionId),
  ],
);

export const subscriptionRequests = pgTable(
  'subscription_requests',
  {
    id: serial('id').primaryKey(),
    requestReference: text('request_reference').notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    requestedByUserId: integer('requested_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    requestType: text('request_type').notNull(),
    status: text('status').notNull().default('DRAFT'),

    organizationName: text('organization_name').notNull(),
    organizationEmail: text('organization_email').notNull(),
    organizationUid: text('organization_uid').notNull(),
    organizationPhone: text('organization_phone'),

    currentSubscriptionId: integer('current_subscription_id').references(
      () => organizationSubscriptions.id,
      { onDelete: 'set null' },
    ),
    currentPlanName: text('current_plan_name'),
    currentTierCode: text('current_tier_code'),
    currentDurationMonths: integer('current_duration_months'),
    currentMaxUsers: integer('current_max_users'),
    currentStartsAt: timestamp('current_starts_at'),
    currentExpiresAt: timestamp('current_expires_at'),

    requestedTierCode: text('requested_tier_code').notNull(),
    requestedDurationMonths: integer('requested_duration_months').notNull(),
    requestedPlanId: integer('requested_plan_id').references(
      () => subscriptionPlans.id,
      { onDelete: 'set null' },
    ),
    requestedPlanName: text('requested_plan_name').notNull(),
    requestedMaxUsers: integer('requested_max_users').notNull(),
    configuredPriceCents: integer('configured_price_cents'),
    configuredCurrency: text('configured_currency'),

    amountPaidCents: integer('amount_paid_cents').notNull(),
    currency: text('currency').notNull().default('NGN'),
    bankTransactionReference: text('bank_transaction_reference').notNull(),
    paymentDate: timestamp('payment_date').notNull(),
    receiptFileId: integer('receipt_file_id').references(() => storedFiles.id, {
      onDelete: 'set null',
    }),
    receiptFileName: text('receipt_file_name'),
    receiptMimeType: text('receipt_mime_type'),
    receiptSizeBytes: integer('receipt_size_bytes'),
    receiptSha256: text('receipt_sha256'),

    termsAccepted: boolean('terms_accepted').notNull().default(false),
    accuracyDeclared: boolean('accuracy_declared').notNull().default(false),
    notes: text('notes'),
    submittedAt: timestamp('submitted_at'),

    paymentVerificationStatus: text('payment_verification_status')
      .notNull()
      .default('PENDING'),
    paymentVerifiedByUserId: integer('payment_verified_by_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    paymentVerifiedAt: timestamp('payment_verified_at'),
    paymentVerificationNotes: text('payment_verification_notes'),

    reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id, {
      onDelete: 'set null' },
    ),
    reviewedAt: timestamp('reviewed_at'),
    rejectionReason: text('rejection_reason'),
    approvedSubscriptionId: integer('approved_subscription_id').references(
      () => organizationSubscriptions.id,
      { onDelete: 'set null' },
    ),
    approvedAt: timestamp('approved_at'),
    completedAt: timestamp('completed_at'),

    paymentAccountId: integer('payment_account_id').references(
      () => subscriptionPaymentAccounts.id,
      { onDelete: 'set null' },
    ),
    paymentAccountSnapshot: jsonb('payment_account_snapshot').$type<{
      bankName: string;
      accountName: string;
      accountNumber: string;
      accountType: string;
      paymentInstructions: string;
      altBankName?: string | null;
      altAccountName?: string | null;
      altAccountNumber?: string | null;
      altAccountType?: string | null;
      altPaymentInstructions?: string | null;
      capturedAt: string;
    }>(),
    paymentReference: text('payment_reference'),

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('subscription_requests_reference_idx').on(
      table.requestReference,
    ),
    index('subscription_requests_org_idx').on(table.organizationId),
    index('subscription_requests_status_idx').on(table.status),
    index('subscription_requests_type_idx').on(table.requestType),
    index('subscription_requests_submitted_idx').on(table.submittedAt),
  ],
);

export const subscriptionPaymentAccounts = pgTable(
  'subscription_payment_accounts',
  {
    id: serial('id').primaryKey(),
    isPrimary: boolean('is_primary').notNull().default(true),
    bankName: text('bank_name').notNull(),
    accountName: text('account_name').notNull(),
    accountNumber: text('account_number').notNull(),
    accountType: text('account_type').notNull(),
    paymentInstructions: text('payment_instructions').notNull(),
    altBankName: text('alt_bank_name'),
    altAccountName: text('alt_account_name'),
    altAccountNumber: text('alt_account_number'),
    altAccountType: text('alt_account_type'),
    altPaymentInstructions: text('alt_payment_instructions'),
    status: text('status').notNull().default('ACTIVE'), // ACTIVE | INACTIVE
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedByUserId: integer('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('sub_payment_accounts_status_idx').on(table.status),
    index('sub_payment_accounts_updated_idx').on(table.updatedAt),
  ],
);


