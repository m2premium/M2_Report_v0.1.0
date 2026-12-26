import { and, desc, eq, inArray } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { db } from '../../db/index.ts';
import { recordOrganizationAuditEvent } from '../../db/organizationRepository.ts';
import {
  moduleRegistryStates,
  moduleUpdateHistory,
  organizationMemberships,
  organizations,
  personnelProfiles,
  users,
} from '../../db/schema.ts';
import {
  PAYROLL_CORE_FIELD_KEYS,
  PAYROLL_EXPORT_FIELDS,
  type PayrollExportFieldKey,
  type PayrollExportFormat,
  type PayrollModuleConfig,
  type PayrollModuleHistoryEntry,
  type PayrollRosterEntry,
  type PayrollRosterResponse,
} from '../../shared/types/payroll.ts';
import type { PlatformRole } from '../../shared/types/tenant.ts';
import {
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import { generateConfigurablePdfBuffer } from './pdfGenerator.ts';
import { auditLogger } from './platformServices.ts';
import { decryptAccountNumber } from './validationSecurity.ts';

const PAYROLL_MODULE_ID = 'm2-payroll' as const;

const DEFAULT_PAYROLL_CONFIG: PayrollModuleConfig = {
  moduleId: PAYROLL_MODULE_ID,
  enabled: true,
  version: '1.0.0',
  schemaVersion: 1,
  allowedExportFormats: ['xlsx', 'csv', 'pdf'],
  defaultSelectedFields: [...PAYROLL_CORE_FIELD_KEYS],
  requireCompleteBankDetails: false,
  maintenanceNotice: '',
  releaseNotes: 'Initial Payroll module release for Team Admin.',
  updatedAt: null,
  updatedByEmail: null,
};

const VALID_FIELD_KEYS = new Set<string>(PAYROLL_EXPORT_FIELDS.map((f) => f.key));
const VALID_EXPORT_FORMATS = new Set<string>(['xlsx', 'csv', 'pdf']);

function sanitizeFieldKeys(raw: unknown): PayrollExportFieldKey[] {
  if (!Array.isArray(raw)) return [...PAYROLL_CORE_FIELD_KEYS];
  const filtered = raw.filter(
    (item): item is PayrollExportFieldKey =>
      typeof item === 'string' && VALID_FIELD_KEYS.has(item),
  );
  const unique = Array.from(new Set(filtered));
  return unique.length > 0 ? unique : [...PAYROLL_CORE_FIELD_KEYS];
}

function sanitizeExportFormats(raw: unknown): PayrollExportFormat[] {
  if (!Array.isArray(raw)) return ['xlsx', 'csv', 'pdf'];
  const filtered = raw.filter(
    (item): item is PayrollExportFormat =>
      typeof item === 'string' && VALID_EXPORT_FORMATS.has(item),
  );
  const unique = Array.from(new Set(filtered));
  return unique.length > 0 ? unique : ['xlsx', 'csv', 'pdf'];
}

function sanitizeFileSlug(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'payroll'
  );
}

function csvSafeCell(value: unknown, forceText = false): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (forceText && str.length > 0) {
    // Prefix with single quote only if needed to guard against Excel stripping leading zeros or formula injection
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
  } else if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function maskAccountNumber(accountNumber: string | null, last4: string | null): string | null {
  const tail = last4?.trim() || accountNumber?.trim().slice(-4) || '';
  return tail ? `****${tail}` : null;
}

export async function getPayrollModuleConfig(): Promise<PayrollModuleConfig> {
  const [stateRow] = await db
    .select({
      moduleId: moduleRegistryStates.moduleId,
      installedVersion: moduleRegistryStates.installedVersion,
      schemaVersion: moduleRegistryStates.schemaVersion,
      status: moduleRegistryStates.status,
      updatedByUserId: moduleRegistryStates.updatedByUserId,
      updatedAt: moduleRegistryStates.updatedAt,
    })
    .from(moduleRegistryStates)
    .where(eq(moduleRegistryStates.moduleId, PAYROLL_MODULE_ID))
    .limit(1);

  if (!stateRow) {
    return DEFAULT_PAYROLL_CONFIG;
  }

  const [latestHistory] = await db
    .select({
      details: moduleUpdateHistory.details,
      actorUserId: moduleUpdateHistory.actorUserId,
      createdAt: moduleUpdateHistory.createdAt,
    })
    .from(moduleUpdateHistory)
    .where(eq(moduleUpdateHistory.moduleId, PAYROLL_MODULE_ID))
    .orderBy(desc(moduleUpdateHistory.createdAt), desc(moduleUpdateHistory.id))
    .limit(1);

  let updatedByEmail: string | null = null;
  if (stateRow.updatedByUserId) {
    const [actor] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, stateRow.updatedByUserId))
      .limit(1);
    updatedByEmail = actor?.email ?? null;
  }

  const details = (latestHistory?.details ?? {}) as Record<string, unknown>;
  const enabled =
    typeof details.enabled === 'boolean'
      ? details.enabled
      : stateRow.status !== 'rolled_back' && stateRow.status !== 'failed';

  return {
    moduleId: PAYROLL_MODULE_ID,
    enabled,
    version: stateRow.installedVersion || DEFAULT_PAYROLL_CONFIG.version,
    schemaVersion: stateRow.schemaVersion || 1,
    allowedExportFormats: sanitizeExportFormats(details.allowedExportFormats),
    defaultSelectedFields: sanitizeFieldKeys(details.defaultSelectedFields),
    requireCompleteBankDetails: Boolean(details.requireCompleteBankDetails),
    maintenanceNotice:
      typeof details.maintenanceNotice === 'string'
        ? details.maintenanceNotice
        : '',
    releaseNotes:
      typeof details.releaseNotes === 'string'
        ? details.releaseNotes
        : DEFAULT_PAYROLL_CONFIG.releaseNotes,
    updatedAt: stateRow.updatedAt ? stateRow.updatedAt.toISOString() : null,
    updatedByEmail,
  };
}

export async function listPayrollModuleUpdateHistory(): Promise<
  PayrollModuleHistoryEntry[]
> {
  const rows = await db
    .select({
      id: moduleUpdateHistory.id,
      fromVersion: moduleUpdateHistory.fromVersion,
      toVersion: moduleUpdateHistory.toVersion,
      status: moduleUpdateHistory.status,
      details: moduleUpdateHistory.details,
      actorUserId: moduleUpdateHistory.actorUserId,
      createdAt: moduleUpdateHistory.createdAt,
    })
    .from(moduleUpdateHistory)
    .where(eq(moduleUpdateHistory.moduleId, PAYROLL_MODULE_ID))
    .orderBy(desc(moduleUpdateHistory.createdAt), desc(moduleUpdateHistory.id))
    .limit(25);

  const actorIds = Array.from(
    new Set(rows.map((r) => r.actorUserId).filter((id): id is number => id != null)),
  );
  const emailMap = new Map<number, string>();
  if (actorIds.length > 0) {
    const actorRows = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.id, actorIds));
    for (const a of actorRows) {
      if (a.email) emailMap.set(a.id, a.email);
    }
  }

  return rows.map((row) => {
    const details = (row.details ?? {}) as Record<string, unknown>;
    return {
      id: String(row.id),
      fromVersion: row.fromVersion,
      toVersion: row.toVersion,
      status: row.status,
      releaseNotes:
        typeof details.releaseNotes === 'string' ? details.releaseNotes : null,
      enabled: typeof details.enabled === 'boolean' ? details.enabled : true,
      actorEmail: row.actorUserId ? (emailMap.get(row.actorUserId) ?? null) : null,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

export async function updatePayrollModuleConfig(input: {
  actorUserId: number;
  actorRole: PlatformRole;
  enabled: boolean;
  version: string;
  allowedExportFormats: PayrollExportFormat[];
  defaultSelectedFields: PayrollExportFieldKey[];
  requireCompleteBankDetails: boolean;
  maintenanceNotice: string;
  releaseNotes: string;
  requestId?: string;
}): Promise<PayrollModuleConfig> {
  if (input.actorRole !== 'super_admin') {
    throw new AuthorizationError(
      'Only Super Admin can update the Payroll module configuration.',
    );
  }

  const cleanVersion = input.version.trim();
  if (!cleanVersion || cleanVersion.length > 32) {
    throw new ValidationError('Provide a valid module version string (e.g. 1.1.0).');
  }

  const formats = sanitizeExportFormats(input.allowedExportFormats);
  const defaultFields = sanitizeFieldKeys(input.defaultSelectedFields);
  const maintenanceNotice = input.maintenanceNotice.trim().slice(0, 500);
  const releaseNotes = input.releaseNotes.trim().slice(0, 1000);
  const now = new Date();

  const [existing] = await db
    .select()
    .from(moduleRegistryStates)
    .where(eq(moduleRegistryStates.moduleId, PAYROLL_MODULE_ID))
    .limit(1);

  const fromVersion = existing?.installedVersion ?? null;
  const fromSchema = existing?.schemaVersion ?? null;
  const nextSchema = existing ? existing.schemaVersion : 1;

  if (existing) {
    await db
      .update(moduleRegistryStates)
      .set({
        previousVersion: existing.installedVersion,
        installedVersion: cleanVersion,
        previousSchemaVersion: existing.schemaVersion,
        schemaVersion: nextSchema,
        status: input.enabled ? 'installed' : 'rolled_back',
        updatedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .where(eq(moduleRegistryStates.moduleId, PAYROLL_MODULE_ID));
  } else {
    await db.insert(moduleRegistryStates).values({
      moduleId: PAYROLL_MODULE_ID,
      installedVersion: cleanVersion,
      previousVersion: null,
      schemaVersion: nextSchema,
      previousSchemaVersion: null,
      status: input.enabled ? 'installed' : 'rolled_back',
      updatedByUserId: input.actorUserId,
      updatedAt: now,
    });
  }

  await db.insert(moduleUpdateHistory).values({
    moduleId: PAYROLL_MODULE_ID,
    fromVersion,
    toVersion: cleanVersion,
    fromSchemaVersion: fromSchema,
    toSchemaVersion: nextSchema,
    action: 'install',
    status: 'succeeded',
    details: {
      enabled: input.enabled,
      allowedExportFormats: formats,
      defaultSelectedFields: defaultFields,
      requireCompleteBankDetails: input.requireCompleteBankDetails,
      maintenanceNotice,
      releaseNotes,
    },
    actorUserId: input.actorUserId,
    createdAt: now,
  });

  await auditLogger
    .record({
      organizationId: null,
      actorUserId: String(input.actorUserId),
      actorRole: input.actorRole,
      action: 'payroll.module_updated',
      resourceType: 'module',
      resourceId: PAYROLL_MODULE_ID,
      metadata: {
        fromVersion,
        toVersion: cleanVersion,
        enabled: input.enabled,
        allowedExportFormats: formats,
        defaultSelectedFields: defaultFields,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  return getPayrollModuleConfig();
}

export function assertTeamAdminOnlyForPayrollData(role: PlatformRole): void {
  if (role === 'super_admin') {
    throw new AuthorizationError(
      'Super Admin only manages updates for the Payroll module. Organization payroll rosters and exports are accessible exclusively to each organization Team Admin.',
    );
  }
  if (role !== 'org_admin') {
    throw new AuthorizationError(
      'The Payroll module is available exclusively to Team Admin.',
    );
  }
}

export async function getOrganizationPayrollRoster(input: {
  organizationId: number;
  actorRole: PlatformRole;
}): Promise<PayrollRosterResponse> {
  assertTeamAdminOnlyForPayrollData(input.actorRole);

  const [orgRow] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);

  if (!orgRow) {
    throw new NotFoundError('Organization was not found.');
  }

  const config = await getPayrollModuleConfig();

  const rows = await db
    .select({
      user: users,
      profile: personnelProfiles,
      membershipStatus: organizationMemberships.status,
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(organizationMemberships.userId, users.id))
    .leftJoin(personnelProfiles, eq(personnelProfiles.userId, users.id))
    .where(
      and(
        eq(organizationMemberships.organizationId, input.organizationId),
        eq(organizationMemberships.status, 'active'),
      ),
    )
    .orderBy(users.displayName, users.id);

  const items: PayrollRosterEntry[] = rows.map(({ user, profile }) => {
    const fullName =
      user.displayName?.trim() || user.email?.trim() || user.loginId || `User #${user.id}`;
    const phoneWhatsapp = profile?.primaryPhone?.trim() || null;
    const address = profile?.address?.trim() || null;
    const bankName = profile?.bankName?.trim() || null;
    const bankCode = profile?.bankCode?.trim() || null;
    const bankAccountName = profile?.bankAccountName?.trim() || null;

    let accountNumber: string | null = null;
    if (profile?.bankAccountNumberEncrypted) {
      try {
        accountNumber = decryptAccountNumber(profile.bankAccountNumberEncrypted);
      } catch {
        accountNumber = null;
      }
    }

    const accountNumberMasked = maskAccountNumber(
      accountNumber,
      profile?.bankAccountLast4 ?? null,
    );

    const missingCoreFields: string[] = [];
    if (!user.displayName?.trim()) missingCoreFields.push('Full Name');
    if (!phoneWhatsapp) missingCoreFields.push('Phone / WhatsApp No');
    if (!address) missingCoreFields.push('Address');
    if (!accountNumber && !profile?.bankAccountLast4) {
      missingCoreFields.push('Account Number');
    }
    if (!bankName) missingCoreFields.push('Bank Name');

    return {
      userId: String(user.id),
      fullName,
      phoneWhatsapp,
      address,
      bankName,
      bankCode,
      bankAccountName,
      accountNumber,
      accountNumberMasked,
      email: user.email ?? null,
      assignedUid: user.assignedUid ?? null,
      departmentTeam: profile?.departmentTeam?.trim() || null,
      accountStatus: user.accountStatus,
      profileUpdatedAt: profile?.updatedAt
        ? profile.updatedAt.toISOString()
        : null,
      bankUpdatedAt: profile?.bankUpdatedAt
        ? profile.bankUpdatedAt.toISOString()
        : null,
      missingCoreFields,
      hasCompleteCoreDetails: missingCoreFields.length === 0,
    };
  });

  const completeCount = items.filter((i) => i.hasCompleteCoreDetails).length;
  const bankDetailsCount = items.filter(
    (i) => Boolean(i.bankName && (i.accountNumber || i.accountNumberMasked)),
  ).length;

  return {
    organizationId: String(orgRow.id),
    organizationName: orgRow.name,
    config,
    items,
    summary: {
      totalUsers: items.length,
      completeCount,
      incompleteCount: items.length - completeCount,
      bankDetailsCount,
    },
  };
}

export async function buildPayrollExportFile(input: {
  organizationId: number;
  actorUserId: number;
  actorEmail: string | null;
  actorRole: PlatformRole;
  format: PayrollExportFormat;
  fields: PayrollExportFieldKey[];
  userIds?: string[];
  batchTitle?: string;
  currency?: string;
  amounts?: Record<string, string | number>;
  notes?: Record<string, string>;
  requestId?: string;
}): Promise<{
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}> {
  assertTeamAdminOnlyForPayrollData(input.actorRole);

  const roster = await getOrganizationPayrollRoster({
    organizationId: input.organizationId,
    actorRole: input.actorRole,
  });

  if (!roster.config.enabled) {
    throw new ValidationError(
      'The Payroll module is currently disabled by Super Admin for maintenance or updates.',
    );
  }

  if (!roster.config.allowedExportFormats.includes(input.format)) {
    throw new ValidationError(
      `Export format "${input.format.toUpperCase()}" is currently disabled by Payroll module settings.`,
    );
  }

  const selectedFields = sanitizeFieldKeys(input.fields);
  if (selectedFields.length === 0) {
    throw new ValidationError('Select at least one field column to export.');
  }

  const requestedIds =
    input.userIds && input.userIds.length > 0 ? new Set(input.userIds) : null;
  const filteredEntries = requestedIds
    ? roster.items.filter((item) => requestedIds.has(item.userId))
    : roster.items;

  if (filteredEntries.length === 0) {
    throw new ValidationError('Select at least one user from your organization to export.');
  }

  if (roster.config.requireCompleteBankDetails) {
    const incomplete = filteredEntries.filter((e) => !e.hasCompleteCoreDetails);
    if (incomplete.length > 0) {
      throw new ValidationError(
        `${incomplete.length} selected user(s) have incomplete payroll profile details. Complete missing Name, Phone/WhatsApp, Address, Account Number, and Bank Name fields first.`,
      );
    }
  }

  const currency = (input.currency?.trim() || 'NGN').toUpperCase().slice(0, 8);
  const batchTitle =
    input.batchTitle?.trim().slice(0, 120) ||
    `${roster.organizationName} Payroll`;
  const dateStamp = new Date().toISOString().slice(0, 10);
  const fileBase = `${sanitizeFileSlug(batchTitle)}-${dateStamp}`;
  const fileName = `${fileBase}.${input.format}`;

  const fieldMetaMap = new Map(PAYROLL_EXPORT_FIELDS.map((f) => [f.key, f]));
  const orderedColumns = PAYROLL_EXPORT_FIELDS.filter((f) =>
    selectedFields.includes(f.key),
  );

  const includeAmount = selectedFields.includes('amount');
  let totalAmount = 0;

  const builtRows = filteredEntries.map((entry, idx) => {
    const rawAmount = input.amounts?.[entry.userId];
    const parsedAmount =
      rawAmount !== undefined && rawAmount !== null && String(rawAmount).trim() !== ''
        ? Number(String(rawAmount).replace(/,/g, ''))
        : null;
    const validAmount =
      parsedAmount !== null && Number.isFinite(parsedAmount) && parsedAmount >= 0
        ? parsedAmount
        : null;
    if (includeAmount && validAmount !== null) {
      totalAmount += validAmount;
    }

    const row: Record<string, string | number> = {
      sn: idx + 1,
    };
    for (const col of orderedColumns) {
      switch (col.key) {
        case 'fullName':
          row[col.key] = entry.fullName;
          break;
        case 'phoneWhatsapp':
          row[col.key] = entry.phoneWhatsapp ?? '';
          break;
        case 'address':
          row[col.key] = entry.address ?? '';
          break;
        case 'accountNumber':
          row[col.key] = entry.accountNumber ?? entry.accountNumberMasked ?? '';
          break;
        case 'bankName':
          row[col.key] = entry.bankName ?? '';
          break;
        case 'bankAccountName':
          row[col.key] = entry.bankAccountName ?? '';
          break;
        case 'email':
          row[col.key] = entry.email ?? '';
          break;
        case 'assignedUid':
          row[col.key] = entry.assignedUid ?? '';
          break;
        case 'departmentTeam':
          row[col.key] = entry.departmentTeam ?? '';
          break;
        case 'profileUpdatedAt':
          row[col.key] = entry.profileUpdatedAt
            ? entry.profileUpdatedAt.slice(0, 10)
            : '';
          break;
        case 'amount':
          row[col.key] = validAmount !== null ? validAmount : '';
          break;
        case 'paymentNote':
          row[col.key] = (input.notes?.[entry.userId] ?? '').trim().slice(0, 180);
          break;
      }
    }
    return row;
  });

  await recordOrganizationAuditEvent({
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: 'payroll.exported',
    result: 'success',
    targetType: 'payroll_export',
    targetId: fileBase,
    details: {
      format: input.format,
      batchTitle,
      recipientCount: filteredEntries.length,
      selectedFields: orderedColumns.map((c) => c.key),
      currency: includeAmount ? currency : undefined,
      totalAmount: includeAmount ? Number(totalAmount.toFixed(2)) : undefined,
    },
    requestId: input.requestId,
  }).catch(() => undefined);

  if (input.format === 'csv') {
    const headerRow = [
      'S/N',
      ...orderedColumns.map((col) =>
        col.key === 'amount' ? `Amount (${currency})` : col.label,
      ),
    ];
    const lines = [headerRow.map((h) => csvSafeCell(h)).join(',')];
    for (const r of builtRows) {
      const cells = [
        String(r.sn),
        ...orderedColumns.map((col) =>
          csvSafeCell(
            r[col.key],
            col.key === 'accountNumber' || col.key === 'phoneWhatsapp',
          ),
        ),
      ];
      lines.push(cells.join(','));
    }
    // UTF-8 BOM ensures Excel opens names & text correctly
    return {
      buffer: Buffer.from(`\uFEFF${lines.join('\r\n')}`, 'utf8'),
      mimeType: 'text/csv; charset=utf-8',
      fileName,
    };
  }

  if (input.format === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'M2 Report Payroll';
    wb.created = new Date();

    const sheet = wb.addWorksheet('Payroll');
    sheet.columns = [
      { header: 'S/N', key: 'sn', width: 7 },
      ...orderedColumns.map((col) => ({
        header: col.key === 'amount' ? `Amount (${currency})` : col.label,
        key: col.key,
        width:
          col.key === 'address'
            ? 34
            : col.key === 'fullName' || col.key === 'email' || col.key === 'bankAccountName'
              ? 28
              : col.key === 'paymentNote'
                ? 28
                : col.key === 'accountNumber' || col.key === 'phoneWhatsapp'
                  ? 22
                  : 20,
      })),
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
    headerRow.height = 24;

    for (const r of builtRows) {
      const added = sheet.addRow(r);
      for (let i = 0; i < orderedColumns.length; i += 1) {
        const col = orderedColumns[i];
        const cell = added.getCell(i + 2);
        if (col.key === 'accountNumber' || col.key === 'phoneWhatsapp') {
          // Force text format so leading zeros in Nigerian bank accounts & phones are preserved
          cell.numFmt = '@';
        } else if (col.key === 'amount' && typeof r[col.key] === 'number') {
          cell.numFmt = '#,##0.00';
        }
      }
    }

    if (includeAmount) {
      const totalRowValues: Record<string, string | number> = {
        sn: '',
        [orderedColumns[0].key]: `TOTAL (${filteredEntries.length} staff)`,
        amount: Number(totalAmount.toFixed(2)),
      };
      const totalRow = sheet.addRow(totalRowValues);
      totalRow.font = { bold: true };
      const amtColIdx = orderedColumns.findIndex((c) => c.key === 'amount');
      if (amtColIdx >= 0) {
        totalRow.getCell(amtColIdx + 2).numFmt = '#,##0.00';
      }
    }

    const metaSheet = wb.addWorksheet('Batch Summary');
    metaSheet.columns = [
      { header: 'Field', key: 'field', width: 26 },
      { header: 'Value', key: 'value', width: 46 },
    ];
    metaSheet.addRows([
      { field: 'Batch Title', value: batchTitle },
      { field: 'Organization', value: roster.organizationName },
      { field: 'Total Recipients', value: filteredEntries.length },
      {
        field: 'Exported Fields',
        value: orderedColumns.map((c) => fieldMetaMap.get(c.key)?.label ?? c.key).join(', '),
      },
      { field: 'Generated At (UTC)', value: new Date().toISOString() },
      { field: 'Generated By', value: input.actorEmail ?? `User #${input.actorUserId}` },
      { field: 'Payroll Module Version', value: `v${roster.config.version}` },
      ...(includeAmount
        ? [
            {
              field: `Total Amount (${currency})`,
              value: totalAmount.toLocaleString('en-US', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              }),
            },
          ]
        : []),
    ]);

    const arrayBuf = await wb.xlsx.writeBuffer();
    return {
      buffer: Buffer.from(arrayBuf),
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileName,
    };
  }

  // PDF Export
  const pdfRows = builtRows.map((r) => {
    const out: Record<string, unknown> = { sn: r.sn };
    for (const col of orderedColumns) {
      if (col.key === 'amount' && typeof r[col.key] === 'number') {
        out[col.key] = (r[col.key] as number).toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
      } else {
        out[col.key] = r[col.key] || '—';
      }
    }
    return out;
  });

  const pdf = await generateConfigurablePdfBuffer({
    organizationName: roster.organizationName,
    organizationCode: `ORG-${roster.organizationId}`,
    title: batchTitle,
    subtitle: `Payroll Payment Schedule · Module v${roster.config.version}`,
    generatedAt: new Date(),
    generatedByEmail: input.actorEmail,
    columns: [
      { key: 'sn', header: '#', widthWeight: 0.4, align: 'center' },
      ...orderedColumns.map((col) => ({
        key: col.key,
        header: col.key === 'amount' ? `Amount (${currency})` : col.label,
        widthWeight:
          col.key === 'address'
            ? 1.7
            : col.key === 'fullName' || col.key === 'bankAccountName'
              ? 1.4
              : col.key === 'accountNumber' || col.key === 'phoneWhatsapp'
                ? 1.2
                : 1.1,
        align: col.key === 'amount' ? ('right' as const) : ('left' as const),
      })),
    ],
    rows: pdfRows,
    summaryItems: [
      { label: 'Recipients', value: String(filteredEntries.length) },
      { label: 'Columns Included', value: String(orderedColumns.length) },
      ...(includeAmount
        ? [
            {
              label: `Total (${currency})`,
              value: totalAmount.toLocaleString('en-US', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              }),
            },
          ]
        : []),
    ],
    formatting: {
      orientation: orderedColumns.length >= 5 ? 'landscape' : 'portrait',
      includeSummary: true,
      includePageNumbers: true,
    },
  });

  const pdfBuf = await pdf.done;
  return {
    buffer: pdfBuf,
    mimeType: 'application/pdf',
    fileName,
  };
}
