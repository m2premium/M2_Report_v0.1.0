import { Router } from 'express';
import { z } from 'zod';
import { ValidationError, sendSuccess } from '../../errors/AppError.ts';
import { requireAuth, resolveTenantContext } from '../../middleware/auth.ts';
import {
  getAuthorizedPersonnelProfile,
  listAuthorizedPersonnelDirectory,
  revealAuthorizedPersonnelFinancial,
  updateAuthorizedPersonnelFinancial,
  updateAuthorizedPersonnelProfile,
} from '../../services/personnelProfileService.ts';

const UpdatePersonnelProfileSchema = z
  .object({
    displayName: z.string().trim().min(2).max(80).optional().nullable(),
    primaryPhone: z
      .string()
      .trim()
      .max(32)
      .regex(/^[+0-9()\s-]{5,32}$/, 'Please enter a valid phone number.')
      .optional()
      .nullable()
      .or(z.literal('')),
    departmentTeam: z.string().trim().max(80).optional().nullable(),
    address: z.string().trim().max(240).optional().nullable(),
    dateOfBirth: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must use YYYY-MM-DD format.')
      .optional()
      .nullable()
      .or(z.literal('')),
    gender: z.string().trim().max(40).optional().nullable(),
    qualifications: z.string().trim().max(240).optional().nullable(),
    emergencyContactName: z.string().trim().max(80).optional().nullable(),
    emergencyContactPhone: z
      .string()
      .trim()
      .max(32)
      .regex(/^[+0-9()\s-]{5,32}$/, 'Please enter a valid emergency contact phone number.')
      .optional()
      .nullable()
      .or(z.literal('')),
    bio: z.string().trim().max(500).optional().nullable(),
    avatarDataUrl: z.string().max(450_000).optional().nullable(),
  })
  .strict();

const UpdatePersonnelFinancialSchema = z
  .object({
    bankName: z
      .string()
      .trim()
      .min(2, 'Bank name is required.')
      .max(100),
    bankCode: z.string().trim().max(24).optional().nullable(),
    bankAccountName: z
      .string()
      .trim()
      .min(2, 'Account holder name is required.')
      .max(120),
    accountNumber: z
      .string()
      .trim()
      .min(6, 'Account number must be at least 6 digits.')
      .max(24),
  })
  .strict();

function parseTargetUserId(rawParam: string | undefined, selfUserId: string): number {
  if (!rawParam || rawParam === 'me') {
    return Number(selfUserId);
  }
  const parsed = Number(rawParam);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ValidationError('Invalid personnel user identifier.');
  }
  return parsed;
}

export function createPersonnelRouter(): Router {
  const router = Router();

  router.get(
    '/personnel/directory',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const tenant = req.tenantContext;
        const orgQueryParam =
          typeof req.query.organizationId === 'string' &&
          req.query.organizationId.trim()
            ? Number(req.query.organizationId.trim())
            : undefined;
        if (
          orgQueryParam !== undefined &&
          (!Number.isInteger(orgQueryParam) || orgQueryParam <= 0)
        ) {
          throw new ValidationError('Invalid organizationId filter.');
        }

        const result = await listAuthorizedPersonnelDirectory({
          principal,
          activeOrganizationId: tenant ? Number(tenant.organizationId) : null,
          organizationFilterId:
            orgQueryParam ?? (tenant ? Number(tenant.organizationId) : null),
          search: typeof req.query.q === 'string' ? req.query.q : undefined,
        });

        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/personnel/:userId',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const targetUserId = parseTargetUserId(req.params.userId, principal.userId);
        const profile = await getAuthorizedPersonnelProfile({
          principal,
          activeOrganizationId: req.tenantContext
            ? Number(req.tenantContext.organizationId)
            : null,
          targetUserId,
        });
        return sendSuccess(req, res, profile);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/personnel/:userId',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const targetUserId = parseTargetUserId(req.params.userId, principal.userId);
        const parsed = UpdatePersonnelProfileSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the personnel profile fields.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const updated = await updateAuthorizedPersonnelProfile({
          principal,
          activeOrganizationId: req.tenantContext
            ? Number(req.tenantContext.organizationId)
            : null,
          targetUserId,
          fields: parsed.data,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/personnel/:userId/financial',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const targetUserId = parseTargetUserId(req.params.userId, principal.userId);
        const parsed = UpdatePersonnelFinancialSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please provide valid bank and account details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const updated = await updateAuthorizedPersonnelFinancial({
          principal,
          activeOrganizationId: req.tenantContext
            ? Number(req.tenantContext.organizationId)
            : null,
          targetUserId,
          bankName: parsed.data.bankName,
          bankCode: parsed.data.bankCode ?? null,
          bankAccountName: parsed.data.bankAccountName,
          accountNumber: parsed.data.accountNumber,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/personnel/:userId/financial/reveal',
    requireAuth,
    resolveTenantContext({ required: false }),
    async (req, res, next) => {
      try {
        const principal = req.principal!;
        const targetUserId = parseTargetUserId(req.params.userId, principal.userId);
        const revealed = await revealAuthorizedPersonnelFinancial({
          principal,
          activeOrganizationId: req.tenantContext
            ? Number(req.tenantContext.organizationId)
            : null,
          targetUserId,
          requestId: req.requestId,
        });

        return sendSuccess(req, res, revealed);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
