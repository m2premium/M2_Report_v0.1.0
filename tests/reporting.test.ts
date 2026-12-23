import http from 'node:http';
import { eq, inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  auditEvents,
  authSessions,
  collectForms,
  collectFormVersions,
  collectRecords,
  collectSyncLogs,
  exportJobs,
  fileAccessLogs,
  fileShareLinks,
  organizationAuditEvents,
  organizationMemberPermissions,
  organizationMemberships,
  organizationSettings,
  organizations,
  reportRuns,
  savedAnalyses,
  savedReports,
  storedFiles,
  submissionDecisions,
  submissions,
  submissionVersions,
  userCredentials,
  userRoleAssignments,
  users,
  validationJobs,
  validationRecords,
} from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import { resolveDateRange } from '../src/server/services/dateRangeService.ts';
import { invalidateReportingCache } from '../src/server/services/reportingCacheService.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type { PaginatedResult } from '../src/shared/types/common.ts';
import type {
  OrgAdminDashboardData,
  OrgUserDashboardData,
  ReportExecutionResult,
  ReportExportResponse,
  ReportRunRecord,
  ReportingMetadataResponse,
  SavedReportRecord,
  SuperAdminDashboardData,
} from '../src/shared/types/reporting.ts';
import type {
  ExportJobRecord,
  FileShareLinkRecord,
} from '../src/shared/types/tenant.ts';

describe('Module 010: Dashboard & Reporting Engine', () => {
  const runSuffix = `m10-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const passwordPlain = 'TestReportPass#2026!';

  let server: http.Server;
  let baseUrl = '';

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];

  let superAdminEmail = '';
  let orgAAdminEmail = '';
  let orgAUser1Email = '';
  let orgAUser2Email = '';
  let orgBAdminEmail = '';

  let superAdminId = 0;
  let orgAAdminId = 0;
  let orgAUser1Id = 0;
  let orgAUser2Id = 0;
  let orgBAdminId = 0;

  let orgAId = 0;
  let orgAUid = '';
  let orgBId = 0;
  let orgAValJobId = 0;
  let orgAFormId = 0;

  async function signInClient(
    email: string,
    orgId?: number,
  ): Promise<M2ApiClient> {
    const client = new M2ApiClient({
      baseUrl,
      getOrganizationId: () => (orgId ? String(orgId) : null),
    });
    const loginRes = await client.post<{ token: string }>('/auth/login', {
      email,
      password: passwordPlain,
    });
    const authed = new M2ApiClient({
      baseUrl,
      getAccessToken: () => loginRes.data.token,
      getOrganizationId: () => (orgId ? String(orgId) : null),
    });
    return authed;
  }

  beforeAll(async () => {
    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '5mb' }));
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
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr !== 'string') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const pwdHash = await hashPassword(passwordPlain);
    superAdminEmail = `sa-${runSuffix}@m2test.local`;
    orgAAdminEmail = `admin-a-${runSuffix}@m2test.local`;
    orgAUser1Email = `user1-a-${runSuffix}@m2test.local`;
    orgAUser2Email = `user2-a-${runSuffix}@m2test.local`;
    orgBAdminEmail = `admin-b-${runSuffix}@m2test.local`;

    const sa = await createLocalUserWithCredentials({
      email: superAdminEmail,
      loginId: `sa-${runSuffix}`,
      displayName: 'Test Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    superAdminId = sa.id;
    createdUserIds.push(sa.id);

    const adminA = await createLocalUserWithCredentials({
      email: orgAAdminEmail,
      loginId: `adm-a-${runSuffix}`,
      displayName: 'Org Alpha Team Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    orgAAdminId = adminA.id;
    createdUserIds.push(adminA.id);

    const user1A = await createLocalUserWithCredentials({
      email: orgAUser1Email,
      loginId: `u1-a-${runSuffix}`,
      displayName: 'Org Alpha User One',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    orgAUser1Id = user1A.id;
    createdUserIds.push(user1A.id);

    const user2A = await createLocalUserWithCredentials({
      email: orgAUser2Email,
      loginId: `u2-a-${runSuffix}`,
      displayName: 'Org Alpha User Two',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    orgAUser2Id = user2A.id;
    createdUserIds.push(user2A.id);

    const adminB = await createLocalUserWithCredentials({
      email: orgBAdminEmail,
      loginId: `adm-b-${runSuffix}`,
      displayName: 'Org Beta Team Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    orgBAdminId = adminB.id;
    createdUserIds.push(adminB.id);

    // Seed Org Alpha (ACTIVE) & Org Beta (PENDING)
    const [orgA] = await db
      .insert(organizations)
      .values({
        name: `Alpha Research ${runSuffix}`,
        code: `ALP-${runSuffix.slice(-6).toUpperCase()}`,
        orgPrefix: 'ALP',
        orgUid: `ALP-${runSuffix.slice(-4).toUpperCase()}-M2`,
        slug: `alpha-${runSuffix}`,
        contactEmail: orgAAdminEmail,
        organizationType: 'research',
        status: 'ACTIVE',
        subscriptionTier: 'enterprise',
        subscriptionStatus: 'verified_active',
        seatLimit: 50,
        primaryAdminUserId: orgAAdminId,
      })
      .returning();
    orgAId = orgA.id;
    orgAUid = orgA.orgUid ?? '';
    createdOrgIds.push(orgA.id);

    const [orgB] = await db
      .insert(organizations)
      .values({
        name: `Beta Health ${runSuffix}`,
        code: `BET-${runSuffix.slice(-6).toUpperCase()}`,
        orgPrefix: 'BET',
        orgUid: `BET-${runSuffix.slice(-4).toUpperCase()}-M2`,
        slug: `beta-${runSuffix}`,
        contactEmail: orgBAdminEmail,
        organizationType: 'healthcare',
        status: 'PENDING',
        subscriptionTier: 'foundation',
        subscriptionStatus: 'pending_verification',
        seatLimit: 10,
        primaryAdminUserId: orgBAdminId,
      })
      .returning();
    orgBId = orgB.id;
    createdOrgIds.push(orgB.id);

    await db.insert(organizationSettings).values([
      { organizationId: orgAId, timezone: 'Africa/Lagos', defaultExportFormat: 'xlsx' },
      { organizationId: orgBId, timezone: 'UTC', defaultExportFormat: 'csv' },
    ]);

    await db.insert(organizationMemberships).values([
      {
        organizationId: orgAId,
        userId: orgAAdminId,
        role: 'org_admin',
        status: 'active',
        invitedByUserId: superAdminId,
      },
      {
        organizationId: orgAId,
        userId: orgAUser1Id,
        role: 'org_user',
        status: 'active',
        invitedByUserId: orgAAdminId,
      },
      {
        organizationId: orgAId,
        userId: orgAUser2Id,
        role: 'org_user',
        status: 'active',
        invitedByUserId: orgAAdminId,
      },
      {
        organizationId: orgBId,
        userId: orgBAdminId,
        role: 'org_admin',
        status: 'active',
        invitedByUserId: superAdminId,
      },
    ]);

    // Seed storedFiles + Validation Jobs (User1 creates 1; OrgB has 1)
    const [valFileA1, valFileB1] = await db
      .insert(storedFiles)
      .values([
        {
          fileKey: `fk-${runSuffix}-a1`,
          organizationId: orgAId,
          uploadedByUserId: orgAUser1Id,
          originalName: 'beneficiaries_alpha.xlsx',
          safeName: 'beneficiaries_alpha.xlsx',
          extension: 'xlsx',
          mimeType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sizeBytes: 1024,
          checksumSha256: 'a'.repeat(64),
          objectKey: `test/${runSuffix}/beneficiaries_alpha.xlsx`,
          status: 'ACTIVE',
          scanStatus: 'CLEAN',
          sourceModuleId: 'm2-validation',
        },
        {
          fileKey: `fk-${runSuffix}-b1`,
          organizationId: orgBId,
          uploadedByUserId: orgBAdminId,
          originalName: 'beta_secret_workbook.xlsx',
          safeName: 'beta_secret_workbook.xlsx',
          extension: 'xlsx',
          mimeType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sizeBytes: 1024,
          checksumSha256: 'b'.repeat(64),
          objectKey: `test/${runSuffix}/beta_secret_workbook.xlsx`,
          status: 'ACTIVE',
          scanStatus: 'CLEAN',
          sourceModuleId: 'm2-validation',
        },
      ])
      .returning();

    const [valJobA1] = await db
      .insert(validationJobs)
      .values({
        organizationId: orgAId,
        jobCode: `VAL-${runSuffix}-01`,
        storedFileId: valFileA1.id,
        fileName: 'beneficiaries_alpha.xlsx',
        providerMode: 'sandbox_development',
        status: 'COMPLETED',
        phase: 'DONE',
        totalRecords: 10,
        processedRecords: 10,
        validCount: 8,
        failedCount: 2,
        unavailableCount: 0,
        createdByUserId: orgAUser1Id,
        completedAt: new Date(),
      })
      .returning();
    orgAValJobId = valJobA1.id;

    await db.insert(validationJobs).values({
      organizationId: orgBId,
      jobCode: `VAL-${runSuffix}-B1`,
      storedFileId: valFileB1.id,
      fileName: 'beta_secret_workbook.xlsx',
      providerMode: 'sandbox_development',
      status: 'COMPLETED',
      phase: 'DONE',
      totalRecords: 4,
      processedRecords: 4,
      validCount: 4,
      failedCount: 0,
      unavailableCount: 0,
      createdByUserId: orgBAdminId,
      completedAt: new Date(),
    });

    // Seed Collect Form, Records & Sync Logs in OrgA
    const [formA] = await db
      .insert(collectForms)
      .values({
        organizationId: orgAId,
        formCode: `FRM-${runSuffix.slice(-6).toUpperCase()}`,
        title: 'Clinic Intake Survey',
        status: 'ACTIVE',
        currentVersionNumber: 1,
        createdByUserId: orgAAdminId,
      })
      .returning();
    orgAFormId = formA.id;

    const [formVersionA] = await db
      .insert(collectFormVersions)
      .values({
        formId: orgAFormId,
        organizationId: orgAId,
        versionNumber: 1,
        versionLabel: 'v1.0',
        sourceVersionHash: `hash-${runSuffix}`,
        fieldCount: 1,
        schemaJson: {
          schemaFormatVersion: 1,
          title: 'Clinic Intake Survey',
          nodes: [
            {
              kind: 'question',
              id: 'q_facility',
              name: 'facility',
              label: 'Facility Name',
              type: 'text',
              validation: { required: true },
            },
          ],
        },
        publishedByUserId: orgAAdminId,
      })
      .returning();

    // Seed Submissions in OrgA (1 APPROVED User1, 1 REJECTED User2) & OrgB
    const [subApproved] = await db
      .insert(submissions)
      .values({
        organizationId: orgAId,
        sourceModuleId: 'm2-collect',
        sourceRecordRef: `REC-${runSuffix}-1`,
        submissionType: 'collect_submission',
        title: 'Alpha Clinic Approved Submission',
        status: 'APPROVED',
        currentVersion: 1,
        submittedByUserId: orgAUser1Id,
        submittedAt: new Date(),
        reviewedByUserId: orgAAdminId,
        decidedAt: new Date(),
      })
      .returning();

    const [subRejected] = await db
      .insert(submissions)
      .values({
        organizationId: orgAId,
        sourceModuleId: 'm2-validation',
        sourceRecordRef: `VAL-${runSuffix}-2`,
        submissionType: 'validation_report',
        title: 'Alpha Validation Rejected Submission',
        status: 'REJECTED',
        currentVersion: 1,
        submittedByUserId: orgAUser2Id,
        submittedAt: new Date(),
        reviewedByUserId: orgAAdminId,
        decidedAt: new Date(),
        rejectionReason: 'Account name mismatch on row 4',
      })
      .returning();

    await db.insert(submissions).values({
      organizationId: orgBId,
      sourceModuleId: 'm2-collect',
      sourceRecordRef: `BETA-${runSuffix}-99`,
      submissionType: 'collect_submission',
      title: 'Beta Secret Submission',
      status: 'APPROVED',
      currentVersion: 1,
      submittedByUserId: orgBAdminId,
      submittedAt: new Date(),
      reviewedByUserId: orgBAdminId,
      decidedAt: new Date(),
    });

    await db.insert(collectRecords).values([
      {
        organizationId: orgAId,
        formId: orgAFormId,
        formVersionId: formVersionA.id,
        formVersionNumber: 1,
        recordCode: `CREC-${runSuffix}-U1`,
        clientSubmissionId: `cli-u1-${runSuffix}`,
        idempotencyKey: `idem-u1-${runSuffix}`,
        collectorUserId: orgAUser1Id,
        title: 'User1 Field Record',
        rootAnswers: { facility: 'Central Alpha Clinic', count: 12 },
        attachmentRefs: [],
        syncState: 'SYNCED',
        linkedSubmissionId: subApproved.id,
        approvalStatusSnapshot: 'APPROVED',
      },
      {
        organizationId: orgAId,
        formId: orgAFormId,
        formVersionId: formVersionA.id,
        formVersionNumber: 1,
        recordCode: `CREC-${runSuffix}-U2`,
        clientSubmissionId: `cli-u2-${runSuffix}`,
        idempotencyKey: `idem-u2-${runSuffix}`,
        collectorUserId: orgAUser2Id,
        title: 'User2 Field Record',
        rootAnswers: { facility: 'North Alpha Clinic', count: 5 },
        attachmentRefs: [],
        syncState: 'FAILED',
        approvalStatusSnapshot: 'SUBMITTED',
      },
    ]);

    await db.insert(collectSyncLogs).values([
      {
        organizationId: orgAId,
        formId: orgAFormId,
        formVersionId: formVersionA.id,
        collectorUserId: orgAUser1Id,
        clientSubmissionId: `cli-u1-${runSuffix}`,
        idempotencyKey: `idem-sync-u1-${runSuffix}`,
        outcome: 'SYNCED',
        attemptNumber: 1,
        durationMs: 42,
      },
      {
        organizationId: orgAId,
        formId: orgAFormId,
        formVersionId: formVersionA.id,
        collectorUserId: orgAUser2Id,
        clientSubmissionId: `cli-u2-${runSuffix}`,
        idempotencyKey: `idem-sync-u2-${runSuffix}`,
        outcome: 'FAILED',
        attemptNumber: 2,
        errorMessage: 'Network timeout during sync',
        durationMs: 1200,
      },
    ]);

    await db.insert(savedAnalyses).values({
      organizationId: orgAId,
      createdByUserId: orgAUser1Id,
      scope: 'private',
      title: `Alpha Field Analysis ${runSuffix}`,
      datasetSourceType: 'collect_form',
      datasetRefId: String(orgAFormId),
      datasetName: 'Clinic Intake Survey',
      datasetVersion: 'v1',
      pivotConfig: { rows: ['facility'], columns: [], values: [] },
      filterConfig: { rules: [] },
      chartConfig: {
        chartType: 'bar',
        title: 'By Facility',
        showLegend: true,
        showDataLabels: false,
      },
      lastSummary: {
        totalSourceRows: 2,
        filteredRows: 2,
        uniqueRecords: 2,
        missingCounts: [],
        numericStats: [],
        categoryDistributions: [],
      },
      approvalStatus: 'APPROVED',
      approvedByUserId: orgAAdminId,
      approvedAt: new Date(),
    });

    await db.insert(organizationAuditEvents).values([
      {
        organizationId: orgAId,
        actorUserId: orgAUser1Id,
        actorRole: 'org_user',
        action: 'collect.record.submitted',
        result: 'success',
        targetType: 'collect_record',
        targetId: '1',
      },
      {
        organizationId: orgAId,
        actorUserId: orgAAdminId,
        actorRole: 'org_admin',
        action: 'organization.settings_updated',
        result: 'success',
        targetType: 'organization_settings',
        targetId: String(orgAId),
      },
    ]);

    await db.insert(auditEvents).values({
      organizationId: orgAId,
      actorUserId: superAdminId,
      actorRole: 'super_admin',
      action: 'organization.created',
      resourceType: 'organization',
      resourceId: String(orgAId),
    });

    invalidateReportingCache();
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db.delete(reportRuns).where(inArray(reportRuns.organizationId, createdOrgIds));
      await db.delete(savedReports).where(inArray(savedReports.organizationId, createdOrgIds));
      await db.delete(savedAnalyses).where(inArray(savedAnalyses.organizationId, createdOrgIds));
      await db.delete(collectSyncLogs).where(inArray(collectSyncLogs.organizationId, createdOrgIds));
      await db.delete(collectRecords).where(inArray(collectRecords.organizationId, createdOrgIds));
      await db.delete(collectFormVersions).where(inArray(collectFormVersions.organizationId, createdOrgIds));
      await db.delete(collectForms).where(inArray(collectForms.organizationId, createdOrgIds));
      await db.delete(validationRecords).where(inArray(validationRecords.organizationId, createdOrgIds));
      await db.delete(validationJobs).where(inArray(validationJobs.organizationId, createdOrgIds));
      await db.delete(exportJobs).where(inArray(exportJobs.organizationId, createdOrgIds));
      await db.delete(fileAccessLogs).where(inArray(fileAccessLogs.organizationId, createdOrgIds));
      await db.delete(fileShareLinks).where(inArray(fileShareLinks.organizationId, createdOrgIds));
      await db.delete(storedFiles).where(inArray(storedFiles.organizationId, createdOrgIds));
      await db.delete(submissionDecisions).where(inArray(submissionDecisions.organizationId, createdOrgIds));
      await db.delete(submissionVersions).where(inArray(submissionVersions.organizationId, createdOrgIds));
      await db.delete(submissions).where(inArray(submissions.organizationId, createdOrgIds));
      await db.delete(organizationAuditEvents).where(inArray(organizationAuditEvents.organizationId, createdOrgIds));
      await db.delete(organizationMemberPermissions).where(inArray(organizationMemberPermissions.organizationId, createdOrgIds));
      await db.delete(organizationMemberships).where(inArray(organizationMemberships.organizationId, createdOrgIds));
      await db.delete(organizationSettings).where(inArray(organizationSettings.organizationId, createdOrgIds));
      await db.delete(organizations).where(inArray(organizations.id, createdOrgIds));
    }

    if (createdUserIds.length > 0) {
      await db.delete(reportRuns).where(inArray(reportRuns.requestedByUserId, createdUserIds));
      await db.delete(savedReports).where(inArray(savedReports.createdByUserId, createdUserIds));
      await db.delete(auditEvents).where(inArray(auditEvents.actorUserId, createdUserIds));
      await db.delete(authSessions).where(inArray(authSessions.userId, createdUserIds));
      await db.delete(userRoleAssignments).where(inArray(userRoleAssignments.userId, createdUserIds));
      await db.delete(userCredentials).where(inArray(userCredentials.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }

    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  describe('Unit: Timezone-Aware Date Range Resolution', () => {
    it('resolves all supported presets accurately in UTC and custom IANA timezones', () => {
      const ref = new Date('2026-05-15T14:30:00.000Z');
      const todayLagos = resolveDateRange({
        preset: 'today',
        timezone: 'Africa/Lagos',
        now: ref,
      });
      // 2026-05-15 00:00 Africa/Lagos (+1) => 2026-05-14T23:00:00.000Z
      expect(todayLagos.fromDate).toBe('2026-05-14T23:00:00.000Z');
      expect(todayLagos.toDate).toBe('2026-05-15T22:59:59.999Z');

      const thisMonth = resolveDateRange({
        preset: 'this_month',
        timezone: 'UTC',
        now: ref,
      });
      expect(thisMonth.fromDate).toBe('2026-05-01T00:00:00.000Z');

      const prevMonth = resolveDateRange({
        preset: 'previous_month',
        timezone: 'UTC',
        now: ref,
      });
      expect(prevMonth.fromDate).toBe('2026-04-01T00:00:00.000Z');
      expect(prevMonth.toDate).toBe('2026-04-30T23:59:59.999Z');

      const last7 = resolveDateRange({
        preset: 'last_7_days',
        timezone: 'UTC',
        now: ref,
      });
      expect(last7.fromDate).toBe('2026-05-09T00:00:00.000Z');

      const custom = resolveDateRange({
        preset: 'custom',
        fromDate: '2026-05-01',
        toDate: '2026-05-10',
        timezone: 'UTC',
        now: ref,
      });
      expect(custom.fromDate).toBe('2026-05-01T00:00:00.000Z');
      expect(custom.toDate).toBe('2026-05-10T23:59:59.999Z');
    });

    it('rejects inverted custom date ranges', () => {
      expect(() =>
        resolveDateRange({
          preset: 'custom',
          fromDate: '2026-05-20',
          toDate: '2026-05-10',
          timezone: 'UTC',
        }),
      ).toThrow(/later/i);
    });
  });

  describe('Integration: Role-Specific Dashboards, RBAC & Tenant Isolation', () => {
    it('serves live database metrics on Super Admin dashboard and supports organization filtering without leaking secrets', async () => {
      const saClient = await signInClient(superAdminEmail);
      const res = await saClient.get<SuperAdminDashboardData>(
        '/reports/dashboards/super-admin?preset=last_30_days',
      );
      expect(res.ok).toBe(true);
      expect(res.data.role).toBe('super_admin');
      expect(res.data.kpis.totalOrganizations).toBeGreaterThanOrEqual(2);
      expect(res.data.kpis.pendingOrganizations).toBeGreaterThanOrEqual(1);
      expect(res.data.pendingApprovalsList.some((o) => o.id === String(orgBId))).toBe(true);
      expect(res.data.charts.organizationRegistrationTrends.projection.categories.length).toBeGreaterThan(0);

      // Verify zero credential/secret exposure in serialized payload
      const rawJson = JSON.stringify(res.data);
      expect(rawJson).not.toContain('passwordHash');
      expect(rawJson).not.toContain(passwordPlain);
      expect(rawJson).not.toContain('encryptedAccountNumber');

      // Repeated call uses cache
      const cachedRes = await saClient.get<SuperAdminDashboardData>(
        '/reports/dashboards/super-admin?preset=last_30_days',
      );
      expect(cachedRes.data.cached).toBe(true);

      // Organization-filtered Super Admin dashboard scopes numbers cleanly
      const filteredRes = await saClient.get<SuperAdminDashboardData>(
        `/reports/dashboards/super-admin?preset=last_30_days&organizationId=${orgAId}`,
      );
      expect(filteredRes.data.appliedFilters.organizationId).toBe(String(orgAId));
      expect(filteredRes.data.kpis.totalOrganizations).toBe(1);
      expect(filteredRes.data.kpis.totalCollectSubmissions).toBe(2);
    });

    it('serves live organization-isolated metrics on Org Admin dashboard and blocks cross-tenant or super-admin escalation', async () => {
      const orgAAdmin = await signInClient(orgAAdminEmail, orgAId);

      // Blocked from Super Admin platform dashboard
      await expect(
        orgAAdmin.get('/reports/dashboards/super-admin'),
      ).rejects.toMatchObject({ status: 403 });

      const dash = await orgAAdmin.get<OrgAdminDashboardData>(
        '/reports/dashboards/org-admin?preset=last_30_days',
      );
      expect(dash.data.role).toBe('org_admin');
      expect(dash.data.organization.id).toBe(String(orgAId));
      expect(dash.data.kpis.totalUsers).toBe(3); // orgAAdmin + 2 org_users
      expect(dash.data.kpis.totalValidationTasks).toBe(1);
      expect(dash.data.kpis.totalValidationReports).toBe(2);
      expect(dash.data.kpis.totalCollectForms).toBe(1);
      expect(dash.data.kpis.totalCollectSubmissions).toBe(2);
      expect(dash.data.kpis.totalAnalysisReports).toBe(1);
      expect(dash.data.kpis.approvedSubmissionsCount).toBe(1);
      expect(dash.data.kpis.rejectedSubmissionsCount).toBe(1);
      expect(dash.data.kpis.failedSynchronizationsCount).toBe(1);

      // Cross-tenant attempt using OrgB header is blocked
      const crossClient = await signInClient(orgAUid, orgBId);
      await expect(
        crossClient.get('/reports/dashboards/org-admin'),
      ).rejects.toMatchObject({ status: 403 });
    });

    it('scopes Org User dashboard strictly to personal records and blocks admin dashboards/reports', async () => {
      const user1Client = await signInClient(orgAUser1Email, orgAId);

      // Blocked from Super Admin and Org Admin dashboards
      await expect(
        user1Client.get('/reports/dashboards/super-admin'),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        user1Client.get('/reports/dashboards/org-admin'),
      ).rejects.toMatchObject({ status: 403 });

      const userDash = await user1Client.get<OrgUserDashboardData>(
        '/reports/dashboards/org-user?preset=last_30_days',
      );
      expect(userDash.data.role).toBe('org_user');
      // Only User1's own records (User2's collect submission & rejected submission are excluded)
      expect(userDash.data.kpis.myValidationReports).toBe(1);
      expect(userDash.data.kpis.myCollectSubmissions).toBe(1);
      expect(userDash.data.kpis.myApprovedSubmissions).toBe(1);
      expect(userDash.data.kpis.myRejectedSubmissions).toBe(0);
      expect(userDash.data.kpis.myFailedSyncCount).toBe(0);
      expect(userDash.data.kpis.myAnalysisReports).toBe(1);
    });

    it('invalidates cached dashboards when new organization data is persisted', async () => {
      const orgAAdmin = await signInClient(orgAUid, orgAId);
      const first = await orgAAdmin.get<OrgAdminDashboardData>(
        '/reports/dashboards/org-admin?preset=today',
      );
      const second = await orgAAdmin.get<OrgAdminDashboardData>(
        '/reports/dashboards/org-admin?preset=today',
      );
      expect(second.data.cached).toBe(true);

      // Add a new submission directly to DB; freshness signature busts cache cleanly
      await db.insert(submissions).values({
        organizationId: orgAId,
        sourceModuleId: 'm2-collect',
        sourceRecordRef: `FRESH-${runSuffix}`,
        submissionType: 'collect_submission',
        title: 'Fresh Submission For Cache Check',
        status: 'APPROVED',
        currentVersion: 1,
        submittedByUserId: orgAUser1Id,
        submittedAt: new Date(),
        reviewedByUserId: orgAAdminId,
        decidedAt: new Date(),
      });

      const third = await orgAAdmin.get<OrgAdminDashboardData>(
        '/reports/dashboards/org-admin?preset=today',
      );
      expect(third.data.cached).toBe(false);
      expect(third.data.kpis.approvedSubmissionsCount).toBe(
        first.data.kpis.approvedSubmissionsCount + 1,
      );
    });
  });

  describe('Integration: Unified Reporting Categories, Async Runs, Saved Reports & Granular RBAC', () => {
    it('executes all 9 report categories for Team Admin and enforces org_user boundaries', async () => {
      const orgAAdmin = await signInClient(orgAUid, orgAId);
      const user1 = await signInClient(orgAUser1Email, orgAId);

      // Metadata hides organization_activities from org_user
      const adminMeta = await orgAAdmin.get<ReportingMetadataResponse>(
        '/reports/metadata',
      );
      expect(adminMeta.data.categories).toHaveLength(9);
      const userMeta = await user1.get<ReportingMetadataResponse>(
        '/reports/metadata',
      );
      expect(
        userMeta.data.categories.some((c) => c.id === 'organization_activities'),
      ).toBe(false);

      // Execute each category as Org Admin
      for (const cat of adminMeta.data.categories) {
        const res = await orgAAdmin.post<ReportExecutionResult>(
          '/reports/generate',
          {
            category: cat.id,
            preset: 'last_30_days',
            page: 1,
            pageSize: 20,
          },
        );
        expect(res.ok).toBe(true);
        expect(res.data.status).toBe('COMPLETED');
        expect(res.data.category).toBe(cat.id);
        expect(res.data.columns.length).toBeGreaterThan(0);
        expect(res.data.summary.length).toBeGreaterThan(0);
      }

      // IDOR / Role checks for org_user:
      await expect(
        user1.post('/reports/generate', {
          category: 'organization_activities',
          preset: 'last_30_days',
        }),
      ).rejects.toMatchObject({ status: 403 });

      await expect(
        user1.post('/reports/generate', {
          category: 'collect_submissions',
          preset: 'last_30_days',
          userId: String(orgAUser2Id),
        }),
      ).rejects.toMatchObject({ status: 403 });

      // org_user collect_submissions returns strictly User1's record
      const userCollectRpt = await user1.post<ReportExecutionResult>(
        '/reports/generate',
        {
          category: 'collect_submissions',
          preset: 'last_30_days',
        },
      );
      expect(userCollectRpt.data.totalRows).toBe(1);
      expect(userCollectRpt.data.rows[0].recordCode).toBe(`CREC-${runSuffix}-U1`);
    });

    it('supports async background report runs, saved report definitions, and ownership enforcement', async () => {
      const user1 = await signInClient(orgAUser1Email, orgAId);
      const user2 = await signInClient(orgAUser2Email, orgAId);

      // 1) Async background run (202 QUEUED -> poll until COMPLETED)
      const queued = await user1.post<ReportExecutionResult>(
        '/reports/generate',
        {
          category: 'validation_activities',
          preset: 'last_30_days',
          validationJobId: String(orgAValJobId),
          asyncBackground: true,
        },
      );
      expect(queued.data.status).toBe('QUEUED');
      expect(queued.data.runId).toBeTruthy();

      let finalRun: ReportRunRecord | null = null;
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 80));
        const detail = await user1.get<{
          record: ReportRunRecord;
          resultSnapshot: ReportExecutionResult | null;
        }>(`/reports/runs/${queued.data.runId}`);
        if (detail.data.record.status === 'COMPLETED') {
          finalRun = detail.data.record;
          expect(detail.data.resultSnapshot?.totalRows).toBe(1);
          break;
        }
      }
      expect(finalRun?.status).toBe('COMPLETED');

      // User2 cannot inspect User1's private run
      await expect(
        user2.get(`/reports/runs/${queued.data.runId}`),
      ).rejects.toMatchObject({ status: 403 });

      // 2) Saved report CRUD + ownership check
      const saved = await user1.post<SavedReportRecord>('/reports/saved', {
        title: 'User1 Validation Monitor',
        scope: 'private',
        filters: {
          category: 'validation_activities',
          preset: 'last_30_days',
          module: 'm2-validation',
        },
      });
      expect(saved.data.title).toBe('User1 Validation Monitor');

      const listRes = await user1.get<PaginatedResult<SavedReportRecord>>(
        '/reports/saved',
      );
      expect(listRes.data.items.some((s) => s.id === saved.data.id)).toBe(true);

      await expect(
        user2.delete(`/reports/saved/${saved.data.id}`),
      ).rejects.toMatchObject({ status: 403 });

      const delRes = await user1.delete<{ deleted: boolean }>(
        `/reports/saved/${saved.data.id}`,
      );
      expect(delRes.data.deleted).toBe(true);
    });

    it('enforces granular member permissions when reports:view or reports:export is revoked', async () => {
      for (const permissionCode of ['reports:view', 'reports:export'] as const) {
        await db
          .insert(organizationMemberPermissions)
          .values({
            organizationId: orgAId,
            userId: orgAUser2Id,
            permissionCode,
            granted: false,
            updatedByUserId: orgAAdminId,
          })
          .onConflictDoUpdate({
            target: [
              organizationMemberPermissions.organizationId,
              organizationMemberPermissions.userId,
              organizationMemberPermissions.permissionCode,
            ],
            set: {
              granted: false,
              updatedByUserId: orgAAdminId,
            },
          });
      }

      const user2 = await signInClient(orgAUser2Email, orgAId);
      const mods = await user2.get<{
        modules: Array<{ id: string; authorized: boolean }>;
      }>('/modules');
      const rptMod = mods.data.modules.find((m) => m.id === 'm2-reporting');
      expect(rptMod?.authorized).toBe(false);

      await expect(
        user2.post('/reports/generate', {
          category: 'collect_submissions',
          preset: 'last_30_days',
        }),
      ).rejects.toMatchObject({ status: 403 });

      await expect(
        user2.post('/reports/export', {
          format: 'csv',
          title: 'Blocked Export',
          filters: {
            category: 'collect_submissions',
            preset: 'last_30_days',
          },
        }),
      ).rejects.toMatchObject({ status: 403 });
    });
  });

  describe('Integration: Module 006 Unified Report Exports (XLSX, CSV, PDF) & Share Links', () => {
    it('exports unified reports in Excel (.xlsx), CSV (.csv), and PDF (.pdf) with download, share link, and audit trail', async () => {
      const orgAAdmin = await signInClient(orgAUid, orgAId);

      // 1) XLSX
      const xlsxRes = await orgAAdmin.post<ReportExportResponse>(
        '/reports/export',
        {
          format: 'xlsx',
          title: 'Alpha Collect Report XLSX',
          filters: {
            category: 'collect_submissions',
            preset: 'last_30_days',
            formId: String(orgAFormId),
          },
          processImmediately: true,
        },
      );
      const xlsxJob: ExportJobRecord = xlsxRes.data.exportJob;
      expect(xlsxJob.status).toBe('COMPLETED');
      expect(xlsxJob.rowCount).toBe(2);
      const xlsxDownload = await orgAAdmin.downloadBlob(
        `/org/exports/${xlsxJob.id}/download`,
      );
      const xlsxBuf = Buffer.from(await xlsxDownload.blob.arrayBuffer());
      expect(xlsxBuf.subarray(0, 2).toString('utf8')).toBe('PK');

      // 2) CSV
      const csvRes = await orgAAdmin.post<ReportExportResponse>(
        '/reports/export',
        {
          format: 'csv',
          title: 'Alpha Validation Report CSV',
          filters: {
            category: 'validation_activities',
            preset: 'last_30_days',
          },
          processImmediately: true,
        },
      );
      expect(csvRes.data.exportJob.status).toBe('COMPLETED');
      const csvDownload = await orgAAdmin.downloadBlob(
        `/org/exports/${csvRes.data.exportJob.id}/download`,
      );
      const csvText = await csvDownload.blob.text();
      expect(csvText).toContain('Job Code,Workbook File,Status');
      expect(csvText).toContain(`VAL-${runSuffix}-01`);

      // 3) Branded PDF + Expiring Share Link
      const pdfRes = await orgAAdmin.post<ReportExportResponse>(
        '/reports/export',
        {
          format: 'pdf',
          title: 'Alpha Approved Submissions PDF',
          filters: {
            category: 'approved_submissions',
            preset: 'last_30_days',
          },
          formattingOptions: {
            orientation: 'landscape',
            includeSummary: true,
            includePageNumbers: true,
          },
          processImmediately: true,
        },
      );
      const pdfJob = pdfRes.data.exportJob;
      expect(pdfJob.status).toBe('COMPLETED');
      expect(pdfJob.outputFileId).toBeTruthy();

      const pdfDownload = await orgAAdmin.downloadBlob(
        `/org/exports/${pdfJob.id}/download`,
      );
      const pdfBuf = Buffer.from(await pdfDownload.blob.arrayBuffer());
      expect(pdfBuf.subarray(0, 5).toString('utf8')).toBe('%PDF-');

      // Create expiring share link via Module 006
      const shareRes = await orgAAdmin.post<FileShareLinkRecord>(
        `/org/files/${pdfJob.outputFileId}/share`,
        {
          permissionScope: 'download',
          expiresInHours: 24,
        },
      );
      expect(shareRes.data.shareUrl).toContain('/api/v1/shared/files/');

      // Verify report.exported audit event was recorded in organization_audit_events
      const orgAudits = await db
        .select()
        .from(organizationAuditEvents)
        .where(eq(organizationAuditEvents.organizationId, orgAId));
      expect(orgAudits.some((a) => a.action === 'report.exported')).toBe(true);
    });
  });
});
