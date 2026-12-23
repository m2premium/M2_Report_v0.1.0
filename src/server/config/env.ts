import { z } from 'zod';

const ServerEnvSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_URL: z.string().optional().default(''),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  BOOTSTRAP_SUPER_ADMIN_EMAIL: z.string().optional().default(''),
  M2_BOOTSTRAP_ADMIN_PASSWORD: z.string().optional().default(''),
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
  USD_TO_NGN_RATE: z.coerce.number().min(1).max(100000).default(1600),
  CENTRAL_SERVER_URL: z.string().optional().default(''),
  CENTRAL_SERVER_API_TOKEN: z.string().optional().default(''),
  CENTRAL_SERVER_HMAC_SECRET: z.string().optional().default(''),
  CENTRAL_SERVER_ALLOWED_HOSTS: z.string().optional().default(''),
  CENTRAL_FORWARDING_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(4),
  STORAGE_PROVIDER: z.enum(['local', 'cloud_object']).default('local'),
  STORAGE_LOCAL_DIR: z.string().optional().default('./storage/m2-files'),
  STORAGE_BUCKET: z.string().optional().default(''),
  STORAGE_REGION: z.string().optional().default(''),
  STORAGE_ENDPOINT: z.string().optional().default(''),
  STORAGE_ACCESS_KEY_ID: z.string().optional().default(''),
  STORAGE_SECRET_ACCESS_KEY: z.string().optional().default(''),
  STORAGE_SIGNING_SECRET: z.string().optional().default(''),
  MALWARE_SCANNER_URL: z.string().optional().default(''),
  MALWARE_SCANNER_API_KEY: z.string().optional().default(''),
  EXPORT_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  DEFAULT_MAX_FILE_SIZE_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .max(524288000)
    .default(26214400),
  DEFAULT_ORG_STORAGE_QUOTA_BYTES: z.coerce
    .number()
    .int()
    .min(10240)
    .max(107374182400)
    .default(536870912),
  BANK_VERIFICATION_MODE: z.enum(['sandbox', 'live']).default('sandbox'),
  BANK_VERIFICATION_PROVIDER_URL: z.string().optional().default(''),
  BANK_VERIFICATION_API_KEY: z.string().optional().default(''),
  BANK_VERIFICATION_RATE_LIMIT_PER_SEC: z.coerce
    .number()
    .int()
    .min(1)
    .max(5000)
    .default(25),
  BANK_VERIFICATION_CONCURRENCY: z.coerce
    .number()
    .int()
    .min(1)
    .max(16)
    .default(4),
  VALIDATION_CHUNK_SIZE: z.coerce
    .number()
    .int()
    .min(25)
    .max(2000)
    .default(250),
  VALIDATION_ENCRYPTION_KEY: z.string().optional().default(''),
  BIOMETRIC_DATA_ENCRYPTION_KEY: z.string().optional().default(''),
  EMAIL_PROVIDER_MODE: z.enum(['disabled', 'webhook']).default('disabled'),
  EMAIL_WEBHOOK_URL: z.string().optional().default(''),
  EMAIL_API_KEY: z.string().optional().default(''),
  EMAIL_FROM: z.string().optional().default(''),
  TEMP_CREDENTIAL_TTL_HOURS: z.coerce.number().min(1).max(720).default(48),
  COLLECT_ALLOWED_EXTERNAL_HOSTS: z.string().optional().default(''),
  UPDATE_MANIFEST_SIGNING_SECRET: z.string().optional().default(''),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  API_RATE_LIMIT_MAX: z.coerce.number().int().min(20).max(5000).default(240),
  API_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
});

export interface ServerEnvironment {
  readonly nodeEnv: 'development' | 'production' | 'test';
  readonly port: number;
  readonly appUrl: string;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  readonly bootstrapSuperAdminEmail: string;
  readonly bootstrapAdminPassword: string;
  readonly bootstrapAdminPasswordConfigured: boolean;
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
  readonly usdToNgnRate: number;
  readonly centralServerUrl: string;
  readonly centralServerApiToken: string;
  readonly centralServerHmacSecret: string;
  readonly centralServerAllowedHosts: readonly string[];
  readonly centralForwardingMaxAttempts: number;
  readonly isCentralServerConfigured: boolean;
  readonly storageProvider: 'local' | 'cloud_object';
  readonly storageLocalDir: string;
  readonly storageBucket: string;
  readonly storageRegion: string;
  readonly storageEndpoint: string;
  readonly storageAccessKeyId: string;
  readonly storageSecretAccessKey: string;
  readonly isCloudObjectStorageConfigured: boolean;
  readonly storageSigningSecret: string;
  readonly malwareScannerUrl: string;
  readonly malwareScannerApiKey: string;
  readonly isMalwareScannerConfigured: boolean;
  readonly exportWorkerConcurrency: number;
  readonly defaultMaxFileSizeBytes: number;
  readonly defaultOrgStorageQuotaBytes: number;
  readonly bankVerificationMode: 'sandbox' | 'live';
  readonly bankVerificationProviderUrl: string;
  readonly bankVerificationApiKey: string;
  readonly isLiveBankVerificationConfigured: boolean;
  readonly bankVerificationRateLimitPerSec: number;
  readonly bankVerificationConcurrency: number;
  readonly validationChunkSize: number;
  readonly validationEncryptionKey: string;
  readonly biometricDataEncryptionKey: string;
  readonly emailProviderMode: 'disabled' | 'webhook';
  readonly emailWebhookUrl: string;
  readonly emailApiKey: string;
  readonly emailFrom: string;
  readonly isEmailProviderConfigured: boolean;
  readonly tempCredentialTtlHours: number;
  readonly collectAllowedExternalHosts: readonly string[];
  readonly updateManifestSigningSecret: string;
  readonly trustProxyHops: number;
  readonly apiRateLimitMax: number;
  readonly apiRateLimitWindowMs: number;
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

  const storageBucket = data.STORAGE_BUCKET.trim();
  const storageEndpoint = data.STORAGE_ENDPOINT.trim();
  const storageAccessKeyId = data.STORAGE_ACCESS_KEY_ID.trim();
  const storageSecretAccessKey = data.STORAGE_SECRET_ACCESS_KEY.trim();
  const isCloudObjectStorageConfigured = Boolean(
    storageBucket.length > 0 &&
      storageEndpoint.length > 0 &&
      storageAccessKeyId.length > 0 &&
      storageSecretAccessKey.length > 0,
  );
  const malwareScannerUrl = data.MALWARE_SCANNER_URL.trim();
  const malwareScannerApiKey = data.MALWARE_SCANNER_API_KEY.trim();
  const isMalwareScannerConfigured = malwareScannerUrl.length > 0;
  const bankProviderUrl = data.BANK_VERIFICATION_PROVIDER_URL.trim();
  const bankProviderKey = data.BANK_VERIFICATION_API_KEY.trim();
  const isLiveBankVerificationConfigured = Boolean(
    data.BANK_VERIFICATION_MODE === 'live' &&
      bankProviderUrl.startsWith('https://') &&
      bankProviderKey.length > 0,
  );

  cachedEnv = {
    nodeEnv: data.NODE_ENV,
    port: data.PORT,
    appUrl: data.APP_URL,
    logLevel: data.LOG_LEVEL,
    bootstrapSuperAdminEmail: data.BOOTSTRAP_SUPER_ADMIN_EMAIL,
    bootstrapAdminPassword: data.M2_BOOTSTRAP_ADMIN_PASSWORD,
    bootstrapAdminPasswordConfigured: data.M2_BOOTSTRAP_ADMIN_PASSWORD.trim().length > 0,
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
    usdToNgnRate: data.USD_TO_NGN_RATE,
    centralServerUrl: centralUrl,
    centralServerApiToken: centralToken,
    centralServerHmacSecret: centralHmac,
    centralServerAllowedHosts: allowedHosts,
    centralForwardingMaxAttempts: data.CENTRAL_FORWARDING_MAX_ATTEMPTS,
    isCentralServerConfigured,
    storageProvider: data.STORAGE_PROVIDER,
    storageLocalDir: data.STORAGE_LOCAL_DIR.trim() || './storage/m2-files',
    storageBucket,
    storageRegion: data.STORAGE_REGION.trim() || 'europe-west2',
    storageEndpoint,
    storageAccessKeyId,
    storageSecretAccessKey,
    isCloudObjectStorageConfigured,
    storageSigningSecret: data.STORAGE_SIGNING_SECRET.trim(),
    malwareScannerUrl,
    malwareScannerApiKey,
    isMalwareScannerConfigured,
    exportWorkerConcurrency: data.EXPORT_WORKER_CONCURRENCY,
    defaultMaxFileSizeBytes: data.DEFAULT_MAX_FILE_SIZE_BYTES,
    defaultOrgStorageQuotaBytes: data.DEFAULT_ORG_STORAGE_QUOTA_BYTES,
    bankVerificationMode: data.BANK_VERIFICATION_MODE,
    bankVerificationProviderUrl: bankProviderUrl,
    bankVerificationApiKey: bankProviderKey,
    isLiveBankVerificationConfigured,
    bankVerificationRateLimitPerSec: data.BANK_VERIFICATION_RATE_LIMIT_PER_SEC,
    bankVerificationConcurrency: data.BANK_VERIFICATION_CONCURRENCY,
    validationChunkSize: data.VALIDATION_CHUNK_SIZE,
    validationEncryptionKey: data.VALIDATION_ENCRYPTION_KEY.trim(),
    biometricDataEncryptionKey: data.BIOMETRIC_DATA_ENCRYPTION_KEY.trim(),
    emailProviderMode: data.EMAIL_PROVIDER_MODE,
    emailWebhookUrl: data.EMAIL_WEBHOOK_URL.trim(),
    emailApiKey: data.EMAIL_API_KEY.trim(),
    emailFrom: data.EMAIL_FROM.trim(),
    isEmailProviderConfigured: Boolean(
      data.EMAIL_PROVIDER_MODE === 'webhook' &&
        data.EMAIL_WEBHOOK_URL.trim().length > 0 &&
        data.EMAIL_FROM.trim().length > 0,
    ),
    tempCredentialTtlHours: data.TEMP_CREDENTIAL_TTL_HOURS,
    collectAllowedExternalHosts: data.COLLECT_ALLOWED_EXTERNAL_HOSTS.split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
    updateManifestSigningSecret: data.UPDATE_MANIFEST_SIGNING_SECRET.trim(),
    trustProxyHops: data.TRUST_PROXY_HOPS,
    apiRateLimitMax: data.API_RATE_LIMIT_MAX,
    apiRateLimitWindowMs: data.API_RATE_LIMIT_WINDOW_MS,
  };

  return cachedEnv;
}

export function resetServerEnvCacheForTest(): void {
  cachedEnv = null;
}
