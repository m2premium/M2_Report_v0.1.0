import http from 'node:http';
import { inArray } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalUserWithCredentials } from '../src/db/authRepository.ts';
import { db } from '../src/db/index.ts';
import {
  alphaActionProposals,
  alphaAiMessages,
  alphaAiSessions,
  alphaAttachments,
  alphaConversationParticipants,
  alphaConversations,
  alphaMessageReceipts,
  alphaMessages,
  auditEvents,
  authSessions,
  organizationAuditEvents,
  organizationMemberships,
  organizationSettings,
  organizations,
  storedFiles,
  userRoleAssignments,
  users,
  workflowNotifications,
} from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth/password.ts';
import { SlidingWindowRateLimiter } from '../src/server/auth/rateLimiter.ts';
import {
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import {
  setAlphaAiProviderForTest,
  type AlphaAiProviderInput,
} from '../src/server/services/alpha/alphaAiEngine.ts';
import { getNavigationForRole } from '../src/client/config/navigation.ts';
import { M2ApiClient } from '../src/shared/api/client.ts';
import type {
  AlphaActionProposalRecord,
  AlphaAiMessageRecord,
  AlphaAiSessionRecord,
  AlphaAttachmentMeta,
  AlphaContactOption,
  AlphaConversationRecord,
  AlphaMessageRecord,
} from '../src/shared/types/alpha.ts';

describe('M2R-ALPHA-UI-013: M2 Alpha Support Messaging, Ask Alpha & Security', () => {
  const runSuffix = `m13-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const passwordPlain = 'AlphaSupportTest#2026!';

  let server: http.Server;
  let baseUrl = '';

  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdConversationIds: number[] = [];
  const createdAiSessionIds: number[] = [];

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
  let orgBId = 0;

  let orgAAdminClient!: M2ApiClient;
  let orgAUser1Client!: M2ApiClient;
  let orgAUser2Client!: M2ApiClient;
  let orgBAdminClient!: M2ApiClient;

  async function signInClient(email: string, orgId?: number): Promise<M2ApiClient> {
    const client = new M2ApiClient({
      baseUrl,
      getOrganizationId: () => (orgId ? String(orgId) : null),
    });
    const loginRes = await client.post<{ token: string }>('/auth/login', {
      email,
      password: passwordPlain,
    });
    return new M2ApiClient({
      baseUrl,
      getAccessToken: () => loginRes.data.token,
      getOrganizationId: () => (orgId ? String(orgId) : null),
    });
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
      displayName: 'Alpha Super Admin',
      platformRole: 'super_admin',
      passwordHash: pwdHash,
    });
    superAdminId = sa.id;
    createdUserIds.push(sa.id);

    const adminA = await createLocalUserWithCredentials({
      email: orgAAdminEmail,
      loginId: `adm-a-${runSuffix}`,
      displayName: 'Alpha Org Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    orgAAdminId = adminA.id;
    createdUserIds.push(adminA.id);

    const user1A = await createLocalUserWithCredentials({
      email: orgAUser1Email,
      loginId: `u1-a-${runSuffix}`,
      displayName: 'Alpha Staff One',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    orgAUser1Id = user1A.id;
    createdUserIds.push(user1A.id);

    const user2A = await createLocalUserWithCredentials({
      email: orgAUser2Email,
      loginId: `u2-a-${runSuffix}`,
      displayName: 'Alpha Staff Two',
      platformRole: 'org_user',
      passwordHash: pwdHash,
    });
    orgAUser2Id = user2A.id;
    createdUserIds.push(user2A.id);

    const adminB = await createLocalUserWithCredentials({
      email: orgBAdminEmail,
      loginId: `adm-b-${runSuffix}`,
      displayName: 'Beta Secret Admin',
      platformRole: 'org_admin',
      passwordHash: pwdHash,
    });
    orgBAdminId = adminB.id;
    createdUserIds.push(adminB.id);

    const [orgA] = await db
      .insert(organizations)
      .values({
        name: `Alpha Primary ${runSuffix}`,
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
    createdOrgIds.push(orgA.id);

    const [orgB] = await db
      .insert(organizations)
      .values({
        name: `Beta Confidential ${runSuffix}`,
        code: `BET-${runSuffix.slice(-6).toUpperCase()}`,
        orgPrefix: 'BET',
        orgUid: `BET-${runSuffix.slice(-4).toUpperCase()}-M2`,
        slug: `beta-${runSuffix}`,
        contactEmail: orgBAdminEmail,
        organizationType: 'healthcare',
        status: 'ACTIVE',
        subscriptionTier: 'enterprise',
        subscriptionStatus: 'verified_active',
        seatLimit: 50,
        primaryAdminUserId: orgBAdminId,
      })
      .returning();
    orgBId = orgB.id;
    createdOrgIds.push(orgB.id);

    await db.insert(organizationSettings).values([
      { organizationId: orgAId, timezone: 'Africa/Lagos', defaultExportFormat: 'xlsx' },
      { organizationId: orgBId, timezone: 'Africa/Lagos', defaultExportFormat: 'xlsx' },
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

    orgAAdminClient = await signInClient(orgAAdminEmail, orgAId);
    orgAUser1Client = await signInClient(orgAUser1Email, orgAId);
    orgAUser2Client = await signInClient(orgAUser2Email, orgAId);
    orgBAdminClient = await signInClient(orgBAdminEmail, orgBId);
  });

  afterAll(async () => {
    setAlphaAiProviderForTest(null);

    if (createdAiSessionIds.length > 0) {
      await db
        .delete(alphaAiMessages)
        .where(inArray(alphaAiMessages.sessionId, createdAiSessionIds))
        .catch(() => undefined);
      await db
        .delete(alphaActionProposals)
        .where(inArray(alphaActionProposals.sessionId, createdAiSessionIds))
        .catch(() => undefined);
      await db
        .delete(alphaAiSessions)
        .where(inArray(alphaAiSessions.id, createdAiSessionIds))
        .catch(() => undefined);
    }

    if (createdConversationIds.length > 0) {
      const msgRows = await db
        .select({ id: alphaMessages.id })
        .from(alphaMessages)
        .where(inArray(alphaMessages.conversationId, createdConversationIds));
      const msgIds = msgRows.map((m) => m.id);
      if (msgIds.length > 0) {
        await db
          .delete(alphaMessageReceipts)
          .where(inArray(alphaMessageReceipts.messageId, msgIds))
          .catch(() => undefined);
      }
      await db
        .delete(alphaMessages)
        .where(inArray(alphaMessages.conversationId, createdConversationIds))
        .catch(() => undefined);
      await db
        .delete(alphaAttachments)
        .where(inArray(alphaAttachments.conversationId, createdConversationIds))
        .catch(() => undefined);
      await db
        .delete(alphaConversationParticipants)
        .where(
          inArray(alphaConversationParticipants.conversationId, createdConversationIds),
        )
        .catch(() => undefined);
      await db
        .delete(alphaConversations)
        .where(inArray(alphaConversations.id, createdConversationIds))
        .catch(() => undefined);
    }

    if (createdOrgIds.length > 0) {
      await db
        .delete(workflowNotifications)
        .where(inArray(workflowNotifications.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(storedFiles)
        .where(inArray(storedFiles.organizationId, createdOrgIds))
        .catch(() => undefined);
      await db
        .delete(organizationAuditEvents)
        .where(inArray(organizationAuditEvents.organizationId, createdOrgIds))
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
        .delete(users)
        .where(inArray(users.id, createdUserIds))
        .catch(() => undefined);
    }

    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('exposes ONLY CHAT and ASK ALPHA in role navigation (no internal engine UI)', () => {
    for (const role of ['super_admin', 'org_admin', 'org_user'] as const) {
      const items = getNavigationForRole(role);
      const labels = items.map((i) => i.label);
      expect(labels).toContain('CHAT');
      expect(labels).toContain('ASK ALPHA');
      expect(
        items.some((i) =>
          /engine|knowledge\s*base|document\s*intelligence|ai\s*config/i.test(
            i.label,
          ),
        ),
      ).toBe(false);
    }
  });

  it(
    'enforces RBAC & tenant isolation on contacts and conversation creation',
    async () => {
      const contactsRes = await orgAUser1Client.get<{ items: AlphaContactOption[] }>(
        '/alpha/chat/contacts',
      );
      const contactUserIds = contactsRes.data.items.map((c) => Number(c.userId));
      expect(contactUserIds).toContain(orgAAdminId);
      expect(contactUserIds).toContain(orgAUser2Id);
      expect(contactUserIds).not.toContain(orgBAdminId);
      expect(contactUserIds).not.toContain(superAdminId);

      // Org user cannot open a direct chat with Org B admin or Super Admin
      await expect(
        orgAUser1Client.post('/alpha/chat/conversations', {
          conversationType: 'private_direct',
          targetUserId: orgBAdminId,
        }),
      ).rejects.toMatchObject({ status: 403 });

      await expect(
        orgAUser1Client.post('/alpha/chat/conversations', {
          conversationType: 'private_direct',
          targetUserId: superAdminId,
        }),
      ).rejects.toMatchObject({ status: 403 });

      // Org Admin CAN contact Super Admin and open org broadcast
      const adminContactsRes = await orgAAdminClient.get<{
        items: AlphaContactOption[];
      }>('/alpha/chat/contacts');
      expect(adminContactsRes.data.items.map((c) => Number(c.userId))).toContain(
        superAdminId,
      );

      const supportRes = await orgAAdminClient.post<{
        conversation: AlphaConversationRecord;
      }>('/alpha/chat/conversations', {
        conversationType: 'platform_support',
        title: 'Org Admin Escalation',
      });
      createdConversationIds.push(Number(supportRes.data.conversation.id));
      expect(supportRes.data.conversation.conversationType).toBe('platform_support');
    },
    30_000,
  );

  it(
    'supports messaging, deduplication, read receipts, attachments, and rejects spoofed files',
    async () => {
      const convRes = await orgAUser1Client.post<{
        conversation: AlphaConversationRecord;
      }>('/alpha/chat/conversations', {
        conversationType: 'private_direct',
        targetUserId: orgAUser2Id,
      });
      const convId = convRes.data.conversation.id;
      createdConversationIds.push(Number(convId));

      // Offline retry idempotency test
      const dedupKey = `offline_${Date.now()}`;
      const send1 = await orgAUser1Client.post<{
        message: AlphaMessageRecord;
        deduplicated: boolean;
      }>(`/alpha/chat/conversations/${convId}/messages`, {
        clientMessageId: dedupKey,
        messageType: 'text',
        body: 'Field tally is complete for Sector 2.',
      });
      expect(send1.data.deduplicated).toBe(false);

      const send2 = await orgAUser1Client.post<{
        message: AlphaMessageRecord;
        deduplicated: boolean;
      }>(`/alpha/chat/conversations/${convId}/messages`, {
        clientMessageId: dedupKey,
        messageType: 'text',
        body: 'Field tally is complete for Sector 2.',
      });
      expect(send2.data.deduplicated).toBe(true);
      expect(send2.data.message.id).toBe(send1.data.message.id);

      // Org B Admin is forbidden from reading Org A's thread
      await expect(
        orgBAdminClient.get(`/alpha/chat/conversations/${convId}/messages`),
      ).rejects.toMatchObject({ status: 403 });

      // Magic-byte spoofing rejection (plain text claiming image/png)
      const fakePng = Buffer.from('not really a png file at all');
      await expect(
        orgAUser1Client.uploadBinary(
          `/alpha/chat/conversations/${convId}/attachments`,
          fakePng,
          {
            'Content-Type': 'image/png',
            'X-File-Name': encodeURIComponent('spoofed.png'),
            'X-Mime-Type': 'image/png',
          },
        ),
      ).rejects.toMatchObject({ status: 400 });

      // Valid plain text attachment upload + message + authorized download
      const validNote = Buffer.from('District verification checklist\nItem 1: Verified');
      const attUpload = await orgAUser1Client.uploadBinary<{
        attachment: AlphaAttachmentMeta;
      }>(`/alpha/chat/conversations/${convId}/attachments`, validNote, {
        'Content-Type': 'text/plain',
        'X-File-Name': encodeURIComponent('checklist.txt'),
        'X-Mime-Type': 'text/plain',
      });
      expect(attUpload.data.attachment.previewKind).toBe('document');

      await orgAUser1Client.post(`/alpha/chat/conversations/${convId}/messages`, {
        messageType: 'document',
        body: 'Attached checklist',
        alphaAttachmentId: Number(attUpload.data.attachment.alphaAttachmentId),
      });

      // User 2 reads thread & marks read -> upgrades status to READ
      const user2Thread = await orgAUser2Client.get<{
        messages: AlphaMessageRecord[];
      }>(`/alpha/chat/conversations/${convId}/messages`);
      expect(user2Thread.data.messages.length).toBeGreaterThanOrEqual(2);

      const endpoint = attUpload.data.attachment.downloadUrl.replace(/^\/api\/v1/, '');
      const downloaded = await orgAUser2Client.downloadBlob(endpoint);
      expect(await downloaded.blob.text()).toContain('District verification checklist');

      // Org B cannot download Org A attachment
      await expect(orgBAdminClient.downloadBlob(endpoint)).rejects.toMatchObject({
        status: 403,
      });

      await orgAUser2Client.post(`/alpha/chat/conversations/${convId}/read`, {
        upToMessageId: Number(send1.data.message.id),
      });

      const user1ThreadAfter = await orgAUser1Client.get<{
        messages: AlphaMessageRecord[];
      }>(`/alpha/chat/conversations/${convId}/messages`);
      const originalMsg = user1ThreadAfter.data.messages.find(
        (m) => m.id === send1.data.message.id,
      );
      expect(originalMsg?.deliveryStatus).toBe('READ');
    },
    30_000,
  );

  it(
    'scopes Ask Alpha by RBAC/tenant and requires explicit actionHash approval before execution',
    async () => {
      let capturedProviderInput: AlphaAiProviderInput | undefined;
      setAlphaAiProviderForTest({
        async generateResponse(input) {
          capturedProviderInput = input;
          return {
            answerText:
              'Zan iya haɗa maka rahoton ayyukanka don duba bayanai kafin ka tabbatar.',
            language: input.language,
            interactionId: `int-test-${Date.now()}`,
            proposedAction: {
              actionType: 'create_report',
              title: 'Generate User Activities Report',
              explanation:
                'Runs your personal activities report for the last 30 days in Alpha Primary.',
              targetDescription: 'User Activities Report (last 30 days)',
              expectedResult: 'Structured summary of your permitted activity records.',
              payloadJson: {
                category: 'user_activities',
                preset: 'last_30_days',
              },
            },
          };
        },
      });

      // Bilingual Hausa query -> detects 'ha', returns pending proposal, and NEVER leaks Org B context
      const askRes = await orgAUser1Client.post<{
        session: AlphaAiSessionRecord;
        userMessage: AlphaAiMessageRecord;
        assistantMessage: AlphaAiMessageRecord;
      }>('/alpha/ai/ask', {
        question: 'Don Allah taƙaita min rahoto da bayani game da ayyukana',
        languageHint: 'auto',
      });

      createdAiSessionIds.push(Number(askRes.data.session.id));
      expect(askRes.data.userMessage.language).toBe('ha');
      expect(askRes.data.assistantMessage.language).toBe('ha');
      expect(capturedProviderInput?.contextSummary).not.toContain('Beta Confidential');

      const proposal = askRes.data.assistantMessage.proposal as AlphaActionProposalRecord;
      expect(proposal).toBeTruthy();
      expect(proposal.status).toBe('PENDING_APPROVAL');
      expect(proposal.executedAt).toBeNull();

      // Another user cannot approve User 1's proposal
      await expect(
        orgAAdminClient.post(`/alpha/ai/proposals/${proposal.id}/approve`, {
          actionHash: proposal.actionHash,
        }),
      ).rejects.toMatchObject({ status: 403 });

      // Tampered actionHash is blocked
      await expect(
        orgAUser1Client.post(`/alpha/ai/proposals/${proposal.id}/approve`, {
          actionHash: '0000000000000000tampered0000000000000000',
        }),
      ).rejects.toMatchObject({ status: 403 });

      // Valid approval executes action once and returns APPROVED_EXECUTED
      const approvedRes = await orgAUser1Client.post<{
        proposal: AlphaActionProposalRecord;
      }>(`/alpha/ai/proposals/${proposal.id}/approve`, {
        actionHash: proposal.actionHash,
      });
      expect(approvedRes.data.proposal.status).toBe('APPROVED_EXECUTED');
      expect(approvedRes.data.proposal.executionResultJson?.kind).toBe(
        'report_generated',
      );

      // Replay approval attempt fails cleanly with 409 CONFLICT
      await expect(
        orgAUser1Client.post(`/alpha/ai/proposals/${proposal.id}/approve`, {
          actionHash: proposal.actionHash,
        }),
      ).rejects.toMatchObject({ status: 409 });

      // Rejection flow verification
      const ask2Res = await orgAUser1Client.post<{
        session: AlphaAiSessionRecord;
        assistantMessage: AlphaAiMessageRecord;
      }>('/alpha/ai/ask', {
        sessionId: Number(askRes.data.session.id),
        question: 'Prepare another summary report',
        languageHint: 'en',
      });
      const prop2 = ask2Res.data.assistantMessage.proposal!;
      const rejectedRes = await orgAUser1Client.post<{
        proposal: AlphaActionProposalRecord;
      }>(`/alpha/ai/proposals/${prop2.id}/reject`, {});
      expect(rejectedRes.data.proposal.status).toBe('REJECTED');
    },
    30_000,
  );
});
