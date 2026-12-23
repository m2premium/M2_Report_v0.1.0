import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import { and, desc, eq, gt, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import { recordOrganizationAuditEvent } from '../../../db/organizationRepository.ts';
import { getUserMemberships } from '../../../db/repositories.ts';
import {
  alphaAttachments,
  alphaConversationParticipants,
  alphaConversations,
  alphaMessageReceipts,
  alphaMessages,
  organizationMemberships,
  organizations,
  users,
  workflowNotifications,
} from '../../../db/schema.ts';
import type {
  AlphaAttachmentMeta,
  AlphaContactOption,
  AlphaConversationRecord,
  AlphaConversationType,
  AlphaDeliveryStatus,
  AlphaMessageRecord,
  AlphaMessageType,
  AlphaParticipantSummary,
} from '../../../shared/types/alpha.ts';
import type {
  AuthenticatedPrincipal,
  PlatformRole,
  TenantContext,
} from '../../../shared/types/tenant.ts';
import {
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from '../../errors/AppError.ts';
import {
  HttpMalwareScannerClient,
  validateDeclaredFormatMetadata,
  verifyMagicBytesMatchesFormat,
} from '../fileSecurity.ts';
import { auditLogger } from '../platformServices.ts';
import { getStoredFileRawById } from '../../../db/storageRepository.ts';
import { resolveStorageProvider } from '../storageProvider.ts';
import { uploadDirectFile } from '../storageService.ts';
import {
  assertCanAccessConversation,
  resolveAuthorizedConversationParticipants,
} from './alphaAuthzEngine.ts';
import {
  broadcastToAlphaUsers,
  hasActiveRealtimeConnection,
} from './alphaRealtimeEngine.ts';

const ALLOWED_CHAT_EXTENSIONS = [
  'png',
  'jpg',
  'jpeg',
  'webp',
  'pdf',
  'xlsx',
  'csv',
  'docx',
  'txt',
  'json',
  'webm',
  'ogg',
  'wav',
  'mp3',
  'm4a',
] as const;

const MAX_CHAT_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB

function classifyPreviewKind(extension: string): 'voice' | 'image' | 'document' {
  const ext = extension.toLowerCase();
  if (['webm', 'ogg', 'wav', 'mp3', 'm4a'].includes(ext)) return 'voice';
  if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return 'image';
  return 'document';
}

function summarizeMessagePreview(
  messageType: AlphaMessageType,
  body: string,
  attachment?: AlphaAttachmentMeta | null,
): string {
  const trimmed = body.trim();
  if (trimmed) return trimmed.slice(0, 140);
  if (messageType === 'voice') {
    return attachment?.durationSeconds
      ? `Voice message (${attachment.durationSeconds}s)`
      : 'Voice message';
  }
  if (messageType === 'image') {
    return attachment ? `Image: ${attachment.fileName}` : 'Image attachment';
  }
  if (messageType === 'document') {
    return attachment ? `Document: ${attachment.fileName}` : 'Document attachment';
  }
  return 'Message';
}

async function hydrateConversationRecords(
  convRows: (typeof alphaConversations.$inferSelect)[],
  viewerUserId: number,
): Promise<AlphaConversationRecord[]> {
  if (convRows.length === 0) return [];
  const convIds = convRows.map((c) => c.id);
  const orgIds = Array.from(
    new Set(
      convRows
        .map((c) => c.organizationId)
        .filter((id): id is number => id !== null),
    ),
  );

  const [participantRows, orgRows] = await Promise.all([
    db
      .select({
        participant: alphaConversationParticipants,
        user: {
          id: users.id,
          uid: users.uid,
          assignedUid: users.assignedUid,
          displayName: users.displayName,
          email: users.email,
          loginId: users.loginId,
          platformRole: users.platformRole,
        },
      })
      .from(alphaConversationParticipants)
      .innerJoin(users, eq(users.id, alphaConversationParticipants.userId))
      .where(inArray(alphaConversationParticipants.conversationId, convIds)),
    orgIds.length > 0
      ? db
          .select({ id: organizations.id, name: organizations.name })
          .from(organizations)
          .where(inArray(organizations.id, orgIds))
      : Promise.resolve([]),
  ]);

  const orgNameMap = new Map(orgRows.map((o) => [o.id, o.name]));
  const membershipMap = new Map<string, 'org_admin' | 'org_user'>();
  if (orgIds.length > 0) {
    const partUserIds = Array.from(
      new Set(participantRows.map((p) => p.participant.userId)),
    );
    if (partUserIds.length > 0) {
      const mems = await db
        .select({
          organizationId: organizationMemberships.organizationId,
          userId: organizationMemberships.userId,
          role: organizationMemberships.role,
        })
        .from(organizationMemberships)
        .where(
          and(
            inArray(organizationMemberships.organizationId, orgIds),
            inArray(organizationMemberships.userId, partUserIds),
          ),
        );
      for (const m of mems) {
        membershipMap.set(
          `${m.organizationId}:${m.userId}`,
          m.role as 'org_admin' | 'org_user',
        );
      }
    }
  }

  return convRows.map((conv) => {
    const rowsForConv = participantRows.filter(
      (p) => p.participant.conversationId === conv.id,
    );
    const participants: AlphaParticipantSummary[] = rowsForConv.map((p) => ({
      userId: String(p.user.id),
      uid: p.user.uid,
      assignedUid: p.user.assignedUid,
      displayName:
        p.user.displayName?.trim() || p.user.loginId || p.user.email,
      email: p.user.email,
      platformRole: p.user.platformRole as PlatformRole,
      membershipRole: conv.organizationId
        ? membershipMap.get(`${conv.organizationId}:${p.user.id}`) ?? null
        : null,
      organizationId: conv.organizationId ? String(conv.organizationId) : null,
      organizationName: conv.organizationId
        ? orgNameMap.get(conv.organizationId) ?? null
        : null,
      lastReadMessageId: p.participant.lastReadMessageId
        ? String(p.participant.lastReadMessageId)
        : null,
      lastReadAt: p.participant.lastReadAt
        ? p.participant.lastReadAt.toISOString()
        : null,
      unreadCount: p.participant.unreadCount,
    }));

    const viewerPart = rowsForConv.find(
      (p) => p.participant.userId === viewerUserId,
    );
    const otherPeer =
      conv.conversationType === 'private_direct'
        ? participants.find((p) => Number(p.userId) !== viewerUserId)
        : undefined;

    return {
      id: String(conv.id),
      conversationCode: conv.conversationCode,
      organizationId: conv.organizationId ? String(conv.organizationId) : null,
      organizationName: conv.organizationId
        ? orgNameMap.get(conv.organizationId) ?? null
        : null,
      conversationType: conv.conversationType as AlphaConversationType,
      title: otherPeer ? otherPeer.displayName : conv.title,
      status: (conv.status as 'OPEN' | 'ARCHIVED') ?? 'OPEN',
      lastMessageAt: conv.lastMessageAt
        ? conv.lastMessageAt.toISOString()
        : null,
      lastMessagePreview: conv.lastMessagePreview,
      unreadCount: viewerPart?.participant.unreadCount ?? 0,
      participants,
      createdAt: conv.createdAt.toISOString(),
      updatedAt: conv.updatedAt.toISOString(),
    };
  });
}

async function hydrateMessageRecords(
  msgRows: (typeof alphaMessages.$inferSelect)[],
  viewerUserId: number,
): Promise<AlphaMessageRecord[]> {
  if (msgRows.length === 0) return [];
  const senderIds = Array.from(new Set(msgRows.map((m) => m.senderUserId)));
  const msgIds = msgRows.map((m) => m.id);

  const [senderRows, receiptRows] = await Promise.all([
    db
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        loginId: users.loginId,
        platformRole: users.platformRole,
        assignedUid: users.assignedUid,
      })
      .from(users)
      .where(inArray(users.id, senderIds)),
    db
      .select()
      .from(alphaMessageReceipts)
      .where(inArray(alphaMessageReceipts.messageId, msgIds)),
  ]);

  const senderMap = new Map(senderRows.map((s) => [s.id, s]));

  return msgRows.map((m) => {
    const sender = senderMap.get(m.senderUserId);
    const receipts = receiptRows.filter((r) => r.messageId === m.id);
    const readCount = receipts.filter((r) => r.status === 'READ').length;
    const deliveredCount = receipts.length;
    const effectiveStatus: AlphaDeliveryStatus =
      readCount > 0
        ? 'READ'
        : deliveredCount > 0 || m.deliveryStatus === 'DELIVERED'
          ? 'DELIVERED'
          : (m.deliveryStatus as AlphaDeliveryStatus) || 'SENT';

    return {
      id: String(m.id),
      conversationId: String(m.conversationId),
      organizationId: m.organizationId ? String(m.organizationId) : null,
      senderUserId: String(m.senderUserId),
      senderName:
        sender?.displayName?.trim() ||
        sender?.loginId ||
        sender?.email ||
        'User',
      senderRole: sender?.platformRole ?? 'org_user',
      senderUid: sender?.assignedUid ?? null,
      clientMessageId: m.clientMessageId,
      messageType: (m.messageType as AlphaMessageType) ?? 'text',
      body: m.body,
      attachment: m.attachmentMeta ?? null,
      deliveryStatus: effectiveStatus,
      deliveredCount,
      readCount,
      isOwn: m.senderUserId === viewerUserId,
      createdAt: m.createdAt.toISOString(),
      updatedAt: m.updatedAt.toISOString(),
    };
  });
}

export async function listAuthorizedChatContacts(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
  search?: string;
}): Promise<AlphaContactOption[]> {
  const actorUserId = Number(input.principal.userId);
  const actorRole = input.principal.platformRole;
  const activeOrgId = input.tenantContext
    ? Number(input.tenantContext.organizationId)
    : null;
  const effectiveRole = input.tenantContext?.effectiveRole ?? actorRole;
  const q = (input.search ?? '').trim().toLowerCase();

  const results: AlphaContactOption[] = [];
  const seen = new Set<number>();

  if (actorRole === 'super_admin') {
    // Super Admin can message any active Org Admin, Fellow Super Admin, or selected-org staff
    const rows = activeOrgId
      ? await db
          .select({
            userId: users.id,
            assignedUid: users.assignedUid,
            displayName: users.displayName,
            email: users.email,
            loginId: users.loginId,
            platformRole: users.platformRole,
            membershipRole: organizationMemberships.role,
            organizationId: organizationMemberships.organizationId,
            organizationName: organizations.name,
          })
          .from(organizationMemberships)
          .innerJoin(users, eq(users.id, organizationMemberships.userId))
          .innerJoin(
            organizations,
            eq(organizations.id, organizationMemberships.organizationId),
          )
          .where(
            and(
              eq(organizationMemberships.organizationId, activeOrgId),
              ne(users.id, actorUserId),
              inArray(users.accountStatus, ['active', 'pending_activation']),
            ),
          )
      : await db
          .select({
            userId: users.id,
            assignedUid: users.assignedUid,
            displayName: users.displayName,
            email: users.email,
            loginId: users.loginId,
            platformRole: users.platformRole,
            membershipRole: organizationMemberships.role,
            organizationId: organizationMemberships.organizationId,
            organizationName: organizations.name,
          })
          .from(users)
          .leftJoin(
            organizationMemberships,
            eq(organizationMemberships.userId, users.id),
          )
          .leftJoin(
            organizations,
            eq(organizations.id, organizationMemberships.organizationId),
          )
          .where(
            and(
              ne(users.id, actorUserId),
              inArray(users.accountStatus, ['active', 'pending_activation']),
            ),
          )
          .limit(100);

    for (const r of rows) {
      if (seen.has(r.userId)) continue;
      seen.add(r.userId);
      const option: AlphaContactOption = {
        userId: String(r.userId),
        assignedUid: r.assignedUid,
        displayName: r.displayName?.trim() || r.loginId || r.email,
        email: r.email,
        platformRole: r.platformRole as PlatformRole,
        membershipRole:
          (r.membershipRole as 'org_admin' | 'org_user' | null) ?? null,
        organizationId: r.organizationId ? String(r.organizationId) : null,
        organizationName: r.organizationName ?? null,
        channelHint:
          r.platformRole === 'super_admin'
            ? 'direct'
            : r.membershipRole === 'org_admin'
              ? 'super_admin_support'
              : 'direct',
      };
      results.push(option);
    }
  } else {
    // Active Organization peers (same organization ONLY)
    if (activeOrgId) {
      const orgRows = await db
        .select({
          userId: users.id,
          assignedUid: users.assignedUid,
          displayName: users.displayName,
          email: users.email,
          loginId: users.loginId,
          platformRole: users.platformRole,
          membershipRole: organizationMemberships.role,
          organizationName: organizations.name,
        })
        .from(organizationMemberships)
        .innerJoin(users, eq(users.id, organizationMemberships.userId))
        .innerJoin(
          organizations,
          eq(organizations.id, organizationMemberships.organizationId),
        )
        .where(
          and(
            eq(organizationMemberships.organizationId, activeOrgId),
            ne(users.id, actorUserId),
            inArray(users.accountStatus, ['active', 'pending_activation']),
          ),
        );

      for (const r of orgRows) {
        if (seen.has(r.userId)) continue;
        seen.add(r.userId);
        results.push({
          userId: String(r.userId),
          assignedUid: r.assignedUid,
          displayName: r.displayName?.trim() || r.loginId || r.email,
          email: r.email,
          platformRole: r.platformRole as PlatformRole,
          membershipRole: r.membershipRole as 'org_admin' | 'org_user',
          organizationId: String(activeOrgId),
          organizationName: r.organizationName,
          channelHint:
            r.membershipRole === 'org_admin' ? 'org_admin_support' : 'direct',
        });
      }
    }

    // Organization Admin can directly reach active Super Admins
    if (effectiveRole === 'org_admin') {
      const superAdmins = await db
        .select({
          userId: users.id,
          assignedUid: users.assignedUid,
          displayName: users.displayName,
          email: users.email,
          loginId: users.loginId,
          platformRole: users.platformRole,
        })
        .from(users)
        .where(
          and(
            eq(users.platformRole, 'super_admin'),
            eq(users.accountStatus, 'active'),
          ),
        );
      for (const sa of superAdmins) {
        if (seen.has(sa.userId)) continue;
        seen.add(sa.userId);
        results.push({
          userId: String(sa.userId),
          assignedUid: sa.assignedUid,
          displayName: sa.displayName?.trim() || sa.loginId || sa.email,
          email: sa.email,
          platformRole: 'super_admin',
          membershipRole: null,
          organizationId: null,
          organizationName: 'Platform Administration',
          channelHint: 'super_admin_support',
        });
      }
    }
  }

  if (!q) return results;
  return results.filter(
    (c) =>
      c.displayName.toLowerCase().includes(q) ||
      c.email.toLowerCase().includes(q) ||
      (c.assignedUid ?? '').toLowerCase().includes(q),
  );
}

export async function listUserChatConversations(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
}): Promise<{
  items: AlphaConversationRecord[];
  totalUnread: number;
}> {
  const userId = Number(input.principal.userId);
  const activeOrgId = input.tenantContext
    ? Number(input.tenantContext.organizationId)
    : null;
  const memberships = await getUserMemberships(userId);
  const allowedOrgIds = memberships.map((m) => Number(m.organizationId));

  const participantLinks = await db
    .select({ conversationId: alphaConversationParticipants.conversationId })
    .from(alphaConversationParticipants)
    .where(eq(alphaConversationParticipants.userId, userId));

  if (participantLinks.length === 0) {
    return { items: [], totalUnread: 0 };
  }

  const convIds = participantLinks.map((p) => p.conversationId);
  let convRows = await db
    .select()
    .from(alphaConversations)
    .where(inArray(alphaConversations.id, convIds))
    .orderBy(desc(alphaConversations.lastMessageAt), desc(alphaConversations.updatedAt))
    .limit(60);

  if (input.principal.platformRole !== 'super_admin') {
    convRows = convRows.filter((c) => {
      if (c.organizationId === null) return true;
      if (activeOrgId !== null) return c.organizationId === activeOrgId;
      return allowedOrgIds.includes(c.organizationId);
    });
  } else if (activeOrgId !== null) {
    convRows = convRows.filter(
      (c) => c.organizationId === null || c.organizationId === activeOrgId,
    );
  }

  const hydrated = await hydrateConversationRecords(convRows, userId);
  const totalUnread = hydrated.reduce((sum, c) => sum + c.unreadCount, 0);
  return { items: hydrated, totalUnread };
}

export async function createOrOpenConversation(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
  conversationType: AlphaConversationType;
  targetUserId?: number | null;
  title?: string | null;
  requestId?: string;
}): Promise<AlphaConversationRecord> {
  const actorUserId = Number(input.principal.userId);
  const resolved = await resolveAuthorizedConversationParticipants({
    principal: input.principal,
    tenantContext: input.tenantContext,
    conversationType: input.conversationType,
    targetUserId: input.targetUserId,
    requestId: input.requestId,
  });

  if (resolved.directPairKey) {
    const [existing] = await db
      .select()
      .from(alphaConversations)
      .where(eq(alphaConversations.directPairKey, resolved.directPairKey))
      .limit(1);

    if (existing) {
      // Ensure all resolved participants are enrolled (e.g. org_broadcast when new staff joined)
      const existingParts = await db
        .select({ userId: alphaConversationParticipants.userId })
        .from(alphaConversationParticipants)
        .where(eq(alphaConversationParticipants.conversationId, existing.id));
      const existingIds = new Set(existingParts.map((p) => p.userId));
      const missingIds = resolved.participantIds.filter((id) => !existingIds.has(id));
      if (missingIds.length > 0) {
        await db
          .insert(alphaConversationParticipants)
          .values(
            missingIds.map((uid) => ({
              conversationId: existing.id,
              userId: uid,
              participantRole: 'member',
            })),
          )
          .onConflictDoNothing();
      }

      const [hydrated] = await hydrateConversationRecords([existing], actorUserId);
      return hydrated;
    }
  }

  const convCode = `MSG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const cleanTitle = (input.title ?? '').trim() || resolved.defaultTitle;

  const [created] = await db
    .insert(alphaConversations)
    .values({
      conversationCode: convCode,
      organizationId: resolved.organizationId,
      conversationType: input.conversationType,
      directPairKey: resolved.directPairKey,
      title: cleanTitle.slice(0, 120),
      createdByUserId: actorUserId,
      status: 'OPEN',
    })
    .returning();

  await db
    .insert(alphaConversationParticipants)
    .values(
      resolved.participantIds.map((uid) => ({
        conversationId: created.id,
        userId: uid,
        participantRole: uid === actorUserId ? 'member' : 'member',
      })),
    )
    .onConflictDoNothing();

  await auditLogger
    .record({
      organizationId: created.organizationId ? String(created.organizationId) : null,
      actorUserId: input.principal.userId,
      actorRole: input.principal.platformRole,
      action: 'chat.conversation_created',
      resourceType: 'alpha_conversation',
      resourceId: String(created.id),
      metadata: {
        conversationType: input.conversationType,
        participantCount: resolved.participantIds.length,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  const [hydrated] = await hydrateConversationRecords([created], actorUserId);
  return hydrated;
}

export async function getConversationWithMessages(input: {
  principal: AuthenticatedPrincipal;
  conversationId: number;
  beforeId?: number;
  limit?: number;
  requestId?: string;
}): Promise<{
  conversation: AlphaConversationRecord;
  messages: AlphaMessageRecord[];
  hasMore: boolean;
}> {
  const viewerUserId = Number(input.principal.userId);
  const { conversation } = await assertCanAccessConversation({
    conversationId: input.conversationId,
    principal: input.principal,
    requestId: input.requestId,
  });

  const limit = Math.min(Math.max(input.limit ?? 50, 10), 100);
  const whereClause = input.beforeId
    ? and(
        eq(alphaMessages.conversationId, input.conversationId),
        lt(alphaMessages.id, input.beforeId),
      )
    : eq(alphaMessages.conversationId, input.conversationId);

  const rowsDesc = await db
    .select()
    .from(alphaMessages)
    .where(whereClause)
    .orderBy(desc(alphaMessages.id))
    .limit(limit + 1);

  const hasMore = rowsDesc.length > limit;
  const pageRows = (hasMore ? rowsDesc.slice(0, limit) : rowsDesc).reverse();

  // Record DELIVERED receipts for peer messages loaded by this viewer
  const incomingPeerMsgIds = pageRows
    .filter((m) => m.senderUserId !== viewerUserId)
    .map((m) => m.id);

  if (incomingPeerMsgIds.length > 0) {
    await db
      .insert(alphaMessageReceipts)
      .values(
        incomingPeerMsgIds.map((msgId) => ({
          messageId: msgId,
          userId: viewerUserId,
          status: 'DELIVERED',
        })),
      )
      .onConflictDoNothing();

    await db
      .update(alphaMessages)
      .set({ deliveryStatus: 'DELIVERED', updatedAt: new Date() })
      .where(
        and(
          inArray(alphaMessages.id, incomingPeerMsgIds),
          eq(alphaMessages.deliveryStatus, 'SENT'),
        ),
      );
  }

  const [hydratedConv] = await hydrateConversationRecords(
    [conversation],
    viewerUserId,
  );
  const messages = await hydrateMessageRecords(pageRows, viewerUserId);
  return { conversation: hydratedConv, messages, hasMore };
}

export async function uploadChatAttachment(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
  conversationId: number;
  fileName: string;
  mimeType: string;
  payload: Buffer;
  durationSeconds?: number | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string;
}): Promise<AlphaAttachmentMeta> {
  const actorUserId = Number(input.principal.userId);
  const { conversation } = await assertCanAccessConversation({
    conversationId: input.conversationId,
    principal: input.principal,
    requestId: input.requestId,
  });

  if (input.payload.length === 0) {
    throw new ValidationError('Attachment cannot be empty.');
  }
  if (input.payload.length > MAX_CHAT_ATTACHMENT_BYTES) {
    throw new ValidationError(
      `Attachment exceeds maximum permitted size (${MAX_CHAT_ATTACHMENT_BYTES} bytes).`,
    );
  }

  const validatedMeta = validateDeclaredFormatMetadata({
    fileName: input.fileName,
    declaredMimeType: input.mimeType,
    allowedExtensions: ALLOWED_CHAT_EXTENSIONS,
  });
  const magicResult = verifyMagicBytesMatchesFormat(
    input.payload.subarray(0, 512),
    validatedMeta.rule,
  );

  const previewKind = classifyPreviewKind(validatedMeta.extension);
  const attachmentCode = `ATT-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

  let storedFileId: number | null = null;
  let objectKey: string;
  let checksumSha256: string;
  let storageProviderKind: string;
  let scanStatus: string;

  if (conversation.organizationId) {
    // Reuse Module 006 file storage service when inside an organization workspace
    const provider = resolveStorageProvider();
    const scanner = new HttpMalwareScannerClient();
    objectKey = `alpha-org-${conversation.organizationId}/${new Date().getUTCFullYear()}/${crypto.randomUUID()}.${validatedMeta.extension}`;

    // Try Module 006 uploadDirectFile for permitted extensions; fallback to provider if org policy excluded audio
    try {
      const storedRecord = await uploadDirectFile({
        organizationId: conversation.organizationId,
        userId: actorUserId,
        actorRole: input.principal.platformRole,
        fileName: validatedMeta.safeName,
        mimeType: magicResult.detectedMimeType,
        payload: input.payload,
        sourceModuleId: 'm2-alpha',
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        requestId: input.requestId,
      });
      storedFileId = Number(storedRecord.id);
      const rawStored = await getStoredFileRawById(
        conversation.organizationId,
        storedFileId,
      );
      objectKey = rawStored?.objectKey ?? objectKey;
      checksumSha256 = storedRecord.checksumSha256;
      storageProviderKind = rawStored?.storageProvider ?? provider.kind;
      scanStatus = storedRecord.scanStatus;
    } catch (err) {
      if (
        err instanceof ValidationError &&
        err.message.includes('not permitted by platform storage policy')
      ) {
        const stored = await provider.putObjectFromBuffer(
          objectKey,
          input.payload,
          magicResult.detectedMimeType,
        );
        const scan = await scanner.scan({
          fileKey: attachmentCode,
          safeName: validatedMeta.safeName,
          mimeType: magicResult.detectedMimeType,
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          openStream: () => provider.openReadStream(objectKey),
        });
        if (scan.status === 'INFECTED') {
          await provider.deleteObject(objectKey);
          throw new ValidationError(
            'Upload rejected by security scanner due to detected malware.',
          );
        }
        checksumSha256 = stored.sha256;
        storageProviderKind = provider.kind;
        scanStatus = scan.status;
      } else {
        throw err;
      }
    }
  } else {
    const provider = resolveStorageProvider();
    const scanner = new HttpMalwareScannerClient();
    objectKey = `alpha-platform/${new Date().getUTCFullYear()}/${crypto.randomUUID()}.${validatedMeta.extension}`;
    const stored = await provider.putObjectFromBuffer(
      objectKey,
      input.payload,
      magicResult.detectedMimeType,
    );
    const scan = await scanner.scan({
      fileKey: attachmentCode,
      safeName: validatedMeta.safeName,
      mimeType: magicResult.detectedMimeType,
      sizeBytes: stored.sizeBytes,
      sha256: stored.sha256,
      openStream: () => provider.openReadStream(objectKey),
    });
    if (scan.status === 'INFECTED') {
      await provider.deleteObject(objectKey);
      throw new ValidationError(
        'Upload rejected by security scanner due to detected malware.',
      );
    }
    checksumSha256 = stored.sha256;
    storageProviderKind = provider.kind;
    scanStatus = scan.status;
  }

  const [attRow] = await db
    .insert(alphaAttachments)
    .values({
      attachmentCode,
      organizationId: conversation.organizationId,
      conversationId: conversation.id,
      uploadedByUserId: actorUserId,
      storedFileId,
      originalName: validatedMeta.originalName,
      safeName: validatedMeta.safeName,
      extension: validatedMeta.extension,
      mimeType: magicResult.detectedMimeType,
      sizeBytes: input.payload.length,
      checksumSha256,
      storageProvider: storageProviderKind,
      objectKey,
      previewKind,
      durationSeconds: input.durationSeconds ?? null,
      scanStatus,
    })
    .returning();

  await auditLogger
    .record({
      organizationId: conversation.organizationId
        ? String(conversation.organizationId)
        : null,
      actorUserId: input.principal.userId,
      actorRole: input.principal.platformRole,
      action: 'chat.attachment_uploaded',
      resourceType: 'alpha_attachment',
      resourceId: String(attRow.id),
      metadata: {
        conversationId: String(conversation.id),
        previewKind,
        mimeType: magicResult.detectedMimeType,
        sizeBytes: input.payload.length,
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  return {
    storedFileId: storedFileId ? String(storedFileId) : null,
    alphaAttachmentId: String(attRow.id),
    fileName: attRow.safeName,
    mimeType: attRow.mimeType,
    sizeBytes: attRow.sizeBytes,
    extension: attRow.extension,
    checksumSha256: attRow.checksumSha256,
    durationSeconds: attRow.durationSeconds,
    previewKind,
    downloadUrl: `/api/v1/alpha/chat/attachments/${attRow.id}/download`,
  };
}

export async function openAuthorizedChatAttachment(input: {
  principal: AuthenticatedPrincipal;
  attachmentId: number;
  requestId?: string;
}): Promise<{
  stream: Readable;
  safeName: string;
  mimeType: string;
  sizeBytes: number;
}> {
  const [att] = await db
    .select()
    .from(alphaAttachments)
    .where(eq(alphaAttachments.id, input.attachmentId))
    .limit(1);

  if (!att) {
    throw new NotFoundError('Chat attachment was not found.');
  }

  await assertCanAccessConversation({
    conversationId: att.conversationId,
    principal: input.principal,
    requestId: input.requestId,
  });

  const provider = resolveStorageProvider(
    (att.storageProvider as 'local' | 'cloud_object') ?? 'local',
  );
  const actualSha = await provider.computeSha256(att.objectKey);
  if (actualSha !== att.checksumSha256) {
    throw new AuthorizationError('Attachment integrity checksum verification failed.');
  }

  const stream = await provider.openReadStream(att.objectKey);
  return {
    stream,
    safeName: att.safeName,
    mimeType: att.mimeType,
    sizeBytes: att.sizeBytes,
  };
}

export async function sendChatMessage(input: {
  principal: AuthenticatedPrincipal;
  conversationId: number;
  clientMessageId?: string | null;
  messageType?: AlphaMessageType;
  body?: string;
  alphaAttachmentId?: number | null;
  requestId?: string;
}): Promise<{ message: AlphaMessageRecord; deduplicated: boolean }> {
  const senderUserId = Number(input.principal.userId);
  const { conversation } = await assertCanAccessConversation({
    conversationId: input.conversationId,
    principal: input.principal,
    requestId: input.requestId,
  });

  const clientMessageId =
    (input.clientMessageId ?? '').trim() || `cmsg_${crypto.randomUUID()}`;
  const cleanBody = (input.body ?? '').trim();

  // Idempotent duplicate check (handles offline sync retries safely)
  const [existingMsg] = await db
    .select()
    .from(alphaMessages)
    .where(
      and(
        eq(alphaMessages.conversationId, conversation.id),
        eq(alphaMessages.senderUserId, senderUserId),
        eq(alphaMessages.clientMessageId, clientMessageId),
      ),
    )
    .limit(1);

  if (existingMsg) {
    const [hydrated] = await hydrateMessageRecords([existingMsg], senderUserId);
    return { message: hydrated, deduplicated: true };
  }

  let attachmentMeta: AlphaAttachmentMeta | null = null;
  let storedFileId: number | null = null;
  let resolvedAttachmentId: number | null = null;
  let resolvedType: AlphaMessageType = input.messageType ?? 'text';

  if (input.alphaAttachmentId) {
    const [att] = await db
      .select()
      .from(alphaAttachments)
      .where(
        and(
          eq(alphaAttachments.id, Number(input.alphaAttachmentId)),
          eq(alphaAttachments.conversationId, conversation.id),
          eq(alphaAttachments.uploadedByUserId, senderUserId),
        ),
      )
      .limit(1);
    if (!att) {
      throw new NotFoundError(
        'Referenced attachment does not belong to this conversation or sender.',
      );
    }
    resolvedAttachmentId = att.id;
    storedFileId = att.storedFileId;
    resolvedType =
      att.previewKind === 'voice'
        ? 'voice'
        : att.previewKind === 'image'
          ? 'image'
          : 'document';
    attachmentMeta = {
      storedFileId: att.storedFileId ? String(att.storedFileId) : null,
      alphaAttachmentId: String(att.id),
      fileName: att.safeName,
      mimeType: att.mimeType,
      sizeBytes: att.sizeBytes,
      extension: att.extension,
      checksumSha256: att.checksumSha256,
      durationSeconds: att.durationSeconds,
      previewKind: att.previewKind as 'voice' | 'image' | 'document',
      downloadUrl: `/api/v1/alpha/chat/attachments/${att.id}/download`,
    };
  }

  if (!cleanBody && !attachmentMeta) {
    throw new ValidationError('Message text or attachment is required.');
  }

  const participants = await db
    .select({ userId: alphaConversationParticipants.userId })
    .from(alphaConversationParticipants)
    .where(eq(alphaConversationParticipants.conversationId, conversation.id));

  const recipientIds = participants
    .map((p) => p.userId)
    .filter((uid) => uid !== senderUserId);

  const onlineRecipients = recipientIds.filter((uid) =>
    hasActiveRealtimeConnection(uid),
  );
  const initialStatus: AlphaDeliveryStatus =
    onlineRecipients.length > 0 ? 'DELIVERED' : 'SENT';

  const now = new Date();
  const [inserted] = await db
    .insert(alphaMessages)
    .values({
      conversationId: conversation.id,
      organizationId: conversation.organizationId,
      senderUserId,
      clientMessageId,
      messageType: resolvedType,
      body: cleanBody,
      attachmentFileId: storedFileId,
      alphaAttachmentId: resolvedAttachmentId,
      attachmentMeta,
      deliveryStatus: initialStatus,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (onlineRecipients.length > 0) {
    await db
      .insert(alphaMessageReceipts)
      .values(
        onlineRecipients.map((uid) => ({
          messageId: inserted.id,
          userId: uid,
          status: 'DELIVERED',
          deliveredAt: now,
        })),
      )
      .onConflictDoNothing();
  }

  const preview = summarizeMessagePreview(resolvedType, cleanBody, attachmentMeta);
  await db
    .update(alphaConversations)
    .set({
      lastMessageAt: now,
      lastMessagePreview: preview,
      updatedAt: now,
    })
    .where(eq(alphaConversations.id, conversation.id));

  if (recipientIds.length > 0) {
    await db
      .update(alphaConversationParticipants)
      .set({
        unreadCount: sql`${alphaConversationParticipants.unreadCount} + 1`,
      })
      .where(
        and(
          eq(alphaConversationParticipants.conversationId, conversation.id),
          inArray(alphaConversationParticipants.userId, recipientIds),
        ),
      );

    // Integrate with existing Notification Engine for org-scoped messages
    if (conversation.organizationId) {
      const senderLabel =
        input.principal.displayName?.trim() ||
        input.principal.loginId ||
        input.principal.email;
      await db
        .insert(workflowNotifications)
        .values(
          recipientIds.map((uid) => ({
            organizationId: conversation.organizationId!,
            recipientUserId: uid,
            category: 'chat',
            referenceType: 'alpha_conversation',
            referenceId: String(conversation.id),
            targetView: 'chat',
            eventType: 'chat.message_received',
            title: `New message from ${senderLabel}`,
            message: preview,
            dedupeKey: `chat:${conversation.id}:${inserted.id}:user:${uid}`,
            isRead: false,
          })),
        )
        .onConflictDoNothing()
        .catch(() => undefined);
    }
  }

  await auditLogger
    .record({
      organizationId: conversation.organizationId
        ? String(conversation.organizationId)
        : null,
      actorUserId: input.principal.userId,
      actorRole: input.principal.platformRole,
      action: 'chat.message_sent',
      resourceType: 'alpha_message',
      resourceId: String(inserted.id),
      metadata: {
        conversationId: String(conversation.id),
        messageType: resolvedType,
        hasAttachment: Boolean(attachmentMeta),
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  const [senderHydrated] = await hydrateMessageRecords([inserted], senderUserId);

  // Real-time WebSocket push to all conversation participants
  for (const uid of participants.map((p) => p.userId)) {
    const [viewMsg] = await hydrateMessageRecords([inserted], uid);
    broadcastToAlphaUsers([uid], {
      type: 'chat:message',
      conversationId: String(conversation.id),
      organizationId: conversation.organizationId
        ? String(conversation.organizationId)
        : null,
      data: viewMsg,
      timestamp: now.toISOString(),
    });
    if (uid !== senderUserId) {
      broadcastToAlphaUsers([uid], {
        type: 'chat:notification',
        conversationId: String(conversation.id),
        organizationId: conversation.organizationId
          ? String(conversation.organizationId)
          : null,
        data: {
          conversationId: String(conversation.id),
          title: senderHydrated.senderName,
          preview,
        },
        timestamp: now.toISOString(),
      });
    }
  }

  return { message: senderHydrated, deduplicated: false };
}

export async function markConversationRead(input: {
  principal: AuthenticatedPrincipal;
  conversationId: number;
  upToMessageId?: number | null;
  requestId?: string;
}): Promise<{ unreadCount: number; readMessageIds: string[] }> {
  const viewerUserId = Number(input.principal.userId);
  const { conversation } = await assertCanAccessConversation({
    conversationId: input.conversationId,
    principal: input.principal,
    requestId: input.requestId,
  });

  const peerMessages = await db
    .select({ id: alphaMessages.id, senderUserId: alphaMessages.senderUserId })
    .from(alphaMessages)
    .where(
      input.upToMessageId
        ? and(
            eq(alphaMessages.conversationId, conversation.id),
            ne(alphaMessages.senderUserId, viewerUserId),
            or(
              lt(alphaMessages.id, input.upToMessageId),
              eq(alphaMessages.id, input.upToMessageId),
            ),
          )
        : and(
            eq(alphaMessages.conversationId, conversation.id),
            ne(alphaMessages.senderUserId, viewerUserId),
          ),
    );

  const now = new Date();
  const maxMsgId =
    peerMessages.length > 0
      ? Math.max(...peerMessages.map((m) => m.id))
      : undefined;

  await db
    .update(alphaConversationParticipants)
    .set({
      unreadCount: 0,
      lastReadAt: now,
      ...(maxMsgId ? { lastReadMessageId: maxMsgId } : {}),
    })
    .where(
      and(
        eq(alphaConversationParticipants.conversationId, conversation.id),
        eq(alphaConversationParticipants.userId, viewerUserId),
      ),
    );

  const peerMsgIds = peerMessages.map((m) => m.id);
  if (peerMsgIds.length > 0) {
    for (const msgId of peerMsgIds) {
      await db
        .insert(alphaMessageReceipts)
        .values({
          messageId: msgId,
          userId: viewerUserId,
          status: 'READ',
          deliveredAt: now,
          readAt: now,
        })
        .onConflictDoUpdate({
          target: [alphaMessageReceipts.messageId, alphaMessageReceipts.userId],
          set: { status: 'READ', readAt: now },
        });
    }

    await db
      .update(alphaMessages)
      .set({ deliveryStatus: 'READ', updatedAt: now })
      .where(inArray(alphaMessages.id, peerMsgIds));

    // Mark related chat workflow notifications as read
    if (conversation.organizationId) {
      await db
        .update(workflowNotifications)
        .set({ isRead: true, readAt: now })
        .where(
          and(
            eq(workflowNotifications.organizationId, conversation.organizationId),
            eq(workflowNotifications.recipientUserId, viewerUserId),
            eq(workflowNotifications.referenceType, 'alpha_conversation'),
            eq(workflowNotifications.referenceId, String(conversation.id)),
            eq(workflowNotifications.isRead, false),
          ),
        )
        .catch(() => undefined);
    }

    const senderIds = Array.from(new Set(peerMessages.map((m) => m.senderUserId)));
    broadcastToAlphaUsers(senderIds, {
      type: 'chat:receipt',
      conversationId: String(conversation.id),
      organizationId: conversation.organizationId
        ? String(conversation.organizationId)
        : null,
      data: {
        readerUserId: String(viewerUserId),
        status: 'READ',
        messageIds: peerMsgIds.map(String),
      },
      timestamp: now.toISOString(),
    });
  }

  return {
    unreadCount: 0,
    readMessageIds: peerMsgIds.map(String),
  };
}

export async function getTotalChatUnreadCount(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
}): Promise<number> {
  const { totalUnread } = await listUserChatConversations(input);
  return totalUnread;
}
