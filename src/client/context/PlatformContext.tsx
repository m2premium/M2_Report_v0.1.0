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
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { M2ApiClient } from '../../shared/api/client.ts';
import {
  getAuthoritativeModules,
  type ModuleDefinition,
} from '../../shared/registry/moduleRegistry.ts';
import type {
  AuthenticatedPrincipal,
  OrganizationMembership,
  PermissionKey,
  PlatformRole,
} from '../../shared/types/tenant.ts';
import {
  auth,
  googleAuthProvider,
  googleFormsAuthProvider,
} from '../lib/firebase.ts';

interface AuthPayloadResponse {
  token?: string;
  sessionId?: string;
  expiresAt?: string;
  principal: AuthenticatedPrincipal;
  memberships: OrganizationMembership[];
  permissions: PermissionKey[];
  modules?: ModuleDefinition[];
}

interface MetaResponse {
  appName: string;
  defaultApiVersion: string;
  supportedApiVersions: string[];
  registryValid: boolean;
  modules: ModuleDefinition[];
}

interface PlatformContextValue {
  isAuthenticated: boolean;
  firebaseUser: User | null;
  principal: AuthenticatedPrincipal | null;
  memberships: OrganizationMembership[];
  activeOrganizationId: string | null;
  activeMembership: OrganizationMembership | null;
  effectiveRole: PlatformRole;
  permissions: readonly PermissionKey[];
  modules: readonly ModuleDefinition[];
  authLoading: boolean;
  sessionLoading: boolean;
  sessionError: string | null;
  sessionExpiredMessage: string | null;
  googleFormsAccessToken: string | null;
  googleFormsConnectedEmail: string | null;
  apiClient: M2ApiClient;
  setActiveOrganizationId: (orgId: string | null) => void;
  loginWithPassword: (email: string, password: string) => Promise<void>;
  claimInitialAdmin: (input: {
    email: string;
    displayName?: string;
    password: string;
  }) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  connectGoogleFormsWorkspace: () => Promise<string | null>;
  disconnectGoogleFormsWorkspace: () => void;
  signOutUser: () => Promise<void>;
  refreshSession: () => Promise<void>;
  clearSessionAlerts: () => void;
}

const PlatformContext = createContext<PlatformContextValue | null>(null);

export function PlatformProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [passwordSessionToken, setPasswordSessionToken] = useState<string | null>(
    null,
  );
  const [authLoading, setAuthLoading] = useState(true);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<
    string | null
  >(null);

  const [googleFormsAccessToken, setGoogleFormsAccessToken] = useState<
    string | null
  >(null);
  const [googleFormsConnectedEmail, setGoogleFormsConnectedEmail] = useState<
    string | null
  >(null);

  const [principal, setPrincipal] = useState<AuthenticatedPrincipal | null>(null);
  const [memberships, setMemberships] = useState<OrganizationMembership[]>([]);
  const [permissions, setPermissions] = useState<readonly PermissionKey[]>([]);
  const [modules, setModules] = useState<readonly ModuleDefinition[]>(() =>
    getAuthoritativeModules(),
  );
  const [activeOrganizationId, setActiveOrganizationId] = useState<string | null>(
    null,
  );

  // Hold auth & Workspace OAuth tokens strictly in JS memory refs (never localStorage/sessionStorage)
  const firebaseUserRef = useRef<User | null>(null);
  const passwordTokenRef = useRef<string | null>(null);
  const googleFormsTokenRef = useRef<string | null>(null);
  const isConnectingGoogleFormsRef = useRef(false);
  const orgIdRef = useRef<string | null>(null);

  useEffect(() => {
    firebaseUserRef.current = firebaseUser;
  }, [firebaseUser]);

  useEffect(() => {
    passwordTokenRef.current = passwordSessionToken;
  }, [passwordSessionToken]);

  useEffect(() => {
    orgIdRef.current = activeOrganizationId;
  }, [activeOrganizationId]);

  const clearGoogleFormsToken = useCallback(() => {
    googleFormsTokenRef.current = null;
    setGoogleFormsAccessToken(null);
    setGoogleFormsConnectedEmail(null);
  }, []);

  const clearAuthState = useCallback(() => {
    passwordTokenRef.current = null;
    setPasswordSessionToken(null);
    clearGoogleFormsToken();
    setPrincipal(null);
    setMemberships([]);
    setPermissions([]);
    setActiveOrganizationId(null);
  }, [clearGoogleFormsToken]);

  const handleUnauthorized = useCallback(
    (code: string, message: string) => {
      if (passwordTokenRef.current || firebaseUserRef.current) {
        clearAuthState();
        if (firebaseUserRef.current) {
          void signOut(auth).catch(() => undefined);
        }
        setSessionExpiredMessage(
          code === 'SESSION_EXPIRED'
            ? message
            : 'Your session has expired or is no longer valid. Please sign in again.',
        );
      }
    },
    [clearAuthState],
  );

  const apiClient = useMemo(
    () =>
      new M2ApiClient({
        getAccessToken: async () => {
          if (passwordTokenRef.current) {
            return passwordTokenRef.current;
          }
          const current = firebaseUserRef.current;
          return current ? current.getIdToken() : null;
        },
        getOrganizationId: () => orgIdRef.current,
        onUnauthorized: handleUnauthorized,
      }),
    [handleUnauthorized],
  );

  const applyAuthenticatedPayload = useCallback((data: AuthPayloadResponse) => {
    setPrincipal(data.principal);
    setMemberships(data.memberships);
    setPermissions(data.permissions);
    if (data.modules && data.modules.length > 0) {
      setModules(data.modules);
    }

    setActiveOrganizationId((prev) => {
      if (prev && data.memberships.some((m) => m.organizationId === prev)) {
        return prev;
      }
      return data.memberships[0]?.organizationId ?? null;
    });
  }, []);

  const loadPublicMeta = useCallback(async () => {
    try {
      const response = await apiClient.get<MetaResponse>('/meta');
      if (response.data.modules.length > 0) {
        setModules(response.data.modules);
      }
    } catch {
      // Fallback to authoritative shared registry
    }
  }, [apiClient]);

  const refreshSession = useCallback(async () => {
    if (!passwordTokenRef.current && !firebaseUserRef.current) {
      clearAuthState();
      setSessionError(null);
      return;
    }

    setSessionLoading(true);
    setSessionError(null);
    try {
      const response = await apiClient.get<AuthPayloadResponse>('/auth/session');
      applyAuthenticatedPayload(response.data);
    } catch (err) {
      setSessionError(
        err instanceof Error
          ? err.message
          : 'Unable to verify your workspace session.',
      );
    } finally {
      setSessionLoading(false);
    }
  }, [apiClient, applyAuthenticatedPayload, clearAuthState]);

  useEffect(() => {
    void loadPublicMeta();
  }, [loadPublicMeta]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      firebaseUserRef.current = user;
      setFirebaseUser(user);
      setAuthLoading(false);
      if (user) {
        setSessionExpiredMessage(null);
        // Only trigger Firebase backend session refresh when not already using password auth
        // and not in the middle of granting an auxiliary Workspace OAuth popup token.
        if (!passwordTokenRef.current && !isConnectingGoogleFormsRef.current) {
          void refreshSession();
        }
      } else {
        if (!isConnectingGoogleFormsRef.current) {
          clearGoogleFormsToken();
        }
        if (!passwordTokenRef.current) {
          clearAuthState();
          setSessionError(null);
        }
      }
    });

    return () => unsubscribe();
  }, [clearAuthState, clearGoogleFormsToken, refreshSession]);

  const loginWithPassword = useCallback(
    async (email: string, password: string) => {
      setSessionError(null);
      setSessionExpiredMessage(null);
      setSessionLoading(true);
      try {
        const res = await apiClient.post<AuthPayloadResponse>('/auth/login', {
          email,
          password,
        });
        if (!res.data.token) {
          throw new Error('Server did not return a session token.');
        }
        passwordTokenRef.current = res.data.token;
        setPasswordSessionToken(res.data.token);
        applyAuthenticatedPayload(res.data);
      } finally {
        setSessionLoading(false);
      }
    },
    [apiClient, applyAuthenticatedPayload],
  );

  const claimInitialAdmin = useCallback(
    async (input: { email: string; displayName?: string; password: string }) => {
      setSessionError(null);
      setSessionExpiredMessage(null);
      setSessionLoading(true);
      try {
        const res = await apiClient.post<AuthPayloadResponse>(
          '/auth/bootstrap-admin',
          input,
        );
        if (!res.data.token) {
          throw new Error('Server did not return a session token.');
        }
        passwordTokenRef.current = res.data.token;
        setPasswordSessionToken(res.data.token);
        applyAuthenticatedPayload(res.data);
      } finally {
        setSessionLoading(false);
      }
    },
    [apiClient, applyAuthenticatedPayload],
  );

  const signInWithGoogle = useCallback(async () => {
    setSessionError(null);
    setSessionExpiredMessage(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err) {
      setSessionError(
        err instanceof Error ? err.message : 'Sign-in could not be completed.',
      );
    }
  }, []);

  const connectGoogleFormsWorkspace = useCallback(async (): Promise<
    string | null
  > => {
    isConnectingGoogleFormsRef.current = true;
    try {
      const result = await signInWithPopup(auth, googleFormsAuthProvider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const token = credential?.accessToken ?? null;
      if (!token) {
        throw new Error(
          'Google Sign-In did not return a Google Forms OAuth access token.',
        );
      }
      googleFormsTokenRef.current = token;
      setGoogleFormsAccessToken(token);
      setGoogleFormsConnectedEmail(result.user.email ?? null);
      return token;
    } finally {
      isConnectingGoogleFormsRef.current = false;
    }
  }, []);

  const disconnectGoogleFormsWorkspace = useCallback(() => {
    clearGoogleFormsToken();
  }, [clearGoogleFormsToken]);

  const signOutUser = useCallback(async () => {
    setSessionError(null);
    setSessionExpiredMessage(null);

    if (passwordTokenRef.current) {
      await apiClient.post('/auth/logout').catch(() => undefined);
    }

    clearAuthState();

    if (firebaseUserRef.current) {
      await signOut(auth).catch(() => undefined);
    }
  }, [apiClient, clearAuthState]);

  const clearSessionAlerts = useCallback(() => {
    setSessionError(null);
    setSessionExpiredMessage(null);
  }, []);

  const activeMembership = useMemo(
    () =>
      memberships.find((m) => m.organizationId === activeOrganizationId) ?? null,
    [memberships, activeOrganizationId],
  );

  const effectiveRole: PlatformRole = useMemo(() => {
    if (!principal) {
      return 'org_user';
    }
    if (principal.platformRole === 'super_admin') {
      return 'super_admin';
    }
    if (activeMembership?.role === 'org_admin') {
      return 'org_admin';
    }
    return principal.platformRole;
  }, [principal, activeMembership]);

  const isAuthenticated = Boolean(passwordSessionToken || firebaseUser);

  const value: PlatformContextValue = {
    isAuthenticated,
    firebaseUser,
    principal,
    memberships,
    activeOrganizationId,
    activeMembership,
    effectiveRole,
    permissions,
    modules,
    authLoading,
    sessionLoading,
    sessionError,
    sessionExpiredMessage,
    googleFormsAccessToken,
    googleFormsConnectedEmail,
    apiClient,
    setActiveOrganizationId,
    loginWithPassword,
    claimInitialAdmin,
    signInWithGoogle,
    connectGoogleFormsWorkspace,
    disconnectGoogleFormsWorkspace,
    signOutUser,
    refreshSession,
    clearSessionAlerts,
  };

  return (
    <PlatformContext.Provider value={value}>
      {children}
    </PlatformContext.Provider>
  );
}

export function usePlatform(): PlatformContextValue {
  const ctx = useContext(PlatformContext);
  if (!ctx) {
    throw new Error('usePlatform must be used within a PlatformProvider.');
  }
  return ctx;
}
