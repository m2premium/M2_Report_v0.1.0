import type { NextFunction, Request, Response } from 'express';
import { APP_CONFIG } from '../../shared/config/appConfig.ts';
import type {
  ApiErrorCode,
  ApiErrorDetail,
  ApiErrorResponse,
  ApiSuccessResponse,
} from '../../shared/types/common.ts';
import { createLogger } from '../logging/logger.ts';

const logger = createLogger('error-handler');

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ApiErrorCode;
  public readonly details?: ApiErrorDetail[];

  constructor(
    message: string,
    statusCode: number,
    code: ApiErrorCode,
    details?: ApiErrorDetail[],
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: ApiErrorDetail[]) {
    super(message, 400, 'VALIDATION_ERROR', details);
  }
}

export class AuthenticationError extends AppError {
  constructor(message = 'Authentication is required.') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

export class SessionExpiredError extends AppError {
  constructor(message = 'Your session has expired. Please sign in again.') {
    super(message, 401, 'SESSION_EXPIRED');
  }
}

export class AccountLockedError extends AppError {
  constructor(
    message = 'Account temporarily locked due to repeated failed attempts. Please try again later.',
  ) {
    super(message, 423, 'ACCOUNT_LOCKED');
  }
}

export class RateLimitError extends AppError {
  public readonly retryAfterSeconds: number;

  constructor(
    retryAfterSeconds: number,
    message = 'Too many attempts. Please wait before trying again.',
  ) {
    super(message, 429, 'RATE_LIMITED');
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class AuthorizationError extends AppError {
  constructor(message = 'You do not have permission to perform this action.') {
    super(message, 403, 'FORBIDDEN');
  }
}

export class SubscriptionRequiredError extends AppError {
  constructor(
    message = 'An active subscription is required to use this feature.',
  ) {
    super(message, 403, 'SUBSCRIPTION_REQUIRED');
  }
}

export class PasswordChangeRequiredError extends AppError {
  constructor(
    message = 'You must change your temporary password before accessing workspace features.',
  ) {
    super(message, 403, 'PASSWORD_CHANGE_REQUIRED');
  }
}

export class TermsAcceptanceRequiredError extends AppError {
  constructor(
    message = 'You must review and accept the active M2 Terms & Conditions before continuing.',
  ) {
    super(message, 403, 'TERMS_ACCEPTANCE_REQUIRED');
  }
}

export class PaymentVerificationError extends AppError {
  constructor(message = 'Payment verification failed.') {
    super(message, 400, 'PAYMENT_VERIFICATION_FAILED');
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Requested resource was not found.') {
    super(message, 404, 'NOT_FOUND');
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict detected.') {
    super(message, 409, 'CONFLICT');
  }
}

export class NotImplementedIntegrationError extends AppError {
  constructor(message = 'This module capability is not enabled yet.') {
    super(message, 501, 'MODULE_NOT_IMPLEMENTED');
  }
}

export class InternalServerError extends AppError {
  constructor(message = 'An internal server error occurred.') {
    super(message, 500, 'INTERNAL_ERROR');
  }
}

export function buildApiMeta(req: Request) {
  return {
    apiVersion: APP_CONFIG.defaultApiVersion,
    requestId: req.requestId ?? 'unknown',
    timestamp: new Date().toISOString(),
  };
}

export function sendSuccess<T>(
  req: Request,
  res: Response,
  data: T,
  statusCode = 200,
): Response<ApiSuccessResponse<T>> {
  return res.status(statusCode).json({
    ok: true,
    data,
    meta: buildApiMeta(req),
  });
}

export function errorHandlerMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): Response<ApiErrorResponse> {
  if (err instanceof AppError) {
    if (err instanceof RateLimitError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
    }
    if (err.statusCode >= 500) {
      logger.error(err.message, {
        requestId: req.requestId,
        code: err.code,
        cause: err.cause,
      });
    } else {
      logger.info(err.message, {
        requestId: req.requestId,
        code: err.code,
        statusCode: err.statusCode,
      });
    }

    return res.status(err.statusCode).json({
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
      meta: buildApiMeta(req),
    });
  }

  logger.error('Unhandled server error', {
    requestId: req.requestId,
    error: err instanceof Error ? err.message : 'Unknown error',
  });

  return res.status(500).json({
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected server error occurred. Please try again later.',
    },
    meta: buildApiMeta(req),
  });
}
