import { recordAuditEvent } from '../../db/repositories.ts';
import type {
  AuditEventInput,
  AuditEventRecord,
  AuditLogger,
  BackgroundJobDescriptor,
  BackgroundJobDispatcher,
  ChunkedFileProcessor,
  ExportJobDescriptor,
  ExportRequest,
  ExportService,
  FileChunkDescriptor,
  FileProcessingProgress,
  FileUploadSession,
} from '../../shared/types/common.ts';
import type {
  AuthorizationService,
  PermissionKey,
  PlatformRole,
} from '../../shared/types/tenant.ts';
import { ROLE_PERMISSIONS } from '../../shared/types/tenant.ts';
import {
  AuthorizationError,
  NotImplementedIntegrationError,
} from '../errors/AppError.ts';

export class RbacAuthorizationService implements AuthorizationService {
  public getPermissionsForRole(role: PlatformRole): readonly PermissionKey[] {
    return ROLE_PERMISSIONS[role];
  }

  public hasPermission(role: PlatformRole, permission: PermissionKey): boolean {
    return ROLE_PERMISSIONS[role].includes(permission);
  }

  public assertPermission(role: PlatformRole, permission: PermissionKey): void {
    if (!this.hasPermission(role, permission)) {
      throw new AuthorizationError(
        `Missing required permission: ${permission}`,
      );
    }
  }
}

export class DatabaseAuditLogger implements AuditLogger {
  public async record(event: AuditEventInput): Promise<AuditEventRecord> {
    return recordAuditEvent(event);
  }
}

/**
 * Foundation interface implementations that explicitly reject unimplemented
 * downstream processing rather than returning fabricated success responses.
 */
export class FoundationChunkedFileProcessor implements ChunkedFileProcessor {
  public async initSession(): Promise<FileUploadSession> {
    throw new NotImplementedIntegrationError(
      'Chunked file upload sessions are scheduled for Module 001+.',
    );
  }

  public async processChunk(
    _descriptor: FileChunkDescriptor,
    _payload: Uint8Array,
  ): Promise<FileProcessingProgress> {
    throw new NotImplementedIntegrationError(
      'Chunked file processing is scheduled for Module 001+.',
    );
  }

  public async finalizeSession(): Promise<FileUploadSession> {
    throw new NotImplementedIntegrationError(
      'File session finalization is scheduled for Module 001+.',
    );
  }
}

export class FoundationExportService implements ExportService {
  public async requestExport(
    _request: ExportRequest,
  ): Promise<ExportJobDescriptor> {
    throw new NotImplementedIntegrationError(
      'Dataset export workers are scheduled for Module 003 (M2 Analysis).',
    );
  }

  public async getExportStatus(): Promise<ExportJobDescriptor | null> {
    throw new NotImplementedIntegrationError(
      'Export status tracking is scheduled for Module 003 (M2 Analysis).',
    );
  }
}

export class FoundationBackgroundJobDispatcher
  implements BackgroundJobDispatcher
{
  public async enqueue<TPayload extends Record<string, unknown>>(): Promise<
    BackgroundJobDescriptor<TPayload>
  > {
    throw new NotImplementedIntegrationError(
      'Background job execution workers are scheduled for Module 001+.',
    );
  }

  public async getJobStatus(): Promise<BackgroundJobDescriptor | null> {
    throw new NotImplementedIntegrationError(
      'Background job status queries are scheduled for Module 001+.',
    );
  }
}

export const authorizationService = new RbacAuthorizationService();
export const auditLogger = new DatabaseAuditLogger();
export const chunkedFileProcessor = new FoundationChunkedFileProcessor();
export const exportService = new FoundationExportService();
export const backgroundJobDispatcher = new FoundationBackgroundJobDispatcher();
