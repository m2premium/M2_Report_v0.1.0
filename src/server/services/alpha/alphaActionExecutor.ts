import { eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import { alphaActionProposals } from '../../../db/schema.ts';
import type {
  AlphaActionProposalRecord,
  AlphaActionType,
} from '../../../shared/types/alpha.ts';
import type { ReportCategoryId } from '../../../shared/types/reporting.ts';
import type { AuthenticatedPrincipal, TenantContext } from '../../../shared/types/tenant.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../errors/AppError.ts';
import { updateAuthorizedPersonnelProfile } from '../personnelProfileService.ts';
import { auditLogger } from '../platformServices.ts';
import {
  executeUnifiedReport,
  exportUnifiedReportViaModule006,
} from '../reportingService.ts';
import {
  computeAlphaActionHash,
  resolveAuthorizedScopeForAi,
} from './alphaAuthzEngine.ts';
import {
  createOrOpenConversation,
  sendChatMessage,
} from './alphaMessagingService.ts';
import { broadcastToAlphaUsers } from './alphaRealtimeEngine.ts';
import { executeAlphaModuleMaintenance } from './alphaModuleWatchdogService.ts';
import {
  detectQueryLanguage,
  searchAuthorizedWorkspace,
} from './alphaSearchKnowledgeService.ts';

function toProposalRecord(
  row: typeof alphaActionProposals.$inferSelect,
): AlphaActionProposalRecord {
  return {
    id: String(row.id),
    proposalCode: row.proposalCode,
    sessionId: String(row.sessionId),
    organizationId: row.organizationId ? String(row.organizationId) : null,
    actionType: row.actionType as AlphaActionType,
    actionHash: row.actionHash,
    title: row.title,
    explanation: row.explanation,
    targetDescription: row.targetDescription,
    expectedResult: row.expectedResult,
    payloadJson: row.payloadJson ?? {},
    status: row.status as AlphaActionProposalRecord['status'],
    executionResultJson: row.executionResultJson ?? null,
    expiresAt: row.expiresAt.toISOString(),
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    executedAt: row.executedAt ? row.executedAt.toISOString() : null,
    rejectedAt: row.rejectedAt ? row.rejectedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

const VALID_REPORT_CATEGORIES = new Set<ReportCategoryId>([
  'validation_activities',
  'collect_submissions',
  'approved_submissions',
  'rejected_submissions',
  'user_activities',
  'organization_activities',
  'analysis_results',
  'synchronization_activities',
  'attendance_activities',
]);

function normalizeCategory(raw: unknown): ReportCategoryId {
  const str = typeof raw === 'string' ? (raw as ReportCategoryId) : 'user_activities';
  return VALID_REPORT_CATEGORIES.has(str) ? str : 'user_activities';
}

export async function approveAndExecuteAlphaProposal(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
  proposalId: number;
  expectedActionHash?: string;
  requestId?: string;
}): Promise<AlphaActionProposalRecord> {
  const actorUserId = Number(input.principal.userId);
  const activeOrgId = input.tenantContext
    ? Number(input.tenantContext.organizationId)
    : null;

  const [proposal] = await db
    .select()
    .from(alphaActionProposals)
    .where(eq(alphaActionProposals.id, input.proposalId))
    .limit(1);

  if (!proposal) {
    throw new NotFoundError('Action proposal was not found.');
  }

  if (proposal.userId !== actorUserId) {
    await auditLogger
      .record({
        organizationId: proposal.organizationId ? String(proposal.organizationId) : null,
        actorUserId: input.principal.userId,
        actorRole: input.principal.platformRole,
        action: 'alpha.action_denied',
        resourceType: 'alpha_action_proposal',
        resourceId: String(proposal.id),
        metadata: { reason: 'cross_user_approval_blocked' },
        requestId: input.requestId,
      })
      .catch(() => undefined);
    throw new AuthorizationError('You can only approve action proposals created in your own session.');
  }

  if ((proposal.organizationId ?? null) !== activeOrgId) {
    await auditLogger
      .record({
        organizationId: proposal.organizationId ? String(proposal.organizationId) : null,
        actorUserId: input.principal.userId,
        actorRole: input.principal.platformRole,
        action: 'alpha.action_denied',
        resourceType: 'alpha_action_proposal',
        resourceId: String(proposal.id),
        metadata: { reason: 'tenant_context_mismatch' },
        requestId: input.requestId,
      })
      .catch(() => undefined);
    throw new AuthorizationError('Action approval cannot cross organization boundaries.');
  }

  if (proposal.status !== 'PENDING_APPROVAL') {
    throw new ConflictError(
      `Action proposal ${proposal.proposalCode} has already been processed (${proposal.status}).`,
    );
  }

  const now = new Date();
  if (proposal.expiresAt.getTime() < now.getTime()) {
    await db
      .update(alphaActionProposals)
      .set({ status: 'EXPIRED' })
      .where(eq(alphaActionProposals.id, proposal.id));
    throw new ConflictError('Action proposal expired before approval. Please ask Alpha again.');
  }

  // Verify exact binding hash — approval cannot be reused if request or target changed
  const recomputedHash = computeAlphaActionHash({
    userId: proposal.userId,
    organizationId: proposal.organizationId,
    actionType: proposal.actionType as AlphaActionType,
    targetDescription: proposal.targetDescription,
    payloadJson: proposal.payloadJson ?? {},
  });

  if (
    recomputedHash !== proposal.actionHash ||
    (input.expectedActionHash && input.expectedActionHash.trim() !== proposal.actionHash)
  ) {
    await auditLogger
      .record({
        organizationId: proposal.organizationId ? String(proposal.organizationId) : null,
        actorUserId: input.principal.userId,
        actorRole: input.principal.platformRole,
        action: 'alpha.action_denied',
        resourceType: 'alpha_action_proposal',
        resourceId: String(proposal.id),
        metadata: { reason: 'approval_hash_mismatch' },
        requestId: input.requestId,
      })
      .catch(() => undefined);

    throw new AuthorizationError(
      'Approval verification failed: the proposed target or parameters changed and require a fresh confirmation.',
    );
  }

  const scope = await resolveAuthorizedScopeForAi({
    principal: input.principal,
    tenantContext: input.tenantContext,
  });

  await auditLogger
    .record({
      organizationId: scope.organizationId ? String(scope.organizationId) : null,
      actorUserId: input.principal.userId,
      actorRole: scope.effectiveRole,
      action: 'alpha.action_approved',
      resourceType: 'alpha_action_proposal',
      resourceId: String(proposal.id),
      metadata: { proposalCode: proposal.proposalCode, actionType: proposal.actionType },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  const payload = (proposal.payloadJson ?? {}) as Record<string, unknown>;
  let executionResult: Record<string, unknown>;

  try {
    switch (proposal.actionType as AlphaActionType) {
      case 'create_report': {
        if (!scope.canAccessReports) {
          throw new AuthorizationError('Your permissions do not allow generating reports.');
        }
        const category = normalizeCategory(payload.category);
        const result = await executeUnifiedReport({
          actorRole: scope.effectiveRole,
          actorUserId: scope.userId,
          tenantOrganizationId: scope.organizationId,
          filters: {
            category,
            preset:
              typeof payload.preset === 'string'
                ? (payload.preset as 'last_30_days')
                : 'last_30_days',
            search: typeof payload.search === 'string' ? payload.search : undefined,
            page: 1,
            pageSize: 15,
          },
          requestId: input.requestId,
        });
        executionResult = {
          kind: 'report_generated',
          category,
          summary: result.summary,
          totalRows: result.totalRows,
          previewRows: result.rows.slice(0, 5),
        };
        break;
      }

      case 'prepare_export': {
        if (!scope.canExport || !scope.canAccessReports) {
          throw new AuthorizationError('Your permissions do not allow creating exports.');
        }
        const category = normalizeCategory(payload.category);
        const format =
          payload.format === 'csv' || payload.format === 'pdf'
            ? payload.format
            : 'xlsx';
        const title =
          typeof payload.title === 'string' && payload.title.trim().length >= 3
            ? payload.title.trim().slice(0, 120)
            : proposal.title;

        const exportJob = await exportUnifiedReportViaModule006({
          actorRole: scope.effectiveRole,
          actorUserId: scope.userId,
          tenantOrganizationId: scope.organizationId,
          format,
          title,
          filters: {
            category,
            preset: 'last_30_days',
          },
          processImmediately: true,
          requestId: input.requestId,
        });
        executionResult = {
          kind: 'export_prepared',
          exportJobId: exportJob.id,
          exportCode: exportJob.exportCode,
          format: exportJob.format,
          status: exportJob.status,
          outputFileId: exportJob.outputFileId,
        };
        break;
      }

      case 'search_records': {
        const query =
          typeof payload.query === 'string' ? payload.query : proposal.targetDescription;
        const lang = detectQueryLanguage(query);
        const search = await searchAuthorizedWorkspace({
          scope,
          query,
          language: lang,
          limitPerDomain: 6,
        });
        executionResult = {
          kind: 'records_searched',
          authorizedDomains: search.authorizedDomains,
          counts: search.counts,
          citations: search.citations,
        };
        break;
      }

      case 'prepare_summary': {
        const query =
          typeof payload.query === 'string' ? payload.query : proposal.targetDescription;
        const lang = detectQueryLanguage(query);
        const search = await searchAuthorizedWorkspace({
          scope,
          query,
          language: lang,
          limitPerDomain: 8,
        });
        executionResult = {
          kind: 'summary_prepared',
          authorizedDomains: search.authorizedDomains,
          highlights: search.contextBullets,
          citations: search.citations,
        };
        break;
      }

      case 'draft_message': {
        const targetUserId = payload.targetUserId
          ? Number(payload.targetUserId)
          : undefined;
        const conversationType =
          payload.conversationType === 'org_support' ||
          payload.conversationType === 'platform_support' ||
          payload.conversationType === 'org_broadcast'
            ? payload.conversationType
            : 'private_direct';
        const messageBody =
          typeof payload.messageBody === 'string' ? payload.messageBody.trim() : '';
        if (!messageBody) {
          throw new ValidationError('Message draft body cannot be empty.');
        }

        const conv = await createOrOpenConversation({
          principal: input.principal,
          tenantContext: input.tenantContext,
          conversationType,
          targetUserId,
          requestId: input.requestId,
        });
        const sent = await sendChatMessage({
          principal: input.principal,
          conversationId: Number(conv.id),
          clientMessageId: `alpha_prop_${proposal.proposalCode}`,
          messageType: 'text',
          body: messageBody,
          requestId: input.requestId,
        });
        executionResult = {
          kind: 'message_sent',
          conversationId: conv.id,
          conversationTitle: conv.title,
          messageId: sent.message.id,
        };
        break;
      }

      case 'prepare_record_update': {
        const targetUserId = payload.targetUserId
          ? Number(payload.targetUserId)
          : scope.userId;
        const rawFields = (
          payload.fields && typeof payload.fields === 'object'
            ? payload.fields
            : {}
        ) as Record<string, unknown>;

        const updated = await updateAuthorizedPersonnelProfile({
          principal: input.principal,
          activeOrganizationId: scope.organizationId,
          targetUserId,
          fields: {
            displayName:
              typeof rawFields.displayName === 'string'
                ? rawFields.displayName
                : undefined,
            primaryPhone:
              typeof rawFields.primaryPhone === 'string'
                ? rawFields.primaryPhone
                : undefined,
            departmentTeam:
              typeof rawFields.departmentTeam === 'string'
                ? rawFields.departmentTeam
                : undefined,
            address:
              typeof rawFields.address === 'string' ? rawFields.address : undefined,
            bio: typeof rawFields.bio === 'string' ? rawFields.bio : undefined,
          },
          requestId: input.requestId,
        });
        executionResult = {
          kind: 'record_updated',
          targetUserId: updated.userId,
          displayName: updated.displayName,
          primaryPhone: updated.primaryPhone,
          departmentTeam: updated.departmentTeam,
        };
        break;
      }

      case 'run_module_maintenance': {
        const rawAction =
          typeof payload.maintenanceAction === 'string'
            ? payload.maintenanceAction
            : 'run_full_health_check';
        const allowedActions = new Set([
          'run_full_health_check',
          'recover_stuck_jobs',
          'retry_failed_exports',
          'purge_expired_auth_tokens',
          'verify_storage_and_registry',
        ]);
        const maintenanceAction = allowedActions.has(rawAction)
          ? (rawAction as
              | 'run_full_health_check'
              | 'recover_stuck_jobs'
              | 'retry_failed_exports'
              | 'purge_expired_auth_tokens'
              | 'verify_storage_and_registry')
          : 'run_full_health_check';
        const targetModuleId =
          typeof payload.targetModuleId === 'string' ? payload.targetModuleId : null;

        const outcome = await executeAlphaModuleMaintenance({
          principal: input.principal,
          tenantContext: input.tenantContext,
          action: maintenanceAction,
          targetModuleId,
          requestId: input.requestId,
        });
        executionResult = {
          kind: 'module_maintenance_executed',
          action: outcome.action,
          targetModuleId: outcome.targetModuleId,
          status: outcome.status,
          summary: outcome.summary,
          overallStatus: outcome.updatedReport.overallStatus,
          overallScore: outcome.updatedReport.overallScore,
        };
        break;
      }

      default:
        throw new ValidationError(`Unsupported Alpha action type "${proposal.actionType}".`);
    }
  } catch (err) {
    await db
      .update(alphaActionProposals)
      .set({
        status: 'FAILED',
        executionResultJson: {
          error: err instanceof Error ? err.message : 'Execution failed',
        },
        approvedAt: now,
      })
      .where(eq(alphaActionProposals.id, proposal.id));
    throw err;
  }

  const executedAt = new Date();
  const [updatedRow] = await db
    .update(alphaActionProposals)
    .set({
      status: 'APPROVED_EXECUTED',
      executionResultJson: executionResult,
      approvedAt: now,
      executedAt,
    })
    .where(eq(alphaActionProposals.id, proposal.id))
    .returning();

  await auditLogger
    .record({
      organizationId: scope.organizationId ? String(scope.organizationId) : null,
      actorUserId: input.principal.userId,
      actorRole: scope.effectiveRole,
      action: 'alpha.action_executed',
      resourceType: 'alpha_action_proposal',
      resourceId: String(proposal.id),
      metadata: {
        proposalCode: proposal.proposalCode,
        actionType: proposal.actionType,
        resultKind: executionResult.kind ?? null,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  const hydrated = toProposalRecord(updatedRow);
  broadcastToAlphaUsers([actorUserId], {
    type: 'alpha:action_executed',
    organizationId: hydrated.organizationId,
    data: hydrated,
    timestamp: executedAt.toISOString(),
  });

  return hydrated;
}

export async function rejectAlphaProposal(input: {
  principal: AuthenticatedPrincipal;
  proposalId: number;
  requestId?: string;
}): Promise<AlphaActionProposalRecord> {
  const actorUserId = Number(input.principal.userId);
  const [proposal] = await db
    .select()
    .from(alphaActionProposals)
    .where(eq(alphaActionProposals.id, input.proposalId))
    .limit(1);

  if (!proposal) {
    throw new NotFoundError('Action proposal was not found.');
  }
  if (proposal.userId !== actorUserId) {
    throw new AuthorizationError('You cannot modify another user\'s action proposal.');
  }
  if (proposal.status !== 'PENDING_APPROVAL') {
    return toProposalRecord(proposal);
  }

  const [updated] = await db
    .update(alphaActionProposals)
    .set({
      status: 'REJECTED',
      rejectedAt: new Date(),
    })
    .where(eq(alphaActionProposals.id, proposal.id))
    .returning();

  await auditLogger
    .record({
      organizationId: proposal.organizationId ? String(proposal.organizationId) : null,
      actorUserId: input.principal.userId,
      actorRole: input.principal.platformRole,
      action: 'alpha.action_rejected',
      resourceType: 'alpha_action_proposal',
      resourceId: String(proposal.id),
      metadata: {
        proposalCode: proposal.proposalCode,
        actionType: proposal.actionType,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  return toProposalRecord(updated);
}
