import type { NavViewId } from '../config/navigation.ts';

export interface RecentModuleEntry {
  readonly viewId: NavViewId;
  readonly label: string;
  readonly description: string;
  readonly accessedAt: string;
}

const STORAGE_KEY_PREFIX = 'm2_recent_modules_v1';
const MAX_RECENT_MODULES = 6;

const EXCLUDED_FROM_RECENT = new Set<NavViewId>([
  'overview',
  'notifications',
  'settings',
  'help',
]);

function buildStorageKey(userId: string, organizationId: string | null): string {
  return `${STORAGE_KEY_PREFIX}:${userId}:${organizationId ?? 'platform'}`;
}

export function recordRecentModuleAccess(input: {
  userId: string | undefined;
  organizationId: string | null;
  viewId: NavViewId;
  label: string;
  description: string;
}): void {
  if (
    typeof window === 'undefined' ||
    !input.userId ||
    EXCLUDED_FROM_RECENT.has(input.viewId)
  ) {
    return;
  }

  try {
    const key = buildStorageKey(input.userId, input.organizationId);
    const existing = getRecentModuleAccess({
      userId: input.userId,
      organizationId: input.organizationId,
    });

    const filtered = existing.filter((item) => item.viewId !== input.viewId);
    const updated: RecentModuleEntry[] = [
      {
        viewId: input.viewId,
        label: input.label,
        description: input.description,
        accessedAt: new Date().toISOString(),
      },
      ...filtered,
    ].slice(0, MAX_RECENT_MODULES);

    window.localStorage.setItem(key, JSON.stringify(updated));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function getRecentModuleAccess(input: {
  userId: string | undefined;
  organizationId: string | null;
}): RecentModuleEntry[] {
  if (typeof window === 'undefined' || !input.userId) {
    return [];
  }

  try {
    const key = buildStorageKey(input.userId, input.organizationId);
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RecentModuleEntry =>
        Boolean(item) &&
        typeof item.viewId === 'string' &&
        typeof item.label === 'string' &&
        typeof item.accessedAt === 'string',
    );
  } catch {
    return [];
  }
}
