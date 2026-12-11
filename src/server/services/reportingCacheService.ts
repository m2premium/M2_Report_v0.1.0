import crypto from 'node:crypto';
import { getScopeFreshnessSignature } from '../../db/reportingRepository.ts';

interface CacheEntry<T> {
  readonly scopeKey: string;
  readonly organizationId: number | null;
  readonly expiresAtMs: number;
  readonly freshnessSignature: string;
  readonly value: T;
}

const MAX_CACHE_ENTRIES = 250;
const DEFAULT_TTL_MS = 45_000;

const reportingCacheStore = new Map<string, CacheEntry<unknown>>();
const scopeEpochCounters = new Map<string, number>();

function canonicalStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function getEpochForScope(organizationId: number | null): number {
  const platformEpoch = scopeEpochCounters.get('platform') ?? 0;
  if (organizationId === null) {
    return platformEpoch;
  }
  const orgEpoch = scopeEpochCounters.get(`org:${organizationId}`) ?? 0;
  return platformEpoch + orgEpoch;
}

export function buildReportingCacheKey(input: {
  namespace: 'dashboard' | 'report';
  scopeKey: string;
  organizationId: number | null;
  params: Record<string, unknown>;
}): string {
  const payload = canonicalStringify({
    namespace: input.namespace,
    scopeKey: input.scopeKey,
    organizationId: input.organizationId,
    epoch: getEpochForScope(input.organizationId),
    params: input.params,
  });
  return `${input.scopeKey}::${crypto.createHash('sha256').update(payload).digest('hex')}`;
}

export async function getReportingCached<T>(input: {
  namespace: 'dashboard' | 'report';
  scopeKey: string;
  organizationId: number | null;
  freshnessOrganizationId: number | null;
  params: Record<string, unknown>;
}): Promise<{ hit: true; key: string; freshnessSignature: string; value: T } | { hit: false; key: string; freshnessSignature: string }> {
  const freshnessSignature = await getScopeFreshnessSignature({
    organizationId: input.freshnessOrganizationId,
  });
  const key = buildReportingCacheKey(input);
  const entry = reportingCacheStore.get(key) as CacheEntry<T> | undefined;

  if (!entry) {
    return { hit: false, key, freshnessSignature };
  }

  if (
    entry.scopeKey !== input.scopeKey ||
    entry.organizationId !== input.organizationId ||
    entry.freshnessSignature !== freshnessSignature ||
    Date.now() > entry.expiresAtMs
  ) {
    reportingCacheStore.delete(key);
    return { hit: false, key, freshnessSignature };
  }

  return { hit: true, key, freshnessSignature, value: entry.value };
}

export function setReportingCached<T>(input: {
  key: string;
  scopeKey: string;
  organizationId: number | null;
  freshnessSignature: string;
  value: T;
  ttlMs?: number;
}): void {
  if (reportingCacheStore.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = reportingCacheStore.keys().next().value;
    if (oldestKey) {
      reportingCacheStore.delete(oldestKey);
    }
  }

  reportingCacheStore.set(input.key, {
    scopeKey: input.scopeKey,
    organizationId: input.organizationId,
    freshnessSignature: input.freshnessSignature,
    expiresAtMs: Date.now() + (input.ttlMs ?? DEFAULT_TTL_MS),
    value: input.value,
  });
}

export function invalidateReportingCache(organizationId?: number | null): void {
  if (organizationId === undefined || organizationId === null) {
    scopeEpochCounters.set('platform', (scopeEpochCounters.get('platform') ?? 0) + 1);
    reportingCacheStore.clear();
    return;
  }

  scopeEpochCounters.set('platform', (scopeEpochCounters.get('platform') ?? 0) + 1);
  scopeEpochCounters.set(
    `org:${organizationId}`,
    (scopeEpochCounters.get(`org:${organizationId}`) ?? 0) + 1,
  );

  for (const [key, entry] of reportingCacheStore.entries()) {
    if (entry.organizationId === organizationId || entry.organizationId === null) {
      reportingCacheStore.delete(key);
    }
  }
}

export function clearReportingCacheForTest(): void {
  reportingCacheStore.clear();
  scopeEpochCounters.clear();
}
