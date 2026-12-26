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
  public readonly details?: unknown;

  constructor(
    message: string,
    status: number,
    code: ApiErrorCode,
    requestId?: string,
    details?: unknown,
  ) {
    super(message);
    this.name = 'M2ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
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
        errorPayload?.error.data ?? errorPayload?.error.details,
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
    extraHeaders?: Record<string, string>,
  ): Promise<ApiSuccessResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'POST',
      ...(extraHeaders ? { headers: extraHeaders } : {}),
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

  public async uploadBinary<T>(
    endpoint: string,
    payload: ArrayBuffer | Uint8Array | Blob,
    extraHeaders: Record<string, string> = {},
    method: 'POST' | 'PUT' = 'POST',
  ): Promise<ApiSuccessResponse<T>> {
    const headers = new Headers(extraHeaders);
    headers.set('Accept', 'application/json');
    headers.set('X-API-Version', this.apiVersion);
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/octet-stream');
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

    const bodyPayload: BodyInit =
      payload instanceof Blob
        ? payload
        : payload instanceof Uint8Array
          ? new Blob([new Uint8Array(payload)])
          : new Blob([payload]);

    const response = await this.fetchFn(this.buildPath(endpoint), {
      method,
      headers,
      body: bodyPayload,
    });

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      throw new M2ApiClientError(
        `Unexpected response from server (${response.status})`,
        response.status,
        'INTERNAL_ERROR',
      );
    }

    const data = (await response.json()) as
      | ApiSuccessResponse<T>
      | ApiErrorResponse;
    if (!response.ok || !data.ok) {
      const errorPayload = !data.ok ? data : null;
      throw new M2ApiClientError(
        errorPayload?.error.message ?? `Upload failed (${response.status})`,
        response.status,
        errorPayload?.error.code ?? 'INTERNAL_ERROR',
        errorPayload?.meta.requestId,
      );
    }

    return data;
  }

  public async downloadBlob(
    endpoint: string,
    options?: {
      method?: 'GET' | 'POST';
      body?: unknown;
    },
  ): Promise<{
    blob: Blob;
    fileName: string;
    contentType: string;
  }> {
    const headers = new Headers();
    headers.set('X-API-Version', this.apiVersion);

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

    const method = options?.method ?? 'GET';
    let bodyPayload: string | undefined;
    if (options?.body !== undefined && method === 'POST') {
      headers.set('Content-Type', 'application/json');
      bodyPayload = JSON.stringify(options.body);
    }

    const response = await this.fetchFn(this.buildPath(endpoint), {
      method,
      headers,
      body: bodyPayload,
    });

    if (!response.ok) {
      const ct = response.headers.get('content-type') ?? '';
      if (ct.includes('application/json')) {
        const err = (await response.json()) as ApiErrorResponse;
        throw new M2ApiClientError(
          err.error?.message ?? `Download failed (${response.status})`,
          response.status,
          err.error?.code ?? 'INTERNAL_ERROR',
          err.meta?.requestId,
        );
      }
      throw new M2ApiClientError(
        `Download failed (${response.status})`,
        response.status,
        'INTERNAL_ERROR',
      );
    }

    const disposition = response.headers.get('content-disposition') ?? '';
    const match = disposition.match(/filename="?([^"]+)"?/i);
    const fileName = match?.[1] ?? 'download';
    const contentType =
      response.headers.get('content-type') ?? 'application/octet-stream';
    const blob = await response.blob();
    return { blob, fileName, contentType };
  }

  public async resolveToken(): Promise<string | null> {
    if (!this.getAccessToken) return null;
    const token = await this.getAccessToken();
    return token ?? null;
  }

  public resolveOrganizationId(): string | null {
    return this.getOrganizationId ? this.getOrganizationId() : null;
  }
}

