import http from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  getServerEnv,
  resetServerEnvCacheForTest,
} from '../src/server/config/env.ts';
import {
  AuthorizationError,
  NotFoundError,
  errorHandlerMiddleware,
} from '../src/server/errors/AppError.ts';
import { createLogger } from '../src/server/logging/logger.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import {
  FoundationBackgroundJobDispatcher,
  FoundationChunkedFileProcessor,
  FoundationExportService,
  RbacAuthorizationService,
} from '../src/server/services/platformServices.ts';
import { M2ApiClient, M2ApiClientError } from '../src/shared/api/client.ts';
import {
  AUTHORITATIVE_MODULES,
  getAuthoritativeModules,
  getModuleById,
  getModulesForRole,
  validateModuleRegistry,
} from '../src/shared/registry/moduleRegistry.ts';

describe('Module 000: Authoritative Module Registry', () => {
  it('registers Core, Users, Approval, Storage, Validation, Collect, Analysis, Reporting, Sync/Jobs, and Attendance & GPS with valid metadata', () => {
    const modules = getAuthoritativeModules();
    expect(modules.map((m) => m.id)).toEqual([
      'm2-core',
      'm2-users',
      'm2-approval',
      'm2-storage',
      'm2-validation',
      'm2-collect',
      'm2-analysis',
      'm2-reporting',
      'm2-sync-jobs',
      'm2-attendance-gps',
      'm2-skin',
      'm2-security',
    ]);

    const validation = validateModuleRegistry(modules);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
  });

  it('rejects duplicate module IDs or missing dependencies', () => {
    const duplicate = [AUTHORITATIVE_MODULES[0], AUTHORITATIVE_MODULES[0]];
    const result = validateModuleRegistry(duplicate);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('resolves module lookup and role-based module visibility', () => {
    expect(getModuleById('m2-validation')?.apiNamespace).toBe(
      '/api/v1/validation',
    );
    expect(getModuleById('m2-storage')?.apiNamespace).toBe(
      '/api/v1/org/files',
    );
    expect(getModulesForRole('super_admin')).toHaveLength(12);
    expect(getModulesForRole('org_admin').map((m) => m.id)).toEqual([
      'm2-core',
      'm2-users',
      'm2-approval',
      'm2-storage',
      'm2-validation',
      'm2-collect',
      'm2-analysis',
      'm2-reporting',
      'm2-attendance-gps',
    ]);
    expect(getModulesForRole('org_user').map((m) => m.id)).toEqual([
      'm2-core',
      'm2-approval',
      'm2-storage',
      'm2-validation',
      'm2-collect',
      'm2-analysis',
      'm2-reporting',
      'm2-attendance-gps',
    ]);
  });
});

describe('Module 000: Authorization & Unimplemented Integration Guards', () => {
  const authz = new RbacAuthorizationService();

  it('enforces platform vs organization role permissions', () => {
    expect(authz.hasPermission('super_admin', 'platform:orgs:read_all')).toBe(
      true,
    );
    expect(authz.hasPermission('org_admin', 'platform:orgs:read_all')).toBe(
      false,
    );
    expect(authz.hasPermission('org_admin', 'org:audit:read')).toBe(true);
    expect(authz.hasPermission('org_user', 'org:audit:read')).toBe(false);
    expect(() =>
      authz.assertPermission('org_user', 'org:members:manage'),
    ).toThrow(AuthorizationError);
  });

  it('does not fake success on unimplemented chunked upload, export, or job interfaces', async () => {
    const fileProc = new FoundationChunkedFileProcessor();
    const exportSvc = new FoundationExportService();
    const jobSvc = new FoundationBackgroundJobDispatcher();

    await expect(fileProc.initSession()).rejects.toThrow(/Module 001/i);
    await expect(
      exportSvc.requestExport({
        organizationId: '1',
        moduleId: 'm2-analysis',
        resourceType: 'report',
        format: 'csv',
        requestedByUserId: '1',
      }),
    ).rejects.toThrow(/Module 003/i);
    await expect(jobSvc.enqueue()).rejects.toThrow(/Module 001/i);
  });
});

describe('Module 000: Structured Logging & Server Env', () => {
  it('redacts sensitive fields in structured log output', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const logger = createLogger('test-logger', 'info');
    logger.info('Auth check', {
      token: 'secret-jwt-value',
      apiKey: 'AIzaTestKey',
      userId: '42',
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const output = String(spy.mock.calls[0][0]);
    expect(output).toContain('[REDACTED]');
    expect(output).not.toContain('secret-jwt-value');
    expect(output).not.toContain('AIzaTestKey');
    spy.mockRestore();
  });

  it('validates server environment configuration safely', () => {
    resetServerEnvCacheForTest();
    const env = getServerEnv();
    expect(env.port).toBeTypeOf('number');
    expect(['development', 'production', 'test']).toContain(env.nodeEnv);
  });
});

describe('Module 000: Versioned API Client & Express v1 Foundation', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    const app = express();
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/v1', createV1Router());
    app.use('/api', (req, _res, next) => {
      next(new NotFoundError(`Not found: ${req.path}`));
    });
    app.use(errorHandlerMiddleware);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr !== 'string') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('serves /api/v1/health and /api/v1/meta with authoritative registry and zero secrets', async () => {
    const client = new M2ApiClient({ baseUrl });

    const health = await client.get<{
      status: string;
      apiVersion: string;
      registryValid: boolean;
    }>('/health');
    expect(health.ok).toBe(true);
    expect(health.data.apiVersion).toBe('v1');
    expect(health.data.registryValid).toBe(true);

    const meta = await client.get<{
      appName: string;
      modules: Array<{ id: string }>;
    }>('/meta');
    expect(meta.ok).toBe(true);
    expect(meta.data.appName).toBe('M2 Report');
    expect(meta.data.modules.map((m) => m.id)).toEqual([
      'm2-core',
      'm2-users',
      'm2-approval',
      'm2-storage',
      'm2-validation',
      'm2-collect',
      'm2-analysis',
      'm2-reporting',
      'm2-sync-jobs',
      'm2-attendance-gps',
      'm2-skin',
      'm2-security',
    ]);
  });

  it('blocks unauthenticated access to protected tenant and module routes', async () => {
    const client = new M2ApiClient({
      baseUrl,
      getOrganizationId: () => '1',
    });

    await expect(client.get('/auth/session')).rejects.toMatchObject({
      name: 'M2ApiClientError',
      status: 401,
      code: 'UNAUTHORIZED',
    } satisfies Partial<M2ApiClientError>);

    await expect(client.get('/organizations')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });

    await expect(client.get('/audit-events')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });

    await expect(client.get('/validation/check')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
  });

  it('returns structured 404 JSON for unknown API routes', async () => {
    const client = new M2ApiClient({ baseUrl });
    await expect(client.get('/non-existent')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});
