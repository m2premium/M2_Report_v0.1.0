import { desc, eq, inArray, ne } from 'drizzle-orm';
import { db } from './index.ts';
import { recordAuditEvent } from './repositories.ts';
import { subscriptionPaymentAccounts, users } from './schema.ts';
import type {
  ActivePaymentAccountView,
  PaymentAccountSnapshot,
  PaymentAccountStatus,
  SubscriptionPaymentAccountRecord,
} from '../shared/types/subscriptionRequest.ts';

export class PaymentAccountDomainError extends Error {
  readonly code: 'NOT_FOUND' | 'VALIDATION';
  constructor(code: 'NOT_FOUND' | 'VALIDATION', message: string) {
    super(message);
    this.name = 'PaymentAccountDomainError';
    this.code = code;
  }
}

function mapAccountRow(
  row: typeof subscriptionPaymentAccounts.$inferSelect,
  emailMap?: Map<number, string>,
): SubscriptionPaymentAccountRecord {
  return {
    id: String(row.id),
    isPrimary: row.isPrimary,
    bankName: row.bankName,
    accountName: row.accountName,
    accountNumber: row.accountNumber,
    accountType: row.accountType,
    paymentInstructions: row.paymentInstructions,
    altBankName: row.altBankName,
    altAccountName: row.altAccountName,
    altAccountNumber: row.altAccountNumber,
    altAccountType: row.altAccountType,
    altPaymentInstructions: row.altPaymentInstructions,
    status: row.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
    createdByEmail: row.createdByUserId
      ? (emailMap?.get(row.createdByUserId) ?? null)
      : null,
    updatedByEmail: row.updatedByUserId
      ? (emailMap?.get(row.updatedByUserId) ?? null)
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toActivePaymentAccountView(
  row: typeof subscriptionPaymentAccounts.$inferSelect,
): ActivePaymentAccountView {
  return {
    id: String(row.id),
    bankName: row.bankName,
    accountName: row.accountName,
    accountNumber: row.accountNumber,
    accountType: row.accountType,
    paymentInstructions: row.paymentInstructions,
    altBankName: row.altBankName,
    altAccountName: row.altAccountName,
    altAccountNumber: row.altAccountNumber,
    altAccountType: row.altAccountType,
    altPaymentInstructions: row.altPaymentInstructions,
    status: row.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function buildPaymentAccountSnapshot(
  account: ActivePaymentAccountView | typeof subscriptionPaymentAccounts.$inferSelect,
  now: Date = new Date(),
): PaymentAccountSnapshot {
  return {
    bankName: account.bankName,
    accountName: account.accountName,
    accountNumber: account.accountNumber,
    accountType: account.accountType,
    paymentInstructions: account.paymentInstructions,
    altBankName: account.altBankName ?? null,
    altAccountName: account.altAccountName ?? null,
    altAccountNumber: account.altAccountNumber ?? null,
    altAccountType: account.altAccountType ?? null,
    altPaymentInstructions: account.altPaymentInstructions ?? null,
    capturedAt: now.toISOString(),
  };
}

async function resolveUserEmails(ids: Array<number | null | undefined>) {
  const unique = Array.from(
    new Set(ids.filter((id): id is number => typeof id === 'number' && id > 0)),
  );
  if (unique.length === 0) return new Map<number, string>();
  const rows = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.id, unique));
  return new Map(rows.map((r) => [r.id, r.email]));
}

export async function getActivePaymentAccount(): Promise<ActivePaymentAccountView | null> {
  const [row] = await db
    .select()
    .from(subscriptionPaymentAccounts)
    .where(eq(subscriptionPaymentAccounts.status, 'ACTIVE'))
    .orderBy(
      desc(subscriptionPaymentAccounts.isPrimary),
      desc(subscriptionPaymentAccounts.updatedAt),
      desc(subscriptionPaymentAccounts.id),
    )
    .limit(1);

  return row ? toActivePaymentAccountView(row) : null;
}

export async function listPaymentAccountsForAdmin(): Promise<
  SubscriptionPaymentAccountRecord[]
> {
  const rows = await db
    .select()
    .from(subscriptionPaymentAccounts)
    .orderBy(
      desc(subscriptionPaymentAccounts.status),
      desc(subscriptionPaymentAccounts.updatedAt),
      desc(subscriptionPaymentAccounts.id),
    );

  const emailMap = await resolveUserEmails(
    rows.flatMap((r) => [r.createdByUserId, r.updatedByUserId]),
  );
  return rows.map((r) => mapAccountRow(r, emailMap));
}

export interface UpsertPaymentAccountInput {
  bankName: string;
  accountName: string;
  accountNumber: string;
  accountType: string;
  paymentInstructions: string;
  altBankName?: string | null;
  altAccountName?: string | null;
  altAccountNumber?: string | null;
  altAccountType?: string | null;
  altPaymentInstructions?: string | null;
  status: PaymentAccountStatus;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}

function validateAltAccountFields(input: UpsertPaymentAccountInput) {
  const anyAlt = Boolean(
    input.altBankName?.trim() ||
      input.altAccountName?.trim() ||
      input.altAccountNumber?.trim() ||
      input.altAccountType?.trim(),
  );
  if (
    anyAlt &&
    (!input.altBankName?.trim() ||
      !input.altAccountName?.trim() ||
      !input.altAccountNumber?.trim() ||
      !input.altAccountType?.trim())
  ) {
    throw new PaymentAccountDomainError(
      'VALIDATION',
      'If adding an alternative payment account, provide its Bank Name, Account Name, Account Number, and Account Type.',
    );
  }
}

export async function createPaymentAccount(
  input: UpsertPaymentAccountInput,
): Promise<SubscriptionPaymentAccountRecord> {
  validateAltAccountFields(input);
  const now = new Date();

  const created = await db.transaction(async (tx) => {
    // Ensure a single unambiguous active payment account configuration for new requests.
    if (input.status === 'ACTIVE') {
      await tx
        .update(subscriptionPaymentAccounts)
        .set({ status: 'INACTIVE', isPrimary: false, updatedAt: now })
        .where(eq(subscriptionPaymentAccounts.status, 'ACTIVE'));
    }

    const [row] = await tx
      .insert(subscriptionPaymentAccounts)
      .values({
        isPrimary: input.status === 'ACTIVE',
        bankName: input.bankName.trim(),
        accountName: input.accountName.trim(),
        accountNumber: input.accountNumber.trim(),
        accountType: input.accountType.trim(),
        paymentInstructions: input.paymentInstructions.trim(),
        altBankName: input.altBankName?.trim() || null,
        altAccountName: input.altAccountName?.trim() || null,
        altAccountNumber: input.altAccountNumber?.trim() || null,
        altAccountType: input.altAccountType?.trim() || null,
        altPaymentInstructions: input.altPaymentInstructions?.trim() || null,
        status: input.status,
        createdByUserId: input.actorUserId,
        updatedByUserId: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return row;
  });

  await recordAuditEvent({
    organizationId: null,
    actorUserId: String(input.actorUserId),
    actorRole: input.actorRole,
    action: 'payment_account.created',
    resourceType: 'subscription_payment_account',
    resourceId: String(created.id),
    metadata: {
      bankName: created.bankName,
      accountName: created.accountName,
      accountNumberTail: created.accountNumber.slice(-4),
      accountType: created.accountType,
      status: created.status,
      hasAlternativeAccount: Boolean(created.altAccountNumber),
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const emailMap = await resolveUserEmails([
    created.createdByUserId,
    created.updatedByUserId,
  ]);
  return mapAccountRow(created, emailMap);
}

export async function updatePaymentAccount(
  accountId: number,
  input: UpsertPaymentAccountInput,
): Promise<SubscriptionPaymentAccountRecord> {
  validateAltAccountFields(input);
  const now = new Date();

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(subscriptionPaymentAccounts)
      .where(eq(subscriptionPaymentAccounts.id, accountId))
      .limit(1);

    if (!existing) {
      throw new PaymentAccountDomainError(
        'NOT_FOUND',
        'Payment account configuration was not found.',
      );
    }

    if (input.status === 'ACTIVE') {
      await tx
        .update(subscriptionPaymentAccounts)
        .set({ status: 'INACTIVE', isPrimary: false, updatedAt: now })
        .where(ne(subscriptionPaymentAccounts.id, accountId));
    }

    const [row] = await tx
      .update(subscriptionPaymentAccounts)
      .set({
        isPrimary: input.status === 'ACTIVE',
        bankName: input.bankName.trim(),
        accountName: input.accountName.trim(),
        accountNumber: input.accountNumber.trim(),
        accountType: input.accountType.trim(),
        paymentInstructions: input.paymentInstructions.trim(),
        altBankName: input.altBankName?.trim() || null,
        altAccountName: input.altAccountName?.trim() || null,
        altAccountNumber: input.altAccountNumber?.trim() || null,
        altAccountType: input.altAccountType?.trim() || null,
        altPaymentInstructions: input.altPaymentInstructions?.trim() || null,
        status: input.status,
        updatedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .where(eq(subscriptionPaymentAccounts.id, accountId))
      .returning();

    return { row, previousStatus: existing.status, previousBankName: existing.bankName };
  });

  await recordAuditEvent({
    organizationId: null,
    actorUserId: String(input.actorUserId),
    actorRole: input.actorRole,
    action: 'payment_account.updated',
    resourceType: 'subscription_payment_account',
    resourceId: String(updated.row.id),
    metadata: {
      previousBankName: updated.previousBankName,
      previousStatus: updated.previousStatus,
      bankName: updated.row.bankName,
      accountName: updated.row.accountName,
      accountNumberTail: updated.row.accountNumber.slice(-4),
      accountType: updated.row.accountType,
      status: updated.row.status,
      hasAlternativeAccount: Boolean(updated.row.altAccountNumber),
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const emailMap = await resolveUserEmails([
    updated.row.createdByUserId,
    updated.row.updatedByUserId,
  ]);
  return mapAccountRow(updated.row, emailMap);
}

export async function setPaymentAccountStatus(input: {
  accountId: number;
  status: PaymentAccountStatus;
  actorUserId: number;
  actorRole: string;
  requestId?: string;
}): Promise<SubscriptionPaymentAccountRecord> {
  const now = new Date();

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(subscriptionPaymentAccounts)
      .where(eq(subscriptionPaymentAccounts.id, input.accountId))
      .limit(1);

    if (!existing) {
      throw new PaymentAccountDomainError(
        'NOT_FOUND',
        'Payment account configuration was not found.',
      );
    }

    if (input.status === 'ACTIVE') {
      await tx
        .update(subscriptionPaymentAccounts)
        .set({ status: 'INACTIVE', isPrimary: false, updatedAt: now })
        .where(ne(subscriptionPaymentAccounts.id, input.accountId));
    }

    const [row] = await tx
      .update(subscriptionPaymentAccounts)
      .set({
        status: input.status,
        isPrimary: input.status === 'ACTIVE',
        updatedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .where(eq(subscriptionPaymentAccounts.id, input.accountId))
      .returning();

    return { row, previousStatus: existing.status };
  });

  await recordAuditEvent({
    organizationId: null,
    actorUserId: String(input.actorUserId),
    actorRole: input.actorRole,
    action: 'payment_account.status_changed',
    resourceType: 'subscription_payment_account',
    resourceId: String(updated.row.id),
    metadata: {
      bankName: updated.row.bankName,
      previousStatus: updated.previousStatus,
      newStatus: updated.row.status,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  const emailMap = await resolveUserEmails([
    updated.row.createdByUserId,
    updated.row.updatedByUserId,
  ]);
  return mapAccountRow(updated.row, emailMap);
}
