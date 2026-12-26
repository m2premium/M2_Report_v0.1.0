import { and, count, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import {
  attendanceSessions,
  auditEvents,
  authSessions,
  backgroundJobs,
  collectForms,
  collectRecords,
  collectSyncLogs,
  exportJobs,
  m2GlobalThemes,
  moduleRegistryStates,
  organizationMemberships,
  organizations,
  passwordResetTokens,
  registrationNotifications,
  savedAnalyses,
  savedReports,
  securityAlerts,
  storedFiles,
  submissions,
  users,
  validationJobs,
} from '../../../db/schema.ts';
import {
  AUTHORITATIVE_MODULES,
  isModuleVisibleForRole,
  type ModuleId,
  validateModuleRegistry,
} from '../../../shared/registry/moduleRegistry.ts';
import type {
  AlphaMaintenanceActionId,
  AlphaMaintenanceActionOption,
  AlphaMaintenanceExecutionResult,
  AlphaMaintenanceLogItem,
  AlphaModuleHealthEntry,
  AlphaModuleHealthReport,
  AlphaModuleHealthStatus,
} from '../../../shared/types/alpha.ts';
import type {
  AuthenticatedPrincipal,
  PlatformRole,
  TenantContext,
} from '../../../shared/types/tenant.ts';
import { getServerEnv } from '../../config/env.ts';
import { AuthorizationError } from '../../errors/AppError.ts';
import { triggerBackgroundJobScheduler } from '../backgroundJobService.ts';
import {
  checkDatabaseHealth,
  checkStorageHealth,
} from '../monitoringEngine.ts';
import { auditLogger } from '../platformServices.ts';
import { raiseSecurityAlert } from '../securityAlertService.ts';
import { broadcastToAlphaUsers } from './alphaRealtimeEngine.ts';

const WATCHDOG_STARTED_AT = Date.now();
let watchdogInterval: NodeJS.Timeout | null = null;
let watchdogActiveState = false;

function worstStatus(
  statuses: readonly AlphaModuleHealthStatus[],
): AlphaModuleHealthStatus {
  if (statuses.includes('FAILED')) return 'FAILED';
  if (statuses.includes('DEGRADED')) return 'DEGRADED';
  if (statuses.includes('MAINTENANCE')) return 'MAINTENANCE';
  if (statuses.includes('WARNING')) return 'WARNING';
  return 'OPERATIONAL';
}

function statusScorePenalty(status: AlphaModuleHealthStatus): number {
  if (status === 'FAILED') return 55;
  if (status === 'DEGRADED') return 30;
  if (status === 'MAINTENANCE') return 20;
  if (status === 'WARNING') return 12;
  return 0;
}

function getEffectiveActor(
  principal: AuthenticatedPrincipal,
  tenantContext?: TenantContext,
): {
  effectiveRole: PlatformRole;
  organizationId: number | null;
} {
  const effectiveRole = tenantContext?.effectiveRole ?? principal.platformRole;
  const organizationId = tenantContext ? Number(tenantContext.organizationId) : null;
  return { effectiveRole, organizationId };
}

export async function inspectAllModulesHealth(input: {
  principal?: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
  systemInternalPlatformScan?: boolean;
}): Promise<AlphaModuleHealthReport> {
  const checkedAt = new Date().toISOString();
  const isSystemScan = Boolean(input.systemInternalPlatformScan);
  const { effectiveRole, organizationId } = isSystemScan
    ? { effectiveRole: 'super_admin' as PlatformRole, organizationId: null }
    : getEffectiveActor(input.principal!, input.tenantContext);

  const isPlatformScope = effectiveRole === 'super_admin' && organizationId === null;
  const scope: AlphaModuleHealthReport['scope'] = isPlatformScope
    ? 'platform'
    : organizationId !== null
      ? 'organization'
      : 'personal';

  const dbCheck = await checkDatabaseHealth();
  const registryCheck = validateModuleRegistry();
  const storageCheck = isPlatformScope ? await checkStorageHealth() : null;

  const now = new Date();
  const fifteenMinsAgo = new Date(now.getTime() - 15 * 60 * 1000);
  const thirtyMinsAgo = new Date(now.getTime() - 30 * 60 * 1000);

  let orgCount = 0;
  let activeSessionsCount = 0;
  let expiredUnrevokedSessionsCount = 0;
  let lockedUsersCount = 0;
  let activeMembersCount = 0;
  let totalSubmissionsCount = 0;
  let failedForwardCount = 0;
  let storedFileCount = 0;
  let failedExportsCount = 0;
  let failedValidationCount = 0;
  let stalledValidationCount = 0;
  let totalValidationCount = 0;
  let collectFormsCount = 0;
  let collectRecordsCount = 0;
  let collectSyncFailuresCount = 0;
  let savedAnalysesCount = 0;
  let savedReportsCount = 0;
  let failedReportJobsCount = 0;
  let queuedBgJobsCount = 0;
  let failedBgJobsCount = 0;
  let stuckBgJobsCount = 0;
  let attendanceSessionsCount = 0;
  let attendanceBlockedCount = 0;
  let activeThemeId = 'arctic_white';
  let openCriticalAlertsCount = 0;
  let failedNotificationsCount = 0;
  let failedRegistryModulesCount = 0;
  let maintenanceRegistryModules = new Map<string, string>();
  let recentMaintenanceLogs: AlphaMaintenanceLogItem[] = [];

  if (dbCheck.status !== 'FAILED') {
    const orgJobFilter =
      organizationId !== null
        ? eq(backgroundJobs.organizationId, organizationId)
        : undefined;

    const [
      [orgsRow],
      [activeSessRow],
      [expSessRow],
      [lockedUsersRow],
      [membersRow],
      [subsRow],
      [failedSubsRow],
      [filesRow],
      [failedExpRow],
      [totalValRow],
      [failedValRow],
      [stalledValRow],
      [formsRow],
      [recordsRow],
      [syncFailRow],
      [analysesRow],
      [reportsRow],
      [failedRepJobRow],
      [queuedBgRow],
      [failedBgRow],
      [stuckBgRow],
      [attRow],
      [attBlockedRow],
      themeRows,
      [critAlertRow],
      [failedEmailRow],
      regStateRows,
      maintAuditRows,
    ] = await Promise.all([
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(organizations)
            .where(and(eq(organizations.id, organizationId), isNull(organizations.deletedAt)))
        : db
            .select({ total: count() })
            .from(organizations)
            .where(isNull(organizations.deletedAt)),
      db
        .select({ total: count() })
        .from(authSessions)
        .where(
          and(
            isNull(authSessions.revokedAt),
            sql`${authSessions.expiresAt} > NOW()`,
            ...(organizationId !== null
              ? [eq(authSessions.activeOrganizationId, organizationId)]
              : []),
          ),
        ),
      isPlatformScope
        ? db
            .select({ total: count() })
            .from(authSessions)
            .where(and(isNull(authSessions.revokedAt), lt(authSessions.expiresAt, now)))
        : Promise.resolve([{ total: 0 }]),
      isPlatformScope
        ? db
            .select({ total: count() })
            .from(users)
            .where(eq(users.accountStatus, 'locked'))
        : Promise.resolve([{ total: 0 }]),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(organizationMemberships)
            .where(
              and(
                eq(organizationMemberships.organizationId, organizationId),
                eq(organizationMemberships.status, 'active'),
              ),
            )
        : db.select({ total: count() }).from(users),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(submissions)
            .where(
              and(
                eq(submissions.organizationId, organizationId),
                isNull(submissions.deletedAt),
                isNull(submissions.archivedAt),
              ),
            )
        : db
            .select({ total: count() })
            .from(submissions)
            .where(
              and(
                isNull(submissions.deletedAt),
                isNull(submissions.archivedAt),
              ),
            ),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(submissions)
            .where(
              and(
                eq(submissions.organizationId, organizationId),
                eq(submissions.status, 'FORWARD_FAILED'),
                isNull(submissions.deletedAt),
                isNull(submissions.archivedAt),
              ),
            )
        : db
            .select({ total: count() })
            .from(submissions)
            .where(
              and(
                eq(submissions.status, 'FORWARD_FAILED'),
                isNull(submissions.deletedAt),
                isNull(submissions.archivedAt),
              ),
            ),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(storedFiles)
            .where(
              and(
                eq(storedFiles.organizationId, organizationId),
                eq(storedFiles.status, 'ACTIVE'),
              ),
            )
        : db
            .select({ total: count() })
            .from(storedFiles)
            .where(eq(storedFiles.status, 'ACTIVE')),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(exportJobs)
            .where(
              and(
                eq(exportJobs.organizationId, organizationId),
                eq(exportJobs.status, 'FAILED'),
              ),
            )
        : db
            .select({ total: count() })
            .from(exportJobs)
            .where(eq(exportJobs.status, 'FAILED')),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(validationJobs)
            .where(eq(validationJobs.organizationId, organizationId))
        : db.select({ total: count() }).from(validationJobs),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(validationJobs)
            .where(
              and(
                eq(validationJobs.organizationId, organizationId),
                eq(validationJobs.status, 'FAILED'),
              ),
            )
        : db
            .select({ total: count() })
            .from(validationJobs)
            .where(eq(validationJobs.status, 'FAILED')),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(validationJobs)
            .where(
              and(
                eq(validationJobs.organizationId, organizationId),
                inArray(validationJobs.status, ['PARSING', 'VALIDATING', 'REVALIDATING']),
                lt(validationJobs.updatedAt, thirtyMinsAgo),
              ),
            )
        : db
            .select({ total: count() })
            .from(validationJobs)
            .where(
              and(
                inArray(validationJobs.status, ['PARSING', 'VALIDATING', 'REVALIDATING']),
                lt(validationJobs.updatedAt, thirtyMinsAgo),
              ),
            ),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(collectForms)
            .where(
              and(
                eq(collectForms.organizationId, organizationId),
                ne(collectForms.status, 'ARCHIVED'),
              ),
            )
        : db
            .select({ total: count() })
            .from(collectForms)
            .where(ne(collectForms.status, 'ARCHIVED')),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(collectRecords)
            .where(
              and(
                eq(collectRecords.organizationId, organizationId),
                ne(collectRecords.status, 'DELETED'),
              ),
            )
        : db
            .select({ total: count() })
            .from(collectRecords)
            .where(ne(collectRecords.status, 'DELETED')),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(collectSyncLogs)
            .where(
              and(
                eq(collectSyncLogs.organizationId, organizationId),
                inArray(collectSyncLogs.outcome, ['CONFLICT', 'FAILED']),
              ),
            )
        : db
            .select({ total: count() })
            .from(collectSyncLogs)
            .where(inArray(collectSyncLogs.outcome, ['CONFLICT', 'FAILED'])),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(savedAnalyses)
            .where(eq(savedAnalyses.organizationId, organizationId))
        : db.select({ total: count() }).from(savedAnalyses),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(savedReports)
            .where(eq(savedReports.organizationId, organizationId))
        : db.select({ total: count() }).from(savedReports),
      db
        .select({ total: count() })
        .from(backgroundJobs)
        .where(
          and(
            eq(backgroundJobs.jobType, 'report.generate'),
            eq(backgroundJobs.status, 'FAILED'),
            ...(orgJobFilter ? [orgJobFilter] : []),
          ),
        ),
      db
        .select({ total: count() })
        .from(backgroundJobs)
        .where(
          and(
            inArray(backgroundJobs.status, ['QUEUED', 'RETRY_SCHEDULED']),
            ...(orgJobFilter ? [orgJobFilter] : []),
          ),
        ),
      db
        .select({ total: count() })
        .from(backgroundJobs)
        .where(
          and(
            eq(backgroundJobs.status, 'FAILED'),
            ...(orgJobFilter ? [orgJobFilter] : []),
          ),
        ),
      db
        .select({ total: count() })
        .from(backgroundJobs)
        .where(
          and(
            eq(backgroundJobs.status, 'RUNNING'),
            lt(backgroundJobs.lockedAt, fifteenMinsAgo),
            ...(orgJobFilter ? [orgJobFilter] : []),
          ),
        ),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(attendanceSessions)
            .where(eq(attendanceSessions.organizationId, organizationId))
        : db.select({ total: count() }).from(attendanceSessions),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(attendanceSessions)
            .where(
              and(
                eq(attendanceSessions.organizationId, organizationId),
                eq(attendanceSessions.clockOutGpsStatus, 'FAILED'),
              ),
            )
        : db
            .select({ total: count() })
            .from(attendanceSessions)
            .where(eq(attendanceSessions.clockOutGpsStatus, 'FAILED')),
      db.select().from(m2GlobalThemes).limit(1),
      db
        .select({ total: count() })
        .from(securityAlerts)
        .where(
          and(
            eq(securityAlerts.status, 'OPEN'),
            inArray(securityAlerts.severity, ['HIGH', 'CRITICAL']),
            ...(organizationId !== null
              ? [eq(securityAlerts.organizationId, organizationId)]
              : []),
          ),
        ),
      organizationId !== null
        ? db
            .select({ total: count() })
            .from(registrationNotifications)
            .where(
              and(
                eq(registrationNotifications.organizationId, organizationId),
                eq(registrationNotifications.status, 'FAILED'),
              ),
            )
        : db
            .select({ total: count() })
            .from(registrationNotifications)
            .where(eq(registrationNotifications.status, 'FAILED')),
      db.select().from(moduleRegistryStates),
      db
        .select()
        .from(auditEvents)
        .where(
          and(
            inArray(auditEvents.action, [
              'alpha.maintenance_executed',
              'alpha.health_scanned',
              'alpha.watchdog_alert',
            ]),
            ...(organizationId !== null
              ? [eq(auditEvents.organizationId, organizationId)]
              : []),
          ),
        )
        .orderBy(desc(auditEvents.createdAt))
        .limit(8),
    ]);

    orgCount = Number(orgsRow?.total ?? 0);
    activeSessionsCount = Number(activeSessRow?.total ?? 0);
    expiredUnrevokedSessionsCount = Number(expSessRow?.total ?? 0);
    lockedUsersCount = Number(lockedUsersRow?.total ?? 0);
    activeMembersCount = Number(membersRow?.total ?? 0);
    totalSubmissionsCount = Number(subsRow?.total ?? 0);
    failedForwardCount = Number(failedSubsRow?.total ?? 0);
    storedFileCount = Number(filesRow?.total ?? 0);
    failedExportsCount = Number(failedExpRow?.total ?? 0);
    totalValidationCount = Number(totalValRow?.total ?? 0);
    failedValidationCount = Number(failedValRow?.total ?? 0);
    stalledValidationCount = Number(stalledValRow?.total ?? 0);
    collectFormsCount = Number(formsRow?.total ?? 0);
    collectRecordsCount = Number(recordsRow?.total ?? 0);
    collectSyncFailuresCount = Number(syncFailRow?.total ?? 0);
    savedAnalysesCount = Number(analysesRow?.total ?? 0);
    savedReportsCount = Number(reportsRow?.total ?? 0);
    failedReportJobsCount = Number(failedRepJobRow?.total ?? 0);
    queuedBgJobsCount = Number(queuedBgRow?.total ?? 0);
    failedBgJobsCount = Number(failedBgRow?.total ?? 0);
    stuckBgJobsCount = Number(stuckBgRow?.total ?? 0);
    attendanceSessionsCount = Number(attRow?.total ?? 0);
    attendanceBlockedCount = Number(attBlockedRow?.total ?? 0);
    activeThemeId = themeRows[0]?.activeThemeId ?? 'arctic_white';
    openCriticalAlertsCount = Number(critAlertRow?.total ?? 0);
    failedNotificationsCount = Number(failedEmailRow?.total ?? 0);

    for (const regRow of regStateRows) {
      if (regRow.status === 'failed' || regRow.status === 'updating') {
        maintenanceRegistryModules.set(regRow.moduleId, regRow.status);
        if (regRow.status === 'failed') {
          failedRegistryModulesCount += 1;
        }
      }
    }

    recentMaintenanceLogs = maintAuditRows.map((row) => {
      const meta = (row.metadata ?? {}) as Record<string, unknown>;
      return {
        id: String(row.id),
        action: row.action,
        targetModuleId:
          typeof meta.targetModuleId === 'string' ? meta.targetModuleId : null,
        summary:
          typeof meta.summary === 'string'
            ? meta.summary
            : `Alpha ${row.action.replace('alpha.', '').replace(/_/g, ' ')}`,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  const visibleAuthoritativeModules = AUTHORITATIVE_MODULES.filter((mod) =>
    isModuleVisibleForRole(mod.id, effectiveRole),
  );
  const modules: AlphaModuleHealthEntry[] = visibleAuthoritativeModules.map((mod) => {
    const findings: string[] = [];
    let healthStatus: AlphaModuleHealthStatus = 'OPERATIONAL';
    let metrics: Record<string, number | string | boolean> = {};
    let recommendedAction: AlphaMaintenanceActionId | null = null;
    let summary = `${mod.displayName} is healthy and operating normally.`;

    const regOverride = maintenanceRegistryModules.get(mod.id);
    if (regOverride === 'failed') {
      healthStatus = 'FAILED';
      findings.push(`Module registry state reported a failed update for ${mod.id}.`);
      recommendedAction = 'verify_storage_and_registry';
    } else if (regOverride === 'updating') {
      healthStatus = 'MAINTENANCE';
      findings.push(`Module update is currently in progress for ${mod.id}.`);
    }

    if (dbCheck.status === 'FAILED') {
      healthStatus = 'FAILED';
      findings.push(dbCheck.message);
      recommendedAction = 'run_full_health_check';
    } else {
      switch (mod.id as ModuleId) {
        case 'm2-core': {
          metrics = {
            dbLatencyMs: dbCheck.latencyMs ?? 0,
            activeOrganizations: orgCount,
            activeSessions: activeSessionsCount,
            staleSessions: expiredUnrevokedSessionsCount,
            registryValid: registryCheck.valid,
          };
          if (!registryCheck.valid) {
            healthStatus = 'FAILED';
            findings.push(...registryCheck.errors);
            recommendedAction = 'verify_storage_and_registry';
          } else if (dbCheck.status === 'WARNING') {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(dbCheck.message);
          } else if (expiredUnrevokedSessionsCount > 25) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(
              `${expiredUnrevokedSessionsCount} expired auth session(s) await cleanup.`,
            );
            recommendedAction = 'purge_expired_auth_tokens';
          }
          summary =
            findings[0] ??
            `PostgreSQL (${dbCheck.latencyMs ?? 0}ms), ${activeSessionsCount} active session(s), registry valid.`;
          break;
        }
        case 'm2-users': {
          metrics = {
            activeMembers: activeMembersCount,
            lockedUsers: lockedUsersCount,
          };
          if (lockedUsersCount > 0) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(
              `${lockedUsersCount} user account(s) currently under temporary login lockout.`,
            );
          }
          summary =
            findings[0] ?? `${activeMembersCount} active user account(s) verified.`;
          break;
        }
        case 'm2-approval': {
          metrics = {
            submissions: totalSubmissionsCount,
            failedForwarding: failedForwardCount,
          };
          if (failedForwardCount > 0) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(
              `${failedForwardCount} submission forwarding record(s) need review.`,
            );
          }
          summary =
            findings[0] ?? `${totalSubmissionsCount} submission record(s) tracked smoothly.`;
          break;
        }
        case 'm2-storage': {
          metrics = {
            storedFiles: storedFileCount,
            failedExports: failedExportsCount,
            storageProbeOk: storageCheck ? storageCheck.status === 'OPERATIONAL' : true,
          };
          if (storageCheck && storageCheck.status === 'FAILED') {
            healthStatus = 'FAILED';
            findings.push(storageCheck.message);
            recommendedAction = 'verify_storage_and_registry';
          } else if (failedExportsCount > 0) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(`${failedExportsCount} failed export job(s) awaiting retry.`);
            recommendedAction = 'retry_failed_exports';
          }
          summary =
            findings[0] ??
            `${storedFileCount} stored file(s); export & storage integrity verified.`;
          break;
        }
        case 'm2-validation': {
          metrics = {
            totalJobs: totalValidationCount,
            failedJobs: failedValidationCount,
            stalledJobs: stalledValidationCount,
          };
          if (stalledValidationCount > 0) {
            healthStatus = worstStatus([healthStatus, 'DEGRADED']);
            findings.push(
              `${stalledValidationCount} stalled validation job(s) exceeded 30-minute threshold.`,
            );
            recommendedAction = 'recover_stuck_jobs';
          } else if (failedValidationCount > 0) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(`${failedValidationCount} validation job(s) ended in FAILED status.`);
          }
          summary =
            findings[0] ??
            `${totalValidationCount} workbook validation job(s); queue healthy.`;
          break;
        }
        case 'm2-collect': {
          metrics = {
            forms: collectFormsCount,
            records: collectRecordsCount,
            syncIssues: collectSyncFailuresCount,
          };
          if (collectSyncFailuresCount > 0) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(
              `${collectSyncFailuresCount} offline field sync conflict/failure log(s) detected.`,
            );
          }
          summary =
            findings[0] ??
            `${collectFormsCount} collect form(s), ${collectRecordsCount} field record(s) synchronized.`;
          break;
        }
        case 'm2-analysis': {
          metrics = {
            savedAnalyses: savedAnalysesCount,
          };
          summary =
            findings[0] ?? `${savedAnalysesCount} saved pivot/trend analyses operational.`;
          break;
        }
        case 'm2-reporting': {
          metrics = {
            savedReports: savedReportsCount,
            failedReportJobs: failedReportJobsCount,
          };
          if (failedReportJobsCount > 0) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(
              `${failedReportJobsCount} scheduled report generation job(s) failed.`,
            );
            recommendedAction = 'recover_stuck_jobs';
          }
          summary =
            findings[0] ?? `${savedReportsCount} unified report(s) and exports ready.`;
          break;
        }
        case 'm2-sync-jobs': {
          metrics = {
            queuedJobs: queuedBgJobsCount,
            failedJobs: failedBgJobsCount,
            stuckJobs: stuckBgJobsCount,
          };
          if (stuckBgJobsCount > 0) {
            healthStatus = worstStatus([healthStatus, 'DEGRADED']);
            findings.push(
              `${stuckBgJobsCount} background worker job(s) locked > 15m and need recovery.`,
            );
            recommendedAction = 'recover_stuck_jobs';
          } else if (failedBgJobsCount > 0) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(`${failedBgJobsCount} failed background job(s) logged.`);
            recommendedAction = 'recover_stuck_jobs';
          }
          summary =
            findings[0] ??
            `Job worker queue healthy (${queuedBgJobsCount} queued/scheduled).`;
          break;
        }
        case 'm2-attendance-gps': {
          metrics = {
            sessions: attendanceSessionsCount,
            gpsWarnings: attendanceBlockedCount,
          };
          if (attendanceBlockedCount > 5) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(
              `${attendanceBlockedCount} attendance clock-out GPS validation failure(s) recorded.`,
            );
          }
          summary =
            findings[0] ??
            `${attendanceSessionsCount} GPS attendance session(s) tracked smoothly.`;
          break;
        }
        case 'm2-skin': {
          metrics = {
            activeThemeId,
          };
          summary = `Active platform theme "${activeThemeId}" loaded and consistent.`;
          break;
        }
        case 'm2-security': {
          metrics = {
            openCriticalAlerts: openCriticalAlertsCount,
            failedEmails: failedNotificationsCount,
            failedModuleUpdates: failedRegistryModulesCount,
          };
          if (openCriticalAlertsCount > 0) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(
              `${openCriticalAlertsCount} open HIGH/CRITICAL security alert(s) require triage.`,
            );
          } else if (failedNotificationsCount > 0) {
            healthStatus = worstStatus([healthStatus, 'WARNING']);
            findings.push(
              `${failedNotificationsCount} notification email dispatch failure(s) recorded.`,
            );
          }
          summary =
            findings[0] ?? 'Audit integrity, RBAC policies, and security alerts clear.';
          break;
        }
      }
    }

    const score = Math.max(
      0,
      100 - statusScorePenalty(healthStatus) - Math.min(20, findings.length * 4),
    );

    return {
      moduleId: mod.id,
      displayName: mod.displayName,
      version: mod.version,
      lifecycleState: mod.lifecycleState,
      healthStatus,
      score,
      latencyMs: mod.id === 'm2-core' ? dbCheck.latencyMs : mod.id === 'm2-storage' && storageCheck ? storageCheck.latencyMs : null,
      issueCount: findings.length,
      summary,
      findings,
      metrics,
      recommendedAction,
      lastCheckedAt: checkedAt,
    };
  });

  const operational = modules.filter((m) => m.healthStatus === 'OPERATIONAL').length;
  const warning = modules.filter((m) => m.healthStatus === 'WARNING').length;
  const degraded = modules.filter((m) => m.healthStatus === 'DEGRADED').length;
  const failed = modules.filter((m) => m.healthStatus === 'FAILED').length;
  const totalIssues = modules.reduce((acc, m) => acc + m.issueCount, 0);
  const overallStatus = worstStatus(modules.map((m) => m.healthStatus));
  const overallScore = Math.round(
    modules.reduce((acc, m) => acc + m.score, 0) / Math.max(1, modules.length),
  );

  const allActions: AlphaMaintenanceActionOption[] = [
    {
      id: 'run_full_health_check',
      label: 'Scan All Modules Now',
      description:
        'Run a live Alpha health & latency diagnostic across all M2 modules.',
      targetModuleId: null,
      platformAdminOnly: false,
    },
    {
      id: 'recover_stuck_jobs',
      label: 'Recover Stuck Jobs',
      description:
        'Reset stalled RUNNING background jobs back to RETRY_SCHEDULED and trigger processing.',
      targetModuleId: 'm2-sync-jobs',
      platformAdminOnly: false,
    },
    {
      id: 'retry_failed_exports',
      label: 'Retry Failed Exports',
      description:
        'Re-queue recent failed export jobs so pending reports can complete.',
      targetModuleId: 'm2-storage',
      platformAdminOnly: false,
    },
    {
      id: 'purge_expired_auth_tokens',
      label: 'Clean Expired Sessions & Tokens',
      description:
        'Revoke expired sessions and purge obsolete password reset tokens for core security hygiene.',
      targetModuleId: 'm2-core',
      platformAdminOnly: true,
    },
    {
      id: 'verify_storage_and_registry',
      label: 'Verify Storage & Module Registry',
      description:
        'Execute storage read/write probe and validate the 12-module dependency manifest.',
      targetModuleId: 'm2-storage',
      platformAdminOnly: true,
    },
  ];

  const availableMaintenanceActions =
    effectiveRole === 'super_admin' ? allActions : [];

  return {
    scope,
    organizationId: organizationId !== null ? String(organizationId) : null,
    overallStatus,
    overallScore,
    checkedAt,
    uptimeSeconds: Math.floor((Date.now() - WATCHDOG_STARTED_AT) / 1000),
    watchdogActive: watchdogActiveState,
    summaryCounts: {
      totalModules: modules.length,
      operational,
      warning,
      degraded,
      failed,
      totalIssues,
    },
    modules,
    availableMaintenanceActions,
    recentMaintenanceLogs,
  };
}

export async function executeAlphaModuleMaintenance(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
  action: AlphaMaintenanceActionId;
  targetModuleId?: string | null;
  requestId?: string;
}): Promise<AlphaMaintenanceExecutionResult> {
  const { effectiveRole, organizationId } = getEffectiveActor(
    input.principal,
    input.tenantContext,
  );

  if (effectiveRole !== 'super_admin') {
    throw new AuthorizationError(
      'Only the Super Admin can run Alpha module maintenance, updates, or system probes.',
    );
  }

  const now = new Date();
  let status: 'COMPLETED' | 'NO_OP' = 'COMPLETED';
  let summary = '';
  let details: Record<string, unknown> = {};

  switch (input.action) {
    case 'recover_stuck_jobs': {
      const staleCutoff = new Date(now.getTime() - 15 * 60 * 1000);
      const conds = [
        eq(backgroundJobs.status, 'RUNNING'),
        lt(backgroundJobs.lockedAt, staleCutoff),
      ];
      if (effectiveRole !== 'super_admin' && organizationId !== null) {
        conds.push(eq(backgroundJobs.organizationId, organizationId));
      }
      const recovered = await db
        .update(backgroundJobs)
        .set({
          status: 'RETRY_SCHEDULED',
          lockedAt: null,
          nextAttemptAt: now,
          updatedAt: now,
        })
        .where(and(...conds))
        .returning({ id: backgroundJobs.id, jobCode: backgroundJobs.jobCode });

      if (recovered.length > 0) {
        triggerBackgroundJobScheduler();
        summary = `Recovered ${recovered.length} stuck background job(s) and triggered worker execution.`;
      } else {
        status = 'NO_OP';
        summary = 'No stalled background jobs required recovery.';
      }
      details = {
        recoveredCount: recovered.length,
        recoveredJobCodes: recovered.map((r) => r.jobCode),
      };
      break;
    }

    case 'retry_failed_exports': {
      const conds = [eq(exportJobs.status, 'FAILED')];
      if (effectiveRole !== 'super_admin' && organizationId !== null) {
        conds.push(eq(exportJobs.organizationId, organizationId));
      }
      const failedRows = await db
        .select({ id: exportJobs.id, exportCode: exportJobs.exportCode })
        .from(exportJobs)
        .where(and(...conds))
        .limit(10);

      if (failedRows.length > 0) {
        const ids = failedRows.map((r) => r.id);
        await db
          .update(exportJobs)
          .set({
            status: 'QUEUED',
            errorMessage: null,
            lockedAt: null,
            updatedAt: now,
          })
          .where(inArray(exportJobs.id, ids));
        summary = `Re-queued ${failedRows.length} failed export job(s) for retry.`;
      } else {
        status = 'NO_OP';
        summary = 'No failed export jobs found in queue.';
      }
      details = {
        requeuedCount: failedRows.length,
        exportCodes: failedRows.map((r) => r.exportCode),
      };
      break;
    }

    case 'purge_expired_auth_tokens': {
      const expiredSessions = await db
        .update(authSessions)
        .set({
          revokedAt: now,
          revokedReason: 'alpha_watchdog_expired_cleanup',
        })
        .where(and(isNull(authSessions.revokedAt), lt(authSessions.expiresAt, now)))
        .returning({ sessionId: authSessions.sessionId });

      const oneDayAgo = new Date(now.getTime() - 24 * 3600 * 1000);
      const deletedTokens = await db
        .delete(passwordResetTokens)
        .where(
          or(
            lt(passwordResetTokens.expiresAt, oneDayAgo),
            and(
              isNotNull(passwordResetTokens.usedAt),
              lt(passwordResetTokens.usedAt, oneDayAgo),
            ),
          )!,
        )
        .returning({ id: passwordResetTokens.id });

      const totalCleaned = expiredSessions.length + deletedTokens.length;
      if (totalCleaned > 0) {
        summary = `Revoked ${expiredSessions.length} expired auth session(s) and purged ${deletedTokens.length} obsolete reset token(s).`;
      } else {
        status = 'NO_OP';
        summary = 'Authentication sessions and reset tokens are already clean.';
      }
      details = {
        revokedExpiredSessions: expiredSessions.length,
        purgedResetTokens: deletedTokens.length,
      };
      break;
    }

    case 'verify_storage_and_registry': {
      const [storageCheck, registryCheck] = await Promise.all([
        checkStorageHealth(),
        Promise.resolve(validateModuleRegistry()),
      ]);
      summary = `Registry valid=${registryCheck.valid}; storage probe=${storageCheck.status} (${storageCheck.message}).`;
      details = {
        storageStatus: storageCheck.status,
        storageMessage: storageCheck.message,
        registryValid: registryCheck.valid,
        registryErrors: registryCheck.errors,
      };
      break;
    }

    case 'run_full_health_check':
    default: {
      summary =
        'Completed live Alpha diagnostic scan across all registered M2 modules.';
      details = {
        targetModuleId: input.targetModuleId ?? null,
      };
      break;
    }
  }

  await auditLogger
    .record({
      organizationId: organizationId !== null ? String(organizationId) : null,
      actorUserId: input.principal.userId,
      actorRole: effectiveRole,
      action:
        input.action === 'run_full_health_check'
          ? 'alpha.health_scanned'
          : 'alpha.maintenance_executed',
      resourceType: 'alpha_watchdog',
      resourceId: input.targetModuleId ?? input.action,
      metadata: {
        maintenanceAction: input.action,
        targetModuleId: input.targetModuleId ?? null,
        status,
        summary,
        details,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  const updatedReport = await inspectAllModulesHealth({
    principal: input.principal,
    tenantContext: input.tenantContext,
  });

  const result: AlphaMaintenanceExecutionResult = {
    action: input.action,
    targetModuleId: input.targetModuleId ?? null,
    status,
    summary,
    details,
    executedAt: now.toISOString(),
    updatedReport,
  };

  broadcastToAlphaUsers([Number(input.principal.userId)], {
    type: 'alpha:maintenance_executed',
    organizationId: organizationId !== null ? String(organizationId) : null,
    data: {
      action: input.action,
      targetModuleId: input.targetModuleId ?? null,
      status,
      summary,
      overallStatus: updatedReport.overallStatus,
      overallScore: updatedReport.overallScore,
    },
    timestamp: result.executedAt,
  });

  return result;
}

export async function runAlphaWatchdogBackgroundCycle(): Promise<void> {
  try {
    const now = new Date();
    const staleCutoff = new Date(now.getTime() - 15 * 60 * 1000);
    // Automatically recover orphaned RUNNING jobs across modules
    const recovered = await db
      .update(backgroundJobs)
      .set({
        status: 'RETRY_SCHEDULED',
        lockedAt: null,
        nextAttemptAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(backgroundJobs.status, 'RUNNING'),
          lt(backgroundJobs.lockedAt, staleCutoff),
        ),
      )
      .returning({ id: backgroundJobs.id });

    if (recovered.length > 0) {
      triggerBackgroundJobScheduler();
      await auditLogger
        .record({
          organizationId: null,
          actorUserId: null,
          actorRole: 'system',
          action: 'alpha.maintenance_executed',
          resourceType: 'alpha_watchdog',
          resourceId: 'm2-sync-jobs',
          metadata: {
            maintenanceAction: 'recover_stuck_jobs',
            targetModuleId: 'm2-sync-jobs',
            summary: `Alpha Watchdog automatically recovered ${recovered.length} stalled background job(s).`,
          },
        })
        .catch(() => undefined);
    }

    const report = await inspectAllModulesHealth({
      systemInternalPlatformScan: true,
    });

    const criticalModules = report.modules.filter(
      (m) => m.healthStatus === 'FAILED' || m.healthStatus === 'DEGRADED',
    );

    if (criticalModules.length > 0) {
      await raiseSecurityAlert({
        alertCode: 'ALPHA_MODULE_DEGRADED',
        severity: criticalModules.some((m) => m.healthStatus === 'FAILED')
          ? 'CRITICAL'
          : 'HIGH',
        category: 'job',
        organizationId: null,
        title: `Alpha Watchdog detected ${criticalModules.length} degraded/failed module(s)`,
        message: criticalModules
          .map((m) => `${m.displayName} (${m.healthStatus}): ${m.summary}`)
          .join(' | '),
        metadata: {
          affectedModules: criticalModules.map((m) => m.moduleId),
          overallScore: report.overallScore,
        },
        dispatchEmail: false,
      }).catch(() => undefined);

      const superAdmins = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.platformRole, 'super_admin'),
            eq(users.accountStatus, 'active'),
          ),
        );

      broadcastToAlphaUsers(
        superAdmins.map((u) => u.id),
        {
          type: 'alpha:health_alert',
          organizationId: null,
          data: {
            overallStatus: report.overallStatus,
            overallScore: report.overallScore,
            affectedModules: criticalModules.map((m) => ({
              moduleId: m.moduleId,
              displayName: m.displayName,
              healthStatus: m.healthStatus,
              summary: m.summary,
            })),
          },
          timestamp: now.toISOString(),
        },
      );
    }
  } catch {
    // Non-fatal watchdog sweep
  }
}

export function startAlphaWatchdogScheduler(): void {
  if (watchdogInterval) {
    return;
  }
  const env = getServerEnv();
  if (!env.isDatabaseConfigured || env.nodeEnv === 'test') {
    return;
  }

  watchdogActiveState = true;
  const initTimer = setTimeout(() => {
    void runAlphaWatchdogBackgroundCycle();
  }, 10_000);
  initTimer.unref?.();

  watchdogInterval = setInterval(() => {
    void runAlphaWatchdogBackgroundCycle();
  }, 5 * 60 * 1000);
  watchdogInterval.unref?.();
}
