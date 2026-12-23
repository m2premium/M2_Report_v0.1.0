import { and, count, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { recordAuditEvent } from '../../db/repositories.ts';
import {
  auditEvents,
  organizations,
  securityAlerts,
  users,
} from '../../db/schema.ts';
import type {
  SecurityAlertCategory,
  SecurityAlertRecord,
  SecurityAlertSeverity,
  SecurityAlertStatus,
} from '../../shared/types/security.ts';
import { getServerEnv } from '../config/env.ts';
import { AuthorizationError, NotFoundError } from '../errors/AppError.ts';
import { createLogger } from '../logging/logger.ts';
import { redactSensitiveData } from './securityUtils.ts';

const logger = createLogger('security-alert-service');

function mapAlertRow(
  row: typeof securityAlerts.$inferSelect,
  orgName?: string | null,
): SecurityAlertRecord {
  return {
    id: String(row.id),
    alertCode: row.alertCode,
    severity: (row.severity as SecurityAlertSeverity) || 'WARNING',
    category: (row.category as SecurityAlertCategory) || 'auth',
    organizationId: row.organizationId ? String(row.organizationId) : null,
    organizationName: orgName ?? null,
    targetUserId: row.targetUserId ? String(row.targetUserId) : null,
    title: row.title,
    message: row.message,
    status: (row.status as SecurityAlertStatus) || 'OPEN',
    occurrenceCount: row.occurrenceCount,
    sourceRef: row.sourceRef ?? null,
    metadata: redactSensitiveData(row.metadata ?? {}),
    emailDispatched: Boolean(row.emailDispatched),
    emailDispatchStatus: row.emailDispatchStatus ?? null,
    acknowledgedAt: row.acknowledgedAt ? row.acknowledgedAt.toISOString() : null,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    lastOccurredAt: row.lastOccurredAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

async function tryDispatchAlertEmail(input: {
  recipientEmail: string | null;
  title: string;
  message: string;
  severity: SecurityAlertSeverity;
  alertCode: string;
}): Promise<{ dispatched: boolean; status: string }> {
  const env = getServerEnv();
  if (!env.isEmailProviderConfigured) {
    return { dispatched: false, status: 'REQUIRES_CONFIGURATION' };
  }
  if (!input.recipientEmail) {
    return { dispatched: false, status: 'NOT_APPLICABLE' };
  }

  try {
    const response = await fetch(env.emailWebhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(env.emailApiKey
          ? { Authorization: `Bearer ${env.emailApiKey}` }
          : {}),
      },
      body: JSON.stringify({
        from: env.emailFrom,
        to: input.recipientEmail,
        subject: `[M2 Report ${input.severity}] ${input.title}`,
        text: `${input.message}\n\nAlert Code: ${input.alertCode}\nSeverity: ${input.severity}`,
      }),
    });

    if (!response.ok) {
      return { dispatched: false, status: 'FAILED' };
    }
    return { dispatched: true, status: 'SENT' };
  } catch (err) {
    logger.warn('Failed to send security alert email notification', {
      alertCode: input.alertCode,
      error: err instanceof Error ? err.message : 'unknown_error',
    });
    return { dispatched: false, status: 'FAILED' };
  }
}

export async function raiseSecurityAlert(input: {
  alertCode: string;
  severity: SecurityAlertSeverity;
  category: SecurityAlertCategory;
  organizationId?: number | null;
  targetUserId?: number | null;
  title: string;
  message: string;
  sourceRef?: string | null;
  metadata?: Record<string, unknown>;
  dedupeKey?: string;
  dedupeWindowMinutes?: number;
  dispatchEmail?: boolean;
}): Promise<SecurityAlertRecord> {
  const now = new Date();
  const dedupeKey =
    input.dedupeKey ??
    `${input.alertCode}:${input.organizationId ?? 'platform'}:${input.targetUserId ?? 'none'}`;
  const dedupeWindowMs = (input.dedupeWindowMinutes ?? 30) * 60 * 1000;
  const windowStart = new Date(now.getTime() - dedupeWindowMs);
  const safeMeta = redactSensitiveData(input.metadata ?? {});

  const [existing] = await db
    .select()
    .from(securityAlerts)
    .where(
      and(
        eq(securityAlerts.dedupeKey, dedupeKey),
        inArray(securityAlerts.status, ['OPEN', 'ACKNOWLEDGED']),
        gte(securityAlerts.lastOccurredAt, windowStart),
      ),
    )
    .orderBy(desc(securityAlerts.lastOccurredAt))
    .limit(1);

  if (existing) {
    const [updated] = await db
      .update(securityAlerts)
      .set({
        severity:
          input.severity === 'CRITICAL' ||
          (input.severity === 'HIGH' && existing.severity !== 'CRITICAL')
            ? input.severity
            : existing.severity,
        title: input.title,
        message: input.message,
        occurrenceCount: existing.occurrenceCount + 1,
        metadata: {
          ...(existing.metadata ?? {}),
          ...safeMeta,
        },
        lastOccurredAt: now,
        updatedAt: now,
      })
      .where(eq(securityAlerts.id, existing.id))
      .returning();

    return mapAlertRow(updated);
  }

  let emailDispatched = false;
  let emailDispatchStatus: string = 'NOT_APPLICABLE';

  if (input.dispatchEmail) {
    let recipientEmail: string | null = null;
    if (input.organizationId) {
      const [org] = await db
        .select({ contactEmail: organizations.contactEmail })
        .from(organizations)
        .where(eq(organizations.id, input.organizationId))
        .limit(1);
      recipientEmail = org?.contactEmail ?? null;
    }
    if (!recipientEmail) {
      const env = getServerEnv();
      recipientEmail = env.bootstrapSuperAdminEmail || null;
    }
    const emailOutcome = await tryDispatchAlertEmail({
      recipientEmail,
      title: input.title,
      message: input.message,
      severity: input.severity,
      alertCode: input.alertCode,
    });
    emailDispatched = emailOutcome.dispatched;
    emailDispatchStatus = emailOutcome.status;
  }

  const [inserted] = await db
    .insert(securityAlerts)
    .values({
      alertCode: input.alertCode,
      severity: input.severity,
      category: input.category,
      organizationId: input.organizationId ?? null,
      targetUserId: input.targetUserId ?? null,
      title: input.title,
      message: input.message,
      status: 'OPEN',
      dedupeKey,
      occurrenceCount: 1,
      sourceRef: input.sourceRef ?? null,
      metadata: safeMeta,
      emailDispatched,
      emailDispatchStatus,
      lastOccurredAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return mapAlertRow(inserted);
}

export async function recordFailedAuthAndCheckBurst(input: {
  ipSummary: string | null;
  userId?: number | null;
  organizationId?: number | null;
  reason: string;
}): Promise<void> {
  try {
    const windowStart = new Date(Date.now() - 15 * 60 * 1000);
    const [recentFailuresRow] = await db
      .select({ total: count() })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.action, 'auth.login.failed'),
          gte(auditEvents.createdAt, windowStart),
          input.userId
            ? eq(auditEvents.actorUserId, input.userId)
            : input.ipSummary
              ? eq(auditEvents.ipSummary, input.ipSummary)
              : sql`true`,
        ),
      );

    const recentFailures = Number(recentFailuresRow?.total ?? 0);
    if (recentFailures >= 5) {
      await raiseSecurityAlert({
        alertCode: 'FAILED_LOGIN_BURST',
        severity: recentFailures >= 10 ? 'CRITICAL' : 'HIGH',
        category: 'auth',
        organizationId: input.organizationId ?? null,
        targetUserId: input.userId ?? null,
        title: 'Repeated failed sign-in attempts detected',
        message: `${recentFailures} failed sign-in attempts were recorded within the last 15 minutes (${input.reason}).`,
        dedupeKey: `FAILED_LOGIN_BURST:${input.userId ?? input.ipSummary ?? 'unknown'}`,
        metadata: {
          recentFailures,
          ipSummary: input.ipSummary,
          reason: input.reason,
        },
        dispatchEmail: recentFailures >= 10,
      });
    }
  } catch {
    // Non-blocking security telemetry hook
  }
}

export async function listSecurityAlertsScoped(input: {
  actorRole: 'super_admin' | 'org_admin' | 'org_user';
  actorUserId: number;
  organizationId: number | null;
  status?: SecurityAlertStatus;
  severity?: SecurityAlertSeverity;
  category?: SecurityAlertCategory;
  limit?: number;
}): Promise<SecurityAlertRecord[]> {
  const conditions = [];

  if (input.actorRole === 'super_admin') {
    if (input.organizationId !== null) {
      conditions.push(eq(securityAlerts.organizationId, input.organizationId));
    }
  } else if (input.actorRole === 'org_admin') {
    if (!input.organizationId) {
      throw new AuthorizationError('Organization context is required.');
    }
    conditions.push(eq(securityAlerts.organizationId, input.organizationId));
  } else {
    conditions.push(eq(securityAlerts.targetUserId, input.actorUserId));
  }

  if (input.status) {
    conditions.push(eq(securityAlerts.status, input.status));
  }
  if (input.severity) {
    conditions.push(eq(securityAlerts.severity, input.severity));
  }
  if (input.category) {
    conditions.push(eq(securityAlerts.category, input.category));
  }

  const rows = await db
    .select({
      alert: securityAlerts,
      orgName: organizations.name,
    })
    .from(securityAlerts)
    .leftJoin(organizations, eq(securityAlerts.organizationId, organizations.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(securityAlerts.lastOccurredAt))
    .limit(Math.min(Math.max(input.limit ?? 50, 1), 100));

  return rows.map((r) => mapAlertRow(r.alert, r.orgName));
}

export async function transitionSecurityAlertStatus(input: {
  alertId: number;
  targetStatus: 'ACKNOWLEDGED' | 'RESOLVED';
  actorUserId: number;
  actorRole: 'super_admin' | 'org_admin';
  organizationId: number | null;
  requestId?: string;
}): Promise<SecurityAlertRecord> {
  const [existing] = await db
    .select()
    .from(securityAlerts)
    .where(eq(securityAlerts.id, input.alertId))
    .limit(1);

  if (!existing) {
    throw new NotFoundError('Security alert was not found.');
  }

  if (input.actorRole !== 'super_admin') {
    if (!input.organizationId || existing.organizationId !== input.organizationId) {
      throw new AuthorizationError(
        'You cannot modify alerts belonging to another organization.',
      );
    }
  }

  const now = new Date();
  const [updated] = await db
    .update(securityAlerts)
    .set({
      status: input.targetStatus,
      ...(input.targetStatus === 'ACKNOWLEDGED'
        ? { acknowledgedByUserId: input.actorUserId, acknowledgedAt: now }
        : {
            acknowledgedByUserId:
              existing.acknowledgedByUserId ?? input.actorUserId,
            acknowledgedAt: existing.acknowledgedAt ?? now,
            resolvedByUserId: input.actorUserId,
            resolvedAt: now,
          }),
      updatedAt: now,
    })
    .where(eq(securityAlerts.id, input.alertId))
    .returning();

  await recordAuditEvent({
    organizationId: updated.organizationId ? String(updated.organizationId) : null,
    actorUserId: String(input.actorUserId),
    actorRole: input.actorRole,
    action:
      input.targetStatus === 'ACKNOWLEDGED'
        ? 'security.alert_acknowledged'
        : 'security.alert_resolved',
    resourceType: 'security_alert',
    resourceId: String(updated.id),
    requestId: input.requestId,
    metadata: {
      alertCode: updated.alertCode,
      severity: updated.severity,
      category: updated.category,
      previousStatus: existing.status,
      newStatus: updated.status,
      occurrenceCount: updated.occurrenceCount,
    },
  });

  return mapAlertRow(updated);
}

export async function retrySecurityAlertEmailDispatch(input: {
  alertId: number;
  actorUserId: number;
  actorRole: 'super_admin' | 'org_admin';
  organizationId: number | null;
  requestId?: string;
}): Promise<{
  alert: SecurityAlertRecord;
  dispatched: boolean;
  requiresConfiguration: boolean;
  message: string;
}> {
  const [existing] = await db
    .select()
    .from(securityAlerts)
    .where(eq(securityAlerts.id, input.alertId))
    .limit(1);

  if (!existing) {
    throw new NotFoundError('Security alert was not found.');
  }
  if (
    input.actorRole !== 'super_admin' &&
    (!input.organizationId || existing.organizationId !== input.organizationId)
  ) {
    throw new AuthorizationError(
      'You cannot dispatch alerts outside your organization.',
    );
  }

  const env = getServerEnv();
  if (!env.isEmailProviderConfigured) {
    return {
      alert: mapAlertRow(existing),
      dispatched: false,
      requiresConfiguration: true,
      message:
        'Transactional email delivery requires EMAIL_PROVIDER_MODE=webhook configuration.',
    };
  }

  let recipientEmail: string | null = null;
  if (existing.organizationId) {
    const [org] = await db
      .select({ contactEmail: organizations.contactEmail })
      .from(organizations)
      .where(eq(organizations.id, existing.organizationId))
      .limit(1);
    recipientEmail = org?.contactEmail ?? null;
  }
  if (!recipientEmail && existing.targetUserId) {
    const [u] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, existing.targetUserId))
      .limit(1);
    recipientEmail = u?.email ?? null;
  }
  if (!recipientEmail) {
    recipientEmail = env.bootstrapSuperAdminEmail || null;
  }

  const outcome = await tryDispatchAlertEmail({
    recipientEmail,
    title: existing.title,
    message: existing.message,
    severity: (existing.severity as SecurityAlertSeverity) || 'WARNING',
    alertCode: existing.alertCode,
  });

  const [updated] = await db
    .update(securityAlerts)
    .set({
      emailDispatched: outcome.dispatched,
      emailDispatchStatus: outcome.status,
      updatedAt: new Date(),
    })
    .where(eq(securityAlerts.id, existing.id))
    .returning();

  await recordAuditEvent({
    organizationId: updated.organizationId ? String(updated.organizationId) : null,
    actorUserId: String(input.actorUserId),
    actorRole: input.actorRole,
    action: 'security.alert_email_retried',
    resourceType: 'security_alert',
    resourceId: String(updated.id),
    requestId: input.requestId,
    metadata: {
      alertCode: updated.alertCode,
      severity: updated.severity,
      dispatched: outcome.dispatched,
      dispatchStatus: outcome.status,
    },
  });

  return {
    alert: mapAlertRow(updated),
    dispatched: outcome.dispatched,
    requiresConfiguration: false,
    message: outcome.dispatched
      ? 'Alert email dispatched successfully.'
      : 'Email delivery attempt failed; check webhook endpoint logs.',
  };
}
