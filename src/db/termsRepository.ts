import crypto from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import {
  DEFAULT_LOCATION_POLICY_VERSION,
  DEFAULT_PRIVACY_POLICY_VERSION,
  DEFAULT_TERMS_SECTIONS,
  DEFAULT_TERMS_SUMMARY,
  DEFAULT_TERMS_TITLE,
  DEFAULT_TERMS_VERSION_CODE,
} from '../shared/config/defaultTerms.ts';
import type {
  OrganizationTermsMonitoringRow,
  TermsAcceptanceRecord,
  TermsAdminMonitoringOverview,
  TermsSectionRecord,
  TermsVersionRecord,
} from '../shared/types/tenant.ts';
import { db } from './index.ts';
import {
  auditEvents,
  organizationAuditEvents,
  organizationMemberships,
  organizations,
  termsAcceptances,
  termsVersions,
  users,
} from './schema.ts';

export class TermsDomainError extends Error {
  public readonly code:
    | 'TERMS_NOT_FOUND'
    | 'TERMS_VERSION_EXISTS'
    | 'TERMS_NOT_DRAFT'
    | 'TERMS_NOT_CURRENT'
    | 'TERMS_HASH_MISMATCH'
    | 'TERMS_INVALID_SECTIONS';

  constructor(
    code: TermsDomainError['code'],
    message: string,
  ) {
    super(message);
    this.name = 'TermsDomainError';
    this.code = code;
  }
}

export function computeTermsDocumentHash(input: {
  versionCode: string;
  title: string;
  privacyPolicyVersion: string;
  locationPolicyVersion: string;
  sections: readonly TermsSectionRecord[];
}): string {
  const canonical = JSON.stringify({
    versionCode: input.versionCode.trim(),
    title: input.title.trim(),
    privacyPolicyVersion: input.privacyPolicyVersion.trim(),
    locationPolicyVersion: input.locationPolicyVersion.trim(),
    sections: [...input.sections]
      .sort((a, b) => a.order - b.order)
      .map((s) => ({
        id: s.id.trim(),
        order: s.order,
        heading: s.heading.trim(),
        body: s.body.trim(),
      })),
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function hashIpSummary(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const trimmed = ip.trim();
  if (!trimmed) return null;
  return crypto
    .createHash('sha256')
    .update(trimmed, 'utf8')
    .digest('hex')
    .slice(0, 24);
}

function mapVersionRow(
  row: typeof termsVersions.$inferSelect,
): TermsVersionRecord {
  const status =
    row.status === 'PUBLISHED' || row.status === 'ARCHIVED'
      ? row.status
      : 'DRAFT';
  return {
    id: String(row.id),
    versionCode: row.versionCode,
    title: row.title,
    summary: row.summary,
    isMandatory: row.isMandatory,
    status,
    sections: [...(row.sectionsJson ?? [])].sort((a, b) => a.order - b.order),
    documentHash: row.documentHash,
    privacyPolicyVersion: row.privacyPolicyVersion,
    locationPolicyVersion: row.locationPolicyVersion,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    publishedByUserId: row.publishedByUserId
      ? String(row.publishedByUserId)
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapAcceptanceRow(
  row: typeof termsAcceptances.$inferSelect,
): TermsAcceptanceRecord {
  return {
    id: String(row.id),
    userId: String(row.userId),
    organizationId: row.organizationId ? String(row.organizationId) : null,
    termsVersionId: String(row.termsVersionId),
    versionCode: row.versionCode,
    documentHash: row.documentHash,
    status: row.status,
    privacyConsentVersion: row.privacyConsentVersion,
    locationPolicyAcknowledgedVersion: row.locationPolicyAcknowledgedVersion,
    deviceGpsPermissionGranted: Boolean(row.deviceGpsPermissionGranted),
    acceptedAt: row.acceptedAt.toISOString(),
  };
}

let seedPromise: Promise<void> | null = null;

export async function ensureDefaultTermsVersionSeeded(): Promise<void> {
  if (seedPromise) {
    return seedPromise;
  }
  seedPromise = (async () => {
    try {
      const [existingPublished] = await db
        .select({ id: termsVersions.id })
        .from(termsVersions)
        .where(eq(termsVersions.status, 'PUBLISHED'))
        .limit(1);

      if (existingPublished) {
        return;
      }

      const [existingDefault] = await db
        .select({ id: termsVersions.id })
        .from(termsVersions)
        .where(eq(termsVersions.versionCode, DEFAULT_TERMS_VERSION_CODE))
        .limit(1);

      if (existingDefault) {
        return;
      }

      const now = new Date();
      const sections = DEFAULT_TERMS_SECTIONS.map((s) => ({
        id: s.id,
        order: s.order,
        heading: s.heading,
        body: s.body,
      }));
      const documentHash = computeTermsDocumentHash({
        versionCode: DEFAULT_TERMS_VERSION_CODE,
        title: DEFAULT_TERMS_TITLE,
        privacyPolicyVersion: DEFAULT_PRIVACY_POLICY_VERSION,
        locationPolicyVersion: DEFAULT_LOCATION_POLICY_VERSION,
        sections,
      });

      await db
        .insert(termsVersions)
        .values({
          versionCode: DEFAULT_TERMS_VERSION_CODE,
          title: DEFAULT_TERMS_TITLE,
          summary: DEFAULT_TERMS_SUMMARY,
          isMandatory: true,
          status: 'PUBLISHED',
          sectionsJson: sections,
          documentHash,
          privacyPolicyVersion: DEFAULT_PRIVACY_POLICY_VERSION,
          locationPolicyVersion: DEFAULT_LOCATION_POLICY_VERSION,
          publishedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: termsVersions.versionCode });
    } finally {
      seedPromise = null;
    }
  })();

  return seedPromise;
}

export async function getActivePublishedTerms(): Promise<TermsVersionRecord | null> {
  await ensureDefaultTermsVersionSeeded();

  const [row] = await db
    .select()
    .from(termsVersions)
    .where(eq(termsVersions.status, 'PUBLISHED'))
    .orderBy(desc(termsVersions.publishedAt), desc(termsVersions.id))
    .limit(1);

  return row ? mapVersionRow(row) : null;
}

export async function checkUserTermsAcceptanceStatus(userId: number): Promise<{
  required: boolean;
  activeVersion: TermsVersionRecord | null;
  acceptedCurrent: boolean;
  latestAcceptance: TermsAcceptanceRecord | null;
}> {
  const activeVersion = await getActivePublishedTerms();
  if (!activeVersion || !activeVersion.isMandatory) {
    return {
      required: false,
      activeVersion,
      acceptedCurrent: true,
      latestAcceptance: null,
    };
  }

  const [currentAcceptance] = await db
    .select()
    .from(termsAcceptances)
    .where(
      and(
        eq(termsAcceptances.userId, userId),
        eq(termsAcceptances.termsVersionId, Number(activeVersion.id)),
        eq(termsAcceptances.status, 'ACCEPTED'),
      ),
    )
    .limit(1);

  if (
    currentAcceptance &&
    currentAcceptance.documentHash === activeVersion.documentHash
  ) {
    return {
      required: false,
      activeVersion,
      acceptedCurrent: true,
      latestAcceptance: mapAcceptanceRow(currentAcceptance),
    };
  }

  const [latest] = await db
    .select()
    .from(termsAcceptances)
    .where(eq(termsAcceptances.userId, userId))
    .orderBy(desc(termsAcceptances.acceptedAt), desc(termsAcceptances.id))
    .limit(1);

  return {
    required: true,
    activeVersion,
    acceptedCurrent: false,
    latestAcceptance: latest ? mapAcceptanceRow(latest) : null,
  };
}

export async function recordTermsAcceptance(input: {
  userId: number;
  organizationId: number | null;
  actorRole: string;
  termsVersionId: number;
  versionCode: string;
  documentHash?: string | null;
  requestId?: string | null;
  ipAddress?: string | null;
}): Promise<TermsAcceptanceRecord> {
  const activeVersion = await getActivePublishedTerms();
  if (!activeVersion) {
    throw new TermsDomainError(
      'TERMS_NOT_FOUND',
      'No active Terms & Conditions version is currently published.',
    );
  }

  if (
    Number(activeVersion.id) !== input.termsVersionId ||
    activeVersion.versionCode !== input.versionCode.trim()
  ) {
    throw new TermsDomainError(
      'TERMS_NOT_CURRENT',
      'A newer Terms & Conditions version has been published. Please reload and review the latest document.',
    );
  }

  if (
    input.documentHash &&
    input.documentHash.trim() !== activeVersion.documentHash
  ) {
    throw new TermsDomainError(
      'TERMS_HASH_MISMATCH',
      'Terms document verification hash did not match the published version. Please reload and review again.',
    );
  }

  const [existing] = await db
    .select()
    .from(termsAcceptances)
    .where(
      and(
        eq(termsAcceptances.userId, input.userId),
        eq(termsAcceptances.termsVersionId, Number(activeVersion.id)),
      ),
    )
    .limit(1);

  if (existing && existing.documentHash === activeVersion.documentHash) {
    return mapAcceptanceRow(existing);
  }

  const now = new Date();
  const [inserted] = await db
    .insert(termsAcceptances)
    .values({
      userId: input.userId,
      organizationId: input.organizationId,
      termsVersionId: Number(activeVersion.id),
      versionCode: activeVersion.versionCode,
      documentHash: activeVersion.documentHash,
      status: 'ACCEPTED',
      privacyConsentVersion: activeVersion.privacyPolicyVersion,
      locationPolicyAcknowledgedVersion: activeVersion.locationPolicyVersion,
      // Explicitly decoupled: general Terms acceptance NEVER grants device GPS permission.
      deviceGpsPermissionGranted: false,
      acceptedAt: now,
      requestId: input.requestId ?? null,
      ipAddressHash: hashIpSummary(input.ipAddress),
    })
    .returning();

  await db
    .insert(auditEvents)
    .values({
      organizationId: input.organizationId,
      actorUserId: input.userId,
      actorRole: input.actorRole,
      action: 'terms.accepted',
      resourceType: 'terms_version',
      resourceId: activeVersion.versionCode,
      metadata: {
        termsVersionId: activeVersion.id,
        versionCode: activeVersion.versionCode,
        documentHash: activeVersion.documentHash,
        privacyConsentVersion: activeVersion.privacyPolicyVersion,
        locationPolicyAcknowledgedVersion: activeVersion.locationPolicyVersion,
        deviceGpsPermissionGranted: false,
      },
      requestId: input.requestId ?? null,
      createdAt: now,
    })
    .catch(() => undefined);

  if (input.organizationId) {
    await db
      .insert(organizationAuditEvents)
      .values({
        organizationId: input.organizationId,
        actorUserId: input.userId,
        actorRole: input.actorRole,
        action: 'terms.accepted',
        result: 'success',
        targetType: 'terms_version',
        targetId: activeVersion.versionCode,
        details: {
          termsVersionId: activeVersion.id,
          versionCode: activeVersion.versionCode,
          documentHash: activeVersion.documentHash,
          privacyConsentVersion: activeVersion.privacyPolicyVersion,
          locationPolicyAcknowledgedVersion: activeVersion.locationPolicyVersion,
          deviceGpsPermissionGranted: false,
        },
        requestId: input.requestId ?? null,
        createdAt: now,
      })
      .catch(() => undefined);
  }

  return mapAcceptanceRow(inserted);
}

export async function listAllTermsVersions(): Promise<TermsVersionRecord[]> {
  await ensureDefaultTermsVersionSeeded();

  const rows = await db
    .select()
    .from(termsVersions)
    .orderBy(desc(termsVersions.createdAt), desc(termsVersions.id));

  return rows.map(mapVersionRow);
}

export async function createTermsDraftVersion(input: {
  versionCode: string;
  title: string;
  summary?: string | null;
  isMandatory?: boolean;
  privacyPolicyVersion?: string;
  locationPolicyVersion?: string;
  sections: TermsSectionRecord[];
  actorUserId: number;
  requestId?: string | null;
}): Promise<TermsVersionRecord> {
  if (!input.sections || input.sections.length === 0) {
    throw new TermsDomainError(
      'TERMS_INVALID_SECTIONS',
      'At least one Terms & Conditions section is required.',
    );
  }

  const normalizedCode = input.versionCode.trim().toUpperCase();
  const [dup] = await db
    .select({ id: termsVersions.id })
    .from(termsVersions)
    .where(eq(termsVersions.versionCode, normalizedCode))
    .limit(1);

  if (dup) {
    throw new TermsDomainError(
      'TERMS_VERSION_EXISTS',
      `Terms version "${normalizedCode}" already exists.`,
    );
  }

  const sections = input.sections.map((s, idx) => ({
    id: s.id.trim() || `section-${idx + 1}`,
    order: Number.isInteger(s.order) ? s.order : idx + 1,
    heading: s.heading.trim(),
    body: s.body.trim(),
  }));
  const privacyPolicyVersion =
    input.privacyPolicyVersion?.trim() || DEFAULT_PRIVACY_POLICY_VERSION;
  const locationPolicyVersion =
    input.locationPolicyVersion?.trim() || DEFAULT_LOCATION_POLICY_VERSION;

  const documentHash = computeTermsDocumentHash({
    versionCode: normalizedCode,
    title: input.title.trim(),
    privacyPolicyVersion,
    locationPolicyVersion,
    sections,
  });

  const now = new Date();
  const [inserted] = await db
    .insert(termsVersions)
    .values({
      versionCode: normalizedCode,
      title: input.title.trim(),
      summary: input.summary?.trim() || null,
      isMandatory: input.isMandatory ?? true,
      status: 'DRAFT',
      sectionsJson: sections,
      documentHash,
      privacyPolicyVersion,
      locationPolicyVersion,
      createdByUserId: input.actorUserId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await db
    .insert(auditEvents)
    .values({
      actorUserId: input.actorUserId,
      actorRole: 'super_admin',
      action: 'terms.version_created',
      resourceType: 'terms_version',
      resourceId: inserted.versionCode,
      metadata: {
        termsVersionId: String(inserted.id),
        versionCode: inserted.versionCode,
        documentHash: inserted.documentHash,
      },
      requestId: input.requestId ?? null,
      createdAt: now,
    })
    .catch(() => undefined);

  return mapVersionRow(inserted);
}

export async function updateTermsDraftVersion(input: {
  versionId: number;
  title?: string;
  summary?: string | null;
  isMandatory?: boolean;
  privacyPolicyVersion?: string;
  locationPolicyVersion?: string;
  sections?: TermsSectionRecord[];
  actorUserId: number;
  requestId?: string | null;
}): Promise<TermsVersionRecord> {
  const [existing] = await db
    .select()
    .from(termsVersions)
    .where(eq(termsVersions.id, input.versionId))
    .limit(1);

  if (!existing) {
    throw new TermsDomainError(
      'TERMS_NOT_FOUND',
      'Terms & Conditions version was not found.',
    );
  }

  if (existing.status !== 'DRAFT') {
    throw new TermsDomainError(
      'TERMS_NOT_DRAFT',
      'Only draft Terms versions can be edited. Create a new version to update published legal text while preserving history.',
    );
  }

  const nextTitle = input.title?.trim() ?? existing.title;
  const nextSummary =
    input.summary !== undefined ? input.summary?.trim() || null : existing.summary;
  const nextIsMandatory = input.isMandatory ?? existing.isMandatory;
  const nextPrivacyVer =
    input.privacyPolicyVersion?.trim() || existing.privacyPolicyVersion;
  const nextLocationVer =
    input.locationPolicyVersion?.trim() || existing.locationPolicyVersion;
  const nextSections = input.sections
    ? input.sections.map((s, idx) => ({
        id: s.id.trim() || `section-${idx + 1}`,
        order: Number.isInteger(s.order) ? s.order : idx + 1,
        heading: s.heading.trim(),
        body: s.body.trim(),
      }))
    : existing.sectionsJson;

  if (!nextSections || nextSections.length === 0) {
    throw new TermsDomainError(
      'TERMS_INVALID_SECTIONS',
      'At least one Terms & Conditions section is required.',
    );
  }

  const nextHash = computeTermsDocumentHash({
    versionCode: existing.versionCode,
    title: nextTitle,
    privacyPolicyVersion: nextPrivacyVer,
    locationPolicyVersion: nextLocationVer,
    sections: nextSections,
  });

  const now = new Date();
  const [updated] = await db
    .update(termsVersions)
    .set({
      title: nextTitle,
      summary: nextSummary,
      isMandatory: nextIsMandatory,
      privacyPolicyVersion: nextPrivacyVer,
      locationPolicyVersion: nextLocationVer,
      sectionsJson: nextSections,
      documentHash: nextHash,
      updatedAt: now,
    })
    .where(eq(termsVersions.id, existing.id))
    .returning();

  await db
    .insert(auditEvents)
    .values({
      actorUserId: input.actorUserId,
      actorRole: 'super_admin',
      action: 'terms.version_updated',
      resourceType: 'terms_version',
      resourceId: updated.versionCode,
      metadata: {
        termsVersionId: String(updated.id),
        documentHash: updated.documentHash,
      },
      requestId: input.requestId ?? null,
      createdAt: now,
    })
    .catch(() => undefined);

  return mapVersionRow(updated);
}

export async function publishTermsVersion(input: {
  versionId: number;
  actorUserId: number;
  requestId?: string | null;
}): Promise<TermsVersionRecord> {
  const now = new Date();

  const publishedRow = await db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(termsVersions)
      .where(eq(termsVersions.id, input.versionId))
      .limit(1);

    if (!target) {
      throw new TermsDomainError(
        'TERMS_NOT_FOUND',
        'Terms & Conditions version was not found.',
      );
    }

    if (target.status === 'PUBLISHED') {
      return target;
    }

    // Archive previously published versions permanently for legal/audit history
    await tx
      .update(termsVersions)
      .set({ status: 'ARCHIVED', updatedAt: now })
      .where(eq(termsVersions.status, 'PUBLISHED'));

    const recomputedHash = computeTermsDocumentHash({
      versionCode: target.versionCode,
      title: target.title,
      privacyPolicyVersion: target.privacyPolicyVersion,
      locationPolicyVersion: target.locationPolicyVersion,
      sections: target.sectionsJson,
    });

    const [updated] = await tx
      .update(termsVersions)
      .set({
        status: 'PUBLISHED',
        documentHash: recomputedHash,
        publishedAt: now,
        publishedByUserId: input.actorUserId,
        updatedAt: now,
      })
      .where(eq(termsVersions.id, target.id))
      .returning();

    return updated;
  });

  await db
    .insert(auditEvents)
    .values({
      actorUserId: input.actorUserId,
      actorRole: 'super_admin',
      action: 'terms.version_published',
      resourceType: 'terms_version',
      resourceId: publishedRow.versionCode,
      metadata: {
        termsVersionId: String(publishedRow.id),
        versionCode: publishedRow.versionCode,
        documentHash: publishedRow.documentHash,
        isMandatory: publishedRow.isMandatory,
      },
      requestId: input.requestId ?? null,
      createdAt: now,
    })
    .catch(() => undefined);

  return mapVersionRow(publishedRow);
}

export async function getTermsAdminMonitoringOverview(): Promise<TermsAdminMonitoringOverview> {
  await ensureDefaultTermsVersionSeeded();

  const [activeVersion, versions, orgRows, adminMembershipRows, acceptanceRows] =
    await Promise.all([
      getActivePublishedTerms(),
      listAllTermsVersions(),
      db
        .select()
        .from(organizations)
        .where(isNull(organizations.deletedAt))
        .orderBy(desc(organizations.createdAt)),
      db
        .select({
          organizationId: organizationMemberships.organizationId,
          userId: users.id,
          displayName: users.displayName,
          email: users.email,
        })
        .from(organizationMemberships)
        .innerJoin(users, eq(users.id, organizationMemberships.userId))
        .where(
          and(
            eq(organizationMemberships.role, 'org_admin'),
            eq(organizationMemberships.status, 'active'),
          ),
        ),
      db
        .select({
          acceptance: termsAcceptances,
          userDisplayName: users.displayName,
          userEmail: users.email,
          organizationName: organizations.name,
          organizationCode: organizations.code,
        })
        .from(termsAcceptances)
        .leftJoin(users, eq(users.id, termsAcceptances.userId))
        .leftJoin(
          organizations,
          eq(organizations.id, termsAcceptances.organizationId),
        )
        .orderBy(desc(termsAcceptances.acceptedAt), desc(termsAcceptances.id))
        .limit(100),
    ]);

  const adminByOrg = new Map<
    number,
    { userId: number; displayName: string | null; email: string }
  >();
  for (const row of adminMembershipRows) {
    if (!adminByOrg.has(row.organizationId)) {
      adminByOrg.set(row.organizationId, {
        userId: row.userId,
        displayName: row.displayName,
        email: row.email,
      });
    }
  }

  const currentAcceptByUser = new Map<
    number,
    typeof termsAcceptances.$inferSelect
  >();
  if (activeVersion) {
    const activeId = Number(activeVersion.id);
    for (const row of acceptanceRows) {
      if (
        row.acceptance.termsVersionId === activeId &&
        row.acceptance.documentHash === activeVersion.documentHash &&
        row.acceptance.status === 'ACCEPTED'
      ) {
        currentAcceptByUser.set(row.acceptance.userId, row.acceptance);
      }
    }
  }

  const monitoringOrgs: OrganizationTermsMonitoringRow[] = orgRows.map((org) => {
    const admin = adminByOrg.get(org.id) ?? null;
    const acceptance = admin ? currentAcceptByUser.get(admin.userId) ?? null : null;
    return {
      organizationId: String(org.id),
      organizationName: org.name,
      organizationCode: org.code,
      orgUid: org.orgUid ?? null,
      teamAdminUserId: admin ? String(admin.userId) : null,
      teamAdminDisplayName: admin?.displayName ?? null,
      teamAdminEmail: admin?.email ?? null,
      acceptanceStatus: acceptance ? 'ACCEPTED' : 'PENDING',
      acceptedVersionCode: acceptance?.versionCode ?? null,
      acceptedAt: acceptance?.acceptedAt
        ? acceptance.acceptedAt.toISOString()
        : null,
    };
  });

  const acceptedCount = monitoringOrgs.filter(
    (o) => o.acceptanceStatus === 'ACCEPTED',
  ).length;

  return {
    activeVersion,
    organizations: monitoringOrgs,
    acceptedCount,
    pendingCount: monitoringOrgs.length - acceptedCount,
    versions,
    recentAcceptances: acceptanceRows.map((r) => ({
      ...mapAcceptanceRow(r.acceptance),
      userDisplayName: r.userDisplayName ?? null,
      userEmail: r.userEmail ?? null,
      organizationName: r.organizationName ?? null,
      organizationCode: r.organizationCode ?? null,
    })),
  };
}
