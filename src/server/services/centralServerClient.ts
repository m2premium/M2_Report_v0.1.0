import crypto from 'node:crypto';
import type {
  SubmissionFileRef,
  SubmissionType,
} from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';

export interface CentralForwardingEnvelope {
  readonly idempotencyKey: string;
  readonly organizationId: string;
  readonly organizationUid?: string | null;
  readonly organizationCode: string;
  readonly organizationName: string;
  readonly submissionId: string;
  readonly versionNumber: number;
  readonly submissionType: SubmissionType;
  readonly sourceModuleId: string;
  readonly sourceRecordRef: string | null;
  readonly title: string;
  readonly summary: string | null;
  readonly payloadSnapshot: Record<string, unknown>;
  readonly snapshotSha256: string;
  readonly fileReferences: readonly SubmissionFileRef[];
  readonly submittedByUserId: string;
  readonly approvedByUserId: string | null;
  readonly approvedAt: string | null;
}

export interface EphemeralServerCredentials {
  readonly username: string;
  readonly password: string;
}

export interface CentralForwardingDispatchResult {
  readonly outcome:
    | 'SUCCEEDED'
    | 'RETRYABLE_FAILURE'
    | 'PERMANENT_FAILURE'
    | 'CONFIG_MISSING';
  readonly endpointUrl: string;
  readonly httpStatus: number | null;
  readonly centralReceiptId?: string;
  readonly responseDigest?: string;
  readonly remoteOrganizationVerified?: boolean;
  readonly ackMetadata?: Record<string, unknown>;
  readonly errorMessage?: string;
  readonly durationMs: number;
}

export interface CentralServerTransport {
  isConfigured(): boolean;
  getTargetEndpointLabel(): string;
  forwardApprovedSubmission(
    envelope: CentralForwardingEnvelope,
    ephemeralOrgAuth?: EphemeralServerCredentials,
  ): Promise<CentralForwardingDispatchResult>;
}

const PRIVATE_OR_METADATA_IP_PATTERN =
  /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|::1$|fc00:|fd00:|fe80:)/i;

function validateCentralServerEndpoint(
  rawUrl: string,
  allowedHosts: readonly string[],
): { valid: boolean; url?: URL; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      valid: false,
      reason: 'CENTRAL_SERVER_URL is not a valid URL.',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      valid: false,
      reason: 'Central server endpoint must use http or https protocol.',
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (allowedHosts.length > 0) {
    if (!allowedHosts.includes(hostname)) {
      return {
        valid: false,
        reason: `Central server host "${hostname}" is not in CENTRAL_SERVER_ALLOWED_HOSTS.`,
      };
    }
    return { valid: true, url: parsed };
  }

  if (
    hostname === 'localhost' ||
    hostname === 'metadata.google.internal' ||
    PRIVATE_OR_METADATA_IP_PATTERN.test(hostname)
  ) {
    return {
      valid: false,
      reason:
        'Central server host cannot target private or metadata addresses unless explicitly allowlisted.',
    };
  }

  return { valid: true, url: parsed };
}

export class HttpCentralServerClient implements CentralServerTransport {
  public isConfigured(): boolean {
    return getServerEnv().isCentralServerConfigured;
  }

  public getTargetEndpointLabel(): string {
    const env = getServerEnv();
    return env.centralServerUrl || 'unconfigured://central-server';
  }

  public async forwardApprovedSubmission(
    envelope: CentralForwardingEnvelope,
    ephemeralOrgAuth?: EphemeralServerCredentials,
  ): Promise<CentralForwardingDispatchResult> {
    const startedAt = Date.now();
    const env = getServerEnv();

    if (!env.isCentralServerConfigured) {
      return {
        outcome: 'CONFIG_MISSING',
        endpointUrl: 'unconfigured://central-server',
        httpStatus: null,
        errorMessage:
          'Central server endpoint or credentials are not configured (CENTRAL_SERVER_URL and token/HMAC secret required).',
        durationMs: Date.now() - startedAt,
      };
    }

    const endpointCheck = validateCentralServerEndpoint(
      env.centralServerUrl,
      env.centralServerAllowedHosts,
    );
    if (!endpointCheck.valid || !endpointCheck.url) {
      return {
        outcome: 'PERMANENT_FAILURE',
        endpointUrl: env.centralServerUrl,
        httpStatus: null,
        errorMessage: endpointCheck.reason ?? 'Invalid central server endpoint.',
        durationMs: Date.now() - startedAt,
      };
    }

    const timestamp = new Date().toISOString();
    const bodyString = JSON.stringify(envelope);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Idempotency-Key': envelope.idempotencyKey,
      'X-M2-Organization-Id': envelope.organizationId,
      'X-M2-Organization-Uid':
        envelope.organizationUid || envelope.organizationCode,
      'X-M2-Organization-Code': envelope.organizationCode,
      'X-M2-Timestamp': timestamp,
    };

    if (ephemeralOrgAuth?.username) {
      headers['X-M2-Server-Username'] = ephemeralOrgAuth.username;
    }

    if (env.centralServerApiToken) {
      headers.Authorization = `Bearer ${env.centralServerApiToken}`;
    } else if (ephemeralOrgAuth?.username && ephemeralOrgAuth?.password) {
      const encoded = Buffer.from(
        `${ephemeralOrgAuth.username}:${ephemeralOrgAuth.password}`,
        'utf8',
      ).toString('base64');
      headers.Authorization = `Basic ${encoded}`;
    }
    if (env.centralServerHmacSecret) {
      const sigPayload = `${timestamp}.${envelope.idempotencyKey}.${bodyString}`;
      headers['X-M2-Signature'] = crypto
        .createHmac('sha256', env.centralServerHmacSecret)
        .update(sigPayload)
        .digest('hex');
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10_000);

    try {
      const response = await fetch(endpointCheck.url.toString(), {
        method: 'POST',
        headers,
        body: bodyString,
        signal: controller.signal,
      });

      const durationMs = Date.now() - startedAt;
      const rawText = await response.text();
      let parsedBody: Record<string, unknown> = {};
      try {
        if (rawText) {
          parsedBody = JSON.parse(rawText) as Record<string, unknown>;
        }
      } catch {
        parsedBody = {};
      }

      if (!response.ok) {
        const retryable =
          response.status >= 500 ||
          response.status === 429 ||
          response.status === 408;
        const remoteErr =
          typeof parsedBody.message === 'string'
            ? parsedBody.message
            : `Central server responded with HTTP ${response.status}.`;
        return {
          outcome: retryable ? 'RETRYABLE_FAILURE' : 'PERMANENT_FAILURE',
          endpointUrl: endpointCheck.url.toString(),
          httpStatus: response.status,
          errorMessage: remoteErr,
          durationMs,
        };
      }

      const receiptId =
        typeof parsedBody.receiptId === 'string' && parsedBody.receiptId.trim()
          ? parsedBody.receiptId.trim()
          : null;

      if (!receiptId) {
        return {
          outcome: 'RETRYABLE_FAILURE',
          endpointUrl: endpointCheck.url.toString(),
          httpStatus: response.status,
          errorMessage:
            'Central server acknowledgement did not include a valid receiptId.',
          durationMs,
        };
      }

      if (
        parsedBody.organizationId !== undefined &&
        String(parsedBody.organizationId) !== envelope.organizationId
      ) {
        return {
          outcome: 'PERMANENT_FAILURE',
          endpointUrl: endpointCheck.url.toString(),
          httpStatus: response.status,
          errorMessage:
            'Central server organization identity verification mismatch.',
          durationMs,
        };
      }

      const responseDigest = crypto
        .createHash('sha256')
        .update(rawText || receiptId)
        .digest('hex');

      return {
        outcome: 'SUCCEEDED',
        endpointUrl: endpointCheck.url.toString(),
        httpStatus: response.status,
        centralReceiptId: receiptId,
        responseDigest,
        remoteOrganizationVerified: true,
        ackMetadata: parsedBody,
        durationMs,
      };
    } catch (err) {
      return {
        outcome: 'RETRYABLE_FAILURE',
        endpointUrl: endpointCheck.url.toString(),
        httpStatus: null,
        errorMessage:
          err instanceof Error
            ? `Network forwarding error: ${err.message}`
            : 'Unknown central server network error.',
        durationMs: Date.now() - startedAt,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

let transportOverride: CentralServerTransport | null = null;
const defaultTransport = new HttpCentralServerClient();

export function getActiveCentralServerTransport(): CentralServerTransport {
  return transportOverride ?? defaultTransport;
}

export function setCentralServerTransportOverrideForTest(
  transport: CentralServerTransport | null,
): void {
  transportOverride = transport;
}
