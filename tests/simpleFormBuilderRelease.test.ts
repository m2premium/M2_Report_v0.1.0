import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  auditEvents,
  authSessions,
  collectFormAssignments,
  collectForms,
  collectFormSources,
  collectFormVersions,
  collectRecords,
  collectRepeatEntries,
  collectSyncLogs,
  exportJobs,
  forwardingAttempts,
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
import { M2ApiClient } from '../src/shared/api/client.ts';
import type {
  CollectFormRecord,
  CollectFormReleaseResultItem,
  CollectFormSchema,
  CollectSubmissionRecord,
  SuperAdminCollectTargetOrg,
} from '../src/shared/types/collect.ts';
import type { PaginatedResult } from '../src/shared/types/common.ts';
import type {
  ExportJobRecord,
  Organization,
  StoredFileRecord,
  SubmissionRecord,
} from '../src/shared/types/tenant.ts';

describe('Simple Form Builder, Calculation, Multi-Org Release, Auto-Routing & Anytime Downloads', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const password = 'M2Report#SimpleForm2026';
  const testStorageDir = path.resolve(
    process.cwd(),
    `storage/test-m2-simpleform-${runId}`,
  );

  const superEmail = `sfb-super-${runId}@m2test.local`;
  const adminAEmail = `sfb-admin-a-${runId}@m2test.local`;
  const userAEmail = `sfb-user-a-${runId}@m2test.local`;
  const adminBEmail = `sfb-admin-b-${runId}@m2test.local`;
  const userBEmail = `sfb-user-b-${runId}@m2test.local`;
  const adminCEmail = `sfb-admin-c-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let superToken = '';
  let adminAToken = '';
  let userAToken = '';
  let adminBToken = '';
  let userBToken = '';
  let adminCToken = '';

  let orgAId = '';
  let orgBId = '';
  let orgCId = '';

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
    process.env.VALIDATION_ENCRYPTION_KEY = `test-sfb-key-${runId}`;
    resetServerEnvCacheForTest();

    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '4mb' }));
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
      displayName: 'SFB Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    const adminA = await createLocalUserWithCredentials({
      email: adminAEmail,
      displayName: 'Org A Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    const adminB = await createLocalUserWithCredentials({
      email: adminBEmail,
      displayName: 'Org B Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    const adminC = await createLocalUserWithCredentials({
      email: adminCEmail,
      displayName: 'Org C Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    createdUserIds.push(superUser.id, adminA.id, adminB.id, adminC.id);

    superToken = await loginAs(superEmail);
    const superClient = makeClient(superToken);

    const createOrg = async (
      name: string,
      code: string,
      slug: string,
      contactEmail: string,
      adminEmail: string,
    ) => {
      const res = await superClient.post<{ organization: Organization }>(
        '/organizations',
        {
          name,
          code,
          slug,
          contactEmail,
          contactPhone: '+234 800 000 0000',
          address: '10 Test Way',
          country: 'Nigeria',
          organizationType: 'ngo',
          initialStatus: 'ACTIVE',
          initialAdminEmail: adminEmail,
        },
      );
      createdOrgIds.push(Number(res.data.organization.id));
      return res.data.organization.id;
    };

    orgAId = await createOrg(
      `North Alpha ${runId}`,
      `SFBA-${runId}`,
      `sfb-alpha-${runId}`,
      `alpha-${runId}@m2test.local`,
      adminAEmail,
    );
    orgBId = await createOrg(
      `South Beta ${runId}`,
      `SFBB-${runId}`,
      `sfb-beta-${runId}`,
      `beta-${runId}@m2test.local`,
      adminBEmail,
    );
    orgCId = await createOrg(
      `Excluded Gamma ${runId}`,
      `SFBC-${runId}`,
      `sfb-gamma-${runId}`,
      `gamma-${runId}@m2test.local`,
      adminCEmail,
    );

    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `SFB-PLAN-${runId}`,
      name: 'Simple Form Enterprise',
      description: 'Collect + Storage + Exports',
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
    adminCToken = await loginAs(adminCEmail);

    for (const entry of [
      { orgId: orgAId, token: adminAToken, tag: 'a' },
      { orgId: orgBId, token: adminBToken, tag: 'b' },
      { orgId: orgCId, token: adminCToken, tag: 'c' },
    ]) {
      const c = makeClient(entry.token, entry.orgId);
      const init = await c.post<{
        subscription: { id: string };
        payment: { id: string };
      }>('/org/subscriptions/initiate', {
        planId: Number(planRes.data.id),
        idempotencyKey: `sfb-sub-${entry.tag}-${runId}`,
      });
      await c.post(`/org/payments/${init.data.payment.id}/verify`, {
        simulateOutcome: 'succeeded',
      });
      await superClient.post(
        `/admin/subscriptions/${init.data.subscription.id}/approve`,
        { reason: 'Test setup approval' },
      );
    }

    const addUser = async (
      adminToken: string,
      orgId: string,
      email: string,
      displayName: string,
    ) => {
      const adminClient = makeClient(adminToken, orgId);
      const res = await adminClient.post<{ userId: string }>('/org/users', {
        email,
        displayName,
        password,
        memberRole: 'org_user',
        initialPermissions: [
          'collect:view',
          'collect:create',
          'collect:edit',
          'collect:export',
          'reports:view',
          'reports:export',
        ],
      });
      createdUserIds.push(Number(res.data.userId));
      return loginAs(email);
    };

    userAToken = await addUser(adminAToken, orgAId, userAEmail, 'Org A Collector');
    userBToken = await addUser(adminBToken, orgBId, userBEmail, 'Org B Collector');
  }, 30_000);

  afterAll(async () => {
    delete process.env.VALIDATION_ENCRYPTION_KEY;
    resetServerEnvCacheForTest();

    await new Promise<void>((resolve) =>
      appServer ? appServer.close(() => resolve()) : resolve(),
    );

    if (createdOrgIds.length > 0) {
      await db
        .delete(collectSyncLogs)
        .where(inArray(collectSyncLogs.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectRepeatEntries)
        .where(inArray(collectRepeatEntries.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectRecords)
        .where(inArray(collectRecords.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectFormAssignments)
        .where(inArray(collectFormAssignments.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectFormVersions)
        .where(inArray(collectFormVersions.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectForms)
        .where(inArray(collectForms.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(collectFormSources)
        .where(inArray(collectFormSources.organizationId, createdOrgIds))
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
        .delete(forwardingAttempts)
        .where(inArray(forwardingAttempts.organizationId, createdOrgIds))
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
      .where(eq(moduleUpdateHistory.moduleId, 'm2-collect'))
      .catch(() => undefined);
    await db
      .delete(moduleRegistryStates)
      .where(eq(moduleRegistryStates.moduleId, 'm2-collect'))
      .catch(() => undefined);

    await fsp.rm(testStorageDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it('allows Super Admin to build mixed-type/calculation sections, release to selected orgs, auto-route filled reports to Org Admin + dedicated storage, and download anytime', async () => {
    const superClient = makeClient(superToken);

    // 1. Super Admin lists active organizations WITHOUT X-Organization-Id
    const orgsRes = await superClient.get<{
      items: SuperAdminCollectTargetOrg[];
    }>('/collect/admin/organizations');
    expect(Array.isArray(orgsRes.data.items)).toBe(true);
    const listedIds = orgsRes.data.items.map((o) => o.id);
    expect(listedIds).toContain(orgAId);
    expect(listedIds).toContain(orgBId);
    expect(listedIds).toContain(orgCId);

    // Non-super-admin cannot call /collect/admin/organizations
    await expect(
      makeClient(adminAToken, orgAId).get('/collect/admin/organizations'),
    ).rejects.toMatchObject({ status: 403 });

    // 2. Build a simple form with Text, Number, Calculation (sum & chained multiply), Date, Choice + Section header
    const schema: CollectFormSchema = {
      schemaFormatVersion: 1,
      title: 'Daily Distribution Report',
      description: 'Simple field form with automatic calculations',
      nodes: [
        {
          kind: 'question',
          id: 'q_facility',
          name: 'facility_name',
          label: 'Facility Name',
          type: 'text',
          validation: { required: true },
        },
        {
          kind: 'question',
          id: 'q_visit_date',
          name: 'visit_date',
          label: 'Visit Date',
          type: 'date',
          validation: { required: true },
        },
        {
          kind: 'section',
          id: 'sec_beneficiaries',
          name: 'beneficiary_counts',
          label: 'Beneficiary Counts',
          children: [
            {
              kind: 'question',
              id: 'q_male',
              name: 'male_count',
              label: 'Male Count',
              type: 'number',
              validation: { required: true },
            },
            {
              kind: 'question',
              id: 'q_female',
              name: 'female_count',
              label: 'Female Count',
              type: 'number',
              validation: { required: true },
            },
            {
              kind: 'question',
              id: 'q_total',
              name: 'total_people',
              label: 'Total People',
              type: 'calculation',
              calculation: {
                operation: 'sum',
                sourceFieldNames: ['male_count', 'female_count'],
                decimalPlaces: 2,
              },
            },
            {
              kind: 'question',
              id: 'q_kits_each',
              name: 'kits_per_person',
              label: 'Kits Per Person',
              type: 'number',
              validation: { required: true },
            },
            {
              kind: 'question',
              id: 'q_total_kits',
              name: 'total_kits',
              label: 'Total Kits Distributed',
              type: 'calculation',
              calculation: {
                operation: 'multiply',
                sourceFieldNames: ['total_people', 'kits_per_person'],
                decimalPlaces: 2,
              },
            },
            {
              kind: 'question',
              id: 'q_status',
              name: 'stock_status',
              label: 'Stock Status',
              type: 'select_one',
              options: [
                { value: 'sufficient', label: 'Sufficient' },
                { value: 'low', label: 'Low Stock' },
              ],
            },
          ],
        },
      ],
    };

    // 3. Super Admin releases form ONLY to Org A and Org B (NOT Org C)
    const releaseRes = await superClient.post<{
      totalOrganizations: number;
      released: CollectFormReleaseResultItem[];
    }>('/collect/admin/release-form', {
      title: 'Daily Distribution Report',
      description: 'Released by Super Admin',
      schema,
      versionLabel: 'v1.0',
      changelog: 'Initial release to North Alpha & South Beta',
      assignToAllOrgUsers: true,
      targetOrganizationIds: [Number(orgAId), Number(orgBId)],
    });

    expect(releaseRes.data.totalOrganizations).toBe(2);
    const orgARelease = releaseRes.data.released.find(
      (r) => r.organizationId === orgAId,
    );
    const orgBRelease = releaseRes.data.released.find(
      (r) => r.organizationId === orgBId,
    );
    expect(orgARelease).toBeTruthy();
    expect(orgBRelease).toBeTruthy();

    // 4. Verify Org A & Org B users see the released form; Org C admin does NOT
    const userAClient = makeClient(userAToken, orgAId);
    const userBClient = makeClient(userBToken, orgBId);
    const adminCClient = makeClient(adminCToken, orgCId);

    const formsA = await userAClient.get<{ items: CollectFormRecord[] }>(
      '/collect/forms',
    );
    const formsB = await userBClient.get<{ items: CollectFormRecord[] }>(
      '/collect/forms',
    );
    const formsC = await adminCClient.get<{ items: CollectFormRecord[] }>(
      '/collect/forms',
    );

    const formInA = formsA.data.items.find(
      (f) => f.id === orgARelease!.formId,
    );
    const formInB = formsB.data.items.find(
      (f) => f.id === orgBRelease!.formId,
    );
    expect(formInA?.title).toBe('Daily Distribution Report');
    expect(formInB?.title).toBe('Daily Distribution Report');
    expect(
      formsC.data.items.some((f) => f.title === 'Daily Distribution Report'),
    ).toBe(false);

    // 5. Org A user submits a filled report with autoSubmitToAdmin: true (intentionally sending wrong stale calc values so server recomputes!)
    const clientSubId = `sub_${crypto.randomUUID()}`;
    const syncRes = await userAClient.post<{
      outcome: string;
      record: CollectSubmissionRecord;
      autoSubmittedSubmissionId: string | null;
      archivedStorageFile: StoredFileRecord | null;
      storageArchiveError: string | null;
    }>('/collect/records/sync', {
      formId: Number(orgARelease!.formId),
      formVersionId: Number(formInA!.latestVersionId),
      clientSubmissionId: clientSubId,
      idempotencyKey: `idem_${clientSubId}`,
      title: 'Kano Primary Health Center',
      rootAnswers: {
        facility_name: 'Kano Primary Health Center',
        visit_date: '2026-12-16',
        male_count: 12,
        female_count: 18,
        total_people: 999, // intentionally stale -> server must recompute 30!
        kits_per_person: 2,
        total_kits: 1, // intentionally stale -> server must recompute 60!
        stock_status: 'sufficient',
      },
      repeatEntries: [],
      attachments: [],
      gps: {
        latitude: 12.0022,
        longitude: 8.5919,
        accuracyMeters: 10,
        status: 'captured',
        capturedAt: new Date().toISOString(),
      },
      autoSubmitToAdmin: true,
    });

    expect(syncRes.data.outcome).toBe('SYNCED');
    expect(syncRes.data.record.rootAnswers.total_people).toBe(30);
    expect(syncRes.data.record.rootAnswers.total_kits).toBe(60);
    expect(syncRes.data.record.approvalStatus).toBe('SUBMITTED');
    expect(syncRes.data.autoSubmittedSubmissionId).toBeTruthy();
    expect(syncRes.data.storageArchiveError).toBeNull();
    expect(syncRes.data.archivedStorageFile).toBeTruthy();
    expect(syncRes.data.archivedStorageFile!.sourceModuleId).toBe('m2-collect');
    expect(syncRes.data.archivedStorageFile!.safeName).toMatch(/\.csv$/);

    // 6. Verify Org A Admin sees the submission in Org A Admin queue & notification was created
    const adminAClient = makeClient(adminAToken, orgAId);
    const submissionsRes = await adminAClient.get<
      PaginatedResult<SubmissionRecord>
    >('/org/submissions/queue?page=1&limit=20');
    const matchedSubmission = submissionsRes.data.items.find(
      (s) => s.id === syncRes.data.autoSubmittedSubmissionId,
    );
    expect(matchedSubmission).toBeTruthy();
    expect(matchedSubmission!.status).toBe('SUBMITTED');

    const notifications = await db
      .select()
      .from(workflowNotifications)
      .where(
        eq(
          workflowNotifications.submissionId,
          Number(syncRes.data.autoSubmittedSubmissionId),
        ),
      );
    expect(notifications.length).toBeGreaterThanOrEqual(1);

    // 7. Verify Org A dedicated storage contains the archived CSV report with readable columns and totals
    const filesRes = await adminAClient.get<{
      files: PaginatedResult<StoredFileRecord>;
    }>('/org/files?page=1&limit=20');
    const archivedFile = filesRes.data.files.items.find(
      (f) => f.id === syncRes.data.archivedStorageFile!.id,
    );
    expect(archivedFile).toBeTruthy();

    const csvArchiveDownload = await adminAClient.downloadBlob(
      `/org/files/${archivedFile!.id}/download`,
    );
    const archivedCsvText = await csvArchiveDownload.blob.text();
    expect(archivedCsvText).toContain('Facility Name');
    expect(archivedCsvText).toContain('Kano Primary Health Center');
    expect(archivedCsvText).toContain('Total People');
    expect(archivedCsvText).toContain('30');
    expect(archivedCsvText).toContain('Total Kits Distributed');
    expect(archivedCsvText).toContain('60');

    // 8. Verify cross-tenant isolation: Org C Admin cannot see or download Org A's archived file or record
    await expect(
      adminCClient.get(`/collect/forms/${orgARelease!.formId}`),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      adminCClient.downloadBlob(`/org/files/${archivedFile!.id}/download`),
    ).rejects.toMatchObject({ status: 404 });

    // 9. Verify Org A Admin can download Excel (.xlsx), CSV (.csv), and PDF (.pdf) anytime
    const xlsxJob = await adminAClient.post<ExportJobRecord>('/collect/exports', {
      format: 'xlsx',
      formId: Number(orgARelease!.formId),
      processImmediately: true,
    });
    expect(xlsxJob.data.status).toBe('COMPLETED');
    const xlsxBlob = await adminAClient.downloadBlob(
      `/org/exports/${xlsxJob.data.id}/download`,
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await xlsxBlob.blob.arrayBuffer());
    const recordsSheet = wb.getWorksheet('Records');
    expect(recordsSheet).toBeTruthy();
    const headerValues = recordsSheet!.getRow(1).values as Array<string | null>;
    expect(headerValues.join('|')).toContain('Beneficiary Counts - Total People');
    expect(headerValues.join('|')).toContain(
      'Beneficiary Counts - Total Kits Distributed',
    );
    const firstRowValues = recordsSheet!.getRow(2).values as Array<
      string | number | null
    >;
    expect(firstRowValues).toContain('Kano Primary Health Center');
    expect(firstRowValues).toContain(30);
    expect(firstRowValues).toContain(60);

    const csvJob = await adminAClient.post<ExportJobRecord>('/collect/exports', {
      format: 'csv',
      formId: Number(orgARelease!.formId),
      processImmediately: true,
    });
    expect(csvJob.data.status).toBe('COMPLETED');
    const csvBlob = await adminAClient.downloadBlob(
      `/org/exports/${csvJob.data.id}/download`,
    );
    const exportedCsv = await csvBlob.blob.text();
    expect(exportedCsv).toContain('Beneficiary Counts - Total People');
    expect(exportedCsv).toContain('Kano Primary Health Center');

    const pdfJob = await adminAClient.post<ExportJobRecord>('/collect/exports', {
      format: 'pdf',
      formId: Number(orgARelease!.formId),
      processImmediately: true,
    });
    expect(pdfJob.data.status).toBe('COMPLETED');
    const pdfBlob = await adminAClient.downloadBlob(
      `/org/exports/${pdfJob.data.id}/download`,
    );
    const pdfBytes = Buffer.from(await pdfBlob.blob.arrayBuffer());
    expect(pdfBytes.subarray(0, 4).toString('utf8')).toBe('%PDF');
  }, 40_000);
});
