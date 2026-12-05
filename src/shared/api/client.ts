import { APP_CONFIG } from '../config/appConfig.ts';
import type {
  ApiErrorCode,
  ApiErrorResponse,
  ApiSuccessResponse,
  ApiVersion,
} from '../types/common.ts';

export class M2ApiClientError extends Error {
  public readonly status: number;
  public readonly code: ApiErrorCode;
  public readonly requestId?: string;

  constructor(
    message: string,
    status: number,
    code: ApiErrorCode,
    requestId?: string,
  ) {
    super(message);
    this.name = 'M2ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export interface M2ApiClientOptions {
  baseUrl?: string;
  apiVersion?: ApiVersion;
  getAccessToken?: () => Promise<string | null> | string | null;
  getOrganizationId?: () => string | null;
  onUnauthorized?: (code: ApiErrorCode, message: string) => void;
  fetchImpl?: typeof fetch;
}

export class M2ApiClient {
  private readonly baseUrl: string;
  private readonly apiVersion: ApiVersion;
  private readonly getAccessToken?: () => Promise<string | null> | string | null;
  private readonly getOrganizationId?: () => string | null;
  private readonly onUnauthorized?: (code: ApiErrorCode, message: string) => void;
  private readonly fetchFn: typeof fetch;

  constructor(options: M2ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.apiVersion = options.apiVersion ?? APP_CONFIG.defaultApiVersion;
    this.getAccessToken = options.getAccessToken;
    this.getOrganizationId = options.getOrganizationId;
    this.onUnauthorized = options.onUnauthorized;
    this.fetchFn = options.fetchImpl ?? fetch.bind(globalThis);
  }

  public buildPath(endpoint: string): string {
    const normalized = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    return `${this.baseUrl}/api/${this.apiVersion}${normalized}`;
  }

  public async request<T>(
    endpoint: string,
    init: RequestInit = {},
  ): Promise<ApiSuccessResponse<T>> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    headers.set('X-API-Version', this.apiVersion);

    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    if (this.getAccessToken) {
      const token = await this.getAccessToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }

    if (this.getOrganizationId) {
      const orgId = this.getOrganizationId();
      if (orgId) {
        headers.set('X-Organization-Id', orgId);
      }
    }

    const response = await this.fetchFn(this.buildPath(endpoint), {
      ...init,
      headers,
    });

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      throw new M2ApiClientError(
        `Unexpected response from server (${response.status})`,
        response.status,
        'INTERNAL_ERROR',
      );
    }

    const payload = (await response.json()) as
      | ApiSuccessResponse<T>
      | ApiErrorResponse;

    if (!response.ok || !payload.ok) {
      const errorPayload = !payload.ok ? payload : null;
      const code = errorPayload?.error.code ?? 'INTERNAL_ERROR';
      const message =
        errorPayload?.error.message ?? `Request failed (${response.status})`;

      if (
        response.status === 401 &&
        this.onUnauthorized &&
        endpoint !== '/auth/login' &&
        endpoint !== '/auth/bootstrap-admin'
      ) {
        this.onUnauthorized(code, message);
      }

      throw new M2ApiClientError(
        message,
        response.status,
        code,
        errorPayload?.meta.requestId,
      );
    }

    return payload;
  }

  public get<T>(endpoint: string): Promise<ApiSuccessResponse<T>> {
    return this.request<T>(endpoint, { method: 'GET' });
  }

  public post<T, TBody = unknown>(
    endpoint: string,
    body?: TBody,
  ): Promise<ApiSuccessResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'POST',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  public patch<T, TBody = unknown>(
    endpoint: string,
    body?: TBody,
  ): Promise<ApiSuccessResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'PATCH',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  public put<T, TBody = unknown>(
    endpoint: string,
    body?: TBody,
  ): Promise<ApiSuccessResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'PUT',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  public delete<T>(endpoint: string): Promise<ApiSuccessResponse<T>> {
    return this.request<T>(endpoint, { method: 'DELETE' });
  }
}
