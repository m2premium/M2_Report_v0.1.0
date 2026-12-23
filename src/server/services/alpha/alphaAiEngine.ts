import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import {
  alphaActionProposals,
  alphaAiMessages,
  alphaAiSessions,
} from '../../../db/schema.ts';
import type {
  AlphaActionProposalRecord,
  AlphaActionType,
  AlphaAiMessageRecord,
  AlphaAiSessionRecord,
  AlphaCitation,
  AlphaLanguage,
} from '../../../shared/types/alpha.ts';
import type { AuthenticatedPrincipal, TenantContext } from '../../../shared/types/tenant.ts';
import {
  AppError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from '../../errors/AppError.ts';
import { auditLogger } from '../platformServices.ts';
import {
  type AuthorizedAiScope,
  computeAlphaActionHash,
  resolveAuthorizedScopeForAi,
} from './alphaAuthzEngine.ts';
import {
  detectQueryLanguage,
  searchAuthorizedWorkspace,
} from './alphaSearchKnowledgeService.ts';

export interface AlphaAiModelProposalDraft {
  readonly actionType: AlphaActionType;
  readonly title: string;
  readonly explanation: string;
  readonly targetDescription: string;
  readonly expectedResult: string;
  readonly payloadJson: Record<string, unknown>;
}

export interface AlphaAiProviderInput {
  readonly query: string;
  readonly language: AlphaLanguage;
  readonly previousInteractionId: string | null;
  readonly systemInstruction: string;
  readonly contextSummary: string;
  readonly audioBase64?: string | null;
  readonly audioMimeType?: string | null;
}

export interface AlphaAiProviderOutput {
  readonly answerText: string;
  readonly language: AlphaLanguage;
  readonly interactionId: string | null;
  readonly proposedAction: AlphaAiModelProposalDraft | null;
}

export interface AlphaAiProvider {
  generateResponse(input: AlphaAiProviderInput): Promise<AlphaAiProviderOutput>;
}

const PROPOSAL_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    answerText: { type: 'string' },
    language: { type: 'string', enum: ['en', 'ha'] },
    proposedAction: {
      type: 'object',
      nullable: true,
      properties: {
        actionType: {
          type: 'string',
          enum: [
            'create_report',
            'prepare_export',
            'search_records',
            'prepare_summary',
            'draft_message',
            'prepare_record_update',
            'run_module_maintenance',
          ],
        },
        title: { type: 'string' },
        explanation: { type: 'string' },
        targetDescription: { type: 'string' },
        expectedResult: { type: 'string' },
        payloadJson: { type: 'object' },
      },
      required: [
        'actionType',
        'title',
        'explanation',
        'targetDescription',
        'expectedResult',
        'payloadJson',
      ],
    },
  },
  required: ['answerText', 'language'],
} as const;

function isRealGeminiKey(raw?: string): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return trimmed;
}

class GeminiInteractionsProvider implements AlphaAiProvider {
  public async generateResponse(
    input: AlphaAiProviderInput,
  ): Promise<AlphaAiProviderOutput> {
    const apiKey = isRealGeminiKey(process.env.GEMINI_API_KEY);
    if (!apiKey) {
      throw new AppError(
        'AI assistant provider key (GEMINI_API_KEY) is not configured on the server.',
        503,
        'INTEGRATION_NOT_CONFIGURED',
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const promptText = [
      `Authorized Workspace Context:\n${input.contextSummary}`,
      `\nUser Question (${input.language === 'ha' ? 'Hausa' : 'English'}):\n${input.query}`,
    ].join('\n');

    const interactionInput =
      input.audioBase64 && input.audioMimeType
        ? [
            { type: 'text' as const, text: promptText },
            {
              type: 'audio' as const,
              data: input.audioBase64,
              mime_type: input.audioMimeType,
            },
          ]
        : promptText;

    const interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input: interactionInput,
      system_instruction: input.systemInstruction,
      ...(input.previousInteractionId
        ? { previous_interaction_id: input.previousInteractionId }
        : {}),
      response_format: PROPOSAL_RESPONSE_SCHEMA,
      generation_config: {
        temperature: 0.2,
      },
    });

    const rawInteraction = interaction as unknown as {
      id?: string | null;
      output_text?: string;
      steps?: Array<{ text?: string }>;
    };
    const stepText = rawInteraction.steps
      ?.filter((s) => typeof s.text === 'string' && s.text.trim())
      .map((s) => s.text)
      .pop();
    const rawText = rawInteraction.output_text?.trim() || stepText || '';

    let parsed: {
      answerText?: string;
      language?: AlphaLanguage;
      proposedAction?: AlphaAiModelProposalDraft | null;
    } = {};

    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = {
        answerText: rawText || 'I processed your request against your authorized workspace.',
        language: input.language,
        proposedAction: null,
      };
    }

    return {
      answerText:
        parsed.answerText?.trim() ||
        'Here is what I found in your authorized workspace.',
      language: parsed.language === 'ha' ? 'ha' : 'en',
      interactionId: interaction.id ?? null,
      proposedAction: parsed.proposedAction ?? null,
    };
  }
}

let customAiProviderForTest: AlphaAiProvider | null = null;

export function setAlphaAiProviderForTest(provider: AlphaAiProvider | null): void {
  customAiProviderForTest = provider;
}

function getAlphaAiProvider(): AlphaAiProvider {
  return customAiProviderForTest ?? new GeminiInteractionsProvider();
}

function hydrateProposal(
  row: typeof alphaActionProposals.$inferSelect,
): AlphaActionProposalRecord {
  return {
    id: String(row.id),
    proposalCode: row.proposalCode,
    sessionId: String(row.sessionId),
    organizationId: row.organizationId ? String(row.organizationId) : null,
    actionType: row.actionType as AlphaActionType,
    actionHash: row.actionHash,
    title: row.title,
    explanation: row.explanation,
    targetDescription: row.targetDescription,
    expectedResult: row.expectedResult,
    payloadJson: row.payloadJson ?? {},
    status: row.status as AlphaActionProposalRecord['status'],
    executionResultJson: row.executionResultJson ?? null,
    expiresAt: row.expiresAt.toISOString(),
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    executedAt: row.executedAt ? row.executedAt.toISOString() : null,
    rejectedAt: row.rejectedAt ? row.rejectedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function buildSystemInstruction(scope: AuthorizedAiScope, language: AlphaLanguage): string {
  return [
    'You are Ask Alpha, the built-in intelligent assistant for M2 Report.',
    `Respond primarily in ${language === 'ha' ? 'Hausa' : 'English'} (matching the user's language).`,
    'CRITICAL SECURITY RULE: Only use facts from the provided Authorized Workspace Context. Never invent, guess, or leak data from other organizations or unauthorized modules.',
    `User role: ${scope.effectiveRole}. Authorized domains: ${
      [
        scope.canAccessValidation ? 'm2-validation' : null,
        scope.canAccessCollect ? 'm2-collect' : null,
        scope.canAccessAnalysis ? 'm2-analysis' : null,
        scope.canAccessReports ? 'reports' : null,
        scope.canAccessAttendance ? 'attendance' : null,
        scope.canReadFiles ? 'documents' : null,
        scope.canReadMembers ? 'staff_directory' : null,
      ]
        .filter(Boolean)
        .join(', ') || 'application_guidance_only'
    }.`,
    'Never claim you have already modified records, exported files, run maintenance, or sent messages. If the user requests creating a report, preparing an export, searching records as an action, preparing a summary, drafting/sending a chat message, updating a permitted profile record, or running module health maintenance (actionType="run_module_maintenance" with payloadJson.maintenanceAction in ["run_full_health_check","recover_stuck_jobs","retry_failed_exports","purge_expired_auth_tokens","verify_storage_and_registry"]), output a proposedAction object explaining the action, target, and expected result so the user can approve it first.',
  ].join(' ');
}

export async function listAiSessionsForUser(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
}): Promise<AlphaAiSessionRecord[]> {
  const userId = Number(input.principal.userId);
  const orgId = input.tenantContext ? Number(input.tenantContext.organizationId) : null;

  const rows = await db
    .select()
    .from(alphaAiSessions)
    .where(
      orgId !== null
        ? and(
            eq(alphaAiSessions.userId, userId),
            eq(alphaAiSessions.organizationId, orgId),
          )
        : eq(alphaAiSessions.userId, userId),
    )
    .orderBy(desc(alphaAiSessions.lastMessageAt))
    .limit(30);

  return rows.map((r) => ({
    id: String(r.id),
    organizationId: r.organizationId ? String(r.organizationId) : null,
    title: r.title,
    languageHint: (r.languageHint as AlphaAiSessionRecord['languageHint']) ?? 'auto',
    lastMessageAt: r.lastMessageAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function getAiSessionDetail(input: {
  principal: AuthenticatedPrincipal;
  sessionId: number;
}): Promise<{
  session: AlphaAiSessionRecord;
  messages: AlphaAiMessageRecord[];
}> {
  const userId = Number(input.principal.userId);
  const [session] = await db
    .select()
    .from(alphaAiSessions)
    .where(eq(alphaAiSessions.id, input.sessionId))
    .limit(1);

  if (!session) {
    throw new NotFoundError('Conversation session was not found.');
  }
  if (session.userId !== userId) {
    throw new AuthorizationError('You cannot access another user\'s Ask Alpha session.');
  }

  const [msgRows, proposalRows] = await Promise.all([
    db
      .select()
      .from(alphaAiMessages)
      .where(eq(alphaAiMessages.sessionId, session.id))
      .orderBy(alphaAiMessages.id)
      .limit(100),
    db
      .select()
      .from(alphaActionProposals)
      .where(eq(alphaActionProposals.sessionId, session.id)),
  ]);

  const proposalMap = new Map(proposalRows.map((p) => [p.id, hydrateProposal(p)]));

  return {
    session: {
      id: String(session.id),
      organizationId: session.organizationId ? String(session.organizationId) : null,
      title: session.title,
      languageHint: (session.languageHint as AlphaAiSessionRecord['languageHint']) ?? 'auto',
      lastMessageAt: session.lastMessageAt.toISOString(),
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
    },
    messages: msgRows.map((m) => ({
      id: String(m.id),
      sessionId: String(m.sessionId),
      role: m.role as 'user' | 'assistant',
      content: m.content,
      language: (m.language as AlphaLanguage) ?? 'en',
      citations: m.citations ?? [],
      proposal: m.proposalId ? proposalMap.get(m.proposalId) ?? null : null,
      createdAt: m.createdAt.toISOString(),
    })),
  };
}

export async function askAlphaAssistant(input: {
  principal: AuthenticatedPrincipal;
  tenantContext?: TenantContext;
  sessionId?: number | null;
  question: string;
  languageHint?: 'auto' | 'en' | 'ha';
  audioBase64?: string | null;
  audioMimeType?: string | null;
  requestId?: string;
}): Promise<{
  session: AlphaAiSessionRecord;
  userMessage: AlphaAiMessageRecord;
  assistantMessage: AlphaAiMessageRecord;
  authorizedDomains: string[];
}> {
  const userId = Number(input.principal.userId);
  const cleanQuestion = input.question.trim();
  if (!cleanQuestion && !input.audioBase64) {
    throw new ValidationError('Please enter a question or record a voice prompt.');
  }
  const effectiveQuery =
    cleanQuestion || 'Transcribe and answer the attached voice question.';

  const scope = await resolveAuthorizedScopeForAi({
    principal: input.principal,
    tenantContext: input.tenantContext,
  });

  const detectedLang = detectQueryLanguage(effectiveQuery, input.languageHint);

  let sessionRow: typeof alphaAiSessions.$inferSelect | undefined;
  if (input.sessionId) {
    const [existing] = await db
      .select()
      .from(alphaAiSessions)
      .where(eq(alphaAiSessions.id, Number(input.sessionId)))
      .limit(1);
    if (!existing) {
      throw new NotFoundError('Ask Alpha session was not found.');
    }
    if (existing.userId !== userId) {
      throw new AuthorizationError('You cannot write to another user\'s Ask Alpha session.');
    }
    if ((existing.organizationId ?? null) !== scope.organizationId) {
      throw new AuthorizationError('Session organization scope does not match your active workspace.');
    }
    sessionRow = existing;
  } else {
    const [created] = await db
      .insert(alphaAiSessions)
      .values({
        organizationId: scope.organizationId,
        userId,
        title: effectiveQuery.slice(0, 72),
        languageHint: input.languageHint ?? 'auto',
      })
      .returning();
    sessionRow = created;
  }

  const workspaceSearch = await searchAuthorizedWorkspace({
    scope,
    query: effectiveQuery,
    language: detectedLang,
    principal: input.principal,
    tenantContext: input.tenantContext,
  });

  const contextSummary = [
    ...workspaceSearch.contextBullets,
    ...workspaceSearch.citations.map(
      (c) => `[${c.sourceType}:${c.sourceId}] ${c.title} — ${c.snippet}`,
    ),
  ].join('\n');

  const provider = getAlphaAiProvider();
  const modelOut = await provider.generateResponse({
    query: effectiveQuery,
    language: detectedLang,
    previousInteractionId: sessionRow.lastInteractionId,
    systemInstruction: buildSystemInstruction(scope, detectedLang),
    contextSummary,
    audioBase64: input.audioBase64,
    audioMimeType: input.audioMimeType,
  });

  const now = new Date();
  const [userMsgRow] = await db
    .insert(alphaAiMessages)
    .values({
      sessionId: sessionRow.id,
      role: 'user',
      content: effectiveQuery,
      language: detectedLang,
      citations: [],
      createdAt: now,
    })
    .returning();

  let proposalRecord: AlphaActionProposalRecord | null = null;
  let proposalId: number | null = null;

  if (modelOut.proposedAction) {
    const draft = modelOut.proposedAction;
    const actionHash = computeAlphaActionHash({
      userId,
      organizationId: scope.organizationId,
      actionType: draft.actionType,
      targetDescription: draft.targetDescription,
      payloadJson: draft.payloadJson ?? {},
    });
    const proposalCode = `ACT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    const [insertedProp] = await db
      .insert(alphaActionProposals)
      .values({
        proposalCode,
        sessionId: sessionRow.id,
        userId,
        organizationId: scope.organizationId,
        actionType: draft.actionType,
        actionHash,
        title: draft.title.slice(0, 140),
        explanation: draft.explanation.slice(0, 600),
        targetDescription: draft.targetDescription.slice(0, 240),
        expectedResult: draft.expectedResult.slice(0, 400),
        payloadJson: draft.payloadJson ?? {},
        status: 'PENDING_APPROVAL',
        expiresAt,
      })
      .returning();

    proposalId = insertedProp.id;
    proposalRecord = hydrateProposal(insertedProp);

    await auditLogger
      .record({
        organizationId: scope.organizationId ? String(scope.organizationId) : null,
        actorUserId: input.principal.userId,
        actorRole: scope.effectiveRole,
        action: 'alpha.action_proposed',
        resourceType: 'alpha_action_proposal',
        resourceId: String(insertedProp.id),
        metadata: {
          proposalCode,
          actionType: draft.actionType,
          targetDescription: draft.targetDescription,
        },
        requestId: input.requestId,
      })
      .catch(() => undefined);
  }

  const [assistantMsgRow] = await db
    .insert(alphaAiMessages)
    .values({
      sessionId: sessionRow.id,
      role: 'assistant',
      content: modelOut.answerText,
      language: modelOut.language,
      citations: workspaceSearch.citations,
      proposalId,
      createdAt: new Date(now.getTime() + 1),
    })
    .returning();

  const [updatedSession] = await db
    .update(alphaAiSessions)
    .set({
      lastInteractionId: modelOut.interactionId ?? sessionRow.lastInteractionId,
      lastMessageAt: now,
      updatedAt: now,
    })
    .where(eq(alphaAiSessions.id, sessionRow.id))
    .returning();

  await auditLogger
    .record({
      organizationId: scope.organizationId ? String(scope.organizationId) : null,
      actorUserId: input.principal.userId,
      actorRole: scope.effectiveRole,
      action: 'alpha.query_answered',
      resourceType: 'alpha_ai_session',
      resourceId: String(sessionRow.id),
      metadata: {
        language: modelOut.language,
        citationCount: workspaceSearch.citations.length,
        hasProposal: Boolean(proposalRecord),
      },
      requestId: input.requestId,
    })
    .catch(() => undefined);

  return {
    session: {
      id: String(updatedSession.id),
      organizationId: updatedSession.organizationId
        ? String(updatedSession.organizationId)
        : null,
      title: updatedSession.title,
      languageHint:
        (updatedSession.languageHint as AlphaAiSessionRecord['languageHint']) ?? 'auto',
      lastMessageAt: updatedSession.lastMessageAt.toISOString(),
      createdAt: updatedSession.createdAt.toISOString(),
      updatedAt: updatedSession.updatedAt.toISOString(),
    },
    userMessage: {
      id: String(userMsgRow.id),
      sessionId: String(userMsgRow.sessionId),
      role: 'user',
      content: userMsgRow.content,
      language: userMsgRow.language as AlphaLanguage,
      citations: [],
      proposal: null,
      createdAt: userMsgRow.createdAt.toISOString(),
    },
    assistantMessage: {
      id: String(assistantMsgRow.id),
      sessionId: String(assistantMsgRow.sessionId),
      role: 'assistant',
      content: assistantMsgRow.content,
      language: assistantMsgRow.language as AlphaLanguage,
      citations: workspaceSearch.citations,
      proposal: proposalRecord,
      createdAt: assistantMsgRow.createdAt.toISOString(),
    },
    authorizedDomains: workspaceSearch.authorizedDomains,
  };
}
