import { Router } from 'express';
import { z } from 'zod';
import {
  approveSubscriptionManually,
  assignOfficialSubscriptionByAdmin,
  createSubscriptionPlan,
  getAdminBillingOverview,
  getOrganizationBillingOverview,
  getPaymentReceipt,
  listOfficialTierCatalog,
  listOrganizationsForSubscriptionAssignment,
  listSubscriptionPlans,
  rejectSubscriptionManually,
  resolveOfficialPlanByTierAndDuration,
  setOrganizationSubscriptionSuspension,
  setSubscriptionPlanActive,
  updateOrganizationSubscriptionLimitByAdmin,
  updateSubscriptionPlan,
  upsertOfficialTierPlan,
} from '../../../db/subscriptionRepository.ts';
import {
  getDefaultUserLimitForSlot,
  isOfficialTierCode,
  isValidTierDurationCombination,
} from '../../../shared/config/subscriptionTiers.ts';
import { recordOrganizationAuditEvent } from '../../../db/organizationRepository.ts';
import { getServerEnv } from '../../config/env.ts';
import {
  NotFoundError,
  ValidationError,
  sendSuccess,
} from '../../errors/AppError.ts';
import {
  requireAuth,
  requirePermission,
  resolveTenantContext,
} from '../../middleware/auth.ts';
import { getActivePaymentProvider } from '../../services/paymentProvider.ts';
import { auditLogger } from '../../services/platformServices.ts';
import {
  formatReceiptAsText,
  initiateOrganizationSubscriptionPayment,
  mapSubscriptionDomainError,
  processVerifiedPaymentWebhook,
  runSubscriptionLifecycleSweep,
  verifyOrganizationPaymentFromProvider,
} from '../../services/subscriptionService.ts';

const PlanDurationEnum = z.enum(['monthly', 'quarterly', 'yearly', 'custom']);

const PlanFeaturesSchema = z.object({
  validation: z.boolean().default(true),
  collect: z.boolean().default(true),
  analysis: z.boolean().default(true),
  exportFormats: z.array(z.string().trim().min(1)).default(['csv', 'json']),
  maxMonthlyRecords: z.coerce.number().int().positive().nullable().default(null),
});

const CreatePlanSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      /^[A-Z0-9][A-Z0-9_-]{1,31}$/,
      'Plan code must be 2-32 uppercase alphanumeric characters, hyphens, or underscores.',
    ),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(240).optional().nullable(),
  priceCents: z.coerce.number().int().min(100, 'Price must be at least 100 minor units.'),
  currency: z.string().trim().toUpperCase().length(3).default('NGN'),
  durationType: PlanDurationEnum.default('monthly'),
  durationDays: z.coerce.number().int().min(1).max(3650).optional().nullable(),
  tierCode: z.string().trim().toLowerCase().optional().nullable(),
  durationMonths: z.coerce.number().int().positive().optional().nullable(),
  maxUsers: z.coerce.number().int().min(1).max(100000),
  features: PlanFeaturesSchema.default({
    validation: true,
    collect: true,
    analysis: true,
    exportFormats: ['csv', 'json'],
    maxMonthlyRecords: null,
  }),
  isActive: z.boolean().default(true),
});

const UpdatePlanSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(240).optional().nullable(),
    priceCents: z.coerce.number().int().min(100).optional(),
    currency: z.string().trim().toUpperCase().length(3).optional(),
    durationType: PlanDurationEnum.optional(),
    durationDays: z.coerce.number().int().min(1).max(3650).optional().nullable(),
    tierCode: z.string().trim().toLowerCase().optional().nullable(),
    durationMonths: z.coerce.number().int().positive().optional().nullable(),
    maxUsers: z.coerce.number().int().min(1).max(100000).optional(),
    features: PlanFeaturesSchema.optional(),
  })
  .strict();

const UpsertOfficialTierDurationSchema = z.object({
  priceCents: z.coerce
    .number()
    .int()
    .min(100, 'Enter an explicit price (minimum 1.00).'),
  currency: z.enum(['NGN', 'USD']).default('NGN'),
  isActive: z.boolean().default(true),
  description: z.string().trim().max(240).optional().nullable(),
  maxUsers: z.coerce.number().int().min(1).max(100000).optional(),
  features: PlanFeaturesSchema.default({
    validation: true,
    collect: true,
    analysis: true,
    exportFormats: ['csv', 'json', 'xlsx'],
    maxMonthlyRecords: null,
  }),
});

const UpdateSubscriptionLimitSchema = z.object({
  approvedMaxUsers: z.coerce.number().int().min(1).max(100000).optional(),
  gracePeriodDays: z.coerce.number().int().min(0).max(365).optional(),
  reason: z.string().trim().min(3, 'Please enter a reason for this adjustment.').max(240),
});

const AdminAssignSubscriptionSchema = z.object({
  organizationId: z.coerce.number().int().positive(),
  tierCode: z.string().trim().toLowerCase(),
  durationMonths: z.coerce.number().int().positive(),
  startsAt: z.string().trim().optional(),
  reason: z.string().trim().max(240).optional().nullable(),
});

const SetPlanStatusSchema = z.object({
  isActive: z.boolean(),
});

const InitiateSubscriptionSchema = z
  .object({
    planId: z.coerce.number().int().positive().optional(),
    tierCode: z.string().trim().toLowerCase().optional(),
    durationMonths: z.coerce.number().int().positive().optional(),
    currency: z.enum(['NGN', 'USD']).optional(),
    idempotencyKey: z.string().trim().min(4).max(120).optional(),
  })
  .refine(
    (data) =>
      Boolean(data.planId) ||
      (data.tierCode !== undefined && data.durationMonths !== undefined),
    {
      message:
        'Provide either planId or both tierCode and durationMonths.',
    },
  );

const VerifyPaymentSchema = z.object({
  simulateOutcome: z.enum(['succeeded', 'failed', 'unverified']).optional(),
});

const ApproveSubscriptionSchema = z.object({
  reason: z.string().trim().max(240).optional(),
});

const RejectSubscriptionSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'A clear rejection reason is required.')
    .max(240),
});

const SuspendReactivateSchema = z.object({
  action: z.enum(['suspend', 'reactivate']),
  reason: z.string().trim().max(240).optional(),
});

const WebhookPayloadSchema = z.object({
  eventId: z.string().trim().min(4).max(128),
  paymentReference: z.string().trim().min(4).max(128),
  providerTransactionId: z.string().trim().max(128).optional(),
  status: z.enum(['succeeded', 'failed', 'disputed', 'pending']),
  amountCents: z.coerce.number().int().nonnegative().optional(),
  currency: z.string().trim().toUpperCase().length(3).optional(),
  notes: z.string().trim().max(240).optional(),
});

export interface BillingRouterOptions {
  webhookSecret?: string;
}

export function createBillingRouter(options: BillingRouterOptions = {}): Router {
  const router = Router();
  const env = getServerEnv();

  // --- Super Admin Plan & Subscription Governance ---

  router.get(
    '/admin/billing/overview',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const statusFilter =
          typeof req.query.status === 'string' && req.query.status.trim().length > 0
            ? req.query.status.trim().toUpperCase()
            : undefined;
        const provider = getActivePaymentProvider();
        const overview = await getAdminBillingOverview({
          providerMode: provider.mode,
          isLiveProviderConfigured: env.isLivePaymentProviderConfigured,
          statusFilter,
        });
        return sendSuccess(req, res, overview);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/admin/subscription-tiers',
    requireAuth,
    requirePermission('platform:plans:manage'),
    async (req, res, next) => {
      try {
        const [tiers, allPlans, organizations] = await Promise.all([
          listOfficialTierCatalog({ activeOnly: false }),
          listSubscriptionPlans({ includeInactive: true }),
          listOrganizationsForSubscriptionAssignment(),
        ]);
        const legacyPlans = allPlans.filter((p) => !p.tierCode);
        return sendSuccess(req, res, {
          tiers,
          legacyPlans,
          organizations,
          supportedCurrencies: ['NGN', 'USD'],
          usdToNgnRate: env.usdToNgnRate,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/admin/subscription-tiers/:tierCode/durations/:durationMonths',
    requireAuth,
    requirePermission('platform:plans:manage'),
    async (req, res, next) => {
      try {
        const tierCode = String(req.params.tierCode ?? '').trim().toLowerCase();
        const durationMonths = Number(req.params.durationMonths);

        if (
          !isOfficialTierCode(tierCode) ||
          !Number.isInteger(durationMonths) ||
          !isValidTierDurationCombination(tierCode, durationMonths)
        ) {
          throw new ValidationError(
            'Invalid subscription tier and duration combination. Starter allows 1 or 2 months, Professional allows 3 or 6 months, and VIP allows 9 or 12 months.',
          );
        }

        const parsed = UpsertOfficialTierDurationSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the tier duration configuration details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        let plan;
        try {
          const resolvedMaxUsers =
            parsed.data.maxUsers ??
            getDefaultUserLimitForSlot(tierCode, durationMonths);
          plan = await upsertOfficialTierPlan({
            tierCode,
            durationMonths,
            priceCents: parsed.data.priceCents,
            currency: parsed.data.currency,
            isActive: parsed.data.isActive,
            description: parsed.data.description ?? null,
            maxUsers: resolvedMaxUsers,
            features: parsed.data.features,
            actorUserId: Number(principal.userId),
          });
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }

        await auditLogger
          .record({
            organizationId: null,
            actorUserId: principal.userId,
            actorRole: principal.platformRole,
            action: 'plan.tier_configured',
            resourceType: 'subscription_plan',
            resourceId: plan.id,
            metadata: {
              tierCode,
              durationMonths,
              code: plan.code,
              priceCents: plan.priceCents,
              currency: plan.currency,
              isActive: plan.isActive,
              maxUsers: plan.maxUsers,
            },
            requestId: req.requestId,
          })
          .catch(() => undefined);

        return sendSuccess(req, res, plan);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/subscriptions/assign',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const parsed = AdminAssignSubscriptionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the subscription assignment details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        if (
          !isOfficialTierCode(parsed.data.tierCode) ||
          !isValidTierDurationCombination(
            parsed.data.tierCode,
            parsed.data.durationMonths,
          )
        ) {
          throw new ValidationError(
            'Invalid subscription tier and duration combination. Starter allows 1 or 2 months, Professional allows 3 or 6 months, and VIP allows 9 or 12 months.',
          );
        }

        let startsAtDate: Date | undefined;
        if (parsed.data.startsAt) {
          const parsedDate = new Date(parsed.data.startsAt);
          if (Number.isNaN(parsedDate.getTime())) {
            throw new ValidationError('Invalid start date format.');
          }
          startsAtDate = parsedDate;
        }

        const principal = req.principal!;
        let subscription;
        try {
          subscription = await assignOfficialSubscriptionByAdmin({
            organizationId: parsed.data.organizationId,
            tierCode: parsed.data.tierCode,
            durationMonths: parsed.data.durationMonths,
            assignedByUserId: Number(principal.userId),
            startsAt: startsAtDate,
            reason: parsed.data.reason ?? null,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }

        await auditLogger
          .record({
            organizationId: subscription.organizationId,
            actorUserId: principal.userId,
            actorRole: principal.platformRole,
            action: 'subscription.admin_assigned',
            resourceType: 'organization_subscription',
            resourceId: subscription.id,
            metadata: {
              tierCode: parsed.data.tierCode,
              durationMonths: parsed.data.durationMonths,
              planCode: subscription.planCode,
              startsAt: subscription.startsAt,
              expiresAt: subscription.expiresAt,
              priceCents: subscription.priceCents,
              currency: subscription.currency,
            },
            requestId: req.requestId,
          })
          .catch(() => undefined);

        return sendSuccess(req, res, subscription, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/admin/subscriptions/:subscriptionId/limit',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const subscriptionId = Number(req.params.subscriptionId);
        if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) {
          throw new ValidationError('Invalid subscription identifier.');
        }

        const parsed = UpdateSubscriptionLimitSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please provide a valid user limit or grace period and reason.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const updated = await updateOrganizationSubscriptionLimitByAdmin({
          subscriptionId,
          approvedMaxUsers: parsed.data.approvedMaxUsers,
          gracePeriodDays: parsed.data.gracePeriodDays,
          reason: parsed.data.reason,
          actorUserId: Number(req.principal!.userId),
          requestId: req.requestId,
        });

        await auditLogger
          .record({
            organizationId: updated.organizationId,
            actorUserId: req.principal!.userId,
            actorRole: req.principal!.platformRole,
            action: 'subscription.limit_updated',
            resourceType: 'organization_subscription',
            resourceId: updated.id,
            metadata: {
              approvedMaxUsers: updated.approvedMaxUsers,
              gracePeriodDays: updated.gracePeriodDays,
              graceExpiresAt: updated.graceExpiresAt,
              reason: parsed.data.reason,
            },
            requestId: req.requestId,
          })
          .catch(() => undefined);

        return sendSuccess(req, res, updated);
      } catch (err) {
        try {
          mapSubscriptionDomainError(err);
        } catch (mapped) {
          next(mapped);
        }
      }
    },
  );

  router.get(
    '/admin/plans',
    requireAuth,
    requirePermission('platform:plans:manage'),
    async (req, res, next) => {
      try {
        const plans = await listSubscriptionPlans({ includeInactive: true });
        return sendSuccess(req, res, { plans });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/plans',
    requireAuth,
    requirePermission('platform:plans:manage'),
    async (req, res, next) => {
      try {
        const parsed = CreatePlanSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the subscription plan details.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        let plan;
        try {
          plan = await createSubscriptionPlan({
            code: parsed.data.code,
            name: parsed.data.name,
            description: parsed.data.description ?? null,
            priceCents: parsed.data.priceCents,
            currency: parsed.data.currency,
            durationType: parsed.data.durationType,
            durationDays: parsed.data.durationDays ?? null,
            tierCode: parsed.data.tierCode ?? null,
            durationMonths: parsed.data.durationMonths ?? null,
            maxUsers: parsed.data.maxUsers,
            features: parsed.data.features,
            isActive: parsed.data.isActive,
            createdByUserId: Number(principal.userId),
          });
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }

        await auditLogger
          .record({
            organizationId: null,
            actorUserId: principal.userId,
            actorRole: principal.platformRole,
            action: 'plan.created',
            resourceType: 'subscription_plan',
            resourceId: plan.id,
            metadata: {
              code: plan.code,
              priceCents: plan.priceCents,
              currency: plan.currency,
              durationType: plan.durationType,
              durationDays: plan.durationDays,
              maxUsers: plan.maxUsers,
            },
            requestId: req.requestId,
          })
          .catch(() => undefined);

        return sendSuccess(req, res, plan, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/admin/plans/:planId',
    requireAuth,
    requirePermission('platform:plans:manage'),
    async (req, res, next) => {
      try {
        const planId = Number(req.params.planId);
        if (!Number.isInteger(planId) || planId <= 0) {
          throw new ValidationError('Invalid subscription plan identifier.');
        }

        const parsed = UpdatePlanSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please check the subscription plan updates.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        let updated;
        try {
          updated = await updateSubscriptionPlan(planId, parsed.data);
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }

        await auditLogger
          .record({
            organizationId: null,
            actorUserId: principal.userId,
            actorRole: principal.platformRole,
            action: 'plan.updated',
            resourceType: 'subscription_plan',
            resourceId: updated.id,
            metadata: { updatedFields: Object.keys(parsed.data) },
            requestId: req.requestId,
          })
          .catch(() => undefined);

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/admin/plans/:planId/status',
    requireAuth,
    requirePermission('platform:plans:manage'),
    async (req, res, next) => {
      try {
        const planId = Number(req.params.planId);
        if (!Number.isInteger(planId) || planId <= 0) {
          throw new ValidationError('Invalid subscription plan identifier.');
        }

        const parsed = SetPlanStatusSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Provide isActive boolean.');
        }

        const principal = req.principal!;
        let updated;
        try {
          updated = await setSubscriptionPlanActive(planId, parsed.data.isActive);
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }

        await auditLogger
          .record({
            organizationId: null,
            actorUserId: principal.userId,
            actorRole: principal.platformRole,
            action: 'plan.status_changed',
            resourceType: 'subscription_plan',
            resourceId: updated.id,
            metadata: { isActive: updated.isActive },
            requestId: req.requestId,
          })
          .catch(() => undefined);

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/admin/subscriptions',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const statusFilter =
          typeof req.query.status === 'string' && req.query.status.trim().length > 0
            ? req.query.status.trim().toUpperCase()
            : undefined;
        const provider = getActivePaymentProvider();
        const overview = await getAdminBillingOverview({
          providerMode: provider.mode,
          isLiveProviderConfigured: env.isLivePaymentProviderConfigured,
          statusFilter,
        });
        return sendSuccess(req, res, { subscriptions: overview.subscriptions });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/subscriptions/:subscriptionId/approve',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const subscriptionId = Number(req.params.subscriptionId);
        if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) {
          throw new ValidationError('Invalid subscription identifier.');
        }

        const parsed = ApproveSubscriptionSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid approval payload.');
        }

        const principal = req.principal!;
        let approved;
        try {
          approved = await approveSubscriptionManually({
            subscriptionId,
            approvedByUserId: Number(principal.userId),
            reason: parsed.data.reason ?? null,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }

        return sendSuccess(req, res, approved);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/subscriptions/:subscriptionId/reject',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const subscriptionId = Number(req.params.subscriptionId);
        if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) {
          throw new ValidationError('Invalid subscription identifier.');
        }

        const parsed = RejectSubscriptionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'A rejection reason is required.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        let rejected;
        try {
          rejected = await rejectSubscriptionManually({
            subscriptionId,
            rejectedByUserId: Number(principal.userId),
            reason: parsed.data.reason,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }

        return sendSuccess(req, res, rejected);
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/admin/subscriptions/:subscriptionId/status',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const subscriptionId = Number(req.params.subscriptionId);
        if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) {
          throw new ValidationError('Invalid subscription identifier.');
        }

        const parsed = SuspendReactivateSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Provide action ("suspend" or "reactivate").');
        }

        const principal = req.principal!;
        let updated;
        try {
          updated = await setOrganizationSubscriptionSuspension({
            subscriptionId,
            action: parsed.data.action,
            actorUserId: Number(principal.userId),
            reason: parsed.data.reason ?? null,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }

        return sendSuccess(req, res, updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/billing/sweep',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const result = await runSubscriptionLifecycleSweep(
          new Date(),
          req.requestId,
        );
        return sendSuccess(req, res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/admin/payments/:paymentId/receipt',
    requireAuth,
    requirePermission('platform:subscriptions:manage'),
    async (req, res, next) => {
      try {
        const paymentId = Number(req.params.paymentId);
        if (!Number.isInteger(paymentId) || paymentId <= 0) {
          throw new ValidationError('Invalid payment identifier.');
        }

        const receipt = await getPaymentReceipt({ paymentId });
        if (!receipt) {
          throw new NotFoundError('Payment receipt was not found.');
        }

        if (req.query.format === 'txt') {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="receipt-${receipt.paymentReference}.txt"`,
          );
          res.status(200).send(formatReceiptAsText(receipt));
          return;
        }

        return sendSuccess(req, res, receipt);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Organization Admin Billing & Subscription Routes ---

  router.get(
    '/org/billing',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:billing:read'),
    async (req, res, next) => {
      try {
        const provider = getActivePaymentProvider();
        let overview;
        try {
          overview = await getOrganizationBillingOverview({
            organizationId: Number(req.tenantContext!.organizationId),
            providerMode: provider.mode,
            isLiveProviderConfigured: env.isLivePaymentProviderConfigured,
          });
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }
        return sendSuccess(req, res, overview);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/plans',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:billing:read'),
    async (req, res, next) => {
      try {
        const plans = await listSubscriptionPlans({ includeInactive: false });
        return sendSuccess(req, res, {
          plans,
          supportedCurrencies: ['NGN', 'USD'],
          usdToNgnRate: env.usdToNgnRate,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/subscription-tiers',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:billing:read'),
    async (req, res, next) => {
      try {
        const tiers = await listOfficialTierCatalog({ activeOnly: true });
        return sendSuccess(req, res, {
          tiers,
          supportedCurrencies: ['NGN', 'USD'],
          usdToNgnRate: env.usdToNgnRate,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/subscriptions/initiate',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:billing:manage'),
    async (req, res, next) => {
      try {
        const parsed = InitiateSubscriptionSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Please select a valid subscription plan.',
            parsed.error.issues.map((issue) => ({
              field: issue.path.join('.'),
              message: issue.message,
            })),
          );
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        let resolvedPlanId = parsed.data.planId;
        if (
          parsed.data.tierCode !== undefined ||
          parsed.data.durationMonths !== undefined
        ) {
          if (
            !parsed.data.tierCode ||
            !parsed.data.durationMonths ||
            !isOfficialTierCode(parsed.data.tierCode) ||
            !isValidTierDurationCombination(
              parsed.data.tierCode,
              parsed.data.durationMonths,
            )
          ) {
            throw new ValidationError(
              'Invalid subscription tier and duration combination. Starter allows 1 or 2 months, Professional allows 3 or 6 months, and VIP allows 9 or 12 months.',
            );
          }

          try {
            const matchedPlan = await resolveOfficialPlanByTierAndDuration(
              parsed.data.tierCode,
              parsed.data.durationMonths,
            );
            resolvedPlanId = Number(matchedPlan.id);
          } catch (domainErr) {
            mapSubscriptionDomainError(domainErr);
          }
        }

        if (!resolvedPlanId) {
          throw new ValidationError('Please select a valid subscription plan.');
        }

        let result;
        try {
          result = await initiateOrganizationSubscriptionPayment({
            organizationId: Number(tenant.organizationId),
            planId: resolvedPlanId,
            initiatedByUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            currency: parsed.data.currency,
            idempotencyKey: parsed.data.idempotencyKey,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }

        return sendSuccess(req, res, result, result.deduplicated ? 200 : 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/org/payments/:paymentId/verify',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:billing:manage'),
    async (req, res, next) => {
      try {
        const paymentId = Number(req.params.paymentId);
        if (!Number.isInteger(paymentId) || paymentId <= 0) {
          throw new ValidationError('Invalid payment identifier.');
        }

        const parsed = VerifyPaymentSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new ValidationError('Invalid verification request.');
        }

        const principal = req.principal!;
        const tenant = req.tenantContext!;

        let verification;
        try {
          verification = await verifyOrganizationPaymentFromProvider({
            paymentId,
            organizationId: Number(tenant.organizationId),
            actorUserId: Number(principal.userId),
            actorRole: tenant.effectiveRole,
            simulateOutcome: parsed.data.simulateOutcome,
            requestId: req.requestId,
          });
        } catch (domainErr) {
          mapSubscriptionDomainError(domainErr);
        }

        return sendSuccess(req, res, verification);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/payments',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:billing:read'),
    async (req, res, next) => {
      try {
        const provider = getActivePaymentProvider();
        const overview = await getOrganizationBillingOverview({
          organizationId: Number(req.tenantContext!.organizationId),
          providerMode: provider.mode,
          isLiveProviderConfigured: env.isLivePaymentProviderConfigured,
        });
        return sendSuccess(req, res, { payments: overview.payments });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/org/payments/:paymentId/receipt',
    requireAuth,
    resolveTenantContext({ required: true }),
    requirePermission('org:billing:read'),
    async (req, res, next) => {
      try {
        const paymentId = Number(req.params.paymentId);
        if (!Number.isInteger(paymentId) || paymentId <= 0) {
          throw new ValidationError('Invalid payment identifier.');
        }

        const receipt = await getPaymentReceipt({
          paymentId,
          scopedOrganizationId: Number(req.tenantContext!.organizationId),
        });

        if (!receipt) {
          throw new NotFoundError('Payment receipt was not found for this organization.');
        }

        if (req.query.format === 'txt') {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="receipt-${receipt.paymentReference}.txt"`,
          );
          res.status(200).send(formatReceiptAsText(receipt));
          return;
        }

        return sendSuccess(req, res, receipt);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Trusted Payment Provider Webhook (Signature-Verified, Idempotent) ---

  const handleWebhook = async (
    req: Parameters<Parameters<typeof router.post>[1]>[0],
    res: Parameters<Parameters<typeof router.post>[1]>[1],
    next: Parameters<Parameters<typeof router.post>[1]>[2],
  ) => {
    try {
      const signatureHeader =
        req.header('x-m2-signature') ?? req.header('stripe-signature') ?? undefined;
      const timestampHeader = req.header('x-m2-timestamp') ?? undefined;
      const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});

      const parsed = WebhookPayloadSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Invalid payment webhook payload.',
          parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }

      let processed;
      try {
        processed = await processVerifiedPaymentWebhook({
          rawBody,
          signatureHeader,
          timestampHeader,
          secretOverride: options.webhookSecret,
          payload: parsed.data,
          requestId: req.requestId,
        });
      } catch (domainErr) {
        if (
          domainErr instanceof Error &&
          domainErr.name === 'AuthorizationError'
        ) {
          await auditLogger
            .record({
              organizationId: null,
              actorUserId: null,
              actorRole: 'webhook',
              action: 'webhook.rejected',
              resourceType: 'payment_webhook',
              resourceId: parsed.data.paymentReference,
              metadata: { reason: domainErr.message },
              requestId: req.requestId,
            })
            .catch(() => undefined);
        }
        mapSubscriptionDomainError(domainErr);
      }

      if (processed.duplicate) {
        await recordOrganizationAuditEvent({
          organizationId: Number(processed.payment.organizationId),
          actorUserId: null,
          actorRole: 'webhook',
          action: 'webhook.duplicate_ignored',
          result: 'success',
          targetType: 'payment_transaction',
          targetId: processed.payment.paymentReference,
          details: { eventId: parsed.data.eventId },
          requestId: req.requestId,
        }).catch(() => undefined);
      }

      return sendSuccess(req, res, {
        received: true,
        duplicate: processed.duplicate,
        payment: processed.payment,
        subscription: processed.subscription,
      });
    } catch (err) {
      next(err);
    }
  };

  router.post('/payments/webhook', handleWebhook);
  router.post('/payments/webhook/:providerCode', handleWebhook);

  return router;
}
