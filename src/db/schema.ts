import { relations } from 'drizzle-orm';
import {
  boolean,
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
  SubmissionFileRef,
  SubscriptionPlanFeatures,
} from '../shared/types/tenant.ts';

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull(),
    displayName: text('display_name'),
    platformRole: text('platform_role').notNull().default('org_user'), // super_admin | org_admin | org_user
    accountStatus: text('account_status').notNull().default('active'), // active | locked | suspended | disabled
    lastLoginAt: timestamp('last_login_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('users_email_unique_idx').on(table.email),
    index('users_email_idx').on(table.email),
  ],
);

export const organizations = pgTable(
  'organizations',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    address: text('address'),
    country: text('country'),
    organizationType: text('organization_type').notNull().default('enterprise'),
    registeredAt: timestamp('registered_at').defaultNow().notNull(),
    status: text('status').notNull().default('PENDING'), // PENDING | ACTIVE | SUSPENDED | INACTIVE | CLOSED
    subscriptionReference: text('subscription_reference'),
    subscriptionTier: text('subscription_tier').notNull().default('foundation'),
    subscriptionStatus: text('subscription_status').notNull().default('unverified'),
    seatLimit: integer('seat_limit').notNull().default(10),
    primaryAdminUserId: integer('primary_admin_user_id').references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('organizations_code_idx').on(table.code),
    uniqueIndex('organizations_slug_idx').on(table.slug),
    index('organizations_status_idx').on(table.status),
    index('organizations_country_idx').on(table.country),
    index('organizations_type_idx').on(table.organizationType),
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
    organizationId: integer('organization_id').references(
      () => organizations.id,
      { onDelete: 'cascade' },
    ),
    moduleId: text('module_id').notNull(),
    jobType: text('job_type').notNull(),
    status: text('status').notNull().default('queued'),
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
    submissionId: integer('submission_id')
      .references(() => submissions.id, { onDelete: 'cascade' })
      .notNull(),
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
