import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  auditEvents,
  authSessions,
  bankVerificationCache,
  exportJobs,
  moduleRegistryStates,
  moduleUpdateHistory,
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizationStorageUsage,
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  paymentVerificationRecords,
  storedFiles,
  submissionDecisions,
  submissionForwardingQueue,
  submissions,
  submissionVersions,
  subscriptionApprovals,
  subscriptionAuditEvents,
  subscriptionPlans,
  userCredentials,
  userRoleAssignments,
  users,
  validationJobs,
  workflowNotifications,
} from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import { resetServerEnvCacheForTest } from '../src/server/config/env.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { signModuleUpdateManifest } from '../src/server/services/updateEngine.ts';
import { processValidationQueueBatch } from '../src/server/services/validationService.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type { PaginatedResult } from '../src/shared/types/common.ts';
import type {
  ExportJobRecord,
  ModuleUpdateStatusRecord,
  Organization,
  SubmissionDetailBundle,
  ValidationJobRecord,
  ValidationRecordDetailBundle,
  ValidationRecordItem,
  WorkbookInspectionResult,
} from '../src/shared/types/tenant.ts';

async function buildXlsxBuffer(
  sheets: { name: string; headers: string[]; rows: (string | number)[][] }[],
): Promise<Buffer> {
  const pass = new PassThrough();
  const chunks: Buffer[] = [];
  const collectPromise = new Promise<Buffer>((resolve, reject) => {
    pass.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    pass.on('end', () => resolve(Buffer.concat(chunks)));
    pass.on('error', reject);
  });

  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: pass,
    useStyles: false,
    useSharedStrings: false,
  });

  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    ws.addRow(s.headers).commit();
    for (const r of s.rows) {
      ws.addRow(r).commit();
    }
    await ws.commit();
  }
  await wb.commit();
  return collectPromise;
}

describe('Module 007: M2 Validation Engine Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const password = 'M2Report#Validation2026';
  const testStorageDir = path.resolve(
    process.cwd(),
    `storage/test-m2-mod007-${runId}`,
  );

  const superEmail = `mod007-super-${runId}@m2test.local`;
  const adminAEmail = `mod007-admin-a-${runId}@m2test.local`;
  const userAEmail = `mod007-user-a-${runId}@m2test.local`;
  const userRestrictedEmail = `mod007-restricted-${runId}@m2test.local`;
  const adminBEmail = `mod007-admin-b-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let superId = 0;
  let adminAId = 0;
  let userAId = 0;
  let userRestrictedId = 0;
  let adminBId = 0;

  let superToken = '';
  let adminAToken = '';
  let userAToken = '';
  let userRestrictedToken = '';
  let adminBToken = '';

  let orgAId = '';
  let orgBId = '';

  let appServer: http.Server;
  let baseUrl = '';

  async function loginAs(email: string): Promise<string> {
    const anon = new M2ApiClient({ baseUrl });
    const res = await anon.post<{ token: string }>('/auth/login', {
      email,
      password,
    });
    return res.data.token;
  }

  function makeClient(token: string, orgId?: string) {
    return new M2ApiClient({
      baseUrl,
      getAccessToken: () => token,
      getOrganizationId: () => orgId ?? null,
    });
  }

  beforeAll(async () => {
    process.env.STORAGE_PROVIDER = 'local';
    process.env.STORAGE_LOCAL_DIR = testStorageDir;
    process.env.BANK_VERIFICATION_MODE = 'sandbox';
    process.env.BANK_VERIFICATION_RATE_LIMIT_PER_SEC = '5000';
    process.env.BANK_VERIFICATION_CONCURRENCY = '16';
    process.env.VALIDATION_CHUNK_SIZE = '1000';
    process.env.VALIDATION_ENCRYPTION_KEY = `test-val-key-${runId}`;
    resetServerEnvCacheForTest();

    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use(
      '/api/v1',
      createV1Router({
        loginLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 200,
          windowMs: 60_000,
        }),
        resetLimiter: new SlidingWindowRateLimiter({
          maxAttempts: 200,
          windowMs: 60_000,
        }),
      }),
    );
    app.use('/api', (req, _res, next) => {
      next(new NotFoundError(`Not found: ${req.path}`));
    });
    app.use(errorHandlerMiddleware);

    await new Promise<void>((resolve) => {
      appServer = app.listen(0, '127.0.0.1', () => {
        const addr = appServer.address();
        if (addr && typeof addr !== 'string') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const passwordHash = await hashPassword(password);
    const superUser = await createLocalUserWithCredentials({
      email: superEmail,
      displayName: 'Mod007 Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    const adminAUser = await createLocalUserWithCredentials({
      email: adminAEmail,
      displayName: 'Alpha Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    const adminBUser = await createLocalUserWithCredentials({
      email: adminBEmail,
      displayName: 'Beta Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    superId = superUser.id;
    adminAId = adminAUser.id;
    adminBId = adminBUser.id;
    createdUserIds.push(superId, adminAId, adminBId);

    superToken = await loginAs(superEmail);
    const superClient = makeClient(superToken);

    const orgARes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Val Alpha Org ${runId}`,
        code: `VALA-${runId}`,
        slug: `val-alpha-${runId}`,
        contactEmail: `alpha-${runId}@m2test.local`,
        contactPhone: '+44 20 7946 0801',
        address: '10 Validation Way',
        country: 'United Kingdom',
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminAEmail,
      },
    );
    orgAId = orgARes.data.organization.id;
    createdOrgIds.push(Number(orgAId));

    const orgBRes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Val Beta Org ${runId}`,
        code: `VALB-${runId}`,
        slug: `val-beta-${runId}`,
        contactEmail: `beta-${runId}@m2test.local`,
        contactPhone: '+44 20 7946 0802',
        address: '20 Isolation Lane',
        country: 'United Kingdom',
        organizationType: 'enterprise',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminBEmail,
      },
    );
    orgBId = orgBRes.data.organization.id;
    createdOrgIds.push(Number(orgBId));

    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `VAL-PLAN-${runId}`,
      name: 'Validation Pro Plan',
      description: 'Includes M2 Validation Engine',
      priceCents: 4900,
      currency: 'USD',
      durationType: 'monthly',
      maxUsers: 25,
      features: {
        validation: true,
        collect: true,
        analysis: true,
        exportFormats: ['xlsx', 'csv', 'pdf'],
        maxMonthlyRecords: 500000,
      },
      isActive: true,
    });
    createdPlanIds.push(Number(planRes.data.id));

    adminAToken = await loginAs(adminAEmail);
    adminBToken = await loginAs(adminBEmail);

    for (const entry of [
      { orgId: orgAId, token: adminAToken, label: 'a' },
      { orgId: orgBId, token: adminBToken, label: 'b' },
    ]) {
      const orgAdminClient = makeClient(entry.token, entry.orgId);
      const initRes = await orgAdminClient.post<{
        subscription: { id: string };
        payment: { id: string };
      }>('/org/subscriptions/initiate', {
        planId: Number(planRes.data.id),
        idempotencyKey: `m007-init-${entry.label}-${runId}`,
      });
      await orgAdminClient.post(
        `/org/payments/${initRes.data.payment.id}/verify`,
        { simulateOutcome: 'succeeded' },
      );
      await superClient.post(
        `/admin/subscriptions/${initRes.data.subscription.id}/approve`,
        { reason: 'Approved for Module 007 tests' },
      );
    }

    const adminAClient = makeClient(adminAToken, orgAId);
    const createdUserRes = await adminAClient.post<{ userId: string }>(
      '/org/users',
      {
        email: userAEmail,
        displayName: 'Alpha Operator',
        password,
        memberRole: 'org_user',
        initialPermissions: [
          'validation:view',
          'validation:create',
          'validation:edit',
          'validation:export',
          'reports:view',
          'reports:export',
        ],
      },
    );
    userAId = Number(createdUserRes.data.userId);
    createdUserIds.push(userAId);
    userAToken = await loginAs(userAEmail);

    // Restricted user without export permissions
    const restrictedRes = await adminAClient.post<{ userId: string }>(
      '/org/users',
      {
        email: userRestrictedEmail,
        displayName: 'Restricted Viewer',
        password,
        memberRole: 'org_user',
        initialPermissions: ['validation:view'],
      },
    );
    userRestrictedId = Number(restrictedRes.data.userId);
    createdUserIds.push(userRestrictedId);
    userRestrictedToken = await loginAs(userRestrictedEmail);
  }, 30_000);

  afterAll(async () => {
    process.env.BANK_VERIFICATION_MODE = 'sandbox';
    resetServerEnvCacheForTest();

    await new Promise<void>((resolve) => {
      if (appServer) {
        appServer.close(() => resolve());
      } else {
        resolve();
      }
    });

    if (createdOrgIds.length > 0) {
      await db
        .delete(validationJobs)
        .where(inArray(validationJobs.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(bankVerificationCache)
        .where(inArray(bankVerificationCache.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(exportJobs)
        .where(inArray(exportJobs.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(storedFiles)
        .where(inArray(storedFiles.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(workflowNotifications)
        .where(inArray(workflowNotifications.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(submissionForwardingQueue)
        .where(inArray(submissionForwardingQueue.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(submissionDecisions)
        .where(inArray(submissionDecisions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(submissionVersions)
        .where(inArray(submissionVersions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(submissions)
        .where(inArray(submissions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(subscriptionAuditEvents)
        .where(inArray(subscriptionAuditEvents.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(subscriptionApprovals)
        .where(inArray(subscriptionApprovals.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(paymentVerificationRecords)
        .where(inArray(paymentVerificationRecords.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(paymentTransactions)
        .where(inArray(paymentTransactions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationMemberPermissions)
        .where(inArray(organizationMemberPermissions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationAuditEvents)
        .where(inArray(organizationAuditEvents.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationStorageUsage)
        .where(inArray(organizationStorageUsage.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationSubscriptions)
        .where(inArray(organizationSubscriptions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationMemberships)
        .where(inArray(organizationMemberships.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationSettings)
        .where(inArray(organizationSettings.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds))
        .catch(() => undefined);
    }

    if (createdPlanIds.length > 0) {
      await db
        .delete(subscriptionPlans)
        .where(inArray(subscriptionPlans.id, createdPlanIds))
        .catch(() => undefined);
    }

    if (createdUserIds.length > 0) {
      await db
        .delete(auditEvents)
        .where(inArray(auditEvents.actorUserId, createdUserIds))
        .catch(() => undefined);
      await db
        .delete(authSessions)
        .where(inArray(authSessions.userId, createdUserIds))
        .catch(() => undefined);
      await db
        .delete(userRoleAssignments)
        .where(inArray(userRoleAssignments.userId, createdUserIds))
        .catch(() => undefined);
      await db
        .delete(userCredentials)
        .where(inArray(userCredentials.userId, createdUserIds))
        .catch(() => undefined);
      await db
        .delete(users)
        .where(inArray(users.id, createdUserIds))
        .catch(() => undefined);
    }

    await db
      .delete(moduleUpdateHistory)
      .where(eq(moduleUpdateHistory.moduleId, 'm2-validation'))
      .catch(() => undefined);
    await db
      .update(moduleRegistryStates)
      .set({
        installedVersion: '0.7.0',
        previousVersion: null,
        schemaVersion: 7,
        previousSchemaVersion: null,
        status: 'installed',
      })
      .where(eq(moduleRegistryStates.moduleId, 'm2-validation'))
      .catch(() => undefined);

    await fsp
      .rm(testStorageDir, { recursive: true, force: true })
      .catch(() => undefined);
  });

  let mainJobId = '';

  it('1. Rejects unsupported .xls & corrupted files, detects multi-sheets, switches worksheet, and maps custom columns', async () => {
    const userClient = makeClient(userAToken, orgAId);

    // Reject .xls cleanly
    await expect(
      userClient.uploadBinary('/validation/upload', Buffer.from('D0CF11E0', 'hex'), {
        'X-File-Name': 'legacy.xls',
        'X-Mime-Type': 'application/vnd.ms-excel',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Reject corrupted .xlsx cleanly
    await expect(
      userClient.uploadBinary(
        '/validation/upload',
        Buffer.from('PK\x03\x04corrupted-zip-data', 'binary'),
        {
          'X-File-Name': 'corrupted.xlsx',
          'X-Mime-Type':
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      ),
    ).rejects.toMatchObject({ status: 400 });

    // Multi-sheet workbook with custom header names on Sheet 2
    const wbBuf = await buildXlsxBuffer([
      {
        name: 'Cover',
        headers: ['Notes'],
        rows: [['Summary sheet']],
      },
      {
        name: 'PayrollAccounts',
        headers: [
          'BeneficiaryAcct',
          'HolderFullName',
          'FinancialInstitution',
          'RoutingCode',
          'Department',
        ],
        rows: [
          // Valid fixture
          ['0112345678', 'Acme Logistics Ltd', 'First National Sandbox Bank', '011', 'Ops'],
          // Format invalid (too short)
          ['12345', 'Short Acct User', 'First National Sandbox Bank', '011', 'Ops'],
          // Name mismatch fixture (*8888 returns SANDRA MISMATCH HOLDER)
          ['0331118888', 'Wrong Holder Name', 'United Metro Sandbox Bank', '033', 'Finance'],
          // Bank account not found fixture (starts with 999)
          ['9990001122', 'Missing Bank Holder', 'Continental Trust Sandbox', '044', 'HR'],
          // Provider unavailable fixture (ends with 9999)
          ['0571239999', 'Timeout Holder', 'Civic Savings Sandbox', '057', 'Sales'],
          // Duplicate of row 1
          ['0112345678', 'ACME LOGISTICS LTD', 'First National Sandbox Bank', '011', 'Ops Copy'],
        ],
      },
    ]);

    const uploadRes = await userClient.uploadBinary<{
      job: ValidationJobRecord;
      inspection: WorkbookInspectionResult;
    }>('/validation/upload', wbBuf, {
      'X-File-Name': 'payroll-multi.xlsx',
      'X-Mime-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    mainJobId = uploadRes.data.job.id;
    expect(uploadRes.data.inspection.sheets.length).toBe(2);
    expect(uploadRes.data.job.providerMode).toBe('sandbox_development');

    // Switch to sheet index 1 ("PayrollAccounts")
    const switchRes = await userClient.get<{
      job: ValidationJobRecord;
      inspection: WorkbookInspectionResult;
    }>(`/validation/jobs/${mainJobId}/inspect?sheetIndex=1`);

    expect(switchRes.data.inspection.selectedSheetName).toBe('PayrollAccounts');
    expect(switchRes.data.inspection.previewRows.length).toBe(6);
    // Preview must mask sensitive account numbers
    expect(switchRes.data.inspection.previewRows[0].BeneficiaryAcct).toBe(
      '******5678',
    );

    // Save custom header mapping
    const mappedRes = await userClient.put<ValidationJobRecord>(
      `/validation/jobs/${mainJobId}/mapping`,
      {
        accountNumberColumn: 'BeneficiaryAcct',
        accountNameColumn: 'HolderFullName',
        bankNameColumn: 'FinancialInstitution',
        bankCodeColumn: 'RoutingCode',
        nameMatchConfig: { mode: 'normalized', minSimilarity: 0.85 },
      },
    );
    expect(mappedRes.data.status).toBe('MAPPED');
    expect(mappedRes.data.mapping?.confirmedAt).not.toBeNull();
  }, 20000);

  it('2. Runs background validation, separates valid/failed/unavailable/duplicates, preserves originals, and never leaks secrets', async () => {
    const userClient = makeClient(userAToken, orgAId);

    const started = await userClient.post<ValidationJobRecord>(
      `/validation/jobs/${mainJobId}/start`,
      {},
    );
    expect(started.data.status).toBe('QUEUED');

    const batchOutcome = await processValidationQueueBatch({
      specificJobId: Number(mainJobId),
    });
    expect(batchOutcome.completedJobs).toBe(1);

    const jobAfter = await userClient.get<ValidationJobRecord>(
      `/validation/jobs/${mainJobId}`,
    );
    expect(jobAfter.data.totalRecords).toBe(6);
    expect(jobAfter.data.validCount).toBe(2); // Row 1 + Row 6
    expect(jobAfter.data.failedCount).toBe(3); // Row 2 format invalid, Row 3 name mismatch, Row 4 not found
    expect(jobAfter.data.unavailableCount).toBe(1); // Row 5 unavailable
    expect(jobAfter.data.duplicateCount).toBe(2); // Row 1 & Row 6 share 0112345678
    expect(jobAfter.data.status).toBe('PARTIAL_FAILURE');

    const recordsRes = await userClient.get<
      PaginatedResult<ValidationRecordItem>
    >(`/validation/jobs/${mainJobId}/records?page=1&limit=25`);
    const rows = recordsRes.data.items;
    expect(rows.length).toBe(6);

    // Verify account numbers are always masked & raw field isn't leaked
    expect(rows[0].currentAccountNumberMasked).toBe('******5678');
    expect(
      (rows[0] as unknown as Record<string, unknown>).currentAccountNumberEncrypted,
    ).toBeUndefined();
    expect(rows[0].originalRowData.BeneficiaryAcct).toBe('******5678');
    expect(rows[0].originalRowData.Department).toBe('Ops');
    expect(rows[0].isDuplicate).toBe(true);
    expect(rows[0].overallStatus).toBe('VALID');

    expect(rows[1].formatStatus).toBe('FORMAT_INVALID');
    expect(rows[1].overallStatus).toBe('FAILED');
    expect(rows[2].verificationStatus).toBe('NAME_MISMATCH');
    expect(rows[3].verificationStatus).toBe('NOT_FOUND');
    expect(rows[4].overallStatus).toBe('VERIFICATION_UNAVAILABLE');
  }, 20000);

  it('3. Protects VALID rows from silent overwrite, edits failed rows with history, and revalidates single & bulk using cache', async () => {
    const userClient = makeClient(userAToken, orgAId);
    const recordsRes = await userClient.get<
      PaginatedResult<ValidationRecordItem>
    >(`/validation/jobs/${mainJobId}/records?page=1&limit=25`);
    const validRow = recordsRes.data.items.find((r) => r.rowNumber === 1)!;
    const failedFormatRow = recordsRes.data.items.find((r) => r.rowNumber === 2)!;
    const mismatchRow = recordsRes.data.items.find((r) => r.rowNumber === 3)!;
    const notFoundRow = recordsRes.data.items.find((r) => r.rowNumber === 4)!;
    const unavailableRow = recordsRes.data.items.find((r) => r.rowNumber === 5)!;

    // Silent overwrite of VALID row must fail cleanly (409)
    await expect(
      userClient.patch(`/validation/jobs/${mainJobId}/records/${validRow.id}`, {
        accountName: 'Silently Altered Name',
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Edit failed format row with valid synthetic account and revalidate singly
    const edited = await userClient.patch<ValidationRecordItem>(
      `/validation/jobs/${mainJobId}/records/${failedFormatRow.id}`,
      {
        accountNumber: '0441122334',
        accountName: 'Grace Okonkwo',
        bankName: 'Continental Trust Sandbox',
        bankCode: '044',
        reason: 'Corrected truncated account number',
      },
    );
    expect(edited.data.currentAccountNumberMasked).toBe('******2334');
    expect(edited.data.originalAccountNumberMasked).toBe('****2345');
    expect(edited.data.correctionStatus).toBe('CORRECTED_PENDING_REVALIDATION');

    const singleReval = await userClient.post<ValidationRecordDetailBundle>(
      `/validation/jobs/${mainJobId}/records/${failedFormatRow.id}/revalidate`,
      {},
    );
    expect(singleReval.data.record.overallStatus).toBe('VALID');
    expect(singleReval.data.record.verifiedAccountName).toBe('GRACE OKONKWO');
    expect(singleReval.data.corrections.length).toBe(1);
    expect(singleReval.data.history.length).toBe(2);

    // Fix mismatch, not-found, and unavailable rows then run BULK revalidation
    await userClient.patch(
      `/validation/jobs/${mainJobId}/records/${mismatchRow.id}`,
      {
        accountName: 'Sandra Mismatch Holder',
        reason: 'Matched verified bank holder name',
      },
    );
    await userClient.patch(
      `/validation/jobs/${mainJobId}/records/${notFoundRow.id}`,
      {
        accountNumber: '0574455667',
        accountName: 'Northgate Supplies Co',
        bankName: 'Civic Savings Sandbox',
        bankCode: '057',
        reason: 'Replaced invalid account',
      },
    );
    await userClient.patch(
      `/validation/jobs/${mainJobId}/records/${unavailableRow.id}`,
      {
        accountNumber: '0587766554',
        accountName: 'Bluewater Enterprises',
        bankName: 'Apex Commercial Sandbox',
        bankCode: '058',
        reason: 'Updated test account after timeout',
      },
    );

    const bulkQue = await userClient.post<{
      queuedCount: number;
      job: ValidationJobRecord;
    }>(`/validation/jobs/${mainJobId}/revalidate`, {
      filter: 'corrected',
    });
    expect(bulkQue.data.queuedCount).toBe(3);

    await processValidationQueueBatch({ specificJobId: Number(mainJobId) });

    const completedJob = await userClient.get<ValidationJobRecord>(
      `/validation/jobs/${mainJobId}`,
    );
    expect(completedJob.data.status).toBe('COMPLETED');
    expect(completedJob.data.validCount).toBe(6);
    expect(completedJob.data.failedCount).toBe(0);
    expect(completedJob.data.unavailableCount).toBe(0);

    // Check mismatchRow history used cache on revalidation or tracked both attempts
    const mismatchDetail = await userClient.get<ValidationRecordDetailBundle>(
      `/validation/jobs/${mainJobId}/records/${mismatchRow.id}`,
    );
    expect(mismatchDetail.data.history.length).toBe(2);
    expect(mismatchDetail.data.record.providerName).toContain(':cache');
  }, 20000);

  it('4. Live provider mode returns VERIFICATION_UNAVAILABLE when unconfigured (never fakes bank verification)', async () => {
    const prevMode = process.env.BANK_VERIFICATION_MODE;
    process.env.BANK_VERIFICATION_MODE = 'live';
    process.env.BANK_VERIFICATION_PROVIDER_URL = '';
    process.env.BANK_VERIFICATION_API_KEY = '';
    resetServerEnvCacheForTest();

    try {
      const userClient = makeClient(userAToken, orgAId);
      const wbBuf = await buildXlsxBuffer([
        {
          name: 'Accounts',
          headers: ['Account Number', 'Account Name', 'Bank Name'],
          rows: [['0112345678', 'Acme Logistics Ltd', 'First National Sandbox Bank']],
        },
      ]);

      const up = await userClient.uploadBinary<{ job: ValidationJobRecord }>(
        '/validation/upload',
        wbBuf,
        { 'X-File-Name': 'live-unconfigured.xlsx' },
      );
      expect(up.data.job.providerMode).toBe('live');

      await userClient.put(`/validation/jobs/${up.data.job.id}/mapping`, {
        accountNumberColumn: 'Account Number',
        accountNameColumn: 'Account Name',
        bankNameColumn: 'Bank Name',
      });
      await userClient.post(`/validation/jobs/${up.data.job.id}/start`, {});
      await processValidationQueueBatch({ specificJobId: Number(up.data.job.id) });

      const after = await userClient.get<ValidationJobRecord>(
        `/validation/jobs/${up.data.job.id}`,
      );
      expect(after.data.status).toBe('PARTIAL_FAILURE');
      expect(after.data.unavailableCount).toBe(1);
      expect(after.data.validCount).toBe(0);
    } finally {
      process.env.BANK_VERIFICATION_MODE = prevMode ?? 'sandbox';
      resetServerEnvCacheForTest();
    }
  }, 20000);

  it('5. Processes 10,200+ Excel rows via streaming ingest & chunked worker cleanly with interruption resume', async () => {
    const userClient = makeClient(userAToken, orgAId);

    const rowCount = 10200;
    const bulkRows: string[][] = new Array(rowCount);
    for (let i = 0; i < rowCount; i++) {
      let acct = String(2000000000 + i);
      if (acct.endsWith('9999') || acct.endsWith('8888')) {
        acct = `${acct.slice(0, -1)}1`;
      }
      bulkRows[i] = [
        acct,
        `Beneficiary Holder ${i}`,
        'First National Sandbox Bank',
        '011',
      ];
    }

    const largeBuf = await buildXlsxBuffer([
      {
        name: 'Bulk10k',
        headers: ['Account Number', 'Account Name', 'Bank Name', 'Bank Code'],
        rows: bulkRows,
      },
    ]);

    const up = await userClient.uploadBinary<{
      job: ValidationJobRecord;
      inspection: WorkbookInspectionResult;
    }>('/validation/upload', largeBuf, {
      'X-File-Name': 'bulk-10200.xlsx',
    });

    expect(up.data.inspection.sheets[0].estimatedRowCount).toBe(rowCount);

    await userClient.put(`/validation/jobs/${up.data.job.id}/mapping`, {
      accountNumberColumn: 'Account Number',
      accountNameColumn: 'Account Name',
      bankNameColumn: 'Bank Name',
      bankCodeColumn: 'Bank Code',
    });
    await userClient.post(`/validation/jobs/${up.data.job.id}/start`, {});

    // Cancel immediately while QUEUED, then test Resume -> Full completion
    const cancelled = await userClient.post<ValidationJobRecord>(
      `/validation/jobs/${up.data.job.id}/cancel`,
      {},
    );
    expect(cancelled.data.status).toBe('CANCELLED');

    const resumed = await userClient.post<ValidationJobRecord>(
      `/validation/jobs/${up.data.job.id}/resume`,
      {},
    );
    expect(resumed.data.status).toBe('QUEUED');

    const processed = await processValidationQueueBatch({
      specificJobId: Number(up.data.job.id),
    });
    expect(processed.completedJobs).toBe(1);

    const doneJob = await userClient.get<ValidationJobRecord>(
      `/validation/jobs/${up.data.job.id}`,
    );
    expect(doneJob.data.status).toBe('COMPLETED');
    expect(doneJob.data.totalRecords).toBe(rowCount);
    expect(doneJob.data.processedRecords).toBe(rowCount);
    expect(doneJob.data.validCount).toBe(rowCount);
  }, 180000);

  it('6. Exports validation results via Module 006 (.xlsx, .csv, .pdf), enforces permissions & tenant isolation', async () => {
    const userClient = makeClient(userAToken, orgAId);
    const restrictedClient = makeClient(userRestrictedToken, orgAId);
    const orgBClient = makeClient(adminBToken, orgBId);

    // Restricted user without export permission gets 403
    await expect(
      restrictedClient.post(`/validation/jobs/${mainJobId}/export`, {
        format: 'csv',
        statusFilter: 'ALL',
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Cross-tenant Org B cannot read Org A validation job or records
    await expect(
      orgBClient.get(`/validation/jobs/${mainJobId}`),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      orgBClient.post(`/validation/jobs/${mainJobId}/export`, {
        format: 'csv',
        statusFilter: 'ALL',
      }),
    ).rejects.toMatchObject({ status: 404 });

    // Generate CSV, XLSX, PDF exports via Module 006
    for (const fmt of ['csv', 'xlsx', 'pdf'] as const) {
      const expRes = await userClient.post<ExportJobRecord>(
        `/validation/jobs/${mainJobId}/export`,
        {
          format: fmt,
          statusFilter: 'ALL',
          processImmediately: true,
        },
      );
      expect(['QUEUED', 'COMPLETED']).toContain(expRes.data.status);
    }

    const exportsRes = await userClient.get<{ items: ExportJobRecord[] }>(
      `/validation/jobs/${mainJobId}/exports`,
    );
    expect(exportsRes.data.items.length).toBe(3);

    const csvExport = exportsRes.data.items.find((e) => e.format === 'csv')!;
    expect(csvExport.status).toBe('COMPLETED');
    expect(csvExport.rowCount).toBe(6);

    const dlRes = await fetch(
      `${baseUrl}/api/v1/org/files/${csvExport.outputFileId}/download`,
      {
        headers: {
          Authorization: `Bearer ${userAToken}`,
          'X-Organization-Id': orgAId,
        },
      },
    );
    expect(dlRes.status).toBe(200);
    const csvText = await dlRes.text();
    expect(csvText).toContain('Row #,Account Number (Masked)');
    expect(csvText).toContain('******5678');
    // Unmasked digits must never leak into exported CSV
    expect(csvText).not.toContain('0112345678');

    // Cross-tenant Org B cannot download Org A export file
    const crossDl = await fetch(
      `${baseUrl}/api/v1/org/files/${csvExport.outputFileId}/download`,
      {
        headers: {
          Authorization: `Bearer ${adminBToken}`,
          'X-Organization-Id': orgBId,
        },
      },
    );
    expect(crossDl.status).toBe(404);
  }, 20000);

  it('7. Integrates Module 005 approval workflow (submit lock -> rejection unlock -> resubmission -> approval) & Central Update Engine safety', async () => {
    const userClient = makeClient(userAToken, orgAId);
    const adminAClient = makeClient(adminAToken, orgAId);
    const superClient = makeClient(superToken);

    // 7a. Submit mainJobId to Module 005 admin queue
    const subRes = await userClient.post<{
      job: ValidationJobRecord;
      submission: SubmissionDetailBundle;
    }>(`/validation/jobs/${mainJobId}/submit`, {
      title: 'Payroll Validation Final Batch',
    });

    const submissionId = subRes.data.submission.submission.id;
    expect(subRes.data.submission.submission.submissionType).toBe(
      'validation_report',
    );
    expect(subRes.data.submission.submission.status).toBe('SUBMITTED');
    expect(subRes.data.job.linkedSubmissionId).toBe(submissionId);

    // Editing while submitted must be blocked (409)
    const recordsRes = await userClient.get<
      PaginatedResult<ValidationRecordItem>
    >(`/validation/jobs/${mainJobId}/records?page=1&limit=10`);
    const firstRec = recordsRes.data.items[0];
    await expect(
      userClient.patch(`/validation/jobs/${mainJobId}/records/${firstRec.id}`, {
        accountName: 'Blocked While Submitted',
        forceOverride: true,
        reason: 'Should fail',
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Org Admin rejects submission -> editing unlocks cleanly
    await adminAClient.post(`/org/submissions/${submissionId}/reject`, {
      reason: 'Please adjust holder casing on row 1.',
    });

    await userClient.patch(
      `/validation/jobs/${mainJobId}/records/${firstRec.id}`,
      {
        accountName: 'ACME LOGISTICS LTD',
        forceOverride: true,
        reason: 'Updated formatting per Admin feedback',
      },
    );
    await userClient.post(
      `/validation/jobs/${mainJobId}/records/${firstRec.id}/revalidate`,
      {},
    );

    // Resubmit increments submission version to 2
    const resub = await userClient.post<{
      job: ValidationJobRecord;
      submission: SubmissionDetailBundle;
    }>(`/validation/jobs/${mainJobId}/submit`, {
      title: 'Payroll Validation Batch v2',
    });
    expect(resub.data.submission.submission.currentVersion).toBe(2);

    // Org Admin approves -> locks dataset & queues forwarding
    await adminAClient.post(`/org/submissions/${submissionId}/approve`, {
      notes: 'Verified and approved.',
    });

    // Mark forwarding completed so we can cleanly test Central Update Engine validation-job lock
    await db
      .update(submissionForwardingQueue)
      .set({ status: 'SUCCEEDED' })
      .where(eq(submissionForwardingQueue.submissionId, Number(submissionId)));

    // 7b. Central Update Engine: active validation job blocks update installation
    await db
      .update(validationJobs)
      .set({ status: 'VALIDATING' })
      .where(eq(validationJobs.id, Number(mainJobId)));

    const manifest = signModuleUpdateManifest({
      moduleId: 'm2-validation',
      version: '0.7.1',
      minCoreVersion: '0.3.0',
      targetSchemaVersion: 7,
      compatibleApiVersions: ['v1'],
      migrationKeys: ['007_m2_validation_engine_patch'],
      releaseNotes: 'Validation tuning patch',
      issuedAt: new Date().toISOString(),
    });

    await expect(
      superClient.post('/admin/updates/install', manifest),
    ).rejects.toMatchObject({ status: 409 });

    // Restore job to COMPLETED -> install & rollback succeed non-destructively preserving data
    await db
      .update(validationJobs)
      .set({ status: 'COMPLETED' })
      .where(eq(validationJobs.id, Number(mainJobId)));

    const installed = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/install',
      manifest,
    );
    expect(installed.data.installedVersion).toBe('0.7.1');

    const rolledBack = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/rollback',
      {
        moduleId: 'm2-validation',
        reason: 'Rollback test preserving validation jobs and history',
      },
    );
    expect(rolledBack.data.installedVersion).toBe('0.7.0');

    // Data intact after update & rollback
    const intactJob = await userClient.get<ValidationJobRecord>(
      `/validation/jobs/${mainJobId}`,
    );
    expect(intactJob.data.totalRecords).toBe(6);
  }, 25000);
});
