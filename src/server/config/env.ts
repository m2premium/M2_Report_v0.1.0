import { z } from 'zod';

const ServerEnvSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_URL: z.string().optional().default(''),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  BOOTSTRAP_SUPER_ADMIN_EMAIL: z.string().optional().default(''),
  AUTH_SESSION_TTL_MINUTES: z.coerce.number().int().min(5).max(10080).default(480),
  AUTH_MAX_FAILED_ATTEMPTS: z.coerce.number().int().min(3).max(20).default(5),
  AUTH_LOCKOUT_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(3).max(200).default(10),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(3600000)
    .default(900000),
  SQL_HOST: z.string().optional(),
  SQL_USER: z.string().optional(),
  SQL_PASSWORD: z.string().optional(),
  SQL_DB_NAME: z.string().optional(),
  PAYMENT_PROVIDER_MODE: z.enum(['sandbox', 'live']).default('sandbox'),
  PAYMENT_WEBHOOK_SECRET: z.string().optional().default(''),
  PAYMENT_PROVIDER_API_KEY: z.string().optional().default(''),
  SUBSCRIPTION_AUTO_APPROVE_HOURS: z.coerce.number().min(1).max(720).default(24),
  CENTRAL_SERVER_URL: z.string().optional().default(''),
  CENTRAL_SERVER_API_TOKEN: z.string().optional().default(''),
  CENTRAL_SERVER_HMAC_SECRET: z.string().optional().default(''),
  CENTRAL_SERVER_ALLOWED_HOSTS: z.string().optional().default(''),
  CENTRAL_FORWARDING_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(4),
});

export interface ServerEnvironment {
  readonly nodeEnv: 'development' | 'production' | 'test';
  readonly port: number;
  readonly appUrl: string;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  readonly bootstrapSuperAdminEmail: string;
  readonly authSessionTtlMinutes: number;
  readonly authMaxFailedAttempts: number;
  readonly authLockoutMinutes: number;
  readonly authRateLimitMax: number;
  readonly authRateLimitWindowMs: number;
  readonly isDatabaseConfigured: boolean;
  readonly paymentProviderMode: 'sandbox' | 'live';
  readonly paymentWebhookSecret: string;
  readonly isLivePaymentProviderConfigured: boolean;
  readonly subscriptionAutoApproveHours: number;
  readonly centralServerUrl: string;
  readonly centralServerApiToken: string;
  readonly centralServerHmacSecret: string;
  readonly centralServerAllowedHosts: readonly string[];
  readonly centralForwardingMaxAttempts: number;
  readonly isCentralServerConfigured: boolean;
}

let cachedEnv: ServerEnvironment | null = null;

export function getServerEnv(): ServerEnvironment {
  if (cachedEnv) {
    return cachedEnv;
  }

  const parsed = ServerEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error('Invalid server environment configuration.');
  }

  const data = parsed.data;
  const isDatabaseConfigured = Boolean(
    data.SQL_HOST && data.SQL_USER && data.SQL_PASSWORD && data.SQL_DB_NAME,
  );
  const isLivePaymentProviderConfigured = Boolean(
    data.PAYMENT_PROVIDER_MODE === 'live' &&
      data.PAYMENT_PROVIDER_API_KEY.trim().length > 0 &&
      data.PAYMENT_WEBHOOK_SECRET.trim().length > 0,
  );

  const centralUrl = data.CENTRAL_SERVER_URL.trim();
  const centralToken = data.CENTRAL_SERVER_API_TOKEN.trim();
  const centralHmac = data.CENTRAL_SERVER_HMAC_SECRET.trim();
  const allowedHosts = data.CENTRAL_SERVER_ALLOWED_HOSTS.split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const isCentralServerConfigured = Boolean(
    centralUrl.length > 0 && (centralToken.length > 0 || centralHmac.length > 0),
  );

  cachedEnv = {
    nodeEnv: data.NODE_ENV,
    port: data.PORT,
    appUrl: data.APP_URL,
    logLevel: data.LOG_LEVEL,
    bootstrapSuperAdminEmail: data.BOOTSTRAP_SUPER_ADMIN_EMAIL,
    authSessionTtlMinutes: data.AUTH_SESSION_TTL_MINUTES,
    authMaxFailedAttempts: data.AUTH_MAX_FAILED_ATTEMPTS,
    authLockoutMinutes: data.AUTH_LOCKOUT_MINUTES,
    authRateLimitMax: data.AUTH_RATE_LIMIT_MAX,
    authRateLimitWindowMs: data.AUTH_RATE_LIMIT_WINDOW_MS,
    isDatabaseConfigured,
    paymentProviderMode: data.PAYMENT_PROVIDER_MODE,
    paymentWebhookSecret: data.PAYMENT_WEBHOOK_SECRET,
    isLivePaymentProviderConfigured,
    subscriptionAutoApproveHours: data.SUBSCRIPTION_AUTO_APPROVE_HOURS,
    centralServerUrl: centralUrl,
    centralServerApiToken: centralToken,
    centralServerHmacSecret: centralHmac,
    centralServerAllowedHosts: allowedHosts,
    centralForwardingMaxAttempts: data.CENTRAL_FORWARDING_MAX_ATTEMPTS,
    isCentralServerConfigured,
  };

  return cachedEnv;
}

export function resetServerEnvCacheForTest(): void {
  cachedEnv = null;
}
