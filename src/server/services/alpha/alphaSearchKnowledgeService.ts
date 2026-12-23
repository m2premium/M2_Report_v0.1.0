import { and, desc, eq, ilike, inArray, or } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { db } from '../../../db/index.ts';
import {
  attendanceSessions,
  collectForms,
  collectRecords,
  organizationMemberships,
  organizations,
  savedAnalyses,
  savedReports,
  storedFiles,
  submissions,
  users,
  validationJobs,
} from '../../../db/schema.ts';
import type { AlphaCitation, AlphaLanguage } from '../../../shared/types/alpha.ts';
import type { AuthenticatedPrincipal, TenantContext } from '../../../shared/types/tenant.ts';
import { resolveStorageProvider } from '../storageProvider.ts';
import type { AuthorizedAiScope } from './alphaAuthzEngine.ts';
import { inspectAllModulesHealth } from './alphaModuleWatchdogService.ts';

interface KnowledgeEntry {
  readonly id: string;
  readonly titleEn: string;
  readonly titleHa: string;
  readonly contentEn: string;
  readonly contentHa: string;
  readonly keywords: readonly string[];
}

const M2_KNOWLEDGE_BASE: readonly KnowledgeEntry[] = [
  {
    id: 'kb-attendance',
    titleEn: 'Attendance & GPS Clock-In/Out Guide',
    titleHa: 'Jagoran Halarta (Attendance) da GPS',
    contentEn:
      'Staff capture GPS coordinates and clock in for their shift in Attendance & GPS. Clock-out requires verifying the assigned Work LGA geofence boundary and shift rules. Organization Admins review exceptions and approved adjustments.',
    contentHa:
      'Ma\'aikata na daukar GPS su yi Clock-In a sashin Attendance & GPS. Yayin Clock-Out, tsarin na tabbatar da iyakar Work LGA da aka ware wa kungiyar. Team Admin yana duba rahoton halarta da gyare-gyare.',
    keywords: ['attendance', 'gps', 'clock', 'lga', 'shift', 'halarta', 'aiki', 'lokaci'],
  },
  {
    id: 'kb-validation',
    titleEn: 'M2 Validation Workbook Verification',
    titleHa: 'Tabbatar da Asusu a M2 Validation',
    contentEn:
      'Upload .xlsx Excel workbooks in M2 Validation, confirm column mappings (account number, account name, bank), run validation, correct flagged rows, and export clean results or submit for approval.',
    contentHa:
      'A M2 Validation ana dora fayil din Excel (.xlsx), a daidaita rukunoni (lambar asusu, sunan asusu, banki), a gudanar da bincike, sannan a gyara kura-kurai ko a fitar da rahoto.',
    keywords: ['validation', 'bank', 'account', 'excel', 'xlsx', 'tabbatar', 'asusu', 'banki'],
  },
  {
    id: 'kb-collect',
    titleEn: 'M2 Collect Offline Field Forms',
    titleHa: 'Cike Fom a M2 Collect',
    contentEn:
      'M2 Collect supports released forms for offline and online field data capture with automatic calculations, repeat sections, GPS stamping, synchronization queue recovery, and archive export.',
    contentHa:
      'M2 Collect yana ba ma\'aikata damar cike fom ko da babu intanet, yana lissafi kai tsaye, yana daukar GPS, kuma yana adana bayanai yayin da aka dawo kan layi.',
    keywords: ['collect', 'form', 'field', 'offline', 'sync', 'fom', 'cike', 'tara'],
  },
  {
    id: 'kb-analysis-reporting',
    titleEn: 'M2 Analysis & Reports Guide',
    titleHa: 'M2 Analysis da Rahotanni (Reports)',
    contentEn:
      'M2 Analysis provides pivot tables, multi-field filters, and chart reports over authorized datasets. Unified Reports allows scoped filtering by category and exporting to XLSX, CSV, or PDF.',
    contentHa:
      'M2 Analysis yana samar da teburin bincike da zane-zane kan bayanai. Sashin Reports yana ba da damar tace rahotanni da fitar da su a matsayin Excel, CSV, ko PDF.',
    keywords: ['analysis', 'report', 'export', 'pivot', 'chart', 'pdf', 'csv', 'rahoto', 'bincike'],
  },
  {
    id: 'kb-messaging-support',
    titleEn: 'CHAT & Support Channels',
    titleHa: 'Sadarwa ta CHAT da Tallafi',
    contentEn:
      'Use CHAT for direct messaging with colleagues inside your organization, Organization Admin support, Organization Admin to Super Admin support, voice notes, images, and document attachments.',
    contentHa:
      'Yi amfani da CHAT domin tattaunawa da abokan aiki a kungiyarku, ko tuntubar Team Admin da Super Admin, da kuma tura sakon murya, hotuna, da takardu.',
    keywords: ['chat', 'message', 'voice', 'support', 'admin', 'sako', 'murya', 'tallafi', 'hira'],
  },
  {
    id: 'kb-approvals-registration',
    titleEn: 'Submissions & User Registration Approvals',
    titleHa: 'Amincewa da Rajista da Aike-Aiken Aiki',
    contentEn:
      'Staff submissions go through Review Queue where Organization Admins approve or reject versions. New staff applicants submit registration requests via registration links for Organization Admin approval and automatic UID generation.',
    contentHa:
      'Ayyukan da aka tura suna shiga Review Queue inda Team Admin ke dubawa ya amince. Sabbin ma\'aikata na cike fom din rajista domin amincewar Team Admin da samar da UID kai tsaye.',
    keywords: ['submission', 'approve', 'register', 'registration', 'uid', 'rajista', 'amince'],
  },
  {
    id: 'kb-alpha-watchdog',
    titleEn: 'Alpha Module Health & Maintenance Monitor',
    titleHa: 'Sa Ido da Kula da Lafiyar Kowane Module (Alpha Monitor)',
    contentEn:
      'Alpha continuously monitors all 12 M2 modules (Core, Users, Approval, Storage, Validation, Collect, Analysis, Dashboard & Analysis, Sync & Jobs, Attendance GPS, Skin, Security) for database latency, stuck jobs, failed exports, sync conflicts, and alerts, supporting safe maintenance recovery actions.',
    contentHa:
      'Alpha yana sa ido akan dukkanin sassan M2 guda 12 domin kula da lafiyarsu da gyara matsaloli kamar ayyukan da suka makale (stuck jobs), kura-kuran fitar da rahoto, da tsaftace tsaro.',
    keywords: [
      'health',
      'maintenance',
      'monitor',
      'watchdog',
      'module',
      'status',
      'error',
      'stuck',
      'lafiya',
      'gyara',
      'kulawa',
      'matsala',
      'kuskure',
    ],
  },
];

export function detectQueryLanguage(
  query: string,
  hint?: 'auto' | 'en' | 'ha',
): AlphaLanguage {
  if (hint === 'en' || hint === 'ha') {
    return hint;
  }
  const lower = query.toLowerCase();
  const hausaMarkers = [
    'yaya',
    'ina',
    'nawa',
    'menene',
    'mecece',
    'taimako',
    'don allah',
    'sannu',
    'rahoto',
    'halarta',
    'ma\'aikata',
    'kungiyar',
    'rubuta',
    'fom',
    'asusu',
    'hausa',
    'zaka',
    'zaki',
    'za a',
    'nuna',
    'bincika',
    'sako',
    'lafiya',
    'gyara',
    'kulawa',
    'matsala',
    'kuskure',
    'kowane',
  ];
  let score = 0;
  for (const marker of hausaMarkers) {
    if (lower.includes(marker)) {
      score += 1;
    }
  }
  return score >= 1 ? 'ha' : 'en';
}

export function searchKnowledgeBase(
  query: string,
  language: AlphaLanguage,
): AlphaCitation[] {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9']+/)
    .filter((t) => t.length >= 2);

  const scored = M2_KNOWLEDGE_BASE.map((entry) => {
    let score = 0;
    const haystack =
      `${entry.titleEn} ${entry.titleHa} ${entry.contentEn} ${entry.contentHa} ${entry.keywords.join(' ')}`.toLowerCase();
    for (const tok of tokens) {
      if (entry.keywords.some((k) => k.includes(tok) || tok.includes(k))) {
        score += 3;
      } else if (haystack.includes(tok)) {
        score += 1;
      }
    }
    return { entry, score };
  })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  const picked =
    scored.length > 0 ? scored.map((s) => s.entry) : M2_KNOWLEDGE_BASE.slice(0, 2);

  return picked.map((entry) => ({
    sourceType: 'knowledge_base',
    sourceId: entry.id,
    title: language === 'ha' ? entry.titleHa : entry.titleEn,
    snippet: language === 'ha' ? entry.contentHa : entry.contentEn,
    organizationId: null,
  }));
}

async function extractSafeDocumentExcerpt(fileRow: typeof storedFiles.$inferSelect): Promise<string | null> {
  if (fileRow.sizeBytes > 2 * 1024 * 1024) {
    return `${fileRow.safeName} (${Math.round(fileRow.sizeBytes / 1024)} KB, ${fileRow.extension.toUpperCase()})`;
  }
  const ext = fileRow.extension.toLowerCase();
  if (!['txt', 'csv', 'json', 'xlsx'].includes(ext)) {
    return `${fileRow.safeName} (${fileRow.mimeType}, ${Math.round(fileRow.sizeBytes / 1024)} KB)`;
  }

  try {
    const provider = resolveStorageProvider(
      (fileRow.storageProvider as 'local' | 'cloud_object') ?? 'local',
    );
    const stream = await provider.openReadStream(fileRow.objectKey);
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
      bytes += buf.length;
      if (bytes >= 256 * 1024) break;
    }
    const rawBuf = Buffer.concat(chunks);
    if (ext === 'txt' || ext === 'csv' || ext === 'json') {
      return rawBuf.toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 260);
    }
    if (ext === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await wb.xlsx.load(rawBuf as any);
      const sheet = wb.worksheets[0];
      if (!sheet) return fileRow.safeName;
      const lines: string[] = [];
      sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber <= 4) {
          const vals = Array.isArray(row.values)
            ? row.values.slice(1).map((v) => String(v ?? '').trim()).filter(Boolean)
            : [];
          if (vals.length > 0) lines.push(vals.join(' | '));
        }
      });
      return `Sheet "${sheet.name}": ${lines.join(' ; ').slice(0, 240)}`;
    }
  } catch {
    return `${fileRow.safeName} (${fileRow.extension.toUpperCase()})`;
  }
  return null;
}

export interface WorkspaceSearchSummary {
  readonly citations: AlphaCitation[];
  readonly contextBullets: string[];
  readonly authorizedDomains: string[];
  readonly counts: {
    validationJobs: number;
    collectForms: number;
    collectRecords: number;
    savedAnalyses: number;
    savedReports: number;
    submissions: number;
    attendanceSessions: number;
    files: number;
    staffMembers: number;
  };
}

export async function searchAuthorizedWorkspace(input: {
  scope: AuthorizedAiScope;
  query: string;
  language: AlphaLanguage;
  limitPerDomain?: number;
  principal?: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
}): Promise<WorkspaceSearchSummary> {
  const { scope, query, language } = input;
  const limit = Math.min(Math.max(input.limitPerDomain ?? 5, 2), 10);
  const cleanQ = query.trim();
  const likePattern = cleanQ.length >= 2 ? `%${cleanQ.slice(0, 80)}%` : null;

  const citations: AlphaCitation[] = [...searchKnowledgeBase(cleanQ, language)];
  const contextBullets: string[] = [];
  const authorizedDomains: string[] = ['knowledge_base'];

  const lowerQ = cleanQ.toLowerCase();
  const mentionsHealthOrMaintenance =
    /(health|maint|monitor|watchdog|module|status|error|stuck|fail|bug|lafiya|gyara|kulawa|matsala|kuskure|tsarin)/.test(
      lowerQ,
    );
  if (mentionsHealthOrMaintenance && input.principal) {
    try {
      const healthReport = await inspectAllModulesHealth({
        principal: input.principal,
        tenantContext: input.tenantContext,
      });
      authorizedDomains.push('alpha_watchdog');
      contextBullets.push(
        `Alpha Module Health Monitor (${healthReport.scope}): overallStatus=${healthReport.overallStatus}, score=${healthReport.overallScore}/100, operational=${healthReport.summaryCounts.operational}/${healthReport.summaryCounts.totalModules}, issues=${healthReport.summaryCounts.totalIssues}.`,
      );
      const flagged = healthReport.modules.filter((m) => m.issueCount > 0);
      if (flagged.length > 0) {
        contextBullets.push(
          `Flagged Modules: ${flagged
            .map((m) => `${m.displayName} [${m.healthStatus}]: ${m.summary}`)
            .join(' | ')}`,
        );
      }
      citations.push({
        sourceType: 'alpha_watchdog',
        sourceId: 'system-health',
        title: `Module Health Snapshot (${healthReport.overallScore}/100 · ${healthReport.overallStatus})`,
        snippet:
          flagged.length > 0
            ? `${flagged.length} module(s) with notices: ${flagged.map((m) => m.displayName).join(', ')}.`
            : `All ${healthReport.summaryCounts.totalModules} modules operational.`,
        organizationId: healthReport.organizationId,
      });
    } catch {
      // Non-fatal telemetry read
    }
  }
  const counts = {
    validationJobs: 0,
    collectForms: 0,
    collectRecords: 0,
    savedAnalyses: 0,
    savedReports: 0,
    submissions: 0,
    attendanceSessions: 0,
    files: 0,
    staffMembers: 0,
  };

  if (scope.organizationId) {
    const [orgRow] = await db
      .select({
        id: organizations.id,
        name: organizations.name,
        code: organizations.code,
        orgUid: organizations.orgUid,
        status: organizations.status,
      })
      .from(organizations)
      .where(eq(organizations.id, scope.organizationId))
      .limit(1);

    if (orgRow) {
      contextBullets.push(
        `Active Organization: ${orgRow.name} (${orgRow.orgUid ?? orgRow.code}, status=${orgRow.status}).`,
      );
    }

    if (scope.canReadMembers) {
      authorizedDomains.push('staff_directory');
      const memRows = await db
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          assignedUid: users.assignedUid,
          role: organizationMemberships.role,
          status: users.accountStatus,
        })
        .from(organizationMemberships)
        .innerJoin(users, eq(users.id, organizationMemberships.userId))
        .where(
          likePattern
            ? and(
                eq(organizationMemberships.organizationId, scope.organizationId),
                or(
                  ilike(users.displayName, likePattern),
                  ilike(users.email, likePattern),
                  ilike(users.assignedUid, likePattern),
                ),
              )
            : eq(organizationMemberships.organizationId, scope.organizationId),
        )
        .limit(limit);
      counts.staffMembers = memRows.length;
      if (memRows.length > 0) {
        contextBullets.push(
          `Organization Staff (${memRows.length} matched): ${memRows
            .map(
              (m) =>
                `${m.displayName || m.email} [${m.assignedUid ?? 'no-uid'}, ${m.role}, ${m.status}]`,
            )
            .join(', ')}`,
        );
        citations.push({
          sourceType: 'staff_directory',
          sourceId: String(scope.organizationId),
          title: `Staff Directory (${memRows.length} matches)`,
          snippet: memRows
            .slice(0, 3)
            .map((m) => `${m.displayName || m.email} (${m.role})`)
            .join(', '),
          organizationId: String(scope.organizationId),
        });
      }
    }

    if (scope.canAccessValidation) {
      authorizedDomains.push('m2-validation');
      const jobs = await db
        .select()
        .from(validationJobs)
        .where(
          likePattern
            ? and(
                eq(validationJobs.organizationId, scope.organizationId),
                or(
                  ilike(validationJobs.jobCode, likePattern),
                  ilike(validationJobs.fileName, likePattern),
                ),
              )
            : eq(validationJobs.organizationId, scope.organizationId),
        )
        .orderBy(desc(validationJobs.createdAt))
        .limit(limit);
      counts.validationJobs = jobs.length;
      for (const j of jobs) {
        citations.push({
          sourceType: 'validation_job',
          sourceId: String(j.id),
          title: `${j.jobCode}: ${j.fileName}`,
          snippet: `Status ${j.status}, valid ${j.validCount}/${j.totalRecords}, failed ${j.failedCount}.`,
          organizationId: String(j.organizationId),
        });
      }
      if (jobs.length > 0) {
        contextBullets.push(
          `Validation Jobs (${jobs.length}): ${jobs
            .map((j) => `${j.jobCode} (${j.status}, ${j.validCount}/${j.totalRecords} valid)`)
            .join('; ')}`,
        );
      }
    }

    if (scope.canAccessCollect) {
      authorizedDomains.push('m2-collect');
      const forms = await db
        .select()
        .from(collectForms)
        .where(eq(collectForms.organizationId, scope.organizationId))
        .orderBy(desc(collectForms.updatedAt))
        .limit(limit);
      const recConds = [eq(collectRecords.organizationId, scope.organizationId)];
      if (scope.effectiveRole === 'org_user') {
        recConds.push(eq(collectRecords.collectorUserId, scope.userId));
      }
      if (likePattern) {
        recConds.push(
          or(
            ilike(collectRecords.title, likePattern),
            ilike(collectRecords.recordCode, likePattern),
          )!,
        );
      }
      const recs = await db
        .select()
        .from(collectRecords)
        .where(and(...recConds))
        .orderBy(desc(collectRecords.createdAt))
        .limit(limit);
      counts.collectForms = forms.length;
      counts.collectRecords = recs.length;
      for (const f of forms.slice(0, 3)) {
        citations.push({
          sourceType: 'collect_form',
          sourceId: String(f.id),
          title: `${f.formCode}: ${f.title}`,
          snippet: `Status ${f.status}, version v${f.currentVersionNumber}.`,
          organizationId: String(f.organizationId),
        });
      }
      for (const r of recs.slice(0, 3)) {
        citations.push({
          sourceType: 'collect_record',
          sourceId: String(r.id),
          title: `${r.recordCode}: ${r.title}`,
          snippet: `Status ${r.status}, approval ${r.approvalStatusSnapshot}.`,
          organizationId: String(r.organizationId),
        });
      }
      if (forms.length > 0 || recs.length > 0) {
        contextBullets.push(
          `M2 Collect: ${forms.length} forms, ${recs.length} accessible field records.`,
        );
      }
    }

    if (scope.canAccessAnalysis) {
      authorizedDomains.push('m2-analysis');
      const conds = [eq(savedAnalyses.organizationId, scope.organizationId)];
      if (scope.effectiveRole === 'org_user') {
        conds.push(
          or(
            eq(savedAnalyses.scope, 'organization'),
            eq(savedAnalyses.createdByUserId, scope.userId),
          )!,
        );
      }
      const analyses = await db
        .select()
        .from(savedAnalyses)
        .where(and(...conds))
        .orderBy(desc(savedAnalyses.updatedAt))
        .limit(limit);
      counts.savedAnalyses = analyses.length;
      for (const a of analyses.slice(0, 3)) {
        citations.push({
          sourceType: 'saved_analysis',
          sourceId: String(a.id),
          title: a.title,
          snippet: `${a.datasetName} (${a.approvalStatus})`,
          organizationId: String(a.organizationId),
        });
      }
    }

    if (scope.canAccessSubmissions) {
      authorizedDomains.push('submissions');
      const conds = [eq(submissions.organizationId, scope.organizationId)];
      if (!scope.canReviewSubmissions) {
        conds.push(eq(submissions.submittedByUserId, scope.userId));
      }
      const subs = await db
        .select()
        .from(submissions)
        .where(and(...conds))
        .orderBy(desc(submissions.updatedAt))
        .limit(limit);
      counts.submissions = subs.length;
      if (subs.length > 0) {
        contextBullets.push(
          `Submissions (${subs.length}): ${subs
            .map((s) => `${s.title} [${s.status}]`)
            .join('; ')}`,
        );
      }
    }

    if (scope.canReadFiles) {
      authorizedDomains.push('documents');
      const fileConds = [
        eq(storedFiles.organizationId, scope.organizationId),
        inArray(storedFiles.status, ['ACTIVE', 'ARCHIVED']),
      ];
      if (likePattern) {
        fileConds.push(ilike(storedFiles.originalName, likePattern));
      }
      const files = await db
        .select()
        .from(storedFiles)
        .where(and(...fileConds))
        .orderBy(desc(storedFiles.createdAt))
        .limit(limit);
      counts.files = files.length;
      for (const file of files.slice(0, 3)) {
        const excerpt = await extractSafeDocumentExcerpt(file);
        citations.push({
          sourceType: 'stored_file',
          sourceId: String(file.id),
          title: file.originalName,
          snippet: excerpt ?? `${file.extension.toUpperCase()} (${file.sizeBytes} bytes)`,
          organizationId: String(file.organizationId),
        });
        if (excerpt) {
          contextBullets.push(`Document "${file.originalName}": ${excerpt}`);
        }
      }
    }
  }

  if (scope.canAccessReports) {
    authorizedDomains.push('reports');
    const repConds = [];
    if (scope.organizationId !== null) {
      repConds.push(eq(savedReports.organizationId, scope.organizationId));
    }
    if (scope.effectiveRole === 'org_user') {
      repConds.push(eq(savedReports.createdByUserId, scope.userId));
    }
    const reps = await db
      .select()
      .from(savedReports)
      .where(repConds.length > 0 ? and(...repConds) : undefined)
      .orderBy(desc(savedReports.updatedAt))
      .limit(limit);
    counts.savedReports = reps.length;
    for (const r of reps.slice(0, 3)) {
      citations.push({
        sourceType: 'saved_report',
        sourceId: String(r.id),
        title: r.title,
        snippet: `Category ${r.reportCategory}`,
        organizationId: r.organizationId ? String(r.organizationId) : null,
      });
    }
  }

  if (scope.canAccessAttendance) {
    authorizedDomains.push('attendance');
    const attConds = [];
    if (scope.organizationId !== null) {
      attConds.push(eq(attendanceSessions.organizationId, scope.organizationId));
    }
    if (scope.effectiveRole === 'org_user' || scope.organizationId === null) {
      attConds.push(eq(attendanceSessions.userId, scope.userId));
    }
    const sessions = await db
      .select()
      .from(attendanceSessions)
      .where(attConds.length > 0 ? and(...attConds) : undefined)
      .orderBy(desc(attendanceSessions.clockInAt))
      .limit(limit);
    counts.attendanceSessions = sessions.length;
    if (sessions.length > 0) {
      contextBullets.push(
        `Attendance Sessions (${sessions.length}): latest status=${sessions[0].status}, workedMinutes=${Math.round((sessions[0].workedSeconds ?? 0) / 60)}.`,
      );
    }
  }

  return {
    citations: citations.slice(0, 8),
    contextBullets,
    authorizedDomains,
    counts,
  };
}
