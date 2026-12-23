import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { M2ThemeRegistry } from '../../shared/skin/M2ThemeRegistry.ts';
import {
  ROLE_HEADER_CSS_VAR_NAMES,
  buildRoleHeaderCssVars,
  resolvePermanentRoleHeader,
} from '../../shared/skin/M2ThemeTokens.ts';
import type { PlatformRole } from '../../shared/types/tenant.ts';
import type {
  M2GlobalThemeState,
  M2RoleHeaderTokenSpec,
  M2SkinOverviewPayload,
  M2ThemeHistoryRecord,
  M2ThemeId,
  M2ThemeSyncEvent,
  M2ThemeTokens,
} from '../../shared/types/m2Skin.ts';
import { usePlatform } from './PlatformContext.tsx';

export type M2ThemeSyncStatus =
  | 'synced'
  | 'syncing'
  | 'previewing'
  | 'reconnecting'
  | 'error';

interface M2GlobalThemeContextValue {
  readonly activeState: M2GlobalThemeState;
  readonly activeTheme: M2ThemeTokens;
  readonly displayedTheme: M2ThemeTokens;
  readonly roleHeader: M2RoleHeaderTokenSpec | null;
  readonly previewThemeId: M2ThemeId | null;
  readonly isPreviewing: boolean;
  readonly presets: readonly M2ThemeTokens[];
  readonly canManageGlobalTheme: boolean;
  readonly syncStatus: M2ThemeSyncStatus;
  readonly statusMessage: string | null;
  readonly errorMessage: string | null;
  readonly history: readonly M2ThemeHistoryRecord[];
  readonly loadingHistory: boolean;
  readonly mutating: boolean;
  readonly selectPreviewTheme: (themeId: M2ThemeId) => void;
  readonly clearPreview: () => void;
  readonly applyGlobalTheme: (
    themeId: M2ThemeId,
    reason?: string,
  ) => Promise<void>;
  readonly resetToDefaultTheme: (reason?: string) => Promise<void>;
  readonly rollbackPreviousTheme: (reason?: string) => Promise<void>;
  readonly refreshThemeState: () => Promise<void>;
  readonly refreshHistory: () => Promise<void>;
  readonly clearMessages: () => void;
}

const CACHED_THEME_ID_KEY = 'm2_skin_cached_theme_id_v1';
const BROADCAST_CHANNEL_NAME = 'm2-skin-global-theme-sync';

function readCachedThemeId(): M2ThemeId {
  if (typeof window === 'undefined') {
    return M2ThemeRegistry.getDefaultThemeId();
  }
  try {
    const raw = window.localStorage.getItem(CACHED_THEME_ID_KEY);
    return M2ThemeRegistry.resolveThemeOrFallback(raw).id;
  } catch {
    return M2ThemeRegistry.getDefaultThemeId();
  }
}

function writeCachedThemeId(themeId: M2ThemeId): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CACHED_THEME_ID_KEY, themeId);
  } catch {
    // Ignore storage quota / privacy mode failures
  }
}

function buildFallbackThemeState(themeId: M2ThemeId): M2GlobalThemeState {
  const theme = M2ThemeRegistry.resolveThemeOrFallback(themeId);
  return {
    activeThemeId: theme.id,
    previousThemeId: null,
    revision: 0,
    status: theme.isDefault ? 'DEFAULT' : 'ACTIVE',
    updatedByUserId: null,
    updatedByEmail: null,
    updatedByRole: null,
    updatedAt: new Date(0).toISOString(),
    lastValidThemeId: theme.id,
    activeTheme: theme,
  };
}

export function applyThemeTokensToDocument(theme: M2ThemeTokens): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-m2-theme', theme.id);
  root.setAttribute('data-m2-mode', theme.mode);
  root.style.colorScheme = theme.mode;

  if (document.body) {
    document.body.setAttribute('data-m2-theme', theme.id);
    document.body.setAttribute('data-m2-mode', theme.mode);
  }

  for (const [varName, value] of Object.entries(theme.cssVars)) {
    root.style.setProperty(varName, value);
  }

  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute(
      'content',
      theme.mode === 'dark' ? theme.palette.bgApp : theme.palette.accent,
    );
  }
}

export function applyRoleHeaderTokensToDocument(
  role: PlatformRole | null,
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!role) {
    root.removeAttribute('data-m2-role-header');
    if (document.body) {
      document.body.removeAttribute('data-m2-role-header');
    }
    for (const varName of ROLE_HEADER_CSS_VAR_NAMES) {
      root.style.removeProperty(varName);
    }
    return;
  }

  const spec = resolvePermanentRoleHeader(role);
  root.setAttribute('data-m2-role-header', spec.role);
  if (document.body) {
    document.body.setAttribute('data-m2-role-header', spec.role);
  }
  const roleVars = buildRoleHeaderCssVars(spec.role);
  for (const [varName, value] of Object.entries(roleVars)) {
    root.style.setProperty(varName, value);
  }
}

const M2GlobalThemeContext = createContext<M2GlobalThemeContextValue | null>(
  null,
);

export function M2GlobalThemeProvider({ children }: { children: ReactNode }) {
  const { apiClient, isAuthenticated, principal, effectiveRole } =
    usePlatform();

  const [activeState, setActiveState] = useState<M2GlobalThemeState>(() =>
    buildFallbackThemeState(readCachedThemeId()),
  );
  const [presets, setPresets] = useState<readonly M2ThemeTokens[]>(() =>
    M2ThemeRegistry.listThemes(),
  );
  const [canManageGlobalTheme, setCanManageGlobalTheme] = useState(false);
  const [previewThemeId, setPreviewThemeId] = useState<M2ThemeId | null>(null);
  const [syncStatus, setSyncStatus] = useState<M2ThemeSyncStatus>('syncing');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [history, setHistory] = useState<readonly M2ThemeHistoryRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [mutating, setMutating] = useState(false);

  const activeRevisionRef = useRef<number>(0);
  const broadcastRef = useRef<BroadcastChannel | null>(null);

  const acceptAuthoritativeState = useCallback(
    (incoming: M2GlobalThemeState, source: 'http' | 'sse' | 'broadcast') => {
      if (
        source === 'sse' &&
        incoming.revision < activeRevisionRef.current
      ) {
        return;
      }
      const safeTheme = M2ThemeRegistry.resolveThemeOrFallback(
        incoming.activeThemeId,
        incoming.lastValidThemeId,
      );
      const normalizedState: M2GlobalThemeState = {
        ...incoming,
        activeThemeId: safeTheme.id,
        activeTheme: safeTheme,
      };
      activeRevisionRef.current = normalizedState.revision;
      setActiveState(normalizedState);
      writeCachedThemeId(safeTheme.id);
    },
    [],
  );

  const refreshThemeState = useCallback(async () => {
    setSyncStatus((prev) => (prev === 'previewing' ? prev : 'syncing'));
    try {
      const res = await apiClient.get<M2SkinOverviewPayload>('/m2-skin/active');
      acceptAuthoritativeState(res.data.state, 'http');
      if (res.data.presets.length > 0) {
        setPresets(res.data.presets);
      }
      setCanManageGlobalTheme(Boolean(res.data.permissions.canManageGlobalTheme));
      setSyncStatus((prev) => (prev === 'previewing' ? 'previewing' : 'synced'));
      setErrorMessage(null);
    } catch (err) {
      setSyncStatus('error');
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Unable to synchronize global theme state.',
      );
    }
  }, [apiClient, acceptAuthoritativeState]);

  const refreshHistory = useCallback(async () => {
    if (!isAuthenticated || effectiveRole !== 'super_admin') {
      setHistory([]);
      return;
    }
    setLoadingHistory(true);
    try {
      const res = await apiClient.get<{ items: M2ThemeHistoryRecord[] }>(
        '/m2-skin/history?limit=20',
      );
      setHistory(res.data.items);
    } catch {
      // Non-fatal if history cannot load
    } finally {
      setLoadingHistory(false);
    }
  }, [apiClient, isAuthenticated, effectiveRole]);

  // Sync on initial mount and whenever authentication identity/role changes
  useEffect(() => {
    void refreshThemeState();
    if (isAuthenticated && effectiveRole === 'super_admin') {
      void refreshHistory();
    } else {
      if (!isAuthenticated) {
        setCanManageGlobalTheme(false);
      }
      setHistory([]);
      setPreviewThemeId(null);
    }
  }, [
    refreshThemeState,
    refreshHistory,
    isAuthenticated,
    principal?.userId,
    effectiveRole,
  ]);

  // Real-time Server-Sent Events subscription + multi-tab BroadcastChannel
  useEffect(() => {
    if (typeof window === 'undefined') return;

    let closed = false;
    let eventSource: EventSource | null = null;
    let reconnectTimer: number | null = null;

    if ('BroadcastChannel' in window) {
      const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      broadcastRef.current = channel;
      channel.onmessage = (msg: MessageEvent<M2GlobalThemeState>) => {
        if (msg.data && typeof msg.data === 'object' && 'activeThemeId' in msg.data) {
          acceptAuthoritativeState(msg.data, 'broadcast');
          setPreviewThemeId(null);
        }
      };
    }

    const connectStream = () => {
      if (closed || typeof EventSource === 'undefined') return;
      try {
        eventSource = new EventSource('/api/v1/m2-skin/stream');

        const handleSyncPayload = (event: MessageEvent<string>) => {
          try {
            const parsed = JSON.parse(event.data) as M2ThemeSyncEvent;
            if (parsed?.state) {
              acceptAuthoritativeState(parsed.state, 'sse');
              setSyncStatus((prev) =>
                prev === 'previewing' ? 'previewing' : 'synced',
              );
              if (event.type === 'theme:updated') {
                setPreviewThemeId(null);
                void refreshHistory();
              }
            }
          } catch {
            // Ignore malformed stream frame
          }
        };

        eventSource.addEventListener('theme:sync', handleSyncPayload as EventListener);
        eventSource.addEventListener('theme:updated', handleSyncPayload as EventListener);

        eventSource.onerror = () => {
          eventSource?.close();
          eventSource = null;
          if (!closed) {
            setSyncStatus((prev) =>
              prev === 'previewing' ? 'previewing' : 'reconnecting',
            );
            reconnectTimer = window.setTimeout(() => {
              void refreshThemeState();
              connectStream();
            }, 4000);
          }
        };
      } catch {
        // Fallback polling handled by focus/visibility resync
      }
    };

    connectStream();

    const handleWindowFocus = () => {
      void refreshThemeState();
    };
    window.addEventListener('focus', handleWindowFocus);

    return () => {
      closed = true;
      window.removeEventListener('focus', handleWindowFocus);
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      eventSource?.close();
      broadcastRef.current?.close();
      broadcastRef.current = null;
    };
  }, [acceptAuthoritativeState, refreshThemeState, refreshHistory]);

  const activeTheme = useMemo(
    () =>
      M2ThemeRegistry.resolveThemeOrFallback(
        activeState.activeThemeId,
        activeState.lastValidThemeId,
      ),
    [activeState.activeThemeId, activeState.lastValidThemeId],
  );

  const displayedTheme = useMemo(
    () =>
      previewThemeId
        ? M2ThemeRegistry.resolveThemeOrFallback(previewThemeId, activeTheme.id)
        : activeTheme,
    [previewThemeId, activeTheme],
  );

  const roleHeader = useMemo<M2RoleHeaderTokenSpec | null>(() => {
    if (!isAuthenticated || !principal) {
      return null;
    }
    return resolvePermanentRoleHeader(effectiveRole);
  }, [isAuthenticated, principal, effectiveRole]);

  // Apply active or live-preview theme tokens onto document root synchronously on state update
  useEffect(() => {
    applyThemeTokensToDocument(displayedTheme);
  }, [displayedTheme]);

  // Apply or clear protected permanent role-header tokens independently of Global Skin changes
  useEffect(() => {
    applyRoleHeaderTokensToDocument(roleHeader ? roleHeader.role : null);
  }, [roleHeader, displayedTheme]);

  const selectPreviewTheme = useCallback(
    (themeId: M2ThemeId) => {
      if (!M2ThemeRegistry.isValidThemeId(themeId)) return;
      setErrorMessage(null);
      if (themeId === activeTheme.id) {
        setPreviewThemeId(null);
        setSyncStatus('synced');
        setStatusMessage(null);
        return;
      }
      setPreviewThemeId(themeId);
      setSyncStatus('previewing');
      const theme = M2ThemeRegistry.getThemeById(themeId);
      setStatusMessage(
        `Live Preview active: ${theme.name}. Only your screen shows this preview until published globally.`,
      );
    },
    [activeTheme.id],
  );

  const clearPreview = useCallback(() => {
    setPreviewThemeId(null);
    setSyncStatus('synced');
    setStatusMessage(null);
  }, []);

  const broadcastToTabs = useCallback((state: M2GlobalThemeState) => {
    try {
      broadcastRef.current?.postMessage(state);
    } catch {
      // Ignore broadcast errors
    }
  }, []);

  const applyGlobalTheme = useCallback(
    async (themeId: M2ThemeId, reason?: string) => {
      setMutating(true);
      setErrorMessage(null);
      setStatusMessage(null);
      try {
        const res = await apiClient.put<{
          state: M2GlobalThemeState;
          synchronizedClients: number;
        }>('/m2-skin/active', {
          themeId,
          ...(reason ? { reason } : {}),
        });
        acceptAuthoritativeState(res.data.state, 'http');
        setPreviewThemeId(null);
        setSyncStatus('synced');
        broadcastToTabs(res.data.state);
        setStatusMessage(
          `Global theme updated to ${res.data.state.activeTheme.name} (Revision #${res.data.state.revision}).`,
        );
        await refreshHistory();
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to publish global theme change.';
        setErrorMessage(msg);
        throw err;
      } finally {
        setMutating(false);
      }
    },
    [apiClient, acceptAuthoritativeState, broadcastToTabs, refreshHistory],
  );

  const resetToDefaultTheme = useCallback(
    async (reason?: string) => {
      setMutating(true);
      setErrorMessage(null);
      setStatusMessage(null);
      try {
        const res = await apiClient.post<{
          state: M2GlobalThemeState;
          synchronizedClients: number;
        }>('/m2-skin/reset', reason ? { reason } : {});
        acceptAuthoritativeState(res.data.state, 'http');
        setPreviewThemeId(null);
        setSyncStatus('synced');
        broadcastToTabs(res.data.state);
        setStatusMessage(
          `Global theme reset to default (${res.data.state.activeTheme.name}, Revision #${res.data.state.revision}).`,
        );
        await refreshHistory();
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to reset global theme to default.';
        setErrorMessage(msg);
        throw err;
      } finally {
        setMutating(false);
      }
    },
    [apiClient, acceptAuthoritativeState, broadcastToTabs, refreshHistory],
  );

  const rollbackPreviousTheme = useCallback(
    async (reason?: string) => {
      setMutating(true);
      setErrorMessage(null);
      setStatusMessage(null);
      try {
        const res = await apiClient.post<{
          state: M2GlobalThemeState;
          synchronizedClients: number;
        }>('/m2-skin/rollback', reason ? { reason } : {});
        acceptAuthoritativeState(res.data.state, 'http');
        setPreviewThemeId(null);
        setSyncStatus('synced');
        broadcastToTabs(res.data.state);
        setStatusMessage(
          `Rolled back global theme to ${res.data.state.activeTheme.name} (Revision #${res.data.state.revision}).`,
        );
        await refreshHistory();
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to roll back to the previous global theme.';
        setErrorMessage(msg);
        throw err;
      } finally {
        setMutating(false);
      }
    },
    [apiClient, acceptAuthoritativeState, broadcastToTabs, refreshHistory],
  );

  const clearMessages = useCallback(() => {
    setStatusMessage(null);
    setErrorMessage(null);
  }, []);

  const value = useMemo<M2GlobalThemeContextValue>(
    () => ({
      activeState,
      activeTheme,
      displayedTheme,
      roleHeader,
      previewThemeId,
      isPreviewing: Boolean(previewThemeId && previewThemeId !== activeTheme.id),
      presets,
      canManageGlobalTheme,
      syncStatus,
      statusMessage,
      errorMessage,
      history,
      loadingHistory,
      mutating,
      selectPreviewTheme,
      clearPreview,
      applyGlobalTheme,
      resetToDefaultTheme,
      rollbackPreviousTheme,
      refreshThemeState,
      refreshHistory,
      clearMessages,
    }),
    [
      activeState,
      activeTheme,
      displayedTheme,
      roleHeader,
      previewThemeId,
      presets,
      canManageGlobalTheme,
      syncStatus,
      statusMessage,
      errorMessage,
      history,
      loadingHistory,
      mutating,
      selectPreviewTheme,
      clearPreview,
      applyGlobalTheme,
      resetToDefaultTheme,
      rollbackPreviousTheme,
      refreshThemeState,
      refreshHistory,
      clearMessages,
    ],
  );

  return (
    <M2GlobalThemeContext.Provider value={value}>
      {children}
    </M2GlobalThemeContext.Provider>
  );
}

export function useM2GlobalTheme(): M2GlobalThemeContextValue {
  const ctx = useContext(M2GlobalThemeContext);
  if (!ctx) {
    throw new Error(
      'useM2GlobalTheme must be used within an M2GlobalThemeProvider.',
    );
  }
  return ctx;
}
