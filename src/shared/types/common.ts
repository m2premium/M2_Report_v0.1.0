export type ApiVersion = 'v1';

export type ApiErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'VALIDATION_FAILED'
  | 'UNAUTHORIZED'
  | 'SESSION_EXPIRED'
  | 'ACCOUNT_LOCKED'
  | 'FORBIDDEN'
  | 'SUBSCRIPTION_REQUIRED'
  | 'TERMS_ACCEPTANCE_REQUIRED'
  | 'PAYMENT_VERIFICATION_FAILED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'MODULE_NOT_IMPLEMENTED'
  | 'INTEGRATION_NOT_CONFIGURED'
  | 'PASSWORD_CHANGE_REQUIRED'
  | 'DATABASE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface ApiMeta {
  apiVersion: ApiVersion;
  requestId: string;
  timestamp: string;
}

export interface ApiSuccessResponse<T> {
  ok: true;
  data: T;
  meta: ApiMeta;
}

export interface ApiErrorDetail {
  field?: string;
  message: string;
}

export interface ApiErrorResponse {
  ok: false;
  error: {
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
    data?: unknown;
  };
  meta: ApiMeta;
}

export type SortOrder = 'asc' | 'desc';

export interface PaginationParams {
  page: number;
  limit: number;
  sortOrder?: SortOrder;
}

export interface PaginatedResult<T> {
  items: readonly T[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

// Chunked file processing interfaces (prepared for low-end devices & large datasets)
export interface FileChunkDescriptor {
  uploadSessionId: string;
  chunkIndex: number;
  totalChunks: number;
  byteOffset: number;
  byteLength: number;
  checksumSha256?: string;
}

export interface FileUploadSession {
  id: string;
  organizationId: string;
  moduleId: string;
  fileName: string;
  mimeType: string;
  totalBytes: number;
  chunkSizeBytes: number;
  totalChunks: number;
  receivedChunks: number;
  status: 'initialized' | 'uploading' | 'assembled' | 'failed';
  createdAt: string;
}

export interface FileProcessingProgress {
  sessionId: string;
  processedChunks: number;
  totalChunks: number;
  processedRecords: number;
  percentComplete: number;
}

export interface ChunkedFileProcessor {
  initSession(input: {
    organizationId: string;
    moduleId: string;
    fileName: string;
    mimeType: string;
    totalBytes: number;
    chunkSizeBytes: number;
  }): Promise<FileUploadSession>;
  processChunk(
    descriptor: FileChunkDescriptor,
    payload: Uint8Array,
  ): Promise<FileProcessingProgress>;
  finalizeSession(sessionId: string): Promise<FileUploadSession>;
}

// Export interfaces
export type ExportFormat = 'csv' | 'xlsx' | 'json' | 'pdf';

export interface ExportRequest {
  organizationId: string;
  moduleId: string;
  resourceType: string;
  format: ExportFormat;
  filters?: Record<string, string | number | boolean>;
  requestedByUserId: string;
}

export interface ExportJobDescriptor {
  id: string;
  organizationId: string;
  moduleId: string;
  format: ExportFormat;
  status: JobStatus;
  createdAt: string;
  completedAt?: string;
  downloadExpiresAt?: string;
}

export interface ExportService {
  requestExport(request: ExportRequest): Promise<ExportJobDescriptor>;
  getExportStatus(
    organizationId: string,
    exportJobId: string,
  ): Promise<ExportJobDescriptor | null>;
}

// Background job interfaces
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface BackgroundJobDescriptor<TPayload = Record<string, unknown>> {
  id: string;
  organizationId: string | null;
  moduleId: string;
  jobType: string;
  status: JobStatus;
  payload: TPayload;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface BackgroundJobDispatcher {
  enqueue<TPayload extends Record<string, unknown>>(input: {
    organizationId: string | null;
    moduleId: string;
    jobType: string;
    payload: TPayload;
    createdByUserId: string;
  }): Promise<BackgroundJobDescriptor<TPayload>>;
  getJobStatus(
    organizationId: string | null,
    jobId: string,
  ): Promise<BackgroundJobDescriptor | null>;
}

// Audit event interfaces
export type AuditAction =
  | 'auth.session.verified'
  | 'auth.session.expired'
  | 'auth.session.revoked'
  | 'auth.login.succeeded'
  | 'auth.login.failed'
  | 'auth.logout'
  | 'auth.account.locked'
  | 'auth.password_reset.requested'
  | 'auth.password_reset.completed'
  | 'auth.bootstrap.claimed'
  | 'rbac.role.assigned'
  | 'organization.created'
  | 'organization.uid_generated'
  | 'organization.updated'
  | 'organization.email_corrected'
  | 'organization.work_lga_updated'
  | 'organization.status_changed'
  | 'organization.settings_updated'
  | 'organization.admin_assigned'
  | 'organization.profile_viewed'
  | 'organization.archived'
  | 'organization.deleted'
  | 'organization.first_login_verified'
  | 'auth.first_login_password_skipped'
  | 'attendance.work_lga_assigned'
  | 'membership.assigned'
  | 'authorization.denied'
  | 'module.accessed'
  | 'payroll.module_updated'
  | 'payroll.exported'
  | 'subscription.state_checked'
  | 'plan.created'
  | 'plan.updated'
  | 'plan.tier_configured'
  | 'plan.status_changed'
  | 'payment.initiated'
  | 'payment.verified'
  | 'payment.verification_failed'
  | 'payment.refunded'
  | 'subscription.created'
  | 'subscription.admin_assigned'
  | 'subscription.approved'
  | 'subscription.auto_approved'
  | 'subscription.rejected'
  | 'subscription.activated'
  | 'subscription.renewed'
  | 'subscription.expired'
  | 'subscription.grace_started'
  | 'subscription.limit_updated'
  | 'subscription.suspended'
  | 'subscription.reactivated'
  | 'subscription_request.created'
  | 'subscription_request.submitted'
  | 'subscription_request.receipt_uploaded'
  | 'subscription_request.under_review'
  | 'subscription_request.payment_verified'
  | 'subscription_request.payment_rejected'
  | 'subscription_request.approved'
  | 'subscription_request.rejected'
  | 'subscription_request.completed'
  | 'payment_account.created'
  | 'payment_account.updated'
  | 'payment_account.status_changed'
  | 'onboarding_subscription.phase_changed'
  | 'onboarding_subscription.completed'
  | 'terms.version_created'
  | 'terms.version_updated'
  | 'terms.version_published'
  | 'terms.accepted'
  | 'terms.acceptance_required_denied'
  | 'webhook.rejected'
  | 'webhook.duplicate_ignored'
  | 'user.created'
  | 'user.updated'
  | 'user.status_changed'
  | 'user.password_reset_triggered'
  | 'invite.created'
  | 'invite.resent'
  | 'invite.accepted'
  | 'invite.revoked'
  | 'invite.expired'
  | 'permission.updated'
  | 'update.verified'
  | 'update.installed'
  | 'update.rolled_back'
  | 'update.failed'
  | 'submission.draft_created'
  | 'submission.submitted'
  | 'submission.review_started'
  | 'submission.approved'
  | 'submission.rejected'
  | 'submission.resubmitted'
  | 'submission.withdrawn'
  | 'submission.forwarding_queued'
  | 'submission.forwarded'
  | 'submission.forwarding_failed'
  | 'submission.forwarding_retried'
  | 'file.uploaded'
  | 'file.upload_rejected'
  | 'file.downloaded'
  | 'file.archived'
  | 'file.deleted'
  | 'file.restored'
  | 'file.scanned'
  | 'file.share_created'
  | 'file.share_revoked'
  | 'file.share_accessed'
  | 'storage.policy_updated'
  | 'export.requested'
  | 'export.completed'
  | 'export.failed'
  | 'export.retried'
  | 'export.expired'
  | 'validation.workbook_uploaded'
  | 'validation.mapping_saved'
  | 'validation.job_started'
  | 'validation.job_completed'
  | 'validation.job_failed'
  | 'validation.job_cancelled'
  | 'validation.record_corrected'
  | 'validation.revalidation_requested'
  | 'validation.exported'
  | 'validation.submitted'
  | 'security.verification_captured'
  | 'security.verification_deleted'
  | 'analysis.dataset_accessed'
  | 'analysis.executed'
  | 'analysis.created'
  | 'analysis.updated'
  | 'analysis.duplicated'
  | 'analysis.deleted'
  | 'analysis.approved'
  | 'analysis.exported'
  | 'report.generated'
  | 'report.saved'
  | 'report.deleted'
  | 'report.exported'
  | 'job.enqueued'
  | 'job.started'
  | 'job.completed'
  | 'job.failed'
  | 'job.cancelled'
  | 'job.retried'
  | 'job.recovered'
  | 'sync.batch_processed'
  | 'sync.operation_retried'
  | 'sync.operation_requires_review'
  | 'personnel.profile_updated'
  | 'personnel.financial_updated'
  | 'personnel.financial_revealed'
  | 'attendance.gps_captured'
  | 'attendance.clock_in'
  | 'attendance.clock_out'
  | 'attendance.clock_out_blocked'
  | 'attendance.gps_validation_failed'
  | 'attendance.lga_mismatch'
  | 'attendance.admin_override'
  | 'attendance.record_modified'
  | 'attendance.lga_assigned'
  | 'attendance.policy_updated'
  | 'attendance.lga_boundary_updated'
  | 'attendance.exported'
  | 'skin.theme_updated'
  | 'skin.theme_reset'
  | 'skin.theme_rolled_back'
  | 'skin.theme_update_denied'
  | 'skin.theme_admin_updated'
  | 'security.alert_created'
  | 'security.alert_acknowledged'
  | 'security.alert_resolved'
  | 'security.alert_email_retried'
  | 'security.session_revoked_by_admin'
  | 'security.suspicious_activity_detected'
  | 'security.backup_created'
  | 'security.backup_restore_verified'
  | 'security.retention_executed'
  | 'security.integrity_verified'
  | 'user_registration.submitted'
  | 'user_registration.approved'
  | 'user_registration.rejected'
  | 'user_registration.email_retried'
  | 'staff_registration_link.created'
  | 'staff_registration_link.revoked'
  | 'staff_registration_link.regenerated'
  | 'collect.form_released'
  | 'collect.record_archived_to_storage'
  | 'chat.conversation_created'
  | 'chat.message_sent'
  | 'chat.attachment_uploaded'
  | 'chat.authorization_denied'
  | 'alpha.query_answered'
  | 'alpha.action_proposed'
  | 'alpha.action_approved'
  | 'alpha.action_rejected'
  | 'alpha.action_executed'
  | 'alpha.action_denied'
  | 'alpha.health_scanned'
  | 'alpha.maintenance_executed'
  | 'alpha.watchdog_alert';

export type AuditResultStatus = 'success' | 'denied' | 'failure';

export interface AuditEventInput {
  organizationId: string | null;
  actorUserId: string | null;
  actorRole: string | null;
  action: AuditAction;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
  requestId?: string;
  ipSummary?: string | null;
  deviceSummary?: string | null;
}

export interface AuditEventRecord extends AuditEventInput {
  id: string;
  eventHash?: string | null;
  previousHash?: string | null;
  createdAt: string;
}

export interface OrganizationAuditEventRecord {
  id: string;
  organizationId: string;
  actorUserId: string | null;
  actorEmail?: string | null;
  actorDisplayName?: string | null;
  actorRole: string | null;
  action: string;
  result: AuditResultStatus;
  targetType: string;
  targetId: string | null;
  details: Record<string, unknown>;
  requestId?: string;
  createdAt: string;
}

export interface AuditLogger {
  record(event: AuditEventInput): Promise<AuditEventRecord>;
}
