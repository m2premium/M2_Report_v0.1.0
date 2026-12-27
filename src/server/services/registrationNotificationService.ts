import { and, desc, eq, type SQL } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { organizations, registrationNotifications } from '../../db/schema.ts';
import type {
  RegistrationNotificationEventType,
  RegistrationNotificationRecord,
  RegistrationNotificationStatus,
} from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import { createLogger } from '../logging/logger.ts';

const logger = createLogger('registration-notifications');

export interface OutgoingEmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly textBody: string;
  readonly metadata?: Record<string, unknown>;
}

export interface EmailDeliveryResult {
  readonly delivered: boolean;
  readonly providerCode: string;
  readonly providerMessageId: string | null;
  readonly requiresConfiguration: boolean;
  readonly errorMessage: string | null;
}

export interface EmailProviderInterface {
  readonly providerCode: string;
  isConfigured(): boolean;
  sendEmail(message: OutgoingEmailMessage): Promise<EmailDeliveryResult>;
}

class UnconfiguredEmailProvider implements EmailProviderInterface {
  readonly providerCode = 'unconfigured';

  isConfigured(): boolean {
    return false;
  }

  async sendEmail(_message: OutgoingEmailMessage): Promise<EmailDeliveryResult> {
    return {
      delivered: false,
      providerCode: this.providerCode,
      providerMessageId: null,
      requiresConfiguration: true,
      errorMessage:
        'Email delivery requires provider configuration (configure EMAIL_PROVIDER_MODE="webhook", EMAIL_WEBHOOK_URL, and EMAIL_FROM on the server).',
    };
  }
}

class WebhookEmailProvider implements EmailProviderInterface {
  readonly providerCode = 'webhook';
  private readonly webhookUrl: string;
  private readonly apiKey: string;
  private readonly fromAddress: string;

  constructor(webhookUrl: string, apiKey: string, fromAddress: string) {
    this.webhookUrl = webhookUrl;
    this.apiKey = apiKey;
    this.fromAddress = fromAddress;
  }

  isConfigured(): boolean {
    return Boolean(this.webhookUrl && this.fromAddress);
  }

  async sendEmail(message: OutgoingEmailMessage): Promise<EmailDeliveryResult> {
    try {
      const response = await fetch(this.webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.apiKey
            ? { Authorization: `Bearer ${this.apiKey}` }
            : {}),
        },
        body: JSON.stringify({
          from: this.fromAddress,
          to: message.to,
          subject: message.subject,
          text: message.textBody,
          metadata: message.metadata ?? {},
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        return {
          delivered: false,
          providerCode: this.providerCode,
          providerMessageId: null,
          requiresConfiguration: false,
          errorMessage: `Email provider returned HTTP ${response.status}.`,
        };
      }

      const body = (await response.json().catch(() => null)) as
        | { messageId?: string; id?: string }
        | null;

      return {
        delivered: true,
        providerCode: this.providerCode,
        providerMessageId:
          body?.messageId ?? body?.id ?? `msg_${Date.now().toString(36)}`,
        requiresConfiguration: false,
        errorMessage: null,
      };
    } catch (error) {
      return {
        delivered: false,
        providerCode: this.providerCode,
        providerMessageId: null,
        requiresConfiguration: false,
        errorMessage:
          error instanceof Error
            ? error.message
            : 'Failed to reach configured email provider.',
      };
    }
  }
}

let testProviderOverride: EmailProviderInterface | null = null;

export function setEmailProviderForTest(
  provider: EmailProviderInterface | null,
): void {
  testProviderOverride = provider;
}

export function resolveEmailProvider(): EmailProviderInterface {
  if (testProviderOverride) {
    return testProviderOverride;
  }
  const env = getServerEnv();
  if (
    env.emailProviderMode === 'webhook' &&
    env.emailWebhookUrl.length > 0 &&
    env.emailFrom.length > 0
  ) {
    return new WebhookEmailProvider(
      env.emailWebhookUrl,
      env.emailApiKey,
      env.emailFrom,
    );
  }
  return new UnconfiguredEmailProvider();
}

function normalizeStatus(value: string): RegistrationNotificationStatus {
  if (
    value === 'PENDING' ||
    value === 'PROCESSING' ||
    value === 'SENT' ||
    value === 'FAILED' ||
    value === 'EXPIRED' ||
    value === 'COMPLETED'
  ) {
    return value;
  }
  return 'PENDING';
}

function normalizeEventType(value: string): RegistrationNotificationEventType {
  if (
    value === 'org.registered' ||
    value === 'company_admin.created' ||
    value === 'user.created' ||
    value === 'account.activated' ||
    value === 'login.first_succeeded' ||
    value === 'password.changed_after_initial' ||
    value === 'activation.failed_or_expired' ||
    value === 'password.reset_requested'
  ) {
    return value;
  }
  return 'org.registered';
}

export function getAppBaseUrl(): string {
  const env = getServerEnv();
  const configured = env.appUrl.trim().replace(/\/+$/, '');
  return configured.length > 0 ? configured : `http://localhost:${env.port}`;
}

export function buildActivationUrl(rawToken: string): string {
  return `${getAppBaseUrl()}/activate?token=${encodeURIComponent(rawToken)}`;
}

export function buildPasswordResetUrl(rawToken: string): string {
  return `${getAppBaseUrl()}/reset-password?token=${encodeURIComponent(rawToken)}`;
}

export function buildM2ActivationEmailBody(input: {
  recipientName?: string | null;
  organizationName: string;
  roleLabel: string;
  assignedUid?: string | null;
  activationUrl: string;
  expiresAt: Date | string;
}): string {
  const greeting = input.recipientName?.trim()
    ? `Hello ${input.recipientName.trim()},`
    : 'Hello,';
  const expiryText =
    input.expiresAt instanceof Date
      ? input.expiresAt.toISOString()
      : input.expiresAt;

  return [
    greeting,
    '',
    `An M2 Report ${input.roleLabel} account has been provisioned for "${input.organizationName}".`,
    `Generated UID: ${input.assignedUid ?? 'Pending'}`,
    `Role: ${input.roleLabel}`,
    `Activation & Password Setup Link (single-use): ${input.activationUrl}`,
    `Link Expires At: ${expiryText}`,
    '',
    'Open the activation link above to set your password and activate your account.',
    'Once activated, return to the M2 Report Login page and sign in using your Generated UID or email address.',
  ].join('\n');
}

export function buildM2PasswordResetEmailBody(input: {
  recipientName?: string | null;
  assignedUid?: string | null;
  resetUrl: string;
  expiresAt: Date | string;
}): string {
  const greeting = input.recipientName?.trim()
    ? `Hello ${input.recipientName.trim()},`
    : 'Hello,';
  const expiryText =
    input.expiresAt instanceof Date
      ? input.expiresAt.toISOString()
      : input.expiresAt;

  return [
    greeting,
    '',
    'A password reset was requested for your M2 Report account.',
    ...(input.assignedUid ? [`Account UID: ${input.assignedUid}`] : []),
    `Password Reset Link (single-use): ${input.resetUrl}`,
    `Expires At: ${expiryText}`,
    '',
    'If you did not request this reset, you can safely ignore this message.',
  ].join('\n');
}

function mapNotificationRow(
  row: typeof registrationNotifications.$inferSelect,
  orgName?: string | null,
): RegistrationNotificationRecord {
  const metadata = row.metadata ?? {};
  return {
    id: String(row.id),
    organizationId: row.organizationId ? String(row.organizationId) : null,
    organizationName: orgName ?? null,
    userId: row.userId ? String(row.userId) : null,
    invitationId: row.invitationId ? String(row.invitationId) : null,
    eventType: normalizeEventType(row.eventType),
    recipientEmail: row.recipientEmail,
    subject: row.subject,
    assignedUid: row.assignedUid ?? null,
    status: normalizeStatus(row.status),
    providerCode: row.providerCode ?? null,
    providerMessageId: row.providerMessageId ?? null,
    errorMessage: row.errorMessage ?? null,
    attemptCount: row.attemptCount,
    requiresConfiguration: Boolean(metadata.requiresConfiguration),
    metadata,
    processedAt: row.processedAt ? row.processedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Dispatches and audits a registration or onboarding email notification.
 * Strictly NEVER includes permanent passwords in email content or persisted metadata.
 */
export async function dispatchRegistrationEmailNotification(input: {
  organizationId: number | null;
  userId?: number | null;
  invitationId?: number | null;
  eventType: Extract<
    RegistrationNotificationEventType,
    | 'org.registered'
    | 'company_admin.created'
    | 'user.created'
    | 'password.reset_requested'
  >;
  recipientEmail: string;
  subject: string;
  bodyText: string;
  assignedUid?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<RegistrationNotificationRecord> {
  const now = new Date();
  const provider = resolveEmailProvider();

  // 1. Insert PENDING audit record
  const [inserted] = await db
    .insert(registrationNotifications)
    .values({
      organizationId: input.organizationId,
      userId: input.userId ?? null,
      invitationId: input.invitationId ?? null,
      eventType: input.eventType,
      recipientEmail: input.recipientEmail.trim().toLowerCase(),
      subject: input.subject.trim(),
      assignedUid: input.assignedUid ?? null,
      status: 'PENDING',
      providerCode: provider.providerCode,
      attemptCount: 1,
      metadata: {
        ...(input.metadata ?? {}),
        requiresConfiguration: !provider.isConfigured(),
      },
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  // 2. Transition to PROCESSING
  const processingAt = new Date();
  await db
    .update(registrationNotifications)
    .set({
      status: 'PROCESSING',
      processedAt: processingAt,
      updatedAt: processingAt,
    })
    .where(eq(registrationNotifications.id, inserted.id));

  // 3. Deliver via configured email provider (or honestly report unconfigured failure)
  const delivery = await provider.sendEmail({
    to: input.recipientEmail.trim().toLowerCase(),
    subject: input.subject.trim(),
    textBody: input.bodyText,
    metadata: {
      eventType: input.eventType,
      assignedUid: input.assignedUid ?? null,
      notificationId: String(inserted.id),
    },
  });

  const finishedAt = new Date();
  const finalStatus: RegistrationNotificationStatus = delivery.delivered
    ? 'SENT'
    : 'FAILED';

  const [updated] = await db
    .update(registrationNotifications)
    .set({
      status: finalStatus,
      providerCode: delivery.providerCode,
      providerMessageId: delivery.providerMessageId,
      errorMessage: delivery.errorMessage,
      metadata: {
        ...(input.metadata ?? {}),
        requiresConfiguration: delivery.requiresConfiguration,
      },
      updatedAt: finishedAt,
    })
    .where(eq(registrationNotifications.id, inserted.id))
    .returning();

  if (!delivery.delivered) {
    logger.warn('Registration notification email not delivered', {
      notificationId: String(updated.id),
      eventType: input.eventType,
      requiresConfiguration: delivery.requiresConfiguration,
    });
  }

  return mapNotificationRow(updated);
}

/**
 * Re-attempts delivery on an existing registration notification (or creates a new resend attempt).
 */
export async function retryRegistrationNotificationDelivery(input: {
  notificationId: number;
  organizationId?: number;
  subject?: string;
  bodyText?: string;
}): Promise<RegistrationNotificationRecord | null> {
  const conditions = [eq(registrationNotifications.id, input.notificationId)];
  if (input.organizationId !== undefined) {
    conditions.push(
      eq(registrationNotifications.organizationId, input.organizationId),
    );
  }

  const [existing] = await db
    .select()
    .from(registrationNotifications)
    .where(conditions.length === 1 ? conditions[0] : and(...conditions))
    .limit(1);

  if (!existing) {
    return null;
  }

  const provider = resolveEmailProvider();
  const now = new Date();

  await db
    .update(registrationNotifications)
    .set({
      status: 'PROCESSING',
      attemptCount: existing.attemptCount + 1,
      processedAt: now,
      updatedAt: now,
    })
    .where(eq(registrationNotifications.id, existing.id));

  const fallbackBody = [
    `M2 Report Notification Notice (${existing.eventType})`,
    `Recipient: ${existing.recipientEmail}`,
    ...(existing.assignedUid ? [`Assigned UID: ${existing.assignedUid}`] : []),
    `Subject: ${(input.subject ?? existing.subject).trim()}`,
    `Login Portal: ${getAppBaseUrl()}/login`,
    ...(existing.invitationId
      ? [
          'If your activation link expired or you need a fresh password setup link, ask your administrator to resend the invitation from User & Access Governance.',
        ]
      : []),
  ].join('\n');

  const delivery = await provider.sendEmail({
    to: existing.recipientEmail,
    subject: (input.subject ?? existing.subject).trim(),
    textBody: input.bodyText?.trim() || fallbackBody,
    metadata: {
      eventType: existing.eventType,
      assignedUid: existing.assignedUid ?? null,
      notificationId: String(existing.id),
      retryAttempt: existing.attemptCount + 1,
    },
  });

  const finishedAt = new Date();
  const [updated] = await db
    .update(registrationNotifications)
    .set({
      subject: (input.subject ?? existing.subject).trim(),
      status: delivery.delivered ? 'SENT' : 'FAILED',
      providerCode: delivery.providerCode,
      providerMessageId: delivery.providerMessageId,
      errorMessage: delivery.errorMessage,
      metadata: {
        ...(existing.metadata ?? {}),
        requiresConfiguration: delivery.requiresConfiguration,
      },
      updatedAt: finishedAt,
    })
    .where(eq(registrationNotifications.id, existing.id))
    .returning();

  return mapNotificationRow(updated);
}

/**
 * Records auditable lifecycle events (activation, first login, initial password change, expired attempts).
 */
export async function recordRegistrationLifecycleNotification(input: {
  organizationId: number | null;
  userId?: number | null;
  invitationId?: number | null;
  eventType: Extract<
    RegistrationNotificationEventType,
    | 'account.activated'
    | 'login.first_succeeded'
    | 'password.changed_after_initial'
    | 'activation.failed_or_expired'
  >;
  recipientEmail: string;
  subject: string;
  assignedUid?: string | null;
  status: Extract<
    RegistrationNotificationStatus,
    'COMPLETED' | 'EXPIRED' | 'FAILED'
  >;
  errorMessage?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<RegistrationNotificationRecord> {
  const now = new Date();
  const [inserted] = await db
    .insert(registrationNotifications)
    .values({
      organizationId: input.organizationId,
      userId: input.userId ?? null,
      invitationId: input.invitationId ?? null,
      eventType: input.eventType,
      recipientEmail: input.recipientEmail.trim().toLowerCase(),
      subject: input.subject.trim(),
      assignedUid: input.assignedUid ?? null,
      status: input.status,
      providerCode: 'lifecycle_engine',
      errorMessage: input.errorMessage ?? null,
      attemptCount: 1,
      metadata: input.metadata ?? {},
      processedAt: now,
      completedAt: input.status === 'COMPLETED' ? now : null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return mapNotificationRow(inserted);
}

export async function listRegistrationNotifications(input: {
  organizationId?: number | null;
  status?: RegistrationNotificationStatus;
  limit?: number;
}): Promise<{
  items: RegistrationNotificationRecord[];
  isEmailProviderConfigured: boolean;
  providerCode: string;
}> {
  const provider = resolveEmailProvider();
  const conditions: SQL[] = [];

  if (input.organizationId !== undefined && input.organizationId !== null) {
    conditions.push(
      eq(registrationNotifications.organizationId, input.organizationId),
    );
  }
  if (input.status) {
    conditions.push(eq(registrationNotifications.status, input.status));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const rows = await db
    .select({
      notification: registrationNotifications,
      organizationName: organizations.name,
    })
    .from(registrationNotifications)
    .leftJoin(
      organizations,
      eq(registrationNotifications.organizationId, organizations.id),
    )
    .where(whereClause)
    .orderBy(desc(registrationNotifications.createdAt))
    .limit(Math.min(100, Math.max(1, input.limit ?? 50)));

  return {
    items: rows.map((r) => mapNotificationRow(r.notification, r.organizationName)),
    isEmailProviderConfigured: provider.isConfigured(),
    providerCode: provider.providerCode,
  };
}
