import {
  claimDueForwardingJobs,
  finalizeForwardingAttemptOutcome,
  SubmissionDomainError,
} from '../../db/submissionRepository.ts';
import type { SubmissionStatus } from '../../shared/types/tenant.ts';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.ts';
import { createLogger } from '../logging/logger.ts';
import {
  getActiveCentralServerTransport,
  type EphemeralServerCredentials,
} from './centralServerClient.ts';

const logger = createLogger('submission-workflow-service');

export function mapSubmissionDomainError(err: unknown): never {
  if (err instanceof SubmissionDomainError) {
    if (
      err.reason === 'SELF_APPROVAL_FORBIDDEN' ||
      err.reason === 'NOT_SUBMISSION_OWNER' ||
      err.reason === 'INVALID_SERVER_CREDENTIALS'
    ) {
      throw new AuthorizationError(err.message);
    }
    if (
      err.reason === 'SUBMISSION_NOT_FOUND' ||
      err.reason === 'PARENT_NOT_FOUND' ||
      err.reason === 'FORWARDING_JOB_NOT_FOUND' ||
      err.reason === 'NOTIFICATION_NOT_FOUND' ||
      err.reason === 'ORG_NOT_FOUND'
    ) {
      throw new NotFoundError(err.message);
    }
    if (
      err.reason === 'IMMUTABLE_SUBMISSION' ||
      err.reason === 'INVALID_STATE_TRANSITION' ||
      err.reason === 'DUPLICATE_APPROVAL'
    ) {
      throw new ConflictError(err.message);
    }
    throw new ValidationError(err.message);
  }
  throw err;
}

export interface ForwardingBatchReport {
  readonly processedCount: number;
  readonly results: readonly {
    readonly jobId: number;
    readonly submissionId: number;
    readonly attemptNumber: number;
    readonly outcome: string;
    readonly finalStatus: SubmissionStatus;
    readonly centralReceiptId?: string;
  }[];
}

export async function processPendingForwardingJobs(
  options: {
    specificJobId?: number;
    limit?: number;
    now?: Date;
    retryDelayMs?: number;
    requestId?: string;
    ephemeralOrgAuth?: EphemeralServerCredentials;
  } = {},
): Promise<ForwardingBatchReport> {
  const claimedJobs = await claimDueForwardingJobs({
    specificJobId: options.specificJobId,
    limit: options.limit ?? 10,
    now: options.now,
  });

  if (claimedJobs.length === 0) {
    return { processedCount: 0, results: [] };
  }

  const transport = getActiveCentralServerTransport();
  const results: Array<{
    jobId: number;
    submissionId: number;
    attemptNumber: number;
    outcome: string;
    finalStatus: SubmissionStatus;
    centralReceiptId?: string;
  }> = [];

  for (const job of claimedJobs) {
    if (job.alreadyAcknowledgedReceiptId) {
      const reconciled = await finalizeForwardingAttemptOutcome({
        jobId: job.jobId,
        submissionId: job.submissionId,
        organizationId: job.organizationId,
        attemptNumber: job.attemptNumber,
        maxAttempts: job.maxAttempts,
        idempotencyKey: job.idempotencyKey,
        endpointUrl: transport.getTargetEndpointLabel(),
        httpStatus: 200,
        outcome: 'SUCCEEDED',
        centralReceiptId: job.alreadyAcknowledgedReceiptId,
        responseDigest: job.alreadyAcknowledgedReceiptId,
        remoteOrganizationVerified: true,
        ackMetadata: { reconciledExistingAcknowledgement: true },
        durationMs: 0,
        now: options.now,
        requestId: options.requestId,
      });

      results.push({
        jobId: job.jobId,
        submissionId: job.submissionId,
        attemptNumber: job.attemptNumber,
        outcome: 'SUCCEEDED',
        finalStatus: reconciled.finalStatus,
        centralReceiptId: job.alreadyAcknowledgedReceiptId,
      });
      continue;
    }

    const dispatch = await transport.forwardApprovedSubmission(
      job.envelope,
      options.ephemeralOrgAuth,
    );

    const finalized = await finalizeForwardingAttemptOutcome({
      jobId: job.jobId,
      submissionId: job.submissionId,
      organizationId: job.organizationId,
      attemptNumber: job.attemptNumber,
      maxAttempts: job.maxAttempts,
      idempotencyKey: job.idempotencyKey,
      endpointUrl: dispatch.endpointUrl,
      httpStatus: dispatch.httpStatus,
      outcome: dispatch.outcome,
      centralReceiptId: dispatch.centralReceiptId,
      responseDigest: dispatch.responseDigest,
      remoteOrganizationVerified: dispatch.remoteOrganizationVerified,
      ackMetadata: dispatch.ackMetadata,
      errorMessage: dispatch.errorMessage,
      durationMs: dispatch.durationMs,
      retryDelayMs: options.retryDelayMs,
      now: options.now,
      requestId: options.requestId,
    });

    results.push({
      jobId: job.jobId,
      submissionId: job.submissionId,
      attemptNumber: job.attemptNumber,
      outcome: dispatch.outcome,
      finalStatus: finalized.finalStatus,
      centralReceiptId: dispatch.centralReceiptId,
    });
  }

  return {
    processedCount: results.length,
    results,
  };
}

export function triggerBackgroundForwarding(
  forwardingJobId: number,
  requestId?: string,
): void {
  setImmediate(() => {
    void processPendingForwardingJobs({
      specificJobId: forwardingJobId,
      requestId,
    }).catch((err) => {
      logger.warn('Background submission forwarding dispatch failed', {
        forwardingJobId,
        requestId: requestId ?? null,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  });
}

let forwardingSchedulerTimer: NodeJS.Timeout | null = null;

export function startForwardingQueueScheduler(intervalMs = 30_000): () => void {
  if (forwardingSchedulerTimer) {
    return () => {
      if (forwardingSchedulerTimer) {
        clearInterval(forwardingSchedulerTimer);
        forwardingSchedulerTimer = null;
      }
    };
  }

  forwardingSchedulerTimer = setInterval(() => {
    void processPendingForwardingJobs({ limit: 10 }).catch((err) => {
      logger.warn('Scheduled submission forwarding sweep failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, intervalMs);

  forwardingSchedulerTimer.unref();

  return () => {
    if (forwardingSchedulerTimer) {
      clearInterval(forwardingSchedulerTimer);
      forwardingSchedulerTimer = null;
    }
  };
}
