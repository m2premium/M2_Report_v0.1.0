import { Router } from 'express';
import { z } from 'zod';
import {
  AuthorizationError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import { requireAuth, resolveTenantContext } from '../../middleware/auth.ts';
import {
  getOrganizationPayrollRoster,
  getPayrollModuleConfig,
  listPayrollModuleUpdateHistory,
  updatePayrollModuleConfig,
  buildPayrollExportFile,
} from '../../services/payrollService.ts';
import { PAYROLL_EXPORT_FIELDS } from '../../../shared/types/payroll.ts';

const VALID_FIELD_ENUM = PAYROLL_EXPORT_FIELDS.map((f) => f.key) as [
  (typeof PAYROLL_EXPORT_FIELDS)[number]['key'],
  ...(typeof PAYROLL_EXPORT_FIELDS)[number]['key'][],
];

const UpdatePayrollConfigSchema = z
  .object({
    enabled: z.boolean(),
    version: z.string().trim().min(1).max(32),
    allowedExportFormats: z.array(z.enum(['xlsx', 'csv', 'pdf'])).min(1),
    defaultSelectedFields: z.array(z.enum(VALID_FIELD_ENUM)).min(1),
    requireCompleteBankDetails: z.boolean().default(false),
    maintenanceNotice: z.string().max(500).default(''),
    releaseNotes: z.string().max(1000).default(''),
  })
  .strict();

const PayrollExportSchema = z
  .object({
    format: z.enum(['xlsx', 'csv', 'pdf']).default('xlsx'),
    fields: z.array(z.enum(VALID_FIELD_ENUM)).min(1),
    userIds: z.array(z.string().trim().min(1).max(32)).max(2000).optional(),
    batchTitle: z.string().trim().max(120).optional(),
    currency: z.string().trim().max(8).optional(),
    amounts: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    notes: z.record(z.string(), z.string().max(180)).optional(),
  })
  .strict();

export function createPayrollRouter(): Router {
  const router = Router();

  // Module configuration (accessible to Super Admin for updates and Team Admin for reading settings; blocked for org_user)
  router.get('/payroll/config', requireAuth, async (req, res, next) => {
    try {
      const role = req.principal!.platformRole;
      if (role !== 'super_admin' && role !== 'org_admin') {
        throw new AuthorizationError(
          'The Payroll module is restricted to Team Admin and Super Admin module management.',
        );
      }
      const config = await getPayrollModuleConfig();
      return sendSuccess(req, res, { config });
    } catch (err) {
      next(err);
    }
  });

  // Super Admin ONLY: update Payroll module configuration / version / allowed formats
  router.put('/payroll/admin/config', requireAuth, async (req, res, next) => {
    try {
      const principal = req.principal!;
      if (principal.platformRole !== 'super_admin') {
        throw new AuthorizationError(
          'Only Super Admin can update the Payroll module.',
        );
      }

      const parsed = UpdatePayrollConfigSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Invalid Payroll module update settings.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      const config = await updatePayrollModuleConfig({
        actorUserId: Number(principal.userId),
        actorRole: principal.platformRole,
        enabled: parsed.data.enabled,
        version: parsed.data.version,
        allowedExportFormats: parsed.data.allowedExportFormats,
        defaultSelectedFields: parsed.data.defaultSelectedFields,
        requireCompleteBankDetails: parsed.data.requireCompleteBankDetails,
        maintenanceNotice: parsed.data.maintenanceNotice,
        releaseNotes: parsed.data.releaseNotes,
        requestId: req.requestId,
      });

      const history = await listPayrollModuleUpdateHistory();
      return sendSuccess(req, res, { config, history });
    } catch (err) {
      next(err);
    }
  });

  // Super Admin ONLY: view module update history
  router.get('/payroll/admin/history', requireAuth, async (req, res, next) => {
    try {
      if (req.principal!.platformRole !== 'super_admin') {
        throw new AuthorizationError(
          'Only Super Admin can view Payroll module update history.',
        );
      }
      const history = await listPayrollModuleUpdateHistory();
      return sendSuccess(req, res, { items: history });
    } catch (err) {
      next(err);
    }
  });

  // Team Admin ONLY: view their own organization's staff payroll roster & profile/bank details
  router.get(
    '/payroll/roster',
    requireAuth,
    resolveTenantContext({ required: true }),
    async (req, res, next) => {
      try {
        const tenant = req.tenantContext!;
        const roster = await getOrganizationPayrollRoster({
          organizationId: Number(tenant.organizationId),
          actorRole: tenant.effectiveRole,
        });
        return sendSuccess(req, res, roster);
      } catch (err) {
        next(err);
      }
    },
  );

  // Team Admin ONLY: generate and download selective XLSX, CSV, or PDF payroll export
  router.post(
    '/payroll/export',
    requireAuth,
    resolveTenantContext({ required: true, requireActive: true }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext!;

        const parsed = PayrollExportSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please choose a valid export format, columns, and recipients.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const result = await buildPayrollExportFile({
          organizationId: Number(tenant.organizationId),
          actorUserId: Number(principal.userId),
          actorEmail: principal.email ?? null,
          actorRole: tenant.effectiveRole,
          format: parsed.data.format,
          fields: parsed.data.fields,
          userIds: parsed.data.userIds,
          batchTitle: parsed.data.batchTitle,
          currency: parsed.data.currency,
          amounts: parsed.data.amounts,
          notes: parsed.data.notes,
          requestId: req.requestId,
        });

        res.setHeader('Content-Type', result.mimeType);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${result.fileName}"`,
        );
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).send(result.buffer);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
