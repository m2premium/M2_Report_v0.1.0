import express, { Router } from 'express';
import { z } from 'zod';
import {
  requireAuth,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import {
  SubscriptionRequiredError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import { eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import { alphaConversations, users } from '../../../db/schema.ts';
import { evaluateTeamAdminRecoveryBlock } from '../../services/onboardingSubscriptionService.ts';
import { extractTrustedClientIp } from '../../services/securityUtils.ts';
import {
  approveAndExecuteAlphaProposal,
  rejectAlphaProposal,
} from '../../services/alpha/alphaActionExecutor.ts';
import {
  askAlphaAssistant,
  getAiSessionDetail,
  listAiSessionsForUser,
} from '../../services/alpha/alphaAiEngine.ts';
import {
  createOrOpenConversation,
  getConversationWithMessages,
  getTotalChatUnreadCount,
  listAuthorizedChatContacts,
  listUserChatConversations,
  markConversationRead,
  openAuthorizedChatAttachment,
  sendChatMessage,
  uploadChatAttachment,
} from '../../services/alpha/alphaMessagingService.ts';
import {
  executeAlphaModuleMaintenance,
  inspectAllModulesHealth,
} from '../../services/alpha/alphaModuleWatchdogService.ts';

const CreateConversationSchema = z.object({
  conversationType: z
    .enum(['private_direct', 'org_broadcast', 'org_support', 'platform_support'])
    .default('private_direct'),
  targetUserId: z.coerce.number().int().positive().optional().nullable(),
  title: z.string().trim().max(120).optional().nullable(),
});

const SendMessageSchema = z.object({
  clientMessageId: z.string().trim().max(120).optional().nullable(),
  messageType: z
    .enum(['text', 'voice', 'image', 'document'])
    .default('text'),
  body: z.string().max(4000).default(''),
  alphaAttachmentId: z.coerce.number().int().positive().optional().nullable(),
});

const MarkReadSchema = z.object({
  upToMessageId: z.coerce.number().int().positive().optional().nullable(),
});

const AskAlphaSchema = z.object({
  sessionId: z.coerce.number().int().positive().optional().nullable(),
  question: z.string().max(2500).default(''),
  languageHint: z.enum(['auto', 'en', 'ha']).default('auto'),
  audioBase64: z.string().max(2_000_000).optional().nullable(),
  audioMimeType: z.string().max(80).optional().nullable(),
});

const ApproveProposalSchema = z.object({
  actionHash: z.string().trim().min(16).max(128).optional(),
});

const RunMaintenanceSchema = z.object({
  action: z
    .enum([
      'run_full_health_check',
      'recover_stuck_jobs',
      'retry_failed_exports',
      'purge_expired_auth_tokens',
      'verify_storage_and_registry',
    ])
    .default('run_full_health_check'),
  targetModuleId: z.string().trim().max(64).optional().nullable(),
});

export function createAlphaRouter(): Router {
  const router = Router();

  // --- CHAT ENTRY POINT BACKGROUND ROUTES ---

  router.get(
    '/alpha/chat/unread-count',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const unreadCount = await getTotalChatUnreadCount({
          principal: req.principal!,
          tenantContext: req.tenantContext,
        });
        return sendSuccess(req, res, { unreadCount });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/alpha/chat/contacts',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const search =
          typeof req.query.q === 'string' ? req.query.q.trim() : undefined;
        const contacts = await listAuthorizedChatContacts({
          principal: req.principal!,
          tenantContext: req.tenantContext,
          search,
        });
        if (
          req.tenantContext?.effectiveRole === 'org_admin' &&
          req.tenantContext.organizationId
        ) {
          const blockState = await evaluateTeamAdminRecoveryBlock(
            Number(req.tenantContext.organizationId),
          );
          if (blockState.isBlocked) {
            return sendSuccess(req, res, {
              items: contacts.filter((c) => c.platformRole === 'super_admin'),
              recoveryModeOnly: true,
            });
          }
        }
        return sendSuccess(req, res, { items: contacts });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/alpha/chat/conversations',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const result = await listUserChatConversations({
          principal: req.principal!,
          tenantContext: req.tenantContext,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/alpha/chat/conversations',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const parsed = CreateConversationSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid conversation request.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        if (
          req.tenantContext?.effectiveRole === 'org_admin' &&
          req.tenantContext.organizationId
        ) {
          const blockState = await evaluateTeamAdminRecoveryBlock(
            Number(req.tenantContext.organizationId),
          );
          if (blockState.isBlocked) {
            const convType = parsed.data.conversationType;
            let allowed = convType === 'platform_support';
            if (!allowed && convType === 'private_direct' && parsed.data.targetUserId) {
              const [targetUser] = await db
                .select({ platformRole: users.platformRole })
                .from(users)
                .where(eq(users.id, parsed.data.targetUserId))
                .limit(1);
              allowed = targetUser?.platformRole === 'super_admin';
            }
            if (!allowed) {
              throw new SubscriptionRequiredError(
                'While subscription access is restricted, only Super Admin support conversations are available.',
              );
            }
          }
        }
        const conversation = await createOrOpenConversation({
          principal: req.principal!,
          tenantContext: req.tenantContext,
          conversationType: parsed.data.conversationType,
          targetUserId: parsed.data.targetUserId ?? null,
          title: parsed.data.title ?? null,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { conversation }, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/alpha/chat/conversations/:conversationId/messages',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const conversationId = Number(req.params.conversationId);
        if (!Number.isInteger(conversationId) || conversationId <= 0) {
          throw new ValidationError('Invalid conversation identifier.');
        }
        const beforeId =
          typeof req.query.beforeId === 'string'
            ? Number(req.query.beforeId)
            : undefined;
        const limit =
          typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;

        const data = await getConversationWithMessages({
          principal: req.principal!,
          conversationId,
          beforeId:
            beforeId && Number.isInteger(beforeId) && beforeId > 0
              ? beforeId
              : undefined,
          limit:
            limit && Number.isInteger(limit) && limit > 0 ? limit : undefined,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, data);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/alpha/chat/conversations/:conversationId/messages',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const conversationId = Number(req.params.conversationId);
        if (!Number.isInteger(conversationId) || conversationId <= 0) {
          throw new ValidationError('Invalid conversation identifier.');
        }
        const parsed = SendMessageSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid chat message payload.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        if (
          req.tenantContext?.effectiveRole === 'org_admin' &&
          req.tenantContext.organizationId
        ) {
          const blockState = await evaluateTeamAdminRecoveryBlock(
            Number(req.tenantContext.organizationId),
          );
          if (blockState.isBlocked) {
            const [conv] = await db
              .select({
                conversationType: alphaConversations.conversationType,
                organizationId: alphaConversations.organizationId,
              })
              .from(alphaConversations)
              .where(eq(alphaConversations.id, conversationId))
              .limit(1);
            if (
              conv &&
              conv.conversationType !== 'platform_support' &&
              conv.organizationId !== null
            ) {
              throw new SubscriptionRequiredError(
                'While subscription access is restricted, messages may only be sent in Super Admin support conversations.',
              );
            }
          }
        }
        const result = await sendChatMessage({
          principal: req.principal!,
          conversationId,
          clientMessageId: parsed.data.clientMessageId,
          messageType: parsed.data.messageType,
          body: parsed.data.body,
          alphaAttachmentId: parsed.data.alphaAttachmentId ?? null,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/alpha/chat/conversations/:conversationId/read',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const conversationId = Number(req.params.conversationId);
        if (!Number.isInteger(conversationId) || conversationId <= 0) {
          throw new ValidationError('Invalid conversation identifier.');
        }
        const parsed = MarkReadSchema.safeParse(req.body ?? {});
        const upToMessageId = parsed.success
          ? parsed.data.upToMessageId ?? null
          : null;
        const result = await markConversationRead({
          principal: req.principal!,
          conversationId,
          upToMessageId,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/alpha/chat/conversations/:conversationId/attachments',
    requireAuth,
    resolveTenantContext({ required: false }),
    express.raw({
      type: (req) => {
        const ct = (req.headers['content-type'] ?? '').toLowerCase();
        return !ct.includes('application/json');
      },
      limit: '16mb',
    }),
    async (req, res, next) => {
      try {
        const conversationId = Number(req.params.conversationId);
        if (!Number.isInteger(conversationId) || conversationId <= 0) {
          throw new ValidationError('Invalid conversation identifier.');
        }

        if (
          req.tenantContext?.effectiveRole === 'org_admin' &&
          req.tenantContext.organizationId
        ) {
          const blockState = await evaluateTeamAdminRecoveryBlock(
            Number(req.tenantContext.organizationId),
          );
          if (blockState.isBlocked) {
            const [conv] = await db
              .select({
                conversationType: alphaConversations.conversationType,
                organizationId: alphaConversations.organizationId,
              })
              .from(alphaConversations)
              .where(eq(alphaConversations.id, conversationId))
              .limit(1);
            if (
              conv &&
              conv.conversationType !== 'platform_support' &&
              conv.organizationId !== null
            ) {
              throw new SubscriptionRequiredError(
                'While subscription access is restricted, attachments may only be uploaded in Super Admin support conversations.',
              );
            }
          }
        }

        let fileName = '';
        let mimeType = 'application/octet-stream';
        let payload: Buffer;
        let durationSeconds: number | null = null;

        if (Buffer.isBuffer(req.body)) {
          const rawHeaderName = req.header('x-file-name') ?? '';
          fileName = rawHeaderName ? decodeURIComponent(rawHeaderName) : '';
          mimeType =
            req.header('x-mime-type') ??
            req.header('content-type') ??
            'application/octet-stream';
          const durRaw = req.header('x-duration-seconds');
          if (durRaw && Number.isFinite(Number(durRaw))) {
            durationSeconds = Math.max(0, Math.round(Number(durRaw)));
          }
          payload = req.body;
        } else if (req.body && typeof req.body === 'object') {
          const obj = req.body as {
            fileName?: string;
            mimeType?: string;
            dataBase64?: string;
            durationSeconds?: number;
          };
          fileName = String(obj.fileName ?? '');
          mimeType = String(obj.mimeType ?? 'application/octet-stream');
          payload = obj.dataBase64
            ? Buffer.from(obj.dataBase64, 'base64')
            : Buffer.alloc(0);
          if (typeof obj.durationSeconds === 'number') {
            durationSeconds = Math.max(0, Math.round(obj.durationSeconds));
          }
        } else {
          payload = Buffer.alloc(0);
        }

        if (!fileName) {
          throw new ValidationError('Attachment file name is required.');
        }

        const attachment = await uploadChatAttachment({
          principal: req.principal!,
          tenantContext: req.tenantContext,
          conversationId,
          fileName,
          mimeType,
          payload,
          durationSeconds,
          ipAddress: extractTrustedClientIp(req),
          userAgent: req.header('user-agent') ?? null,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, { attachment }, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/alpha/chat/attachments/:attachmentId/download',
    requireAuth,
    async (req, res, next) => {
      try {
        const attachmentId = Number(req.params.attachmentId);
        if (!Number.isInteger(attachmentId) || attachmentId <= 0) {
          throw new ValidationError('Invalid attachment identifier.');
        }
        const download = await openAuthorizedChatAttachment({
          principal: req.principal!,
          attachmentId,
          requestId: req.requestId,
        });
        res.setHeader('Content-Type', download.mimeType);
        res.setHeader('Content-Length', String(download.sizeBytes));
        res.setHeader(
          'Content-Disposition',
          req.query.inline === '1'
            ? `inline; filename="${download.safeName}"`
            : `attachment; filename="${download.safeName}"`,
        );
        download.stream.on('error', next);
        download.stream.pipe(res);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- ASK ALPHA ENTRY POINT BACKGROUND ROUTES ---

  router.get(
    '/alpha/ai/sessions',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const items = await listAiSessionsForUser({
          principal: req.principal!,
          tenantContext: req.tenantContext,
        });
        return sendSuccess(req, res, { items });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/alpha/ai/sessions/:sessionId',
    requireAuth,
    async (req, res, next) => {
      try {
        const sessionId = Number(req.params.sessionId);
        if (!Number.isInteger(sessionId) || sessionId <= 0) {
          throw new ValidationError('Invalid session identifier.');
        }
        const detail = await getAiSessionDetail({
          principal: req.principal!,
          sessionId,
        });
        return sendSuccess(req, res, detail);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/alpha/ai/ask',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const parsed = AskAlphaSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid Ask Alpha question payload.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        const result = await askAlphaAssistant({
          principal: req.principal!,
          tenantContext: req.tenantContext,
          sessionId: parsed.data.sessionId ?? null,
          question: parsed.data.question,
          languageHint: parsed.data.languageHint,
          audioBase64: parsed.data.audioBase64 ?? null,
          audioMimeType: parsed.data.audioMimeType ?? null,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/alpha/ai/proposals/:proposalId/approve',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const proposalId = Number(req.params.proposalId);
        if (!Number.isInteger(proposalId) || proposalId <= 0) {
          throw new ValidationError('Invalid proposal identifier.');
        }
        const parsed = ApproveProposalSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid approval confirmation payload.');
        }
        if (
          req.tenantContext?.effectiveRole === 'org_admin' &&
          req.tenantContext.organizationId
        ) {
          const blockState = await evaluateTeamAdminRecoveryBlock(
            Number(req.tenantContext.organizationId),
          );
          if (blockState.isBlocked) {
            throw new SubscriptionRequiredError(
              'Automated workspace actions are paused while subscription access is restricted. Use the Subscription Recovery Portal to renew or contact Super Admin.',
            );
          }
        }
        const proposal = await approveAndExecuteAlphaProposal({
          principal: req.principal!,
          tenantContext: req.tenantContext,
          proposalId,
          expectedActionHash: parsed.data.actionHash,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { proposal });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/alpha/ai/proposals/:proposalId/reject',
    requireAuth,
    async (req, res, next) => {
      try {
        const proposalId = Number(req.params.proposalId);
        if (!Number.isInteger(proposalId) || proposalId <= 0) {
          throw new ValidationError('Invalid proposal identifier.');
        }
        const proposal = await rejectAlphaProposal({
          principal: req.principal!,
          proposalId,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { proposal });
      } catch (err) {
        next(err);
      }
    },
  );

  // --- ALPHA MODULE HEALTH & MAINTENANCE WATCHDOG ROUTES ---

  router.get(
    '/alpha/monitor/health',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const report = await inspectAllModulesHealth({
          principal: req.principal!,
          tenantContext: req.tenantContext,
        });
        return sendSuccess(req, res, report);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/alpha/monitor/maintenance',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const parsed = RunMaintenanceSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid Alpha maintenance parameters.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }
        const outcome = await executeAlphaModuleMaintenance({
          principal: req.principal!,
          tenantContext: req.tenantContext,
          action: parsed.data.action,
          targetModuleId: parsed.data.targetModuleId ?? null,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, outcome);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
