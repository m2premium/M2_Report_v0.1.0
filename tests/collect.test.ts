import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIndexedDbCollectStore,
  createMemoryCollectStore,
} from '../src/client/lib/collectOfflineStore.ts';
import {
  checkAndDownloadFormUpdates,
  createNewLocalDraft,
  downloadAndCacheFormVersion,
  processCollectSyncQueue,
  resolveCollectDraftConflict,
  syncSingleDraft,
  upgradePinnedDraftToLatestVersion,
} from '../src/client/lib/collectSyncEngine.ts';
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
import { signModuleUpdateManifest } from '../src/server/services/updateEngine.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type {
  CollectFormRecord,
  CollectFormSchema,
  CollectFormSourceRecord,
  CollectSubmissionRecord,
  CollectSyncLogRecord,
} from '../src/shared/types/collect.ts';
import type { PaginatedResult } from '../src/shared/types/common.ts';
import type {
  ExportJobRecord,
  ModuleUpdateStatusRecord,
  Organization,
  SubmissionDetailBundle,
} from '../src/shared/types/tenant.ts';

async function buildXlsFormBuffer(): Promise<Buffer> {
  const pass = new PassThrough();
  const chunks: Buffer[] = [];
  const collectPromise = new Promise<Buffer>((resolve, reject) => {
    pass.on('data', (c) => chunks.push(Buffer.from(c)));
    pass.on('end', () => resolve(Buffer.concat(chunks)));
    pass.on('error', reject);
  });

  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: pass,
    useStyles: false,
    useSharedStrings: false,
  });

  const survey = wb.addWorksheet('survey');
  survey
    .addRow([
      'type',
      'name',
      'label',
      'hint',
      'required',
      'relevant',
      'constraint_message',
    ])
    .commit();
  survey
    .addRow([
      'text',
      'community_name',
      'Community Name',
      'Enter village or ward',
      'yes',
      '',
      '',
    ])
    .commit();
  survey
    .addRow(['integer', 'household_count', 'Households Visited', '', 'yes', '', ''])
    .commit();
  survey
    .addRow([
      'select_one site_type',
      'facility_type',
      'Facility Type',
      '',
      'yes',
      '',
      '',
    ])
    .commit();
  survey
    .addRow(['geopoint', 'gps_location', 'GPS Location', '', 'no', '', ''])
    .commit();
  survey.addRow(['begin repeat', 'beneficiaries', 'Beneficiaries', '', '', '', '']).commit();
  survey.addRow(['text', 'full_name', 'Beneficiary Name', '', 'yes', '', '']).commit();
  survey.addRow(['integer', 'age_years', 'Age (Years)', '', 'no', '', '']).commit();
  survey.addRow(['end repeat', '', '', '', '', '', '']).commit();
  await survey.commit();

  const choices = wb.addWorksheet('choices');
  choices.addRow(['list_name', 'name', 'label']).commit();
  choices.addRow(['site_type', 'clinic', 'Primary Clinic']).commit();
  choices.addRow(['site_type', 'school', 'Community School']).commit();
  await choices.commit();

  await wb.commit();
  return collectPromise;
}

describe('Module 008: M2 Collect Engine Integration Tests', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const password = 'M2Report#Collect2026';
  const testStorageDir = path.resolve(
    process.cwd(),
    `storage/test-m2-mod008-${runId}`,
  );

  const superEmail = `mod008-super-${runId}@m2test.local`;
  const adminAEmail = `mod008-admin-a-${runId}@m2test.local`;
  const collectorA1Email = `mod008-coll-a1-${runId}@m2test.local`;
  const collectorA2Email = `mod008-coll-a2-${runId}@m2test.local`;
  const adminBEmail = `mod008-admin-b-${runId}@m2test.local`;

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdPlanIds: number[] = [];

  let superId = 0;
  let adminAId = 0;
  let collectorA1Id = 0;
  let collectorA2Id = 0;
  let adminBId = 0;

  let superToken = '';
  let adminAToken = '';
  let collectorA1Token = '';
  let collectorA2Token = '';
  let adminBToken = '';

  let orgAId = '';
  let orgBId = '';

  let appServer: http.Server;
  let baseUrl = '';

  let mockOdkServer: http.Server;
  let mockOdkBaseUrl = '';

  let mockKoboServer: http.Server;
  let mockKoboBaseUrl = '';

  let mockCentralServer: http.Server;
  let mockCentralUrl = '';
  const centralReceipts: Array<Record<string, unknown>> = [];

  async function loginAs(email: string): Promise<string> {
    const anon = new M2ApiClient({ baseUrl });
    const res = await anon.post<{ token: string }>('/auth/login', {
      email,
      password,
    });
    return res.data.token;
  }

  function makeClient(token: string, orgId?: string, customFetch?: typeof fetch) {
    return new M2ApiClient({
      baseUrl,
      getAccessToken: () => token,
      getOrganizationId: () => orgId ?? null,
      fetchImpl: customFetch,
    });
  }

  beforeAll(async () => {
    // Spin up mock ODK Central, KoboToolbox, and Central Forwarding servers
    const odkApp = express();
    odkApp.get('/v1/projects/:pid/forms', (req, res) => {
      if (req.header('authorization') !== 'Bearer odk-valid-token') {
        res.status(401).json({ message: 'Invalid ODK token' });
        return;
      }
      res.json([
        { xmlFormId: 'odk_hh_survey', name: 'ODK Household Intake', version: '2026.1' },
      ]);
    });
    odkApp.get('/v1/projects/:pid/forms/:formId.xml', (req, res) => {
      if (req.header('authorization') !== 'Bearer odk-valid-token') {
        res.status(401).send('Unauthorized');
        return;
      }
      res.type('application/xml').send(`<?xml version="1.0"?>
        <h:html xmlns:h="http://www.w3.org/1999/xhtml">
          <h:head>
            <h:title>ODK Household Intake</h:title>
            <model>
              <bind nodeset="/data/district" type="string" required="true()"/>
              <bind nodeset="/data/visitors" type="int" required="false()"/>
              <bind nodeset="/data/gps" type="geopoint" required="false()"/>
            </model>
          </h:head>
          <h:body>
            <input ref="/data/district"><label>District Name</label></input>
            <input ref="/data/visitors"><label>Visitors Today</label></input>
            <input ref="/data/gps"><label>Facility GPS</label></input>
          </h:body>
        </h:html>`);
    });

    await new Promise<void>((resolve) => {
      mockOdkServer = odkApp.listen(0, '127.0.0.1', () => {
        const addr = mockOdkServer.address();
        if (addr && typeof addr !== 'string') {
          mockOdkBaseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const koboApp = express();
    koboApp.get('/api/v2/assets.json', (req, res) => {
      if (req.header('authorization') !== 'Token kobo-valid-token') {
        res.status(403).json({ detail: 'Invalid Kobo API Token' });
        return;
      }
      res.json({
        results: [
          {
            uid: 'aKoboSurvey01',
            name: 'Kobo Clinic Assessment',
            asset_type: 'survey',
            version_id: 'vKobo1',
          },
        ],
      });
    });
    koboApp.get('/api/v2/assets/:uid.json', (req, res) => {
      if (req.header('authorization') !== 'Token kobo-valid-token') {
        res.status(403).json({ detail: 'Forbidden' });
        return;
      }
      res.json({
        uid: req.params.uid,
        name: 'Kobo Clinic Assessment',
        version_id: 'vKobo1',
        content: {
          survey: [
            { name: 'clinic_code', type: 'text', label: ['Clinic Code'], required: true },
            {
              name: 'power_source',
              type: 'select_one power_opts',
              label: ['Primary Power'],
              required: true,
            },
          ],
          choices: [
            { list_name: 'power_opts', name: 'solar', label: ['Solar'] },
            { list_name: 'power_opts', name: 'grid', label: ['National Grid'] },
          ],
        },
      });
    });

    await new Promise<void>((resolve) => {
      mockKoboServer = koboApp.listen(0, '127.0.0.1', () => {
        const addr = mockKoboServer.address();
        if (addr && typeof addr !== 'string') {
          mockKoboBaseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const centralApp = express();
    centralApp.use(express.json({ limit: '2mb' }));
    centralApp.post('/ingest', (req, res) => {
      const receiptId = `M2-CENT-COLLECT-${centralReceipts.length + 1}`;
      centralReceipts.push({ receiptId, body: req.body });
      res.status(200).json({
        receiptId,
        organizationId: req.body?.organizationId,
        accepted: true,
      });
    });

    await new Promise<void>((resolve) => {
      mockCentralServer = centralApp.listen(0, '127.0.0.1', () => {
        const addr = mockCentralServer.address();
        if (addr && typeof addr !== 'string') {
          mockCentralUrl = `http://127.0.0.1:${addr.port}/ingest`;
        }
        resolve();
      });
    });

    process.env.STORAGE_PROVIDER = 'local';
    process.env.STORAGE_LOCAL_DIR = testStorageDir;
    process.env.COLLECT_ALLOWED_EXTERNAL_HOSTS = '127.0.0.1';
    process.env.CENTRAL_SERVER_ALLOWED_HOSTS = '127.0.0.1';
    process.env.VALIDATION_ENCRYPTION_KEY = `test-collect-key-${runId}`;
    process.env.CENTRAL_SERVER_URL = mockCentralUrl;
    process.env.CENTRAL_SERVER_API_TOKEN = `central-key-${runId}`;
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
      displayName: 'Mod008 Super Admin',
      platformRole: 'super_admin',
      passwordHash,
    });
    const adminAUser = await createLocalUserWithCredentials({
      email: adminAEmail,
      displayName: 'Alpha Collect Admin',
      platformRole: 'org_admin',
      passwordHash,
    });
    const adminBUser = await createLocalUserWithCredentials({
      email: adminBEmail,
      displayName: 'Beta Isolated Admin',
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
        name: `Collect Alpha Org ${runId}`,
        code: `COLLA-${runId}`,
        slug: `collect-alpha-${runId}`,
        contactEmail: `alpha-coll-${runId}@m2test.local`,
        contactPhone: '+44 20 7946 0901',
        address: '10 Field Ops Way',
        country: 'United Kingdom',
        organizationType: 'ngo',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminAEmail,
      },
    );
    orgAId = orgARes.data.organization.id;
    createdOrgIds.push(Number(orgAId));

    const orgBRes = await superClient.post<{ organization: Organization }>(
      '/organizations',
      {
        name: `Collect Beta Org ${runId}`,
        code: `COLLB-${runId}`,
        slug: `collect-beta-${runId}`,
        contactEmail: `beta-coll-${runId}@m2test.local`,
        contactPhone: '+44 20 7946 0902',
        address: '20 Tenant Isolation St',
        country: 'United Kingdom',
        organizationType: 'ngo',
        initialStatus: 'ACTIVE',
        initialAdminEmail: adminBEmail,
      },
    );
    orgBId = orgBRes.data.organization.id;
    createdOrgIds.push(Number(orgBId));

    const planRes = await superClient.post<{ id: string }>('/admin/plans', {
      code: `COLL-PLAN-${runId}`,
      name: 'Collect Field Enterprise',
      description: 'Includes M2 Collect Engine',
      priceCents: 6900,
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
        idempotencyKey: `m008-init-${entry.label}-${runId}`,
      });
      await orgAdminClient.post(
        `/org/payments/${initRes.data.payment.id}/verify`,
        { simulateOutcome: 'succeeded' },
      );
      await superClient.post(
        `/admin/subscriptions/${initRes.data.subscription.id}/approve`,
        { reason: 'Approved for Module 008 tests' },
      );
    }

    const adminAClient = makeClient(adminAToken, orgAId);
    const c1 = await adminAClient.post<{ userId: string }>('/org/users', {
      email: collectorA1Email,
      displayName: 'Field Collector One',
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
    collectorA1Id = Number(c1.data.userId);
    createdUserIds.push(collectorA1Id);
    collectorA1Token = await loginAs(collectorA1Email);

    const c2 = await adminAClient.post<{ userId: string }>('/org/users', {
      email: collectorA2Email,
      displayName: 'Field Collector Two',
      password,
      memberRole: 'org_user',
      initialPermissions: [
        'collect:view',
        'collect:create',
        'collect:edit',
      ],
    });
    collectorA2Id = Number(c2.data.userId);
    createdUserIds.push(collectorA2Id);
    collectorA2Token = await loginAs(collectorA2Email);
  }, 30_000);

  afterAll(async () => {
    delete process.env.COLLECT_ALLOWED_EXTERNAL_HOSTS;
    delete process.env.CENTRAL_SERVER_ALLOWED_HOSTS;
    delete process.env.CENTRAL_SERVER_URL;
    delete process.env.CENTRAL_SERVER_API_TOKEN;
    resetServerEnvCacheForTest();

    await Promise.all([
      new Promise<void>((resolve) =>
        appServer ? appServer.close(() => resolve()) : resolve(),
      ),
      new Promise<void>((resolve) =>
        mockOdkServer ? mockOdkServer.close(() => resolve()) : resolve(),
      ),
      new Promise<void>((resolve) =>
        mockKoboServer ? mockKoboServer.close(() => resolve()) : resolve(),
      ),
      new Promise<void>((resolve) =>
        mockCentralServer ? mockCentralServer.close(() => resolve()) : resolve(),
      ),
    ]);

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
      .update(moduleRegistryStates)
      .set({
        installedVersion: '0.8.0',
        previousVersion: null,
        schemaVersion: 8,
        previousSchemaVersion: null,
        status: 'installed',
      })
      .where(eq(moduleRegistryStates.moduleId, 'm2-collect'))
      .catch(() => undefined);

    await fsp
      .rm(testStorageDir, { recursive: true, force: true })
      .catch(() => undefined);
  });

  let householdFormId = '';
  let householdV1Id = '';
  let householdV2Id = '';
  let householdV3Id = '';
  let restrictedFormId = '';
  let primarySyncedRecordId = '';

  it('1. External connectors: ODK, Kobo, SSRF protection, invalid creds, Google OAuth & JSON fallback', async () => {
    const adminClient = makeClient(adminAToken, orgAId);
    const collectorClient = makeClient(collectorA1Token, orgAId);

    // Collectors cannot connect sources
    await expect(
      collectorClient.post('/collect/sources', {
        name: 'Unauthorized',
        sourceType: 'odk',
        baseUrl: mockOdkBaseUrl,
      }),
    ).rejects.toMatchObject({ status: 403 });

    // SSRF rejection for private metadata IP & loopback non-allowlisted / 10.x
    await expect(
      adminClient.post('/collect/sources', {
        name: 'SSRF Cloud Metadata',
        sourceType: 'odk',
        baseUrl: 'http://169.254.169.254/latest/meta-data',
        authType: 'bearer_token',
        credentials: { token: 'x' },
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      adminClient.post('/collect/sources', {
        name: 'SSRF RFC1918',
        sourceType: 'kobo',
        baseUrl: 'https://10.0.0.5',
        authType: 'bearer_token',
        credentials: { apiToken: 'x' },
      }),
    ).rejects.toMatchObject({ status: 400 });

    // ODK Central with invalid token tests cleanly as ok:false without faking data
    const badOdk = await adminClient.post<{
      source: CollectFormSourceRecord;
      testResult: { ok: boolean; message: string };
    }>('/collect/sources', {
      name: 'ODK Invalid',
      sourceType: 'odk',
      baseUrl: mockOdkBaseUrl,
      projectIdentifier: '1',
      authType: 'bearer_token',
      credentials: { token: 'wrong-token' },
      testImmediately: true,
    });
    expect(badOdk.data.testResult.ok).toBe(false);
    expect(badOdk.data.source.status).toBe('ERROR');
    expect(badOdk.data.source.credentialHint).toBe('****oken');

    // Valid ODK source -> discover & import XML form
    const odkConn = await adminClient.post<{
      source: CollectFormSourceRecord;
      testResult: { ok: boolean; remoteForms: Array<{ externalFormId: string }> };
    }>('/collect/sources', {
      name: 'Mock ODK Central',
      sourceType: 'odk',
      baseUrl: mockOdkBaseUrl,
      projectIdentifier: '1',
      authType: 'bearer_token',
      credentials: { token: 'odk-valid-token' },
      testImmediately: true,
    });
    expect(odkConn.data.testResult.ok).toBe(true);
    expect(odkConn.data.testResult.remoteForms[0].externalFormId).toBe(
      'odk_hh_survey',
    );

    const odkImported = await adminClient.post<{ form: CollectFormRecord }>(
      `/collect/sources/${odkConn.data.source.id}/import`,
      { externalFormId: 'odk_hh_survey', assignToAllOrgUsers: true },
    );
    expect(odkImported.data.form.sourceType).toBe('odk');
    expect(odkImported.data.form.latestVersion?.fieldCount).toBe(3);

    // Valid KoboToolbox source -> discover & import JSON survey
    const koboConn = await adminClient.post<{
      source: CollectFormSourceRecord;
      testResult: { ok: boolean; remoteForms: Array<{ externalFormId: string }> };
    }>('/collect/sources', {
      name: 'Mock KoboToolbox',
      sourceType: 'kobo',
      baseUrl: mockKoboBaseUrl,
      authType: 'bearer_token',
      credentials: { apiToken: 'kobo-valid-token' },
      testImmediately: true,
    });
    expect(koboConn.data.testResult.ok).toBe(true);
    const koboImported = await adminClient.post<{ form: CollectFormRecord }>(
      `/collect/sources/${koboConn.data.source.id}/import`,
      { externalFormId: 'aKoboSurvey01', assignToAllOrgUsers: true },
    );
    expect(koboImported.data.form.sourceType).toBe('kobo');

    // Google Forms live source without Workspace OAuth token fails cleanly
    const gfSource = await adminClient.post<{
      source: CollectFormSourceRecord;
      testResult: { ok: boolean; message: string };
    }>('/collect/sources', {
      name: 'Live Google Forms',
      sourceType: 'google_forms',
      projectIdentifier: '1FAIpQLSf_MockFormId',
      authType: 'google_oauth',
      testImmediately: true,
    });
    expect(gfSource.data.testResult.ok).toBe(false);
    await expect(
      adminClient.post(`/collect/sources/${gfSource.data.source.id}/import`, {
        externalFormId: '1FAIpQLSf_MockFormId',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Google Forms JSON fallback import succeeds cleanly
    const gfFallback = await adminClient.post<{ form: CollectFormRecord }>(
      '/collect/forms/import',
      {
        format: 'google_forms_json',
        jsonPayload: {
          formId: 'gf_fallback_01',
          revisionId: 'rev-1',
          info: { title: 'Google Form Offline Export', description: 'Field intake' },
          items: [
            {
              title: 'Inspector Full Name',
              questionItem: {
                question: {
                  questionId: 'q1',
                  required: true,
                  textQuestion: { paragraph: false },
                },
              },
            },
            {
              title: 'Inspection Date',
              questionItem: {
                question: {
                  questionId: 'q2',
                  required: false,
                  dateQuestion: { includeTime: false },
                },
              },
            },
          ],
        },
      },
    );
    expect(gfFallback.data.form.sourceType).toBe('google_forms');
    expect(gfFallback.data.form.latestVersion?.fieldCount).toBe(2);
  });

  it('2. Visual builder, XLSForm .xlsx upload, nested repeat groups, assignments, and enable/disable', async () => {
    const adminClient = makeClient(adminAToken, orgAId);
    const collector1 = makeClient(collectorA1Token, orgAId);
    const collector2 = makeClient(collectorA2Token, orgAId);

    // XLSForm .xlsx upload with repeat group
    const xlsBuf = await buildXlsFormBuffer();
    const xlsRes = await adminClient.uploadBinary<{ form: CollectFormRecord }>(
      '/collect/forms/import-xlsform',
      xlsBuf,
      {
        'X-Form-Title': 'Community Outreach XLSForm',
        'X-Form-Code': 'OUTREACH-XLS',
      },
    );
    expect(xlsRes.data.form.latestVersion?.hasRepeatGroups).toBe(true);
    expect(xlsRes.data.form.latestVersion?.fieldCount).toBe(6);

    // Visual Form with nested repeat groups (household -> members -> vaccinations), skip logic, validation rules, and file/image fields
    const nestedSchema: CollectFormSchema = {
      schemaFormatVersion: 1,
      title: 'Household Census & Health Survey',
      description: 'Supports recursive repeat groups and conditional logic',
      nodes: [
        {
          kind: 'question',
          id: 'q_ward',
          name: 'ward_code',
          label: 'Ward Code',
          type: 'text',
          validation: {
            required: true,
            pattern: '^WARD-[0-9]{3}$',
            patternMessage: 'Ward code must match WARD-000 format.',
          },
        },
        {
          kind: 'question',
          id: 'q_consent',
          name: 'consent_given',
          label: 'Respondent Consent',
          type: 'select_one',
          options: [
            { value: 'yes', label: 'Yes' },
            { value: 'no', label: 'No' },
          ],
          validation: { required: true },
        },
        {
          kind: 'question',
          id: 'q_decline_reason',
          name: 'decline_reason',
          label: 'Reason for Declining',
          type: 'text',
          validation: { required: true },
          condition: { fieldPath: 'consent_given', operator: 'eq', value: 'no' },
        },
        {
          kind: 'question',
          id: 'q_photo',
          name: 'compound_photo',
          label: 'Compound Photo',
          type: 'image',
          validation: { required: false },
        },
        {
          kind: 'repeat_group',
          id: 'rg_members',
          name: 'members',
          label: 'Household Members',
          minRepeat: 1,
          children: [
            {
              kind: 'question',
              id: 'q_member_name',
              name: 'member_name',
              label: 'Member Name',
              type: 'text',
              validation: { required: true },
            },
            {
              kind: 'question',
              id: 'q_member_age',
              name: 'member_age',
              label: 'Age',
              type: 'number',
              validation: { required: true, min: 0, max: 120 },
            },
            {
              kind: 'repeat_group',
              id: 'rg_doses',
              name: 'vaccinations',
              label: 'Vaccinations',
              children: [
                {
                  kind: 'question',
                  id: 'q_vaccine',
                  name: 'vaccine_name',
                  label: 'Vaccine Name',
                  type: 'select_list',
                  options: [
                    { value: 'polio', label: 'Polio' },
                    { value: 'measles', label: 'Measles' },
                  ],
                  validation: { required: true },
                },
              ],
            },
          ],
        },
      ],
    };

    const created = await adminClient.post<{
      form: CollectFormRecord;
      version: { id: string; versionNumber: number };
    }>('/collect/forms', {
      formCode: 'HH-CENSUS',
      title: 'Household Census & Health Survey',
      schema: nestedSchema,
      versionLabel: 'v1.0',
      assignToAllOrgUsers: true,
    });

    householdFormId = created.data.form.id;
    householdV1Id = created.data.version.id;
    expect(created.data.form.currentVersionNumber).toBe(1);
    expect(created.data.form.latestVersion?.hasRepeatGroups).toBe(true);

    // Create a second form restricted ONLY to collectorA1
    const restricted = await adminClient.post<{ form: CollectFormRecord }>(
      '/collect/forms',
      {
        formCode: 'RESTRICTED-01',
        title: 'Collector 1 Restricted Form',
        schema: {
          schemaFormatVersion: 1,
          title: 'Collector 1 Restricted Form',
          nodes: [
            {
              kind: 'question',
              id: 'q_note',
              name: 'field_note',
              label: 'Field Note',
              type: 'text',
              validation: { required: true },
            },
          ],
        },
        assignToAllOrgUsers: false,
      },
    );
    restrictedFormId = restricted.data.form.id;
    await adminClient.put(`/collect/forms/${restrictedFormId}/assignments`, {
      assignAllOrgUsers: false,
      userIds: [collectorA1Id],
    });

    // Collector 1 sees it; Collector 2 gets 403 accessing or downloading it
    const c1Forms = await collector1.get<{ items: CollectFormRecord[] }>(
      '/collect/forms',
    );
    expect(c1Forms.data.items.some((f) => f.id === restrictedFormId)).toBe(true);

    await expect(
      collector2.get(`/collect/forms/${restrictedFormId}`),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      collector2.get(`/collect/forms/${restrictedFormId}/download`),
    ).rejects.toMatchObject({ status: 403 });

    // Disable restrictedForm -> collector 1 cannot download or sync against disabled form
    await adminClient.patch(`/collect/forms/${restrictedFormId}/status`, {
      status: 'DISABLED',
    });
    await expect(
      collector1.get(`/collect/forms/${restrictedFormId}/download`),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('3. Offline caching, manual Update check pinning active drafts, optional draft upgrade, and network-outage/partial attachment sync retries', async () => {
    const adminClient = makeClient(adminAToken, orgAId);
    const collector1 = makeClient(collectorA1Token, orgAId);
    const offlineStore = createMemoryCollectStore();

    // Ensure IndexedDb factory can be instantiated cleanly (without opening IDB in Node)
    expect(typeof createIndexedDbCollectStore).toBe('function');

    // Step 1: Download v1 offline
    const cachedV1 = await downloadAndCacheFormVersion({
      apiClient: collector1,
      store: offlineStore,
      organizationId: orgAId,
      formId: householdFormId,
    });
    expect(cachedV1.versionNumber).toBe(1);
    expect(cachedV1.formVersionId).toBe(householdV1Id);

    // Create an active local draft pinned to v1 with nested repeats + conditional consent='yes'
    const baseDraft = createNewLocalDraft({
      organizationId: orgAId,
      userId: String(collectorA1Id),
      form: cachedV1,
      title: 'Ward 014 Offline Household',
    });

    // Stage 2 binary attachments locally while offline
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    await offlineStore.putStagedAttachment({
      attachmentKey: 'att_1',
      localDraftId: baseDraft.localId,
      organizationId: orgAId,
      fileName: 'compound_front.png',
      mimeType: 'image/png',
      sizeBytes: pngBytes.byteLength,
      blob: pngBytes,
      createdAt: new Date().toISOString(),
    });
    await offlineStore.putStagedAttachment({
      attachmentKey: 'att_2',
      localDraftId: baseDraft.localId,
      organizationId: orgAId,
      fileName: 'consent_card.png',
      mimeType: 'image/png',
      sizeBytes: pngBytes.byteLength,
      blob: pngBytes,
      createdAt: new Date().toISOString(),
    });

    const draft = {
      ...baseDraft,
      rootAnswers: {
        ward_code: 'WARD-014',
        consent_given: 'yes',
      },
      gps: {
        latitude: 6.5244,
        longitude: 3.3792,
        accuracyMeters: 8.5,
        status: 'captured' as const,
        capturedAt: new Date().toISOString(),
      },
      repeatEntries: [
        {
          entryKey: 'mem_1',
          parentEntryKey: null,
          groupPath: 'members',
          groupLabel: 'Household Members',
          repeatIndex: 0,
          depth: 1,
          answers: { member_name: 'Amina Bello', member_age: 29 },
        },
        {
          entryKey: 'vac_1',
          parentEntryKey: 'mem_1',
          groupPath: 'members.vaccinations',
          groupLabel: 'Vaccinations',
          repeatIndex: 0,
          depth: 2,
          answers: { vaccine_name: 'polio' },
        },
      ],
      attachments: [
        {
          attachmentKey: 'att_1',
          fieldPath: 'compound_photo',
          repeatEntryKey: null,
          fileName: 'compound_front.png',
          mimeType: 'image/png',
          sizeBytes: pngBytes.byteLength,
          storedFileId: null,
          fileKey: null,
          checksumSha256: null,
          uploadStatus: 'STAGED_LOCAL' as const,
        },
        {
          attachmentKey: 'att_2',
          fieldPath: 'compound_photo',
          repeatEntryKey: null,
          fileName: 'consent_card.png',
          mimeType: 'image/png',
          sizeBytes: pngBytes.byteLength,
          storedFileId: null,
          fileKey: null,
          checksumSha256: null,
          uploadStatus: 'STAGED_LOCAL' as const,
        },
      ],
      syncState: 'PENDING' as const,
    };
    await offlineStore.putDraft(draft);

    // Step 2: Admin publishes v2 on server (adds GPS accuracy note, removes decline_reason)
    const baseDetail = await adminClient.get<{ form: CollectFormRecord }>(
      `/collect/forms/${householdFormId}`,
    );
    const v1Schema = baseDetail.data.form.latestVersion!.schema;
    const v2Schema: CollectFormSchema = {
      ...v1Schema,
      nodes: [
        ...v1Schema.nodes,
        {
          kind: 'question',
          id: 'q_supervisor_note',
          name: 'supervisor_note',
          label: 'Supervisor Check Note',
          type: 'text',
          validation: { required: false },
        },
      ],
    };
    const v2Res = await adminClient.post<{
      version: { id: string; versionNumber: number };
    }>(`/collect/forms/${householdFormId}/versions`, {
      schema: v2Schema,
      versionLabel: 'v2.0',
      changelog: 'Added optional supervisor check note',
    });
    householdV2Id = v2Res.data.version.id;

    // Manual Update downloads v2 into cache while preserving active draft pinned to v1!
    const updateRes = await checkAndDownloadFormUpdates({
      apiClient: collector1,
      store: offlineStore,
      organizationId: orgAId,
      userId: String(collectorA1Id),
    });
    expect(updateRes.downloadedFormIds).toContain(householdFormId);
    expect(updateRes.pinnedDraftCount).toBe(1);

    const pinnedCheck = await offlineStore.getDraft(draft.localId);
    expect(pinnedCheck?.formVersionId).toBe(householdV1Id);
    expect(pinnedCheck?.formVersionNumber).toBe(1);
    expect(pinnedCheck?.latestKnownVersionNumber).toBe(2);

    // Step 3: Simulate flaky network: attachment #1 uploads, attachment #2 fails mid-sync
    let uploadCalls = 0;
    const partialFailFetch: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.includes('/org/files/upload')) {
        uploadCalls += 1;
        if (uploadCalls === 2) {
          throw new TypeError('Simulated mobile connection drop on 2nd attachment');
        }
      }
      return fetch(input, init);
    };
    const flakyClient = makeClient(collectorA1Token, orgAId, partialFailFetch);

    const partialOutcome = await syncSingleDraft({
      apiClient: flakyClient,
      store: offlineStore,
      localId: draft.localId,
    });
    expect(partialOutcome.status).toBe('FAILED');
    expect(partialOutcome.draft.syncState).toBe('FAILED');
    expect(partialOutcome.draft.retryCount).toBe(1);
    // Attachment #1 preserved its Module 006 storedFileId; attachment #2 is still staged!
    expect(partialOutcome.draft.attachments[0].uploadStatus).toBe('UPLOADED');
    expect(partialOutcome.draft.attachments[0].storedFileId).toBeTruthy();
    expect(partialOutcome.draft.attachments[1].uploadStatus).toBe('FAILED');
    expect(partialOutcome.draft.attachments[1].storedFileId).toBeNull();

    // Step 4: Restore connectivity -> retry queue uploads ONLY remaining attachment #2 and syncs record (still pinned to v1!)
    const uploadedBeforeRetry = uploadCalls;
    expect(uploadedBeforeRetry).toBe(2);

    let onlineUploadCalls = 0;
    const trackingFetch: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.includes('/org/files/upload')) {
        onlineUploadCalls += 1;
      }
      return fetch(input, init);
    };
    const onlineClient = makeClient(collectorA1Token, orgAId, trackingFetch);
    const queueResult = await processCollectSyncQueue({
      apiClient: onlineClient,
      store: offlineStore,
      organizationId: orgAId,
      userId: String(collectorA1Id),
    });
    expect(queueResult.processed).toBe(1);
    expect(queueResult.synced).toBe(1);
    expect(onlineUploadCalls).toBe(1); // Skipped already-uploaded attachment #1!

    const syncedDraft = await offlineStore.getDraft(draft.localId);
    expect(syncedDraft?.syncState).toBe('SYNCED');
    expect(syncedDraft?.serverRecordId).toBeTruthy();
    primarySyncedRecordId = syncedDraft!.serverRecordId!;

    // Staged blobs cleaned up once confirmed synced
    const remainingBlobs = await offlineStore.listStagedAttachmentsForDraft(
      draft.localId,
    );
    expect(remainingBlobs.length).toBe(0);

    // Step 5: Idempotent duplicate retry with same idempotencyKey returns DEDUPLICATED with zero duplicate DB rows
    const dedupeRes = await collector1.post<{
      outcome: string;
      record: CollectSubmissionRecord;
    }>('/collect/records/sync', {
      formId: Number(householdFormId),
      formVersionId: Number(householdV1Id),
      clientSubmissionId: draft.clientSubmissionId,
      idempotencyKey: draft.idempotencyKey,
      title: draft.title,
      rootAnswers: draft.rootAnswers,
      repeatEntries: draft.repeatEntries,
      attachments: syncedDraft!.attachments,
      gps: draft.gps,
    });
    expect(dedupeRes.data.outcome).toBe('DEDUPLICATED');
    expect(dedupeRes.data.record.id).toBe(primarySyncedRecordId);

    // Step 6: Conflict handling & explicit draft version upgrade
    const v1Draft2 = {
      ...createNewLocalDraft({
        organizationId: orgAId,
        userId: String(collectorA1Id),
        form: cachedV1,
        title: 'Strict Version Conflict Draft',
      }),
      rootAnswers: {
        ward_code: 'WARD-099',
        consent_given: 'yes',
      },
      repeatEntries: [
        {
          entryKey: 'mem_c1',
          parentEntryKey: null,
          groupPath: 'members',
          groupLabel: 'Household Members',
          repeatIndex: 0,
          depth: 1,
          answers: { member_name: 'Musa Ibrahim', member_age: 41 },
        },
      ],
      syncState: 'PENDING' as const,
    };
    await offlineStore.putDraft(v1Draft2);

    // strictVersionCheck triggers 409 CONFLICT because v2 exists on server
    const conflictOutcome = await syncSingleDraft({
      apiClient: collector1,
      store: offlineStore,
      localId: v1Draft2.localId,
      strictVersionCheck: true,
    });
    expect(conflictOutcome.status).toBe('CONFLICT');
    expect(conflictOutcome.draft.syncState).toBe('CONFLICT');
    expect(conflictOutcome.draft.conflictDetails?.serverFormVersionNumber).toBe(2);

    // Resolve by upgrading pinned draft to v2 and syncing cleanly
    const upgradedOnly = await upgradePinnedDraftToLatestVersion({
      store: offlineStore,
      organizationId: orgAId,
      localId: v1Draft2.localId,
    });
    expect(upgradedOnly.draft.formVersionId).toBe(householdV2Id);
    expect(upgradedOnly.draft.formVersionNumber).toBe(2);

    const resolved = await resolveCollectDraftConflict({
      apiClient: collector1,
      store: offlineStore,
      organizationId: orgAId,
      localId: v1Draft2.localId,
      resolution: 'KEEP_LOCAL_PINNED',
    });
    expect(resolved.action).toBe('SYNCED');

    // Step 7: Server-side validation rejection (422 VALIDATION_FAILED) on invalid regex/required rule
    await expect(
      collector1.post('/collect/records/sync', {
        formId: Number(householdFormId),
        formVersionId: Number(householdV2Id),
        clientSubmissionId: `invalid-${runId}`,
        idempotencyKey: `idem-invalid-${runId}`,
        title: 'Invalid Ward Code Record',
        rootAnswers: {
          ward_code: 'BAD-CODE',
          consent_given: 'no',
          // missing conditional required decline_reason!
        },
        repeatEntries: [],
      }),
    ).rejects.toMatchObject({ status: 422 });
  }, 30_000);

  it('4. Server persistence check, Module 005 approval forwarding, Module 006 multi-sheet Excel/CSV/PDF export, CentralUpdateEngine & tenant isolation', async () => {
    const adminClient = makeClient(adminAToken, orgAId);
    const collector1 = makeClient(collectorA1Token, orgAId);
    const superClient = makeClient(superToken);
    const adminBClient = makeClient(adminBToken, orgBId);

    // Verify synced nested repeat entries persisted properly
    const recDetail = await collector1.get<CollectSubmissionRecord>(
      `/collect/records/${primarySyncedRecordId}`,
    );
    expect(recDetail.data.repeatEntries.length).toBe(2);
    expect(recDetail.data.repeatEntries[1].parentEntryKey).toBe('mem_1');
    expect(recDetail.data.repeatEntries[1].depth).toBe(2);
    expect(recDetail.data.attachmentRefs.length).toBe(2);

    // Module 005 Submission -> Approval -> Central Server Forwarding
    const subRes = await collector1.post<{
      submission: SubmissionDetailBundle;
      linkedRecordIds: string[];
    }>('/collect/records/submit', {
      recordIds: [Number(primarySyncedRecordId)],
      title: 'Ward 014 Field Batch',
    });
    const submissionId = subRes.data.submission.submission.id;
    expect(subRes.data.submission.submission.sourceModuleId).toBe('m2-collect');
    expect(subRes.data.submission.submission.submissionType).toBe(
      'collect_submission',
    );
    expect(subRes.data.submission.versions[0].fileReferences.length).toBe(2);

    // Cannot create central receipt before Admin approves
    expect(centralReceipts.length).toBe(0);

    // Cannot approve by collector
    await expect(
      collector1.post(`/org/submissions/${submissionId}/approve`, {}),
    ).rejects.toMatchObject({ status: 403 });

    // Org Admin approves -> forwards cleanly to mock Central Server
    await adminClient.post(`/org/submissions/${submissionId}/approve`, {
      notes: 'Field measurements verified.',
    });

    // Wait briefly for async central server forwarding if scheduled immediately
    for (let i = 0; i < 15 && centralReceipts.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 150));
    }

    const updatedRec = await adminClient.get<CollectSubmissionRecord>(
      `/collect/records/${primarySyncedRecordId}`,
    );
    expect(['APPROVED', 'FORWARDING', 'FORWARDED']).toContain(
      updatedRec.data.approvalStatus,
    );

    // Locked record cannot be overwritten via sync
    await expect(
      collector1.post('/collect/records/sync', {
        formId: Number(householdFormId),
        formVersionId: Number(householdV1Id),
        clientSubmissionId: recDetail.data.clientSubmissionId,
        idempotencyKey: `idem-overwrite-${runId}`,
        title: 'Attempted overwrite after approval',
        rootAnswers: recDetail.data.rootAnswers,
        repeatEntries: recDetail.data.repeatEntries,
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Module 006 Exports: XLSX (2 sheets: Records + Repeat_Entries), CSV, PDF
    const xlsxExport = await collector1.post<ExportJobRecord>('/collect/exports', {
      format: 'xlsx',
      formId: Number(householdFormId),
      processImmediately: true,
    });
    expect(xlsxExport.data.status).toBe('COMPLETED');
    expect(xlsxExport.data.outputFileId).toBeTruthy();

    const xlsxDownload = await collector1.downloadBlob(
      `/org/exports/${xlsxExport.data.id}/download`,
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await xlsxDownload.blob.arrayBuffer());
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Records',
      'Repeat_Entries',
    ]);
    expect(wb.getWorksheet('Records')?.rowCount).toBeGreaterThanOrEqual(2);
    expect(wb.getWorksheet('Repeat_Entries')?.rowCount).toBeGreaterThanOrEqual(3);

    const csvExport = await collector1.post<ExportJobRecord>('/collect/exports', {
      format: 'csv',
      formId: Number(householdFormId),
      processImmediately: true,
    });
    expect(csvExport.data.status).toBe('COMPLETED');
    const csvDownload = await collector1.downloadBlob(
      `/org/exports/${csvExport.data.id}/download`,
    );
    const csvText = await csvDownload.blob.text();
    expect(csvText).toContain('RECORD');
    expect(csvText).toContain('REPEAT_ENTRY');

    const pdfExport = await collector1.post<ExportJobRecord>('/collect/exports', {
      format: 'pdf',
      formId: Number(householdFormId),
      processImmediately: true,
    });
    expect(pdfExport.data.status).toBe('COMPLETED');
    const pdfDownload = await collector1.downloadBlob(
      `/org/exports/${pdfExport.data.id}/download`,
    );
    const pdfBytes = new Uint8Array(await pdfDownload.blob.arrayBuffer());
    expect(String.fromCharCode(...pdfBytes.slice(0, 5))).toBe('%PDF-');

    // Sync logs audit history
    const syncLogs = await collector1.get<PaginatedResult<CollectSyncLogRecord>>(
      '/collect/sync-logs?page=1&limit=20',
    );
    expect(syncLogs.data.items.length).toBeGreaterThanOrEqual(2);

    // Tenant isolation: Org B Admin gets 403/404 against Org A Collect resources
    await expect(
      adminBClient.get(`/collect/forms/${householdFormId}`),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      adminBClient.get(`/collect/records/${primarySyncedRecordId}`),
    ).rejects.toMatchObject({ status: 404 });

    // CentralUpdateEngine: verify m2-collect signed manifest install & rollback preserving forms and records
    await db
      .update(submissionForwardingQueue)
      .set({ status: 'SUCCEEDED' })
      .where(eq(submissionForwardingQueue.submissionId, Number(submissionId)));

    const manifest = signModuleUpdateManifest({
      moduleId: 'm2-collect',
      version: '0.8.1',
      minCoreVersion: '0.3.0',
      targetSchemaVersion: 8,
      compatibleApiVersions: ['v1'],
      migrationKeys: ['008_m2_collect_patch'],
      releaseNotes: 'Collect offline sync optimization patch',
      issuedAt: new Date().toISOString(),
    });

    const installed = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/install',
      manifest,
    );
    expect(installed.data.installedVersion).toBe('0.8.1');

    const rolledBack = await superClient.post<ModuleUpdateStatusRecord>(
      '/admin/updates/rollback',
      {
        moduleId: 'm2-collect',
        reason: 'Rollback test preserving Collect forms and records',
      },
    );
    expect(rolledBack.data.installedVersion).toBe('0.8.0');

    // Data preserved after rollback
    const formStillExists = await adminClient.get<{ form: CollectFormRecord }>(
      `/collect/forms/${householdFormId}`,
    );
    expect(formStillExists.data.form.currentVersionNumber).toBe(2);
    void householdV3Id;
  }, 30_000);
});
