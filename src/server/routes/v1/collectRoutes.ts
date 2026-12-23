import express, { Router } from 'express';
import { z } from 'zod';
import { APP_CONFIG } from '../../../shared/config/appConfig.ts';
import type { CollectFormSchema } from '../../../shared/types/collect.ts';
import { SlidingWindowRateLimiter } from '../../auth/rateLimiter.ts';
import {
  AuthorizationError,
  RateLimitError,
  ValidationError,
  buildApiMeta,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireActiveSubscription,
  requireAuth,
  requireModuleAction,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import {
  checkFormUpdatesForClient,
  connectFormSource,
  createOrImportInternalCollectForm,
  deployPlatformFormToOrganizations,
  downloadFormPackageForOffline,
  getCollectedRecordForActor,
  getCollectFormDetailForActor,
  importCollectFormFromUploadOrPayload,
  importExternalFormFromConnectedSource,
  listActiveOrganizationsForSuperAdminFormRelease,
  listCollectedRecordsForActor,
  listCollectSyncHistoryForActor,
  listFormsVisibleToActor,
  listOrganizationFormSources,
  listPlatformFormsForSuperAdmin,
  publishCollectFormUpdateVersion,
  publishPlatformFormVersionForSuperAdmin,
  releaseCollectFormToOrganizations,
  removeFormSource,
  requestCollectDataExport,
  setCollectFormStatus,
  setPlatformFormStatusForSuperAdmin,
  submitCollectRecordsForApproval,
  syncCollectedRecordFromClient,
  testFormSourceConnection,
  updateCollectFormAssignments,
} from '../../services/collectService.ts';

const PaginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(APP_CONFIG.pagination.maxLimit)
    .default(APP_CONFIG.pagination.defaultLimit),
});

const CreateSourceSchema = z.object({
  name: z.string().trim().min(2).max(120),
  sourceType: z.enum(['internal', 'odk', 'kobo', 'google_forms']),
  baseUrl: z.string().trim().max(500).optional().nullable(),
  projectIdentifier: z.string().trim().max(240).optional().nullable(),
  authType: z
    .enum(['none', 'bearer_token', 'basic', 'google_oauth'])
    .default('none'),
  credentials: z.record(z.string(), z.string()).optional().nullable(),
  testImmediately: z.boolean().optional().default(false),
});

const ImportFromSourceSchema = z.object({
  externalFormId: z.string().trim().min(1).max(240),
  assignToAllOrgUsers: z.boolean().optional().default(true),
});

const CreateFormSchema = z.object({
  formCode: z.string().trim().min(2).max(64).optional(),
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1000).optional().nullable(),
  schema: z.record(z.string(), z.unknown()),
  versionLabel: z.string().trim().max(48).optional(),
  changelog: z.string().trim().max(500).optional().nullable(),
  allowAnonymousGps: z.boolean().optional().default(true),
  assignToAllOrgUsers: z.boolean().optional().default(true),
});

const ReleaseFormSchema = z.object({
  formCode: z.string().trim().min(2).max(64).optional(),
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1000).optional().nullable(),
  schema: z.record(z.string(), z.unknown()),
  versionLabel: z.string().trim().max(48).optional(),
  changelog: z.string().trim().max(500).optional().nullable(),
  targetOrganizationIds: z.array(z.coerce.number().int().positive()).min(1).max(200),
  assignToAllOrgUsers: z.boolean().optional().default(true),
});

const PublishVersionSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  description: z.string().trim().max(1000).optional().nullable(),
  schema: z.record(z.string(), z.unknown()),
  versionLabel: z.string().trim().max(48).optional(),
  changelog: z.string().trim().max(500).optional().nullable(),
});

const UpdateFormStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'DISABLED', 'ARCHIVED']),
});

const UpdateAssignmentsSchema = z.object({
  assignAllOrgUsers: z.boolean(),
  userIds: z.array(z.coerce.number().int().positive()).max(500).default([]),
});

const ImportPayloadSchema = z.object({
  format: z.enum(['odk_xml', 'google_forms_json', 'kobo_json']),
  title: z.string().trim().min(2).max(160).optional(),
  formCode: z.string().trim().min(2).max(64).optional(),
  description: z.string().trim().max(1000).optional().nullable(),
  rawText: z.string().optional(),
  jsonPayload: z.record(z.string(), z.unknown()).optional(),
  assignToAllOrgUsers: z.boolean().optional().default(true),
});

const UpdateCheckSchema = z.object({
  localVersions: z
    .array(
      z.object({
        formId: z.string().trim().min(1),
        versionNumber: z.coerce.number().int().min(1),
        sourceVersionHash: z.string().optional(),
        activeDraftCount: z.coerce.number().int().min(0).optional(),
      }),
    )
    .max(500)
    .default([]),
});

const SyncRecordSchema = z.object({
  formId: z.coerce.number().int().positive(),
  formVersionId: z.coerce.number().int().positive(),
  clientSubmissionId: z.string().trim().min(4).max(120),
  idempotencyKey: z.string().trim().min(4).max(160),
  title: z.string().trim().min(1).max(180),
  rootAnswers: z.record(z.string(), z.unknown()).default({}),
  repeatEntries: z
    .array(
      z.object({
        entryKey: z.string().trim().min(1).max(120),
        parentEntryKey: z.string().trim().max(120).nullable().default(null),
        groupPath: z.string().trim().min(1).max(200),
        groupLabel: z.string().trim().min(1).max(160),
        repeatIndex: z.coerce.number().int().min(0),
        depth: z.coerce.number().int().min(1).max(20),
        answers: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .max(2000)
    .default([]),
  attachments: z
    .array(
      z.object({
        attachmentKey: z.string().trim().min(1).max(120),
        fieldPath: z.string().trim().min(1).max(200),
        repeatEntryKey: z.string().trim().max(120).nullable().default(null),
        fileName: z.string().trim().min(1).max(180),
        mimeType: z.string().trim().min(3).max(120),
        sizeBytes: z.coerce.number().int().nonnegative(),
        storedFileId: z.string().trim().nullable(),
        fileKey: z.string().trim().nullable().default(null),
        checksumSha256: z.string().trim().nullable().default(null),
        uploadStatus: z
          .enum(['STAGED_LOCAL', 'UPLOADED', 'FAILED'])
          .default('UPLOADED'),
      }),
    )
    .max(100)
    .default([]),
  gps: z
    .object({
      latitude: z.number().min(-90).max(90).nullable(),
      longitude: z.number().min(-180).max(180).nullable(),
      accuracyMeters: z.number().nonnegative().nullable().default(null),
      status: z
        .enum(['captured', 'denied', 'unavailable', 'manual', 'none'])
        .default('none'),
      capturedAt: z.string().nullable().optional(),
    })
    .default({
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      status: 'none',
    }),
  clientCreatedAt: z.string().optional(),
  clientUpdatedAt: z.string().optional(),
  attemptNumber: z.coerce.number().int().min(1).max(100).optional(),
  strictVersionCheck: z.boolean().optional().default(false),
  conflictResolution: z
    .enum(['KEEP_LOCAL_FORCE_VERSION', 'UPGRADE_TO_LATEST_VERSION'])
    .optional(),
  autoSubmitToAdmin: z.boolean().optional().default(false),
});

const SubmitRecordsSchema = z.object({
  recordIds: z.array(z.coerce.number().int().positive()).min(1).max(250),
  title: z.string().trim().min(3).max(140).optional(),
  summary: z.string().trim().max(1000).optional(),
});

const ExportCollectSchema = z.object({
  format: z.enum(['xlsx', 'csv', 'pdf']),
  title: z.string().trim().min(3).max(140).optional(),
  formId: z.coerce.number().int().positive().optional(),
  recordIds: z.array(z.coerce.number().int().positive()).max(1000).optional(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  onlyOwn: z.boolean().optional(),
  processImmediately: z.boolean().optional().default(true),
});

function parsePositiveInt(value: string, label: string): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ValidationError(`Invalid ${label}.`);
  }
  return num;
}

function assertOrgAdminOrSuper(role: string): void {
  if (role !== 'super_admin' && role !== 'org_admin') {
    throw new AuthorizationError(
      'Organization Admin permissions are required to manage Collect forms and sources.',
    );
  }
}

export function createCollectRouter(): Router {
  const router = Router();
  const syncLimiter = new SlidingWindowRateLimiter({
    maxAttempts: 120,
    windowMs: 60_000,
  });

  // --- Super Admin Cross-Organization Form Studio & Release Routes (no single-org tenant header required) ---

  router.get('/collect/admin/organizations', requireAuth, async (req, res, next) => {
    try {
      if (req.principal?.platformRole !== 'super_admin') {
        throw new AuthorizationError(
          'Super Admin privileges are required to list release target organizations.',
        );
      }
      const items = await listActiveOrganizationsForSuperAdminFormRelease();
      return sendSuccess(req, res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/collect/admin/release-form',
    requireAuth,
    async (req, res, next) => {
      try {
        if (req.principal?.platformRole !== 'super_admin') {
          throw new AuthorizationError(
            'Super Admin privileges are required to release forms across organizations.',
          );
        }
        const parsed = ReleaseFormSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid form release payload.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const result = await releaseCollectFormToOrganizations({
          formCode: parsed.data.formCode,
          title: parsed.data.title,
          description: parsed.data.description,
          schema: parsed.data.schema as unknown as CollectFormSchema,
          versionLabel: parsed.data.versionLabel,
          changelog: parsed.data.changelog,
          targetOrganizationIds: parsed.data.targetOrganizationIds,
          assignToAllOrgUsers: parsed.data.assignToAllOrgUsers,
          actorUserId: Number(req.principal.userId),
          actorRole: req.principal.platformRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/collect/admin/forms', requireAuth, async (req, res, next) => {
    try {
      if (req.principal?.platformRole !== 'super_admin') {
        throw new AuthorizationError(
          'Super Admin privileges are required to view platform-released forms.',
        );
      }
      const items = await listPlatformFormsForSuperAdmin();
      return sendSuccess(req, res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/collect/admin/forms/:formCode/deploy',
    requireAuth,
    async (req, res, next) => {
      try {
        if (req.principal?.platformRole !== 'super_admin') {
          throw new AuthorizationError(
            'Super Admin privileges are required to deploy platform forms.',
          );
        }
        const parsed = z
          .object({
            targetOrganizationIds: z
              .array(z.coerce.number().int().positive())
              .min(1)
              .max(200),
            assignToAllOrgUsers: z.boolean().optional().default(true),
          })
          .safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Select at least one organization.');
        }

        const result = await deployPlatformFormToOrganizations({
          formCode: String(req.params.formCode ?? ''),
          targetOrganizationIds: parsed.data.targetOrganizationIds,
          assignToAllOrgUsers: parsed.data.assignToAllOrgUsers,
          actorUserId: Number(req.principal.userId),
          actorRole: req.principal.platformRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/collect/admin/forms/:formCode/version',
    requireAuth,
    async (req, res, next) => {
      try {
        if (req.principal?.platformRole !== 'super_admin') {
          throw new AuthorizationError(
            'Super Admin privileges are required to update platform forms.',
          );
        }
        const parsed = z
          .object({
            title: z.string().trim().min(2).max(160).optional(),
            description: z.string().trim().max(1000).optional().nullable(),
            schema: z.record(z.string(), z.unknown()),
            versionLabel: z.string().trim().max(48).optional(),
            changelog: z.string().trim().max(500).optional().nullable(),
            additionalOrganizationIds: z
              .array(z.coerce.number().int().positive())
              .max(200)
              .optional(),
            assignToAllOrgUsers: z.boolean().optional().default(true),
          })
          .safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid platform form update payload.');
        }

        const result = await publishPlatformFormVersionForSuperAdmin({
          formCode: String(req.params.formCode ?? ''),
          title: parsed.data.title,
          description: parsed.data.description,
          schema: parsed.data.schema as unknown as CollectFormSchema,
          versionLabel: parsed.data.versionLabel,
          changelog: parsed.data.changelog,
          additionalOrganizationIds: parsed.data.additionalOrganizationIds,
          assignToAllOrgUsers: parsed.data.assignToAllOrgUsers,
          actorUserId: Number(req.principal.userId),
          actorRole: req.principal.platformRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/collect/admin/forms/:formCode/status',
    requireAuth,
    async (req, res, next) => {
      try {
        if (req.principal?.platformRole !== 'super_admin') {
          throw new AuthorizationError(
            'Super Admin privileges are required to change platform form status.',
          );
        }
        const parsed = UpdateFormStatusSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid form status.');
        }
        const result = await setPlatformFormStatusForSuperAdmin({
          formCode: String(req.params.formCode ?? ''),
          status: parsed.data.status,
          actorUserId: Number(req.principal.userId),
          actorRole: req.principal.platformRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Base module guard for all tenant-scoped /collect/* routes
  router.use(
    '/collect',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    requirePermission('module:collect:access'),
    requireModuleAction('collect', 'view'),
    requireActiveSubscription('collect'),
  );

  // Module health & subscription enforcement checks
  router.get('/collect/ping', (req, res) => {
    return sendSuccess(req, res, {
      moduleId: 'm2-collect',
      status: 'operational',
      organizationId: req.tenantContext!.organizationId,
    });
  });

  router.get('/collect/check', (req, res) => {
    return sendSuccess(req, res, {
      moduleId: 'm2-collect',
      status: 'operational',
      organizationId: req.tenantContext!.organizationId,
    });
  });

  // --- Form Source Connectors (ODK, KoboToolbox, Google Forms, Internal) ---

  router.get('/collect/sources', async (req, res, next) => {
    try {
      assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
      const sources = await listOrganizationFormSources(
        Number(req.tenantContext!.organizationId),
      );
      return sendSuccess(req, res, { items: sources });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/collect/sources',
    requireModuleAction('collect', 'create'),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
        const parsed = CreateSourceSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid form source configuration.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const googleToken = req.header('x-google-access-token') ?? undefined;
        const result = await connectFormSource({
          organizationId: Number(req.tenantContext!.organizationId),
          name: parsed.data.name,
          sourceType: parsed.data.sourceType,
          baseUrl: parsed.data.baseUrl,
          projectIdentifier: parsed.data.projectIdentifier,
          authType: parsed.data.authType,
          credentials: parsed.data.credentials,
          testImmediately: parsed.data.testImmediately,
          googleAccessToken: googleToken,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/collect/sources/:sourceId/test',
    requireModuleAction('collect', 'edit'),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
        const sourceId = parsePositiveInt(req.params.sourceId, 'sourceId');
        const googleToken = req.header('x-google-access-token') ?? undefined;
        const result = await testFormSourceConnection({
          organizationId: Number(req.tenantContext!.organizationId),
          sourceId,
          googleAccessToken: googleToken,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/collect/sources/:sourceId',
    requireModuleAction('collect', 'delete'),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
        const sourceId = parsePositiveInt(req.params.sourceId, 'sourceId');
        await removeFormSource({
          organizationId: Number(req.tenantContext!.organizationId),
          sourceId,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { deleted: true, sourceId: String(sourceId) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/collect/sources/:sourceId/import',
    requireModuleAction('collect', 'create'),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
        const sourceId = parsePositiveInt(req.params.sourceId, 'sourceId');
        const parsed = ImportFromSourceSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Valid externalFormId is required.');
        }

        const googleToken = req.header('x-google-access-token') ?? undefined;
        const result = await importExternalFormFromConnectedSource({
          organizationId: Number(req.tenantContext!.organizationId),
          sourceId,
          externalFormId: parsed.data.externalFormId,
          assignToAllOrgUsers: parsed.data.assignToAllOrgUsers,
          googleAccessToken: googleToken,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Form Management, Visual Builder, XLSForm/XML/JSON Import, Assignments ---

  router.get('/collect/forms', async (req, res, next) => {
    try {
      const includeDisabled = req.query.includeDisabled === 'true';
      const forms = await listFormsVisibleToActor({
        organizationId: Number(req.tenantContext!.organizationId),
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
        includeDisabled,
      });
      return sendSuccess(req, res, { items: forms });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/collect/forms',
    requireModuleAction('collect', 'create'),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
        const parsed = CreateFormSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid form definition payload.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const result = await createOrImportInternalCollectForm({
          organizationId: Number(req.tenantContext!.organizationId),
          formCode: parsed.data.formCode,
          title: parsed.data.title,
          description: parsed.data.description,
          schema: parsed.data.schema as unknown as CollectFormSchema,
          versionLabel: parsed.data.versionLabel,
          changelog: parsed.data.changelog,
          allowAnonymousGps: parsed.data.allowAnonymousGps,
          assignToAllOrgUsers: parsed.data.assignToAllOrgUsers,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/collect/forms/import-xlsform',
    requireModuleAction('collect', 'create'),
    express.raw({ type: '*/*', limit: '15mb' }),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
        const payload = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.alloc(0);
        const title = req.header('x-form-title') ?? undefined;
        const formCode = req.header('x-form-code') ?? undefined;
        const assignAll = req.header('x-assign-all-org-users') !== 'false';

        const result = await importCollectFormFromUploadOrPayload({
          organizationId: Number(req.tenantContext!.organizationId),
          format: 'xlsform_xlsx',
          title,
          formCode,
          fileBuffer: payload,
          assignToAllOrgUsers: assignAll,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/collect/forms/import',
    requireModuleAction('collect', 'create'),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
        const parsed = ImportPayloadSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid form import request.');
        }

        const result = await importCollectFormFromUploadOrPayload({
          organizationId: Number(req.tenantContext!.organizationId),
          format: parsed.data.format,
          title: parsed.data.title,
          formCode: parsed.data.formCode,
          description: parsed.data.description,
          rawText: parsed.data.rawText,
          jsonPayload: parsed.data.jsonPayload,
          assignToAllOrgUsers: parsed.data.assignToAllOrgUsers,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/collect/forms/update-check', async (req, res, next) => {
    try {
      const parsed = UpdateCheckSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new ValidationError('Invalid version check payload.');
      }

      const items = await checkFormUpdatesForClient({
        organizationId: Number(req.tenantContext!.organizationId),
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
        localVersions: parsed.data.localVersions,
      });
      return sendSuccess(req, res, { items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/collect/forms/:formId', async (req, res, next) => {
    try {
      const formId = parsePositiveInt(req.params.formId, 'formId');
      const bundle = await getCollectFormDetailForActor({
        organizationId: Number(req.tenantContext!.organizationId),
        formId,
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
      });
      return sendSuccess(req, res, bundle);
    } catch (err) {
      next(err);
    }
  });

  router.get('/collect/forms/:formId/download', async (req, res, next) => {
    try {
      const formId = parsePositiveInt(req.params.formId, 'formId');
      const versionId = req.query.versionId
        ? parsePositiveInt(String(req.query.versionId), 'versionId')
        : undefined;
      const pkg = await downloadFormPackageForOffline({
        organizationId: Number(req.tenantContext!.organizationId),
        formId,
        versionId,
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
        requestId: req.requestId,
      });
      return sendSuccess(req, res, pkg);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/collect/forms/:formId/versions',
    requireModuleAction('collect', 'edit'),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
        const formId = parsePositiveInt(req.params.formId, 'formId');
        const parsed = PublishVersionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid new version schema payload.');
        }

        const published = await publishCollectFormUpdateVersion({
          organizationId: Number(req.tenantContext!.organizationId),
          formId,
          title: parsed.data.title,
          description: parsed.data.description,
          schema: parsed.data.schema as unknown as CollectFormSchema,
          versionLabel: parsed.data.versionLabel,
          changelog: parsed.data.changelog,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, published, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/collect/forms/:formId/status',
    requireModuleAction('collect', 'edit'),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
        const formId = parsePositiveInt(req.params.formId, 'formId');
        const parsed = UpdateFormStatusSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid form status.');
        }

        const updated = await setCollectFormStatus({
          organizationId: Number(req.tenantContext!.organizationId),
          formId,
          status: parsed.data.status,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/collect/forms/:formId/assignments',
    requireModuleAction('collect', 'edit'),
    async (req, res, next) => {
      try {
        assertOrgAdminOrSuper(req.tenantContext!.effectiveRole);
        const formId = parsePositiveInt(req.params.formId, 'formId');
        const parsed = UpdateAssignmentsSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid form assignment payload.');
        }

        const assignments = await updateCollectFormAssignments({
          organizationId: Number(req.tenantContext!.organizationId),
          formId,
          assignAllOrgUsers: parsed.data.assignAllOrgUsers,
          userIds: parsed.data.userIds,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, { items: assignments });
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Record Sync, Listing, Approval Forwarding & Export ---

  router.post(
    '/collect/records/sync',
    requireModuleAction('collect', 'create'),
    async (req, res, next) => {
      try {
        const orgId = Number(req.tenantContext!.organizationId);
        const userId = Number(req.principal!.userId);
        const limitCheck = syncLimiter.consume(`collect-sync:${orgId}:${userId}`);
        if (!limitCheck.allowed) {
          throw new RateLimitError(limitCheck.retryAfterSeconds);
        }

        const parsed = SyncRecordSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid collected record sync payload.',
            parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          );
        }

        const outcome = await syncCollectedRecordFromClient({
          organizationId: orgId,
          actorUserId: userId,
          actorRole: req.tenantContext!.effectiveRole,
          formId: parsed.data.formId,
          formVersionId: parsed.data.formVersionId,
          clientSubmissionId: parsed.data.clientSubmissionId,
          idempotencyKey: parsed.data.idempotencyKey,
          title: parsed.data.title,
          rootAnswers: parsed.data.rootAnswers,
          repeatEntries: parsed.data.repeatEntries,
          attachments: parsed.data.attachments,
          gps: parsed.data.gps,
          clientCreatedAt: parsed.data.clientCreatedAt,
          clientUpdatedAt: parsed.data.clientUpdatedAt,
          attemptNumber: parsed.data.attemptNumber,
          strictVersionCheck: parsed.data.strictVersionCheck,
          conflictResolution: parsed.data.conflictResolution,
          autoSubmitToAdmin: parsed.data.autoSubmitToAdmin,
          requestId: req.requestId,
        });

        const statusCode =
          outcome.outcome === 'CONFLICT'
            ? 409
            : outcome.outcome === 'VALIDATION_FAILED'
              ? 422
              : 200;

        if (statusCode === 200) {
          return sendSuccess(req, res, outcome, 200);
        }

        return res.status(statusCode).json({
          ok: false,
          error: {
            code: outcome.outcome,
            message:
              outcome.conflictDetails?.reason ??
              outcome.validationErrors?.map((e) => e.message).join('; ') ??
              'Sync could not complete.',
            data: outcome,
          },
          meta: buildApiMeta(req),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/collect/records', async (req, res, next) => {
    try {
      const parsed = PaginationSchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError('Invalid pagination query parameters.');
      }
      const formId = req.query.formId
        ? parsePositiveInt(String(req.query.formId), 'formId')
        : undefined;
      const fromDate =
        typeof req.query.fromDate === 'string' && req.query.fromDate
          ? new Date(req.query.fromDate)
          : undefined;
      const toDate =
        typeof req.query.toDate === 'string' && req.query.toDate
          ? new Date(req.query.toDate)
          : undefined;
      const onlyOwn = req.query.onlyOwn === 'true';

      const result = await listCollectedRecordsForActor({
        organizationId: Number(req.tenantContext!.organizationId),
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
        formId,
        fromDate:
          fromDate && !Number.isNaN(fromDate.getTime()) ? fromDate : undefined,
        toDate: toDate && !Number.isNaN(toDate.getTime()) ? toDate : undefined,
        onlyOwn,
        page: parsed.data.page,
        limit: parsed.data.limit,
      });

      return sendSuccess(req, res, result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/collect/records/:recordId', async (req, res, next) => {
    try {
      const recordId = parsePositiveInt(req.params.recordId, 'recordId');
      const rec = await getCollectedRecordForActor({
        organizationId: Number(req.tenantContext!.organizationId),
        recordId,
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
      });
      return sendSuccess(req, res, rec);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/collect/records/submit',
    requireModuleAction('collect', 'create'),
    requirePermission('org:submissions:submit'),
    async (req, res, next) => {
      try {
        const parsed = SubmitRecordsSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Select at least one valid synced record to submit.');
        }

        const result = await submitCollectRecordsForApproval({
          organizationId: Number(req.tenantContext!.organizationId),
          recordIds: parsed.data.recordIds,
          title: parsed.data.title,
          summary: parsed.data.summary,
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/collect/exports',
    requireModuleAction('collect', 'export'),
    requireModuleAction('reports', 'export'),
    requirePermission('org:exports:create'),
    async (req, res, next) => {
      try {
        const parsed = ExportCollectSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid M2 Collect export parameters.');
        }

        const job = await requestCollectDataExport({
          organizationId: Number(req.tenantContext!.organizationId),
          actorUserId: Number(req.principal!.userId),
          actorRole: req.tenantContext!.effectiveRole,
          format: parsed.data.format,
          title: parsed.data.title,
          formId: parsed.data.formId,
          recordIds: parsed.data.recordIds,
          fromDate: parsed.data.fromDate,
          toDate: parsed.data.toDate,
          onlyOwn: parsed.data.onlyOwn,
          processImmediately: parsed.data.processImmediately,
          requestId: req.requestId,
        });
        return sendSuccess(req, res, job, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/collect/sync-logs', async (req, res, next) => {
    try {
      const parsed = PaginationSchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError('Invalid pagination query parameters.');
      }

      const logs = await listCollectSyncHistoryForActor({
        organizationId: Number(req.tenantContext!.organizationId),
        actorUserId: Number(req.principal!.userId),
        actorRole: req.tenantContext!.effectiveRole,
        page: parsed.data.page,
        limit: parsed.data.limit,
      });
      return sendSuccess(req, res, logs);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
