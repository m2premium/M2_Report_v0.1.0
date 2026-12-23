export type AlphaConversationType =
  | 'private_direct'
  | 'org_broadcast'
  | 'org_support'
  | 'platform_support';

export type AlphaMessageType =
  | 'text'
  | 'voice'
  | 'image'
  | 'document'
  | 'system';

export type AlphaDeliveryStatus = 'QUEUED_OFFLINE' | 'SENT' | 'DELIVERED' | 'READ';

export interface AlphaAttachmentMeta {
  readonly storedFileId?: string | null;
  readonly alphaAttachmentId?: string | null;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly extension: string;
  readonly checksumSha256: string;
  readonly durationSeconds?: number | null;
  readonly previewKind: 'voice' | 'image' | 'document';
  readonly downloadUrl: string;
}

export interface AlphaParticipantSummary {
  readonly userId: string;
  readonly uid: string;
  readonly assignedUid: string | null;
  readonly displayName: string;
  readonly email: string;
  readonly platformRole: 'super_admin' | 'org_admin' | 'org_user';
  readonly membershipRole: 'org_admin' | 'org_user' | null;
  readonly organizationId: string | null;
  readonly organizationName?: string | null;
  readonly lastReadMessageId: string | null;
  readonly lastReadAt: string | null;
  readonly unreadCount: number;
}

export interface AlphaConversationRecord {
  readonly id: string;
  readonly conversationCode: string;
  readonly organizationId: string | null;
  readonly organizationName?: string | null;
  readonly conversationType: AlphaConversationType;
  readonly title: string;
  readonly status: 'OPEN' | 'ARCHIVED';
  readonly lastMessageAt: string | null;
  readonly lastMessagePreview: string | null;
  readonly unreadCount: number;
  readonly participants: readonly AlphaParticipantSummary[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AlphaMessageRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly organizationId: string | null;
  readonly senderUserId: string;
  readonly senderName: string;
  readonly senderRole: string;
  readonly senderUid?: string | null;
  readonly clientMessageId: string;
  readonly messageType: AlphaMessageType;
  readonly body: string;
  readonly attachment: AlphaAttachmentMeta | null;
  readonly deliveryStatus: AlphaDeliveryStatus;
  readonly deliveredCount: number;
  readonly readCount: number;
  readonly isOwn: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AlphaContactOption {
  readonly userId: string;
  readonly assignedUid: string | null;
  readonly displayName: string;
  readonly email: string;
  readonly platformRole: 'super_admin' | 'org_admin' | 'org_user';
  readonly membershipRole: 'org_admin' | 'org_user' | null;
  readonly organizationId: string | null;
  readonly organizationName: string | null;
  readonly channelHint: 'direct' | 'org_admin_support' | 'super_admin_support' | 'platform_support';
}

export type AlphaLanguage = 'en' | 'ha';

export type AlphaActionType =
  | 'create_report'
  | 'prepare_export'
  | 'search_records'
  | 'prepare_summary'
  | 'draft_message'
  | 'prepare_record_update'
  | 'run_module_maintenance';

export type AlphaModuleHealthStatus =
  | 'OPERATIONAL'
  | 'WARNING'
  | 'DEGRADED'
  | 'FAILED'
  | 'MAINTENANCE';

export type AlphaMaintenanceActionId =
  | 'run_full_health_check'
  | 'recover_stuck_jobs'
  | 'retry_failed_exports'
  | 'purge_expired_auth_tokens'
  | 'verify_storage_and_registry';

export interface AlphaModuleHealthEntry {
  readonly moduleId: string;
  readonly displayName: string;
  readonly version: string;
  readonly lifecycleState: string;
  readonly healthStatus: AlphaModuleHealthStatus;
  readonly score: number;
  readonly latencyMs: number | null;
  readonly issueCount: number;
  readonly summary: string;
  readonly findings: readonly string[];
  readonly metrics: Record<string, number | string | boolean>;
  readonly recommendedAction: AlphaMaintenanceActionId | null;
  readonly lastCheckedAt: string;
}

export interface AlphaMaintenanceActionOption {
  readonly id: AlphaMaintenanceActionId;
  readonly label: string;
  readonly description: string;
  readonly targetModuleId: string | null;
  readonly platformAdminOnly?: boolean;
}

export interface AlphaMaintenanceLogItem {
  readonly id: string;
  readonly action: string;
  readonly targetModuleId: string | null;
  readonly summary: string;
  readonly createdAt: string;
}

export interface AlphaModuleHealthReport {
  readonly scope: 'platform' | 'organization' | 'personal';
  readonly organizationId: string | null;
  readonly overallStatus: AlphaModuleHealthStatus;
  readonly overallScore: number;
  readonly checkedAt: string;
  readonly uptimeSeconds: number;
  readonly watchdogActive: boolean;
  readonly summaryCounts: {
    readonly totalModules: number;
    readonly operational: number;
    readonly warning: number;
    readonly degraded: number;
    readonly failed: number;
    readonly totalIssues: number;
  };
  readonly modules: readonly AlphaModuleHealthEntry[];
  readonly availableMaintenanceActions: readonly AlphaMaintenanceActionOption[];
  readonly recentMaintenanceLogs: readonly AlphaMaintenanceLogItem[];
}

export interface AlphaMaintenanceExecutionResult {
  readonly action: AlphaMaintenanceActionId;
  readonly targetModuleId: string | null;
  readonly status: 'COMPLETED' | 'NO_OP';
  readonly summary: string;
  readonly details: Record<string, unknown>;
  readonly executedAt: string;
  readonly updatedReport: AlphaModuleHealthReport;
}

export type AlphaActionProposalStatus =
  | 'PENDING_APPROVAL'
  | 'APPROVED_EXECUTED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'FAILED';

export interface AlphaCitation {
  readonly sourceType: string;
  readonly sourceId: string;
  readonly title: string;
  readonly snippet: string;
  readonly organizationId: string | null;
}

export interface AlphaActionProposalRecord {
  readonly id: string;
  readonly proposalCode: string;
  readonly sessionId: string;
  readonly organizationId: string | null;
  readonly actionType: AlphaActionType;
  readonly actionHash: string;
  readonly title: string;
  readonly explanation: string;
  readonly targetDescription: string;
  readonly expectedResult: string;
  readonly payloadJson: Record<string, unknown>;
  readonly status: AlphaActionProposalStatus;
  readonly executionResultJson: Record<string, unknown> | null;
  readonly expiresAt: string;
  readonly approvedAt: string | null;
  readonly executedAt: string | null;
  readonly rejectedAt: string | null;
  readonly createdAt: string;
}

export interface AlphaAiSessionRecord {
  readonly id: string;
  readonly organizationId: string | null;
  readonly title: string;
  readonly languageHint: 'auto' | 'en' | 'ha';
  readonly lastMessageAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AlphaAiMessageRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly language: AlphaLanguage;
  readonly citations: readonly AlphaCitation[];
  readonly proposal: AlphaActionProposalRecord | null;
  readonly createdAt: string;
}

export interface AlphaRealtimeEventPayload {
  readonly type:
    | 'connected'
    | 'chat:message'
    | 'chat:receipt'
    | 'chat:notification'
    | 'chat:typing'
    | 'alpha:action_executed'
    | 'alpha:health_alert'
    | 'alpha:maintenance_executed'
    | 'pong'
    | 'error';
  readonly conversationId?: string;
  readonly organizationId?: string | null;
  readonly data?: unknown;
  readonly timestamp: string;
}

