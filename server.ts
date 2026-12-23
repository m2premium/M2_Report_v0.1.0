import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import { attachAlphaRealtimeServer } from './src/server/services/alpha/alphaRealtimeEngine.ts';
import { SlidingWindowRateLimiter } from './src/server/auth/rateLimiter.ts';
import { getServerEnv } from './src/server/config/env.ts';
import {
  NotFoundError,
  RateLimitError,
  errorHandlerMiddleware,
} from './src/server/errors/AppError.ts';
import { createLogger } from './src/server/logging/logger.ts';
import { requestContextMiddleware } from './src/server/middleware/auth.ts';
import { createV1Router } from './src/server/routes/v1/index.ts';
import {
  extractTrustedClientIp,
  iframeSafeSecurityHeadersMiddleware,
} from './src/server/services/securityUtils.ts';
import { startSubscriptionLifecycleScheduler } from './src/server/services/subscriptionService.ts';
import { startForwardingQueueScheduler } from './src/server/services/submissionWorkflowService.ts';
import { startStorageAndExportScheduler } from './src/server/services/storageService.ts';
import { startValidationScheduler } from './src/server/services/validationService.ts';
import { startBackgroundJobScheduler } from './src/server/services/backgroundJobService.ts';
import { ensureLockedPrimarySuperAdmin } from './src/db/authRepository.ts';
import { startAlphaWatchdogScheduler } from './src/server/services/alpha/alphaModuleWatchdogService.ts';
import { validateModuleRegistry } from './src/shared/registry/moduleRegistry.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function createServerApp() {
  const env = getServerEnv();
  const logger = createLogger('server', env.logLevel);

  const registryCheck = validateModuleRegistry();
  if (!registryCheck.valid) {
    throw new Error(
      `Module registry validation failed: ${registryCheck.errors.join('; ')}`,
    );
  }

  if (env.isDatabaseConfigured && env.nodeEnv !== 'test') {
    await ensureLockedPrimarySuperAdmin()
      .then((result) => {
        if (result.secretMissing) {
          logger.warn(
            'M2_BOOTSTRAP_ADMIN_PASSWORD is not configured; owner account has no initial password hash yet.',
            { email: result.email, role: result.role },
          );
        }
      })
      .catch((err) => {
        logger.warn('Could not verify locked Super Admin on boot', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.trustProxyHops);

  app.use(iframeSafeSecurityHeadersMiddleware);
  app.use(requestContextMiddleware);
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );

  const globalApiLimiter = new SlidingWindowRateLimiter({
    maxAttempts: env.apiRateLimitMax,
    windowMs: env.apiRateLimitWindowMs,
  });

  app.use('/api/v1', (req, res, next) => {
    const clientIp = extractTrustedClientIp(req) ?? 'unknown';
    const check = globalApiLimiter.consume(`api:${clientIp}`);
    res.setHeader('X-RateLimit-Limit', String(env.apiRateLimitMax));
    res.setHeader('X-RateLimit-Remaining', String(check.remaining));
    if (!check.allowed) {
      next(new RateLimitError(check.retryAfterSeconds));
      return;
    }
    next();
  });

  app.use('/api/v1', createV1Router());

  app.use('/api', (req, _res, next) => {
    next(new NotFoundError(`API route not found: ${req.method} ${req.path}`));
  });

  if (env.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      plugins: [
        {
          name: 'disable-hmr-client-websocket',
          enforce: 'post',
          transform(code, id) {
            if (
              id.endsWith('/dist/client/client.mjs') ||
              id.endsWith('\\dist\\client\\client.mjs')
            ) {
              return code
                .replaceAll('await wsTransport.connect(handlers);', 'return;')
                .replaceAll('await wsTransport.disconnect();', 'return;')
                .replace('wsTransport.send(data);', 'return Promise.resolve();');
            }
            return null;
          },
        },
      ],
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res, next) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        next(new NotFoundError('Frontend build output not found.'));
      }
    });
  }

  app.use(errorHandlerMiddleware);

  const httpServer = http.createServer(app);
  attachAlphaRealtimeServer(httpServer);

  return { app, httpServer, env, logger };
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isEntrypoint) {
  createServerApp()
    .then(({ httpServer, env, logger }) => {
      startSubscriptionLifecycleScheduler();
      startForwardingQueueScheduler();
      startStorageAndExportScheduler();
      startValidationScheduler();
      startBackgroundJobScheduler();
      startAlphaWatchdogScheduler();
      httpServer.listen(env.port, '0.0.0.0', () => {
        logger.info('M2 Report server started', {
          port: env.port,
          nodeEnv: env.nodeEnv,
          databaseConfigured: env.isDatabaseConfigured,
        });
      });
    })
    .catch((err) => {
      console.error('Failed to start M2 Report server:', err);
      process.exit(1);
    });
}
