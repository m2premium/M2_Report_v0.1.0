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
  analysisRuns,
  auditEvents,
  authSessions,
  collectFormAssignments,
  collectForms,
  collectFormVersions,
  collectRecords,
  exportJobs,
  forwardingAttempts,
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizationStorageUsage,
  organizationSubscriptions,
  organizations,
  paymentTransactions,
  paymentVerificationRecords,
  savedAnalyses,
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
  validationRecords,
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
import {
  inferFieldDefinitions,
  parseCsvTextRows,
} from '../src/server/services/analysisDataSourceService.ts';
import {
  executeAnalysisEngine,
  formatTimeBucket,
  validatePivotConfiguration,
} from '../src/server/services/analysisPivotEngine.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type {
  AnalysisChartType,
  AnalysisDashboardSummary,
  AnalysisDataSourceSchema,
  AnalysisDataSourceSummary,
  AnalysisExecutionResult,
  AnalysisRunHistoryRecord,
  SavedAnalysisRecord,
} from '../src/shared/types/analysis.ts';
import type { CollectFormRecord } from '../src/shared/types/collect.ts';
import type { PaginatedResult } from '../src/shared/types/common.ts';
import type {
  ExportJobRecord,
  Organization,
  StoredFileRecord,
} from '../src/shared/types/tenant.ts';

async function buildExcelDatasetBuffer(
  rows: Array<{ Region: string; Facility: string; Beneficiaries: number; VisitDate: string }>,
): Promise<Buffer> {
  const pass = new PassThrough();
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    pass.on('data', (c) => chunks.push(Buffer.from(c)));
    pass.on('end', () => resolve(Buffer.concat(chunks)));
    pass.on('error', reject);
  });

  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: pass,
    useStyles: false,
    useSharedStrings: false,
  });
  const ws = wb.addWorksheet('Dataset');
  ws.addRow(['Region', 'Facility', 'Beneficiaries', 'VisitDate']).commit();
  for (const r of rows) {
    ws.addRow([r.Region, r.Facility, r.Beneficiaries, r.VisitDate]).commit();
  }
  await ws.commit();
  await wb.commit();
  return done;
}

describe('Module 009: M2 Analysis Engine Unit & Integration Tests', () => {
  describe('Unit: Pivot Engine, Aggregation Guardrails, Filters & Time-Series', () => {
    const sampleCsv = [
      'region,facility_type,account_code,amount,recorded_at,approved',
      'North,Clinic,0012345,100,2026-01-15T10:00:00.000Z,true',
      'North,Clinic,0012345,200,2026-01-20T10:00:00.000Z,true',
      'North,School,0098765,150,2026-03-04T10:00:00.000Z,true',
      'South,Clinic,0044444,300,2026-03-18T10:00:00.000Z,false',
      'South,School,0055555,50,2026-04-02T10:00:00.000Z,true',
    ].join('\n');

    it('infers field types accurately while preserving leading-zero codes as non-numeric', () => {
      const parsed = parseCsvTextRows(sampleCsv);
      expect(parsed.rows.length).toBe(5);
      const inferred = inferFieldDefinitions(parsed.rows);
      const fieldByKey = new Map(inferred.fields.map((f) => [f.key, f]));

      expect(fieldByKey.get('amount')?.type).toBe('number');
      expect(fieldByKey.get('recorded_at')?.type).toBe('date');
      expect(fieldByKey.get('approved')?.type).toBe('boolean');
      // Leading-zero identifiers MUST NOT become numeric
      expect(fieldByKey.get('account_code')?.type).not.toBe('number');
    });

    it('rejects SUM/AVERAGE/MINIMUM/MAXIMUM on non-numeric fields without fabricating coercion', () => {
      const parsed = parseCsvTextRows(sampleCsv);
      const inferred = inferFieldDefinitions(parsed.rows);
      for (const agg of ['SUM', 'AVERAGE', 'MINIMUM', 'MAXIMUM'] as const) {
        expect(() =>
          validatePivotConfiguration(inferred.fields, {
            rows: ['region'],
            columns: [],
            values: [
              {
                id: 'bad_ind',
                fieldKey: 'account_code',
                aggregation: agg,
              },
            ],
          }),
        ).toThrow(/requires a numeric field/i);
      }
    });

    it('computes COUNT, SUM, AVERAGE, MINIMUM, MAXIMUM, DISTINCT_COUNT, PERCENTAGE and never fabricates missing time buckets', () => {
      const parsed = parseCsvTextRows(sampleCsv);
      const inferred = inferFieldDefinitions(parsed.rows);

      const result = executeAnalysisEngine({
        source: {
          sourceType: 'stored_csv',
          sourceId: 'unit-1',
          datasetName: 'unit.csv',
          organizationId: '1',
          organizationName: 'Unit Org',
          formOrSourceName: 'CSV',
          recordCount: parsed.rows.length,
          fieldCount: inferred.fields.length,
          dateRange: {
            min: inferred.minDate,
            max: inferred.maxDate,
            dateFieldKey: 'recorded_at',
          },
          dataVersion: 'v1',
          approvalStatus: 'ACTIVE',
          centralReportingEligible: true,
          supportsApprovedOnlyToggle: false,
          updatedAt: new Date().toISOString(),
        },
        fields: inferred.fields,
        rows: parsed.rows,
        pivotConfig: {
          rows: ['region'],
          columns: [],
          values: [
            { id: 'c', fieldKey: '*', aggregation: 'COUNT' },
            { id: 's', fieldKey: 'amount', aggregation: 'SUM' },
            { id: 'avg', fieldKey: 'amount', aggregation: 'AVERAGE' },
            { id: 'min', fieldKey: 'amount', aggregation: 'MINIMUM' },
            { id: 'max', fieldKey: 'amount', aggregation: 'MAXIMUM' },
            { id: 'dc', fieldKey: 'account_code', aggregation: 'DISTINCT_COUNT' },
            {
              id: 'pct',
              fieldKey: 'amount',
              aggregation: 'PERCENTAGE',
              percentageBasis: 'grand_total',
            },
          ],
          timeSeries: {
            enabled: false,
            dateFieldKey: 'recorded_at',
            granularity: 'month',
          },
        },
        filterConfig: { rules: [] },
        chartConfig: {
          chartType: 'bar',
          title: 'Regional Spend',
          showLegend: true,
          showDataLabels: true,
        },
      });

      const north = result.pivot.rows.find((r) => r.rowValues.region === 'North');
      const south = result.pivot.rows.find((r) => r.rowValues.region === 'South');
      expect(north?.rowTotals.c).toBe(3);
      expect(north?.rowTotals.s).toBe(450);
      expect(north?.rowTotals.avg).toBe(150);
      expect(north?.rowTotals.min).toBe(100);
      expect(north?.rowTotals.max).toBe(200);
      expect(north?.rowTotals.dc).toBe(2); // 0012345 appears twice, 0098765 once
      expect(north?.rowTotals.pct).toBe(56.25); // 450 / 800

      expect(south?.rowTotals.c).toBe(2);
      expect(south?.rowTotals.s).toBe(350);
      expect(result.pivot.grandTotals.s).toBe(800);

      // Missing Feb 2026 MUST NOT be fabricated into dateTrends
      const periods = result.summary.dateTrends?.buckets.map((b) => b.period) ?? [];
      expect(periods).toEqual(['2026-01', '2026-03', '2026-04']);
      expect(periods).not.toContain('2026-02');
    });

    it('projects all 8 chart types cleanly and formats all 5 time granularities', () => {
      const sampleDate = new Date('2026-05-19T12:00:00.000Z');
      expect(formatTimeBucket(sampleDate, 'day')).toBe('2026-05-19');
      expect(formatTimeBucket(sampleDate, 'week')).toMatch(/^2026-W\d{2}$/);
      expect(formatTimeBucket(sampleDate, 'month')).toBe('2026-05');
      expect(formatTimeBucket(sampleDate, 'quarter')).toBe('2026-Q2');
      expect(formatTimeBucket(sampleDate, 'year')).toBe('2026');

      const parsed = parseCsvTextRows(sampleCsv);
      const inferred = inferFieldDefinitions(parsed.rows);
      const chartTypes: AnalysisChartType[] = [
        'bar',
        'horizontal_bar',
        'line',
        'pie',
        'doughnut',
        'area',
        'stacked_bar',
        'grouped_bar',
      ];
      for (const ct of chartTypes) {
        const res = executeAnalysisEngine({
          source: {
            sourceType: 'stored_csv',
            sourceId: 'unit-chart',
            datasetName: 'unit.csv',
            organizationId: '1',
            organizationName: 'Unit Org',
            formOrSourceName: 'CSV',
            recordCount: 5,
            fieldCount: inferred.fields.length,
            dateRange: { min: null, max: null, dateFieldKey: null },
            dataVersion: 'v1',
            approvalStatus: 'ACTIVE',
            centralReportingEligible: true,
            supportsApprovedOnlyToggle: false,
            updatedAt: new Date().toISOString(),
          },
          fields: inferred.fields,
          rows: parsed.rows,
          pivotConfig: {
            rows: ['region'],
            columns: ['facility_type'],
            values: [{ id: 'sum_amt', fieldKey: 'amount', aggregation: 'SUM' }],
          },
          filterConfig: { rules: [] },
          chartConfig: {
            chartType: ct,
            title: `Chart ${ct}`,
            showLegend: true,
            showDataLabels: false,
          },
        });
        expect(res.chart.chartType).toBe(ct);
        expect(res.chart.categories).toEqual(['North', 'South']);
        expect(res.chart.series.length).toBeGreaterThanOrEqual(1);
      }
    });
  });

  describe('Integration: API, 6 Sources, RBAC, Tenant Isolation, Caching, Background & Exports', () => {
    const runId = crypto.randomBytes(4).toString('hex');
    const password = 'M2Report#Analysis2026';
    const testStorageDir = path.resolve(
      process.cwd(),
      `storage/test-m2-mod009-${runId}`,
    );

    const superEmail = `mod009-super-${runId}@m2test.local`;
    const adminAEmail = `mod009-admin-a-${runId}@m2test.local`;
    const analystA1Email = `mod009-user-a1-${runId}@m2test.local`;
    const analystA2Email = `mod009-user-a2-${runId}@m2test.local`;
    const adminBEmail = `mod009-admin-b-${runId}@m2test.local`;
    const adminNoAnalysisEmail = `mod009-admin-c-${runId}@m2test.local`;

    const createdUserIds: number[] = [];
    const createdOrgIds: number[] = [];
    const createdPlanIds: number[] = [];

    let superId = 0;
    let adminAId = 0;
    let analystA1Id = 0;
    let analystA2Id = 0;
    let adminBId = 0;
    let adminCId = 0;

    let superToken = '';
    let adminAToken = '';
    let analystA1Token = '';
    let analystA2Token = '';
    let adminBToken = '';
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
      process.env.VALIDATION_ENCRYPTION_KEY = `test-analysis-key-${runId}`;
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
      const [uSuper, uAdminA, uAdminB, uAdminC] = await Promise.all([
        createLocalUserWithCredentials({
          email: superEmail,
          displayName: 'Mod009 Super Admin',
          platformRole: 'super_admin',
          passwordHash,
        }),
        createLocalUserWithCredentials({
          email: adminAEmail,
          displayName: 'Alpha Analysis Admin',
          platformRole: 'org_admin',
          passwordHash,
        }),
        createLocalUserWithCredentials({
          email: adminBEmail,
          displayName: 'Beta Isolated Admin',
          platformRole: 'org_admin',
          passwordHash,
        }),
        createLocalUserWithCredentials({
          email: adminNoAnalysisEmail,
          displayName: 'Gamma Basic Admin',
          platformRole: 'org_admin',
          passwordHash,
        }),
      ]);

      superId = uSuper.id;
      adminAId = uAdminA.id;
      adminBId = uAdminB.id;
      adminCId = uAdminC.id;
      createdUserIds.push(superId, adminAId, adminBId, adminCId);

      superToken = await loginAs(superEmail);
      const superClient = makeClient(superToken);

      const orgARes = await superClient.post<{ organization: Organization }>(
        '/organizations',
        {
          name: `Analysis Alpha ${runId}`,
          code: `ANAA-${runId}`,
          slug: `analysis-alpha-${runId}`,
          contactEmail: `alpha-ana-${runId}@m2test.local`,
          contactPhone: '+44 20 7946 0910',
          address: '10 Analytics Ave',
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
          name: `Analysis Beta ${runId}`,
          code: `ANAB-${runId}`,
          slug: `analysis-beta-${runId}`,
          contactEmail: `beta-ana-${runId}@m2test.local`,
          contactPhone: '+44 20 7946 0911',
          address: '20 Isolated Ave',
          country: 'United Kingdom',
          organizationType: 'ngo',
          initialStatus: 'ACTIVE',
          initialAdminEmail: adminBEmail,
        },
      );
      orgBId = orgBRes.data.organization.id;
      createdOrgIds.push(Number(orgBId));

      const orgCRes = await superClient.post<{ organization: Organization }>(
        '/organizations',
        {
          name: `Analysis Gamma ${runId}`,
          code: `ANAC-${runId}`,
          slug: `analysis-gamma-${runId}`,
          contactEmail: `gamma-ana-${runId}@m2test.local`,
          contactPhone: '+44 20 7946 0912',
          address: '30 Basic Plan Rd',
          country: 'United Kingdom',
          organizationType: 'ngo',
          initialStatus: 'ACTIVE',
          initialAdminEmail: adminNoAnalysisEmail,
        },
      );
      orgCId = orgCRes.data.organization.id;
      createdOrgIds.push(Number(orgCId));

      const fullPlanRes = await superClient.post<{ id: string }>('/admin/plans', {
        code: `ANA-ENT-${runId}`,
        name: 'Analysis Enterprise',
        description: 'Includes M2 Analysis Engine',
        priceCents: 9900,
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
      createdPlanIds.push(Number(fullPlanRes.data.id));

      const basicPlanRes = await superClient.post<{ id: string }>('/admin/plans', {
        code: `ANA-BASIC-${runId}`,
        name: 'Collect Only Basic',
        description: 'Does NOT include M2 Analysis',
        priceCents: 2900,
        currency: 'USD',
        durationType: 'monthly',
        maxUsers: 10,
        features: {
          validation: true,
          collect: true,
          analysis: false,
          exportFormats: ['csv'],
          maxMonthlyRecords: 50000,
        },
        isActive: true,
      });
      createdPlanIds.push(Number(basicPlanRes.data.id));

      adminAToken = await loginAs(adminAEmail);
      adminBToken = await loginAs(adminBEmail);
      adminCToken = await loginAs(adminNoAnalysisEmail);

      for (const entry of [
        { orgId: orgAId, token: adminAToken, planId: fullPlanRes.data.id, label: 'a' },
        { orgId: orgBId, token: adminBToken, planId: fullPlanRes.data.id, label: 'b' },
        { orgId: orgCId, token: adminCToken, planId: basicPlanRes.data.id, label: 'c' },
      ]) {
        const orgClient = makeClient(entry.token, entry.orgId);
        const initRes = await orgClient.post<{
          subscription: { id: string };
          payment: { id: string };
        }>('/org/subscriptions/initiate', {
          planId: Number(entry.planId),
          idempotencyKey: `m009-init-${entry.label}-${runId}`,
        });
        await orgClient.post(
          `/org/payments/${initRes.data.payment.id}/verify`,
          { simulateOutcome: 'succeeded' },
        );
        await superClient.post(
          `/admin/subscriptions/${initRes.data.subscription.id}/approve`,
          { reason: 'Approved for Module 009 tests' },
        );
      }

      // Create two org_users in Org A
      const adminAClient = makeClient(adminAToken, orgAId);
      const u1 = await adminAClient.post<{ userId: string }>('/org/users', {
        email: analystA1Email,
        displayName: 'Org A Analyst One',
        password,
        memberRole: 'org_user',
        initialPermissions: [
          'analysis:view',
          'analysis:create',
          'analysis:export',
          'collect:view',
          'collect:create',
          'reports:view',
          'reports:export',
        ],
      });
      analystA1Id = Number(u1.data.userId);
      createdUserIds.push(analystA1Id);
      analystA1Token = await loginAs(analystA1Email);

      const u2 = await adminAClient.post<{ userId: string }>('/org/users', {
        email: analystA2Email,
        displayName: 'Org A Analyst Two',
        password,
        memberRole: 'org_user',
        initialPermissions: ['analysis:view', 'analysis:create'],
      });
      analystA2Id = Number(u2.data.userId);
      createdUserIds.push(analystA2Id);
      analystA2Token = await loginAs(analystA2Email);
    }, 30_000);

    afterAll(async () => {
      await new Promise<void>((resolve) => {
        appServer.close(() => resolve());
      });

      if (createdOrgIds.length > 0) {
        await db.delete(analysisRuns).where(inArray(analysisRuns.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(savedAnalyses).where(inArray(savedAnalyses.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(collectRecords).where(inArray(collectRecords.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(collectFormAssignments).where(inArray(collectFormAssignments.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(collectFormVersions).where(inArray(collectFormVersions.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(collectForms).where(inArray(collectForms.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(validationRecords).where(inArray(validationRecords.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(validationJobs).where(inArray(validationJobs.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(exportJobs).where(inArray(exportJobs.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(storedFiles).where(inArray(storedFiles.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(workflowNotifications).where(inArray(workflowNotifications.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(forwardingAttempts).where(inArray(forwardingAttempts.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(submissionForwardingQueue).where(inArray(submissionForwardingQueue.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(submissionDecisions).where(inArray(submissionDecisions.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(submissionVersions).where(inArray(submissionVersions.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(submissions).where(inArray(submissions.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(subscriptionAuditEvents).where(inArray(subscriptionAuditEvents.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(subscriptionApprovals).where(inArray(subscriptionApprovals.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(paymentVerificationRecords).where(inArray(paymentVerificationRecords.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(paymentTransactions).where(inArray(paymentTransactions.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(organizationMemberPermissions).where(inArray(organizationMemberPermissions.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(organizationAuditEvents).where(inArray(organizationAuditEvents.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(organizationStorageUsage).where(inArray(organizationStorageUsage.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(organizationSubscriptions).where(inArray(organizationSubscriptions.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(organizationMemberships).where(inArray(organizationMemberships.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(organizationSettings).where(inArray(organizationSettings.organizationId, createdOrgIds)).catch(() => undefined);
        await db.delete(organizations).where(inArray(organizations.id, createdOrgIds)).catch(() => undefined);
      }

      if (createdPlanIds.length > 0) {
        await db.delete(subscriptionPlans).where(inArray(subscriptionPlans.id, createdPlanIds)).catch(() => undefined);
      }
      if (createdUserIds.length > 0) {
        await db.delete(authSessions).where(inArray(authSessions.userId, createdUserIds)).catch(() => undefined);
        await db.delete(auditEvents).where(inArray(auditEvents.actorUserId, createdUserIds)).catch(() => undefined);
        await db.delete(userRoleAssignments).where(inArray(userRoleAssignments.userId, createdUserIds)).catch(() => undefined);
        await db.delete(userCredentials).where(inArray(userCredentials.userId, createdUserIds)).catch(() => undefined);
        await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => undefined);
      }

      await fsp.rm(testStorageDir, { recursive: true, force: true }).catch(() => undefined);
    });

    it('enforces auth, subscription gating, RBAC, all 6 data sources, 2,600-row pagination, cache invalidation, async runs, and Module 006 exports', async () => {
      const anonClient = new M2ApiClient({ baseUrl });
      const adminAClient = makeClient(adminAToken, orgAId);
      const analyst1Client = makeClient(analystA1Token, orgAId);
      const analyst2Client = makeClient(analystA2Token, orgAId);
      const adminBClient = makeClient(adminBToken, orgBId);
      const adminCClient = makeClient(adminCToken, orgCId);

      // 1. Auth & Subscription Gate
      await expect(anonClient.get('/analysis/ping')).rejects.toMatchObject({
        status: 401,
      });
      await expect(adminCClient.get('/analysis/ping')).rejects.toMatchObject({
        status: 403,
        code: 'SUBSCRIPTION_REQUIRED',
      });
      const ping = await adminAClient.get<{ status: string }>('/analysis/ping');
      expect(ping.data.status).toBe('operational');

      // Analyst Two lacks analysis:export so export endpoint rejects cleanly with 403
      await expect(
        analyst2Client.post('/analysis/export', {
          format: 'csv',
          title: 'Unauthorized Export',
          sourceType: 'approved_submissions',
          sourceId: 'org-approved',
          pivotConfig: { rows: [], columns: [], values: [] },
          filterConfig: { rules: [] },
          chartConfig: {
            chartType: 'bar',
            title: 'Test',
            showLegend: true,
            showDataLabels: false,
          },
        }),
      ).rejects.toMatchObject({ status: 403 });

      // 2. Seed all 6 source types inside Org A:
      // 2A. M2 Collect form + 2 synced records (one approved, one pending)
      const createdForm = await adminAClient.post<{
        form: CollectFormRecord;
        version: { id: string; versionNumber: number };
      }>('/collect/forms', {
        title: 'Analysis Clinic Outreach',
        description: 'Collect dataset for Module 009',
        assignToAllOrgUsers: true,
        schema: {
          schemaFormatVersion: 1,
          title: 'Analysis Clinic Outreach',
          nodes: [
            {
              kind: 'question',
              id: 'q1',
              name: 'district',
              label: 'District',
              type: 'text',
              validation: { required: true },
            },
            {
              kind: 'question',
              id: 'q2',
              name: 'patients_seen',
              label: 'Patients Seen',
              type: 'number',
              validation: { required: true },
            },
          ],
        },
      });
      const collectFormId = createdForm.data.form.id;
      const collectVersionId = createdForm.data.version.id;

      const syncRes1 = await analyst1Client.post<{
        record: { id: string };
      }>('/collect/records/sync', {
        formId: Number(collectFormId),
        formVersionId: Number(collectVersionId),
        clientSubmissionId: `ana-coll-1-${runId}`,
        idempotencyKey: `idem-ana-coll-1-${runId}`,
        title: 'North Ward Visit',
        rootAnswers: { district: 'North', patients_seen: 42 },
        repeatEntries: [],
      });
      await analyst1Client.post('/collect/records/sync', {
        formId: Number(collectFormId),
        formVersionId: Number(collectVersionId),
        clientSubmissionId: `ana-coll-2-${runId}`,
        idempotencyKey: `idem-ana-coll-2-${runId}`,
        title: 'South Ward Visit',
        rootAnswers: { district: 'South', patients_seen: 18 },
        repeatEntries: [],
      });
      const rec1Id = syncRes1.data.record.id;

      // Submit & approve first record -> also populates approved_submissions!
      const subRes = await analyst1Client.post<{
        submission: { submission: { id: string } };
      }>('/collect/records/submit', {
        recordIds: [Number(rec1Id)],
        title: 'Approved Collect Analysis Batch',
      });
      await adminAClient.post(
        `/org/submissions/${subRes.data.submission.submission.id}/approve`,
        { notes: 'Approved for central analysis' },
      );

      // 2B. Upload real Excel (.xlsx) dataset via Module 006 (also provides storedFileId for validation job)
      const xlsxBuf = await buildExcelDatasetBuffer([
        { Region: 'East', Facility: 'Hospital', Beneficiaries: 120, VisitDate: '2026-02-10T09:00:00.000Z' },
        { Region: 'West', Facility: 'Clinic', Beneficiaries: 80, VisitDate: '2026-03-11T09:00:00.000Z' },
      ]);
      const uploadedXlsx = await adminAClient.uploadBinary<StoredFileRecord>(
        '/org/files/upload',
        new Uint8Array(xlsxBuf),
        {
          'X-File-Name': 'regional-metrics.xlsx',
          'X-Mime-Type':
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      );

      // 2C. Seed a completed Validation Job directly in Org A (ensuring encrypted raw values stay hidden)
      const [valJob] = await db
        .insert(validationJobs)
        .values({
          jobCode: `VAL-${runId.toUpperCase()}`,
          organizationId: Number(orgAId),
          createdByUserId: adminAId,
          storedFileId: Number(uploadedXlsx.data.id),
          fileName: 'beneficiaries_val.xlsx',
          providerMode: 'sandbox_development',
          status: 'COMPLETED',
          phase: 'DONE',
          totalRecords: 2,
          processedRecords: 2,
          validCount: 1,
          failedCount: 1,
          completedAt: new Date(),
        })
        .returning();

      await db.insert(validationRecords).values([
        {
          validationJobId: valJob.id,
          organizationId: Number(orgAId),
          rowNumber: 1,
          originalAccountNumberEncrypted: 'secret-enc-001',
          originalAccountNumberMasked: '******1111',
          originalAccountName: 'Ada Obi',
          originalBankName: 'Access Bank',
          originalRowData: {
            AccountNumber: '0123451111',
            Ward: 'Ward A',
            Stipend: '25000',
          },
          currentAccountNumberEncrypted: 'secret-enc-001',
          currentAccountNumberMasked: '******1111',
          currentAccountNumberHash: 'hash-001',
          currentAccountName: 'Ada Obi',
          currentBankName: 'Access Bank',
          overallStatus: 'VALID',
          formatStatus: 'FORMAT_VALID',
          verificationStatus: 'BANK_VERIFIED',
          bankVerified: true,
          nameMatchScore: 98,
        },
        {
          validationJobId: valJob.id,
          organizationId: Number(orgAId),
          rowNumber: 2,
          originalAccountNumberEncrypted: 'secret-enc-002',
          originalAccountNumberMasked: '******2222',
          originalAccountName: 'Musa Bello',
          originalBankName: 'Zenith Bank',
          originalRowData: {
            AccountNumber: '0987652222',
            Ward: 'Ward B',
            Stipend: '15000',
          },
          currentAccountNumberEncrypted: 'secret-enc-002',
          currentAccountNumberMasked: '******2222',
          currentAccountNumberHash: 'hash-002',
          currentAccountName: 'Musa Bello',
          currentBankName: 'Zenith Bank',
          overallStatus: 'FAILED',
          formatStatus: 'FORMAT_INVALID',
          verificationStatus: 'NOT_FOUND',
          bankVerified: false,
          nameMatchScore: 15,
        },
      ]);

      // 2D. Upload large 2,600-row CSV dataset via Module 006 (tests scale + pivot pagination)
      const csvLines = ['region,program,amount,recorded_date'];
      for (let i = 0; i < 2600; i += 1) {
        const reg = `Region_${String(i % 120).padStart(3, '0')}`;
        const prog = i % 2 === 0 ? 'Health' : 'Nutrition';
        const amt = (i % 10) + 1;
        const dt = i % 2 === 0 ? '2026-01-15' : '2026-02-20';
        csvLines.push(`${reg},${prog},${amt},${dt}`);
      }
      const csvBuf = Buffer.from(csvLines.join('\n'), 'utf8');
      const uploadedCsv = await adminAClient.uploadBinary<StoredFileRecord>(
        '/org/files/upload',
        new Uint8Array(csvBuf),
        {
          'X-File-Name': 'large-dataset.csv',
          'X-Mime-Type': 'text/csv',
        },
      );

      // 3. List sources & inspect dashboard
      const sourcesRes = await analyst1Client.get<{
        items: AnalysisDataSourceSummary[];
      }>('/analysis/sources');
      const sourceTypesFound = new Set(sourcesRes.data.items.map((s) => s.sourceType));
      expect(sourceTypesFound.has('collect_form')).toBe(true);
      expect(sourceTypesFound.has('approved_submissions')).toBe(true);
      expect(sourceTypesFound.has('validation_job')).toBe(true);
      expect(sourceTypesFound.has('stored_excel')).toBe(true);
      expect(sourceTypesFound.has('stored_csv')).toBe(true);

      // 4. Inspect validation_job schema -> ensure raw account numbers never leak!
      const valSchema = await analyst1Client.get<AnalysisDataSourceSchema>(
        `/analysis/sources/validation_job/${valJob.id}/schema`,
      );
      const valFieldKeys = valSchema.data.fields.map((f) => f.key);
      expect(valFieldKeys).not.toContain('AccountNumber');
      expect(valFieldKeys).toContain('accountNumberMasked');
      expect(JSON.stringify(valSchema.data.previewRows)).not.toContain('0123451111');

      // 5. Inspect collect_form with approvedOnly=true -> only approved record remains
      const collectApprovedSchema = await analyst1Client.get<AnalysisDataSourceSchema>(
        `/analysis/sources/collect_form/${collectFormId}/schema?approvedOnly=true`,
      );
      expect(collectApprovedSchema.data.recordCount).toBe(1);

      // Inspect stored_excel and approved_submissions
      const xlsxSchema = await analyst1Client.get<AnalysisDataSourceSchema>(
        `/analysis/sources/stored_excel/${uploadedXlsx.data.id}/schema`,
      );
      expect(xlsxSchema.data.recordCount).toBe(2);

      const approvedSubSchema = await analyst1Client.get<AnalysisDataSourceSchema>(
        `/analysis/sources/approved_submissions/org-approved/schema`,
      );
      expect(approvedSubSchema.data.recordCount).toBeGreaterThanOrEqual(1);

      // 6. Execute on 2,600-row CSV -> verify pagination, caching, cache hit, & invalidation
      const csvExecPayload = {
        sourceType: 'stored_csv' as const,
        sourceId: uploadedCsv.data.id,
        pivotConfig: {
          rows: ['region'],
          columns: ['program'],
          values: [
            { id: 'cnt', fieldKey: '*', aggregation: 'COUNT' as const },
            { id: 'sum_amt', fieldKey: 'amount', aggregation: 'SUM' as const },
            { id: 'avg_amt', fieldKey: 'amount', aggregation: 'AVERAGE' as const },
          ],
          timeSeries: {
            enabled: false,
            dateFieldKey: 'recorded_date',
            granularity: 'month' as const,
          },
        },
        filterConfig: { rules: [] },
        chartConfig: {
          chartType: 'stacked_bar' as const,
          title: 'Large CSV Program Breakdown',
          showLegend: true,
          showDataLabels: false,
        },
        page: 1,
        pageSize: 25,
      };

      const run1 = await analyst1Client.post<AnalysisExecutionResult>(
        '/analysis/execute',
        csvExecPayload,
      );
      expect(run1.data.cached).toBe(false);
      expect(run1.data.summary.totalSourceRows).toBe(2600);
      expect(run1.data.pivot.totalPivotRows).toBe(120);
      expect(run1.data.pivot.totalPages).toBe(5);
      expect(run1.data.pivot.rows.length).toBe(25);

      // Second identical call returns cached result!
      const run2 = await analyst1Client.post<AnalysisExecutionResult>(
        '/analysis/execute',
        csvExecPayload,
      );
      expect(run2.data.cached).toBe(true);
      expect(run2.data.runId).toBe(run1.data.runId);

      // Multi-filter conjunction check
      const filteredRun = await analyst1Client.post<AnalysisExecutionResult>(
        '/analysis/execute',
        {
          ...csvExecPayload,
          filterConfig: {
            dateRange: {
              fieldKey: 'recorded_date',
              from: '2026-02-01',
              to: '2026-02-28',
            },
            rules: [
              {
                id: 'f1',
                fieldKey: 'program',
                operator: 'eq',
                value: 'Nutrition',
              },
            ],
          },
        },
      );
      expect(filteredRun.data.summary.filteredRows).toBe(1300);

      // 7. Async background execution -> 202 QUEUED, poll until COMPLETED
      const asyncRes = await analyst1Client.post<AnalysisExecutionResult>(
        '/analysis/execute',
        {
          ...csvExecPayload,
          asyncBackground: true,
          bypassCache: true,
        },
      );
      expect(asyncRes.data.status).toBe('QUEUED');

      let polledStatus = asyncRes.data.status;
      for (let attempt = 0; attempt < 25; attempt += 1) {
        const detail = await analyst1Client.get<{
          record: AnalysisRunHistoryRecord;
          resultSnapshot: AnalysisExecutionResult | null;
        }>(`/analysis/runs/${asyncRes.data.runId}`);
        polledStatus = detail.data.record.status;
        if (polledStatus === 'COMPLETED') {
          expect(detail.data.resultSnapshot?.summary.totalSourceRows).toBe(2600);
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(polledStatus).toBe('COMPLETED');

      // 8. Save Analysis, Reopen, Duplicate, Approve, Secondary Dataset Reuse, & RBAC
      const savedPriv = await analyst1Client.post<SavedAnalysisRecord>(
        '/analysis/saved',
        {
          title: 'Analyst One Private CSV Pivot',
          description: 'Grouped by region',
          scope: 'private',
          sourceType: 'stored_csv',
          sourceId: uploadedCsv.data.id,
          pivotConfig: {
            rows: ['region'],
            columns: [],
            values: [{ id: 'sum_amt', fieldKey: 'amount', aggregation: 'SUM' }],
          },
          filterConfig: { rules: [] },
          chartConfig: {
            chartType: 'bar',
            title: 'Region Totals',
            showLegend: true,
            showDataLabels: false,
          },
        },
      );
      expect(savedPriv.data.scope).toBe('private');

      // Analyst Two CANNOT view or edit Analyst One's private saved analysis
      await expect(
        analyst2Client.get(`/analysis/saved/${savedPriv.data.id}`),
      ).rejects.toMatchObject({ status: 403 });

      // Analyst One CAN update their own private saved analysis
      const updatedPriv = await analyst1Client.patch<SavedAnalysisRecord>(
        `/analysis/saved/${savedPriv.data.id}`,
        { title: 'Analyst One Private CSV Pivot v2' },
      );
      expect(updatedPriv.data.title).toBe('Analyst One Private CSV Pivot v2');

      // Duplicate & Approve by Org Admin
      const duplicated = await adminAClient.post<SavedAnalysisRecord>(
        `/analysis/saved/${savedPriv.data.id}/duplicate`,
        { title: 'Shared Regional Summary' },
      );
      const approved = await adminAClient.post<SavedAnalysisRecord>(
        `/analysis/saved/${duplicated.data.id}/approve`,
        {},
      );
      expect(approved.data.approvalStatus).toBe('APPROVED');
      expect(approved.data.scope).toBe('organization');

      // Org User cannot edit or delete an organization-shared analysis without analysis:edit / analysis:delete
      await expect(
        analyst1Client.patch(`/analysis/saved/${approved.data.id}`, {
          title: 'Illegal Overwrite',
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        analyst1Client.delete(`/analysis/saved/${approved.data.id}`),
      ).rejects.toMatchObject({ status: 403 });

      // Source Type 6: Execute against saved_analysis as a secondary dataset!
      const secondaryRun = await analyst1Client.post<AnalysisExecutionResult>(
        '/analysis/execute',
        {
          sourceType: 'saved_analysis',
          sourceId: approved.data.id,
          pivotConfig: {
            rows: [],
            columns: [],
            values: [{ id: 'c_sec', fieldKey: '*', aggregation: 'COUNT' }],
          },
          filterConfig: { rules: [] },
          chartConfig: {
            chartType: 'bar',
            title: 'Secondary Saved Analysis',
            showLegend: false,
            showDataLabels: true,
          },
        },
      );
      expect(secondaryRun.data.summary.totalSourceRows).toBe(120);

      // 9. Cache invalidation when underlying Collect dataset updates (new record changes dataVersion)
      const collectExecBefore = await adminAClient.post<AnalysisExecutionResult>(
        '/analysis/execute',
        {
          sourceType: 'collect_form',
          sourceId: collectFormId,
          pivotConfig: {
            rows: ['district'],
            columns: [],
            values: [{ id: 'p_sum', fieldKey: 'patients_seen', aggregation: 'SUM' }],
          },
          filterConfig: { rules: [] },
          chartConfig: {
            chartType: 'bar',
            title: 'Patients by District',
            showLegend: true,
            showDataLabels: false,
          },
        },
      );
      expect(collectExecBefore.data.summary.totalSourceRows).toBe(2);

      await analyst1Client.post('/collect/records/sync', {
        formId: Number(collectFormId),
        formVersionId: Number(collectVersionId),
        clientSubmissionId: `ana-coll-3-${runId}`,
        idempotencyKey: `idem-ana-coll-3-${runId}`,
        title: 'East Ward Visit',
        rootAnswers: { district: 'East', patients_seen: 30 },
        repeatEntries: [],
      });

      const collectExecAfter = await adminAClient.post<AnalysisExecutionResult>(
        '/analysis/execute',
        {
          sourceType: 'collect_form',
          sourceId: collectFormId,
          pivotConfig: {
            rows: ['district'],
            columns: [],
            values: [{ id: 'p_sum', fieldKey: 'patients_seen', aggregation: 'SUM' }],
          },
          filterConfig: { rules: [] },
          chartConfig: {
            chartType: 'bar',
            title: 'Patients by District',
            showLegend: true,
            showDataLabels: false,
          },
        },
      );
      expect(collectExecAfter.data.cached).toBe(false);
      expect(collectExecAfter.data.summary.totalSourceRows).toBe(3);

      // 10. Module 006 Exports (.xlsx, .csv, .pdf)
      const exportBody = {
        title: 'Alpha Regional Pivot Report',
        sourceType: 'stored_excel' as const,
        sourceId: uploadedXlsx.data.id,
        pivotConfig: {
          rows: ['Region'],
          columns: ['Facility'],
          values: [
            { id: 'ben_sum', fieldKey: 'Beneficiaries', aggregation: 'SUM' as const },
          ],
        },
        filterConfig: { rules: [] },
        chartConfig: {
          chartType: 'grouped_bar' as const,
          title: 'Beneficiaries by Region',
          showLegend: true,
          showDataLabels: false,
        },
        processImmediately: true,
      };

      const xlsxJob = await analyst1Client.post<ExportJobRecord>(
        '/analysis/export',
        { ...exportBody, format: 'xlsx' },
      );
      expect(xlsxJob.data.status).toBe('COMPLETED');
      const xlsxDl = await analyst1Client.downloadBlob(
        `/org/exports/${xlsxJob.data.id}/download`,
      );
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await xlsxDl.blob.arrayBuffer());
      expect(wb.worksheets.map((w) => w.name)).toEqual([
        'Report_Info',
        'Pivot_Table',
        'Chart_Summary',
      ]);

      const csvJob = await analyst1Client.post<ExportJobRecord>(
        '/analysis/export',
        { ...exportBody, format: 'csv' },
      );
      expect(csvJob.data.status).toBe('COMPLETED');
      const csvDl = await analyst1Client.downloadBlob(
        `/org/exports/${csvJob.data.id}/download`,
      );
      const csvText = await csvDl.blob.text();
      expect(csvText).toContain('GRAND TOTAL');
      expect(csvText).toContain('East');

      const pdfJob = await analyst1Client.post<ExportJobRecord>(
        '/analysis/export',
        { ...exportBody, format: 'pdf' },
      );
      expect(pdfJob.data.status).toBe('COMPLETED');
      const pdfDl = await analyst1Client.downloadBlob(
        `/org/exports/${pdfJob.data.id}/download`,
      );
      const pdfBytes = new Uint8Array(await pdfDl.blob.arrayBuffer());
      expect(String.fromCharCode(...pdfBytes.slice(0, 5))).toBe('%PDF-');

      // 11. Cross-Tenant Isolation: Org B Admin gets 403/404 against ALL Org A resources
      await expect(
        adminBClient.get(`/analysis/sources/collect_form/${collectFormId}/schema`),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        adminBClient.get(`/analysis/sources/validation_job/${valJob.id}/schema`),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        adminBClient.get(`/analysis/sources/stored_csv/${uploadedCsv.data.id}/schema`),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        adminBClient.get(`/analysis/saved/${approved.data.id}`),
      ).rejects.toMatchObject({ status: 404 });

      // 12. Dashboard & Audit Trail checks
      const dash = await analyst1Client.get<AnalysisDashboardSummary>(
        '/analysis/dashboard',
      );
      expect(dash.data.totalDataSources).toBeGreaterThanOrEqual(5);

      const audits = await db
        .select({ action: organizationAuditEvents.action })
        .from(organizationAuditEvents)
        .where(eq(organizationAuditEvents.organizationId, Number(orgAId)));
      const actionSet = new Set(audits.map((a) => a.action));
      expect(actionSet.has('analysis.dataset_accessed')).toBe(true);
      expect(actionSet.has('analysis.executed')).toBe(true);
      expect(actionSet.has('analysis.created')).toBe(true);
      expect(actionSet.has('analysis.exported')).toBe(true);
    }, 45_000);
  });
});
