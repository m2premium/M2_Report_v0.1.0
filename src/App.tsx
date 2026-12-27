import {
  ArrowRight,
  BarChart3,
  ClipboardList,
  Database,
  FileText,
  Lock,
  LogIn,
  RefreshCw,
  Shield,
  ShieldCheck,
  User,
  Users,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  isModuleVisibleForRole,
  type ModuleDefinition,
} from './shared/registry/moduleRegistry.ts';
import type {
  SubscriptionRecoveryPortalStatus,
} from './shared/types/subscriptionRequest.ts';
import { AnchoredTiltButton } from './client/components/AnchoredTiltButton.tsx';
import { AppShell } from './client/components/AppShell.tsx';
import { ChangePasswordGate } from './client/components/ChangePasswordGate.tsx';
import { SubscriptionRecoveryPortal } from './client/components/SubscriptionRecoveryPortal.tsx';
import { TermsAcceptanceGate } from './client/components/TermsAcceptanceGate.tsx';
import { LoginView, type LoginPortal } from './client/components/LoginView.tsx';
import {
  M2_REPORT_SPLASH_CONFIG,
  M2SplashScreen,
} from './client/components/M2SplashScreen.tsx';
import { ModuleCard } from './client/components/ModuleCard.tsx';
import { ErrorState, LoadingState } from './client/components/StateViews.tsx';
import {
  canRoleAccessView,
  getNavItemById,
  pathnameForView,
  viewFromPathname,
  type NavViewId,
} from './client/config/navigation.ts';
import {
  M2GlobalThemeProvider,
} from './client/context/M2GlobalThemeProvider.tsx';
import {
  PlatformProvider,
  usePlatform,
} from './client/context/PlatformContext.tsx';
import {
  commitViewHistory,
  ensureRootExitGuardOnOverview,
  installBackNavigationController,
  navigateAuthHistory,
  seedRootHistoryForDeepLink,
  setExitHintListener,
  setRootExitGuard,
  useBackHandler,
} from './client/lib/backNavigation.ts';
import { recordRecentModuleAccess } from './client/lib/recentModules.ts';
import { OverviewView } from './client/views/OverviewView.tsx';

const OrganizationsView = lazy(
  () => import('./client/views/OrganizationsView.tsx'),
);
const OrgProfileView = lazy(
  () => import('./client/views/OrgProfileView.tsx'),
);
const AuditTrailView = lazy(() => import('./client/views/AuditTrailView.tsx'));
const TeamLimitsView = lazy(() => import('./client/views/TeamLimitsView.tsx'));
const RolesAccessView = lazy(
  () => import('./client/views/RolesAccessView.tsx'),
);
const PersonalActivityView = lazy(
  () => import('./client/views/PersonalActivityView.tsx'),
);
const SubmissionQueueView = lazy(
  () => import('./client/views/SubmissionQueueView.tsx'),
);
const MySubmissionsView = lazy(
  () => import('./client/views/MySubmissionsView.tsx'),
);
const SubmissionHistoryView = lazy(
  () => import('./client/views/SubmissionHistoryView.tsx'),
);
const ModuleWorkspaceView = lazy(() =>
  import('./client/views/ModuleWorkspaceView.tsx').then((m) => ({
    default: m.ModuleWorkspaceView,
  })),
);
const AdminPlansView = lazy(() => import('./client/views/AdminPlansView.tsx'));
const AdminBillingView = lazy(
  () => import('./client/views/AdminBillingView.tsx'),
);
const AdminTermsView = lazy(
  () => import('./client/views/AdminTermsView.tsx'),
);
const OrgBillingView = lazy(() => import('./client/views/OrgBillingView.tsx'));
const UsersView = lazy(() => import('./client/views/UsersView.tsx'));
const InvitesView = lazy(() => import('./client/views/InvitesView.tsx'));
const PermissionsView = lazy(
  () => import('./client/views/PermissionsView.tsx'),
);
const FilesView = lazy(() => import('./client/views/FilesView.tsx'));
const ExportsView = lazy(() => import('./client/views/ExportsView.tsx'));
const ValidationView = lazy(
  () => import('./client/views/ValidationView.tsx'),
);
const CollectView = lazy(() => import('./client/views/CollectView.tsx'));
const AnalysisView = lazy(() => import('./client/views/AnalysisView.tsx'));
const ReportingView = lazy(
  () => import('./client/views/ReportingView.tsx'),
);
const SyncJobsView = lazy(
  () => import('./client/views/SyncJobsView.tsx'),
);
const SecurityMonitoringView = lazy(
  () => import('./client/views/SecurityMonitoringView.tsx'),
);
const AttendanceGpsView = lazy(
  () => import('./client/views/AttendanceGpsView.tsx'),
);
const PayrollView = lazy(() => import('./client/views/PayrollView.tsx'));
const PersonnelCredentialsView = lazy(
  () => import('./client/views/PersonnelCredentialsView.tsx'),
);
const NotificationsView = lazy(
  () => import('./client/views/NotificationsView.tsx'),
);
const SettingsView = lazy(
  () => import('./client/views/SettingsView.tsx'),
);
const HelpSupportView = lazy(
  () => import('./client/views/HelpSupportView.tsx'),
);
const M2SkinView = lazy(() => import('./client/views/M2SkinView.tsx'));
const UserRegistrationView = lazy(
  () => import('./client/views/UserRegistrationView.tsx'),
);
const ChatView = lazy(() => import('./client/views/ChatView.tsx'));
const AskAlphaView = lazy(() => import('./client/views/AskAlphaView.tsx'));

const LANDING_PILLARS = [
  {
    title: 'Validation',
    description: 'Verify and fix records.',
    icon: ShieldCheck,
    targetScope: 'user' as const,
  },
  {
    title: 'Collect',
    description: 'Capture field data.',
    icon: ClipboardList,
    targetScope: 'team_admin' as const,
  },
  {
    title: 'Analysis',
    description: 'Analyze data and build insights.',
    icon: BarChart3,
    targetScope: 'user' as const,
  },
] as const;

const FOOTER_HIGHLIGHTS = [
  { label: 'Manage Data', icon: Database },
  { label: 'Analyze', icon: BarChart3 },
  { label: 'Report', icon: FileText },
  { label: 'Secure Access', icon: Lock },
] as const;

function UnauthenticatedShell({
  onOpenLogin,
  onOpenSuperAdminLogin,
  onRefreshToSplash,
}: {
  onOpenLogin: (initialScope?: 'team_admin' | 'user') => void;
  onOpenSuperAdminLogin: () => void;
  onRefreshToSplash?: () => void;
}) {
  const { sessionExpiredMessage } = usePlatform();

  return (
    <div className="m2-landing-backdrop relative min-h-dvh overflow-x-hidden overflow-y-auto flex flex-col justify-between">
      {/* Upper glowing horizon wave driven by active global skin tokens */}
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 320"
        preserveAspectRatio="none"
        className="pointer-events-none select-none fixed inset-x-0 top-10 sm:top-8 w-full h-56 sm:h-72 opacity-80 z-0"
      >
        <defs>
          <linearGradient id="m2HeroWaveFill" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--m2-accent-soft)" stopOpacity="0.1" />
            <stop offset="50%" stopColor="var(--m2-accent-glow)" stopOpacity="0.65" />
            <stop offset="100%" stopColor="var(--m2-accent-soft)" stopOpacity="0.1" />
          </linearGradient>
        </defs>
        <path
          d="M0,185 C300,255 560,115 760,165 C980,220 1210,175 1440,105 L1440,320 L0,320 Z"
          fill="url(#m2HeroWaveFill)"
          opacity="0.35"
        />
        <path
          d="M0,185 C300,255 560,115 760,165 C980,220 1210,175 1440,105"
          fill="none"
          stroke="var(--m2-border-strong)"
          strokeWidth="2.5"
          strokeOpacity="0.65"
        />
        <path
          d="M0,215 C340,160 660,255 960,185 C1180,135 1330,170 1440,145"
          fill="none"
          stroke="var(--m2-accent)"
          strokeWidth="1.5"
          strokeOpacity="0.38"
        />
      </svg>

      {/* Bottom glowing horizon wave driven by active global skin tokens */}
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 220"
        preserveAspectRatio="none"
        className="pointer-events-none select-none fixed inset-x-0 bottom-0 w-full h-36 sm:h-44 opacity-85 z-0"
      >
        <defs>
          <linearGradient id="m2FooterWaveFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--m2-accent-glow)" stopOpacity="0.65" />
            <stop offset="100%" stopColor="var(--m2-bg-app)" stopOpacity="0.95" />
          </linearGradient>
        </defs>
        <path
          d="M0,95 C260,30 520,125 760,65 C1010,5 1230,90 1440,45 L1440,220 L0,220 Z"
          fill="url(#m2FooterWaveFill)"
          opacity="0.52"
        />
        <path
          d="M0,95 C260,30 520,125 760,65 C1010,5 1230,90 1440,45"
          fill="none"
          stroke="var(--m2-border-strong)"
          strokeWidth="2.5"
          strokeOpacity="0.7"
        />
      </svg>

      <div className="relative z-10 w-full max-w-xl md:max-w-4xl xl:max-w-5xl mx-auto px-3.5 sm:px-6 lg:px-8 pt-2.5 sm:pt-4 pb-[max(0.65rem,env(safe-area-inset-bottom))] flex-1 flex flex-col justify-between gap-3 sm:gap-4 lg:gap-5">
        {/* Framed Top Header */}
        <header className="m2-landing-frame sticky top-2 sm:top-3 z-30 rounded-2xl px-3 sm:px-4 py-1.5 sm:py-2 flex items-center justify-between gap-3">
          <a
            href="#top"
            className="inline-flex items-center gap-2.5 sm:gap-3 text-sm sm:text-lg font-bold tracking-tight text-[var(--m2-navy-text)] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--m2-border-focus)]"
          >
            <span
              data-header-badge="true"
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl border text-xs sm:text-sm font-bold flex items-center justify-center shrink-0 shadow-[var(--m2-shadow-btn)]"
            >
              M2
            </span>
            <span>M2 Report</span>
          </a>

          <div className="flex items-center gap-2 shrink-0">
            {onRefreshToSplash ? (
              <button
                type="button"
                onClick={onRefreshToSplash}
                aria-label="Refresh and return to welcome screen"
                title="Refresh"
                className="w-[38px] h-[38px] sm:w-[40px] sm:h-[40px] rounded-xl border border-slate-300 bg-white/95 hover:bg-slate-50 text-slate-700 flex items-center justify-center shrink-0 cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--m2-border-focus)]"
              >
                <RefreshCw className="w-4 h-4 shrink-0" aria-hidden="true" />
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => onOpenLogin('user')}
              className="m2-tactile-btn min-h-[38px] sm:min-h-[40px] px-3.5 sm:px-5 py-1.5 text-xs sm:text-sm font-semibold rounded-xl inline-flex items-center gap-1.5 sm:gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogIn className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Sign In</span>
            </button>
          </div>
        </header>

        {/* Main Hero, Description Pillars & Login Actions */}
        <main id="top" className="flex-1 flex flex-col justify-center gap-3.5 sm:gap-4 lg:gap-5 py-0.5">
          {sessionExpiredMessage ? (
            <div className="max-w-2xl mx-auto w-full">
              <ErrorState
                title="Session expired"
                message={sessionExpiredMessage}
              />
            </div>
          ) : null}

          <div className="text-center space-y-1 sm:space-y-2 px-1">
            <h1 className="text-[clamp(1.5rem,3.4vw,2.75rem)] font-bold tracking-tight text-[var(--m2-text-primary)] leading-tight">
              Welcome to{' '}
              <span className="text-[var(--m2-text-accent)]">M2 Report</span>
            </h1>
            <p className="max-w-xl mx-auto text-[clamp(0.8125rem,1.3vw,1rem)] text-[var(--m2-text-secondary)] leading-snug sm:leading-relaxed">
              A unified platform for data validation, data collection, analysis and smart reporting.
            </p>
          </div>

          <section
            aria-label="Core capabilities"
            className="grid grid-cols-1 md:grid-cols-3 gap-2.5 sm:gap-3.5 lg:gap-4"
          >
            {LANDING_PILLARS.map((item) => {
              const Icon = item.icon;
              return (
                <AnchoredTiltButton
                  key={item.title}
                  type="button"
                  data-card-surface="true"
                  onClick={() => onOpenLogin(item.targetScope)}
                  className="group m2-landing-card w-full text-left cursor-pointer rounded-2xl px-3.5 py-2.5 sm:px-4 sm:py-3.5 flex items-center gap-3 sm:gap-3.5 transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--m2-border-focus)]"
                >
                  <div className="m2-landing-icon-tile w-9 h-9 sm:w-11 sm:h-11 rounded-xl flex items-center justify-center shrink-0">
                    <Icon className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
                  </div>

                  <div
                    className="w-px h-7 sm:h-8 bg-[var(--m2-border-strong)] opacity-45 shrink-0"
                    aria-hidden="true"
                  />

                  <div className="flex-1 min-w-0 space-y-0.5">
                    <h2 className="text-sm sm:text-base lg:text-lg font-bold tracking-tight text-[var(--m2-text-primary)] truncate">
                      {item.title}
                    </h2>
                    <p className="text-xs sm:text-sm text-[var(--m2-text-secondary)] leading-snug">
                      {item.description}
                    </p>
                  </div>

                  <ArrowRight
                    className="w-4 h-4 sm:w-5 sm:h-5 shrink-0 text-[var(--m2-text-accent)] transition-transform duration-200 group-hover:translate-x-1"
                    aria-hidden="true"
                  />
                </AnchoredTiltButton>
              );
            })}
          </section>

          <section
            aria-label="Portal sign-in options"
            className="w-full max-w-2xl mx-auto space-y-2 sm:space-y-2.5 pt-0.5"
          >
            <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2 sm:gap-3">
              <button
                type="button"
                data-role-login-btn="org_user"
                onClick={() => onOpenLogin('user')}
                className="m2-tactile-btn min-h-[42px] sm:min-h-[44px] px-3 sm:px-4 py-1.5 text-xs sm:text-sm font-semibold rounded-xl inline-flex items-center justify-center gap-1.5 sm:gap-2 cursor-pointer whitespace-nowrap"
              >
                <User className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>User Login</span>
              </button>

              <button
                type="button"
                data-role-login-btn="org_admin"
                onClick={() => onOpenLogin('team_admin')}
                className="m2-tactile-btn min-h-[42px] sm:min-h-[44px] px-3 sm:px-4 py-1.5 text-xs sm:text-sm font-semibold rounded-xl inline-flex items-center justify-center gap-1.5 sm:gap-2 cursor-pointer whitespace-nowrap"
              >
                <Users className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Team Admin Login</span>
              </button>
            </div>

            <button
              type="button"
              data-role-login-btn="super_admin"
              onClick={onOpenSuperAdminLogin}
              className="m2-tactile-btn w-full min-h-[42px] sm:min-h-[46px] px-4 sm:px-5 py-2 text-xs sm:text-sm font-bold rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <Shield className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>M2 Report Super Admin Login</span>
            </button>
          </section>
        </main>

        {/* Compact Bottom Highlight Bar */}
        <footer
          aria-label="Platform capabilities"
          className="m2-landing-frame rounded-xl px-1.5 sm:px-2.5 py-1.5"
        >
          <div className="grid grid-cols-4 divide-x divide-[var(--m2-border-strong)]/35">
            {FOOTER_HIGHLIGHTS.map((item) => {
              const FooterIcon = item.icon;
              return (
                <div
                  key={item.label}
                  className="flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 py-0.5 px-1 text-center min-w-0"
                >
                  <FooterIcon
                    className="w-3.5 h-3.5 text-[var(--m2-navy-text)] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="text-[10px] sm:text-[11px] font-semibold text-[var(--m2-navy-text)] leading-tight truncate max-w-full">
                    {item.label}
                  </span>
                </div>
              );
            })}
          </div>
        </footer>
      </div>
    </div>
  );
}

function AuthenticatedWorkspace({
  requestedView,
  onSyncRoute,
}: {
  requestedView: NavViewId;
  onSyncRoute: (view: NavViewId) => void;
}) {
  const {
    apiClient,
    principal,
    sessionLoading,
    sessionError,
    refreshSession,
    modules,
    effectiveRole,
    activeOrganizationId,
  } = usePlatform();

  const [selectedModule, setSelectedModule] =
    useState<ModuleDefinition | null>(null);
  useBackHandler(Boolean(selectedModule), () => setSelectedModule(null));
  const [recoveryGateState, setRecoveryGateState] = useState<{
    checkedOrgId: string | null;
    loading: boolean;
    recovery: SubscriptionRecoveryPortalStatus | null;
  }>({
    checkedOrgId: null,
    loading: false,
    recovery: null,
  });

  const checkRecoveryGate = useCallback(async () => {
    if (
      effectiveRole !== 'org_admin' ||
      !activeOrganizationId ||
      principal?.mustChangePassword ||
      principal?.optionalPasswordChange ||
      principal?.termsAcceptanceRequired
    ) {
      setRecoveryGateState({
        checkedOrgId: activeOrganizationId ?? null,
        loading: false,
        recovery: null,
      });
      return;
    }

    setRecoveryGateState((prev) => ({
      ...prev,
      loading: true,
    }));

    try {
      const res = await apiClient.get<{
        recovery: SubscriptionRecoveryPortalStatus;
      }>('/org/recovery-portal/status');
      setRecoveryGateState({
        checkedOrgId: activeOrganizationId,
        loading: false,
        recovery: res.data.recovery,
      });
    } catch {
      setRecoveryGateState({
        checkedOrgId: activeOrganizationId,
        loading: false,
        recovery: null,
      });
    }
  }, [
    apiClient,
    effectiveRole,
    activeOrganizationId,
    principal?.mustChangePassword,
    principal?.optionalPasswordChange,
    principal?.termsAcceptanceRequired,
  ]);

  useEffect(() => {
    void checkRecoveryGate();
  }, [checkRecoveryGate]);

  useEffect(() => {
    setSelectedModule(null);
  }, [requestedView]);

  const handleNavigate = (view: NavViewId) => {
    setSelectedModule(null);
    const navMeta = getNavItemById(view, effectiveRole);
    recordRecentModuleAccess({
      userId: principal?.userId,
      organizationId: activeOrganizationId,
      viewId: view,
      label: navMeta.label,
      description: navMeta.description,
    });
    onSyncRoute(view);
  };

  if (sessionLoading && !principal) {
    return (
      <div
        data-role-theme={effectiveRole}
        className="min-h-screen bg-[var(--m2-bg-app)] text-[var(--m2-text-primary)] flex items-center justify-center p-6"
      >
        <div className="max-w-md w-full">
          <LoadingState label="Verifying workspace session..." rows={2} />
        </div>
      </div>
    );
  }

  if (sessionError && !principal) {
    return (
      <div
        data-role-theme={effectiveRole}
        className="min-h-screen bg-[var(--m2-bg-app)] text-[var(--m2-text-primary)] flex items-center justify-center p-6"
      >
        <div className="max-w-lg w-full">
          <ErrorState
            title="Unable to verify workspace session"
            message={sessionError}
            onRetry={() => void refreshSession()}
          />
        </div>
      </div>
    );
  }

  if (principal?.mustChangePassword) {
    return <ChangePasswordGate mode="required" />;
  }

  if (principal?.optionalPasswordChange) {
    return <ChangePasswordGate mode="optional" />;
  }

  if (effectiveRole === 'org_admin' && principal?.termsAcceptanceRequired) {
    return <TermsAcceptanceGate />;
  }

  if (
    effectiveRole === 'org_admin' &&
    activeOrganizationId &&
    recoveryGateState.loading &&
    recoveryGateState.checkedOrgId !== activeOrganizationId
  ) {
    return (
      <div
        data-role-theme={effectiveRole}
        className="min-h-screen bg-[var(--m2-bg-app)] text-[var(--m2-text-primary)] flex items-center justify-center p-6"
      >
        <div className="max-w-md w-full">
          <LoadingState label="Checking organization subscription status..." rows={2} />
        </div>
      </div>
    );
  }

  if (
    effectiveRole === 'org_admin' &&
    recoveryGateState.recovery?.isBlocked
  ) {
    return (
      <SubscriptionRecoveryPortal
        recovery={recoveryGateState.recovery}
        onRefresh={() => {
          void checkRecoveryGate();
          void refreshSession();
        }}
      />
    );
  }

  const isSuperAdmin = effectiveRole === 'super_admin';
  const visibleModulesList = isSuperAdmin
    ? modules
    : effectiveRole === 'org_admin'
      ? modules.filter(
          (m) => m.id !== 'm2-core' && isModuleVisibleForRole(m.id, effectiveRole),
        )
      : modules.filter(
          (m) =>
            m.id !== 'm2-core' &&
            m.id !== 'm2-reporting' &&
            isModuleVisibleForRole(m.id, effectiveRole) &&
            m.authorized !== false,
        );

  const authorizedModuleIds = new Set(visibleModulesList.map((m) => m.id));
  const requestedNavItem = getNavItemById(requestedView, effectiveRole);
  const isModuleAuthorized =
    isSuperAdmin ||
    !requestedNavItem.moduleId ||
    authorizedModuleIds.has(requestedNavItem.moduleId);
  const isAuthorizedForView =
    canRoleAccessView(effectiveRole, requestedView) && isModuleAuthorized;

  return (
    <AppShell activeView={requestedView} onNavigate={handleNavigate}>
      <Suspense fallback={<LoadingState label="Loading module view..." rows={3} />}>
        {!isAuthorizedForView ? (
          <div className="space-y-4">
            <ErrorState
              title="Access restricted"
              message="Your current role does not permit access to this route."
            />
            <button
              type="button"
              onClick={() => handleNavigate('overview')}
              className="min-h-[44px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
            >
              Return to Authorized Overview
            </button>
          </div>
        ) : selectedModule ? (
          <ModuleWorkspaceView
            module={selectedModule}
            onBack={() => setSelectedModule(null)}
            onOpenWorkspace={
                selectedModule.id === 'm2-validation'
                  ? () => handleNavigate('validation')
                  : selectedModule.id === 'm2-collect'
                    ? () => handleNavigate('collect')
                    : selectedModule.id === 'm2-analysis'
                      ? () => handleNavigate('analysis')
                      : selectedModule.id === 'm2-reporting' && effectiveRole !== 'org_user'
                        ? () => handleNavigate('reports')
                        : selectedModule.id === 'm2-sync-jobs' && isSuperAdmin
                          ? () => handleNavigate('sync_jobs')
                          : selectedModule.id === 'm2-attendance-gps'
                            ? () => handleNavigate('attendance_gps')
                            : selectedModule.id === 'm2-skin' && isSuperAdmin
                              ? () => handleNavigate('skin')
                              : selectedModule.id === 'm2-security' && isSuperAdmin
                                ? () => handleNavigate('security')
                                : undefined
            }
          />
        ) : requestedView === 'overview' ? (
          <OverviewView
            onSelectModule={(mod) => {
              if (mod.id === 'm2-validation') {
                handleNavigate('validation');
              } else if (mod.id === 'm2-collect') {
                handleNavigate('collect');
              } else if (mod.id === 'm2-analysis') {
                handleNavigate('analysis');
              } else if (mod.id === 'm2-reporting' && effectiveRole !== 'org_user') {
                handleNavigate('reports');
              } else if (mod.id === 'm2-sync-jobs' && isSuperAdmin) {
                handleNavigate('sync_jobs');
              } else if (mod.id === 'm2-attendance-gps') {
                handleNavigate('attendance_gps');
              } else if (mod.id === 'm2-skin' && isSuperAdmin) {
                handleNavigate('skin');
              } else if (mod.id === 'm2-security' && isSuperAdmin) {
                handleNavigate('security');
              } else if (isModuleVisibleForRole(mod.id, effectiveRole)) {
                setSelectedModule(mod);
              }
            }}
            onNavigate={(v) =>
              handleNavigate(
                v === 'organizations' && effectiveRole !== 'super_admin'
                  ? 'team'
                  : v,
              )
            }
          />
        ) : requestedView === 'modules' ? (
          <div className="space-y-6">
            <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                Modules
              </h1>
              <p className="mt-1 text-xs sm:text-sm">
                Open a module workspace to begin work.
              </p>
            </header>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {visibleModulesList.map((mod) => (
                <ModuleCard
                  key={mod.id}
                  module={mod}
                  onSelect={(m) => {
                    if (m.id === 'm2-validation') {
                      handleNavigate('validation');
                    } else if (m.id === 'm2-collect') {
                      handleNavigate('collect');
                    } else if (m.id === 'm2-analysis') {
                      handleNavigate('analysis');
                    } else if (m.id === 'm2-reporting' && effectiveRole !== 'org_user') {
                      handleNavigate('reports');
                    } else if (m.id === 'm2-sync-jobs' && isSuperAdmin) {
                      handleNavigate('sync_jobs');
                    } else if (m.id === 'm2-attendance-gps') {
                      handleNavigate('attendance_gps');
                    } else if (m.id === 'm2-skin' && isSuperAdmin) {
                      handleNavigate('skin');
                    } else if (m.id === 'm2-security' && isSuperAdmin) {
                      handleNavigate('security');
                    } else if (isModuleVisibleForRole(m.id, effectiveRole)) {
                      setSelectedModule(m);
                    }
                  }}
                />
              ))}
            </div>
          </div>
        ) : requestedView === 'organizations' ? (
          <OrganizationsView />
        ) : requestedView === 'org_profile' ? (
          <OrgProfileView />
        ) : requestedView === 'plans' ? (
          effectiveRole === 'super_admin' ? (
            <AdminPlansView />
          ) : (
            <OrgBillingView mode="plans" onNavigate={handleNavigate} />
          )
        ) : requestedView === 'terms' ? (
          effectiveRole === 'super_admin' ? (
            <AdminTermsView />
          ) : null
        ) : requestedView === 'billing' ? (
          <AdminBillingView mode="billing" />
        ) : requestedView === 'payments' ? (
          effectiveRole === 'super_admin' ? (
            <AdminBillingView mode="payments" />
          ) : (
            <OrgBillingView mode="payments" onNavigate={handleNavigate} />
          )
        ) : requestedView === 'subscription' ? (
          <OrgBillingView mode="subscription" onNavigate={handleNavigate} />
        ) : requestedView === 'roles' ? (
          <RolesAccessView />
        ) : requestedView === 'queue' ? (
          <SubmissionQueueView />
        ) : requestedView === 'my_submissions' ? (
          <MySubmissionsView />
        ) : requestedView === 'submission_history' ? (
          <SubmissionHistoryView />
        ) : requestedView === 'files' ? (
          <FilesView />
        ) : requestedView === 'exports' ? (
          <ExportsView />
        ) : requestedView === 'validation' ? (
          <ValidationView />
        ) : requestedView === 'collect' ? (
          <CollectView />
        ) : requestedView === 'analysis' ? (
          <AnalysisView />
        ) : requestedView === 'reports' && effectiveRole !== 'org_user' ? (
          <ReportingView />
        ) : requestedView === 'sync_jobs' && isSuperAdmin ? (
          <SyncJobsView onNavigate={handleNavigate} />
        ) : requestedView === 'attendance_gps' ? (
          <AttendanceGpsView />
        ) : requestedView === 'payroll' && effectiveRole !== 'org_user' ? (
          <PayrollView />
        ) : requestedView === 'skin' && isSuperAdmin ? (
          <M2SkinView />
        ) : requestedView === 'security' && isSuperAdmin ? (
          <SecurityMonitoringView onNavigate={handleNavigate} />
        ) : requestedView === 'users' ? (
          <UsersView />
        ) : requestedView === 'invites' ? (
          <InvitesView />
        ) : requestedView === 'permissions' ? (
          <PermissionsView />
        ) : requestedView === 'team' ? (
          <TeamLimitsView />
        ) : requestedView === 'audit' ? (
          <AuditTrailView />
        ) : requestedView === 'personnel' ? (
          <PersonnelCredentialsView />
        ) : requestedView === 'activity' ? (
          <PersonalActivityView />
        ) : requestedView === 'notifications' ? (
          <NotificationsView onNavigate={handleNavigate} />
        ) : requestedView === 'chat' ? (
          <ChatView />
        ) : requestedView === 'ask_alpha' ? (
          <AskAlphaView />
        ) : requestedView === 'settings' ? (
          <SettingsView onNavigate={handleNavigate} />
        ) : requestedView === 'help' ? (
          <HelpSupportView onNavigate={handleNavigate} />
        ) : null}
      </Suspense>
    </AppShell>
  );
}

const SPLASH_ENTERED_STORAGE_KEY = 'm2_report_splash_entered_v1';

function PlatformRouter() {
  const {
    isAuthenticated,
    authLoading,
    sessionExpiredMessage,
    clearSessionAlerts,
  } = usePlatform();

  const [splashEntered, setSplashEntered] = useState<boolean>(false);

  const handleEnterPortal = useCallback(() => {
    try {
      window.sessionStorage.setItem(SPLASH_ENTERED_STORAGE_KEY, '1');
    } catch {
      // Ignore storage access errors in restricted browsing contexts.
    }
    setSplashEntered(true);
  }, []);

  const handleRefreshToSplash = useCallback(() => {
    try {
      window.sessionStorage.removeItem(SPLASH_ENTERED_STORAGE_KEY);
    } catch {
      // Ignore storage access errors in restricted browsing contexts.
    }
    clearSessionAlerts();
    setAuthPortal(null);
    setSplashEntered(false);
    navigateAuthHistory('landing', '/', { replace: true });
  }, [clearSessionAlerts]);

  const [isRegisterRoute, setIsRegisterRoute] = useState<boolean>(
    () => (window.location.pathname.replace(/\/+$/, '') || '/') === '/register',
  );
  const [authPortal, setAuthPortal] = useState<LoginPortal | null>(() => {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    if (pathname === '/super-admin-login') {
      return 'super_admin';
    }
    const initial = viewFromPathname(pathname);
    const params = new URLSearchParams(window.location.search);
    if (
      pathname === '/login' ||
      pathname === '/activate' ||
      pathname === '/reset-password' ||
      initial !== null ||
      params.has('inviteToken')
    ) {
      return 'organization';
    }
    return null;
  });
  const [initialOrgScope, setInitialOrgScope] = useState<'team_admin' | 'user'>(
    'team_admin',
  );
  const [requestedView, setRequestedView] = useState<NavViewId>(
    () => viewFromPathname(window.location.pathname) ?? 'overview',
  );

  const [exitHintVisible, setExitHintVisible] = useState(false);

  useEffect(() => {
    setExitHintListener(setExitHintVisible);
    return () => setExitHintListener(null);
  }, []);

  useEffect(() => {
    return installBackNavigationController((state) => {
      const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
      setIsRegisterRoute(pathname === '/register');
      if (pathname === '/register') {
        return;
      }
      if (pathname === '/super-admin-login') {
        setAuthPortal('super_admin');
        return;
      }
      if (state?.__m2Kind === 'root_guard' || state?.__m2Kind === 'root_base') {
        setAuthPortal(null);
        setRequestedView('overview');
        return;
      }
      const next = viewFromPathname(pathname);
      if (next) {
        setRequestedView(next);
      } else if (
        pathname === '/login' ||
        pathname === '/activate' ||
        pathname === '/reset-password'
      ) {
        setAuthPortal('organization');
      } else {
        setAuthPortal(null);
        setRequestedView('overview');
      }
    });
  }, []);

  useEffect(() => {
    setRootExitGuard(
      isAuthenticated && !isRegisterRoute && requestedView === 'overview',
      pathnameForView('overview'),
    );
  }, [isAuthenticated, isRegisterRoute, requestedView]);

  useEffect(() => {
    if (!isAuthenticated) {
      if (sessionExpiredMessage) {
        setAuthPortal((prev) => prev ?? 'organization');
      }
      const p = window.location.pathname.replace(/\/+$/, '') || '/';
      if (
        p === '/' ||
        p === '/login' ||
        p === '/super-admin-login' ||
        p === '/activate' ||
        p === '/reset-password' ||
        p === '/register'
      ) {
        setRequestedView('overview');
      }
    }
  }, [isAuthenticated, sessionExpiredMessage]);

  useEffect(() => {
    if (isAuthenticated && !isRegisterRoute) {
      const p = window.location.pathname.replace(/\/+$/, '') || '/';
      if (
        p === '/' ||
        p === '/login' ||
        p === '/super-admin-login' ||
        p === '/activate' ||
        p === '/reset-password'
      ) {
        setRequestedView('overview');
        ensureRootExitGuardOnOverview();
      } else {
        seedRootHistoryForDeepLink(requestedView, p);
      }
    }
  }, [isAuthenticated, isRegisterRoute, requestedView]);

  const navigateToView = (view: NavViewId) => {
    setRequestedView(view);
    const nextPath = pathnameForView(view);
    commitViewHistory(view, nextPath);
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[var(--m2-bg-app)] text-[var(--m2-text-primary)] flex items-center justify-center p-6">
        <div className="max-w-md w-full">
          <LoadingState label="Initializing M2 Report..." rows={2} />
        </div>
      </div>
    );
  }

  if (isRegisterRoute) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-[var(--m2-bg-app)] flex items-center justify-center p-6">
            <div className="max-w-md w-full">
              <LoadingState label="Loading registration..." rows={2} />
            </div>
          </div>
        }
      >
        <UserRegistrationView
          onBackToLogin={() => {
            setIsRegisterRoute(false);
            if (isAuthenticated) {
              setRequestedView('overview');
              commitViewHistory('overview', pathnameForView('overview'), {
                replace: true,
              });
            } else {
              setInitialOrgScope('user');
              setAuthPortal('organization');
              navigateAuthHistory('login', '/login', { replace: true });
            }
          }}
        />
      </Suspense>
    );
  }

  if (!isAuthenticated) {
    const currentPath = window.location.pathname.replace(/\/+$/, '') || '/';
    const currentParams = new URLSearchParams(window.location.search);
    const isDirectTokenLink =
      currentPath === '/activate' ||
      currentPath === '/reset-password' ||
      currentParams.has('inviteToken');

    if (!splashEntered && !isDirectTokenLink) {
      return (
        <M2SplashScreen
          config={M2_REPORT_SPLASH_CONFIG}
          onEnterPortal={handleEnterPortal}
        />
      );
    }

    if (authPortal || sessionExpiredMessage) {
      return (
        <LoginView
          portal={authPortal ?? 'organization'}
          initialAccessScope={initialOrgScope}
          onOpenUserRegistration={() => {
            setIsRegisterRoute(true);
            navigateAuthHistory('register', '/register');
          }}
          onCancel={() => {
            setAuthPortal(null);
            if (window.location.pathname !== '/') {
              if (window.history.state?.__m2Kind === 'auth') {
                window.history.back();
              } else {
                navigateAuthHistory('landing', '/', { replace: true });
              }
            }
          }}
          onRefreshToSplash={handleRefreshToSplash}
        />
      );
    }
    return (
      <UnauthenticatedShell
        onOpenLogin={(scope = 'user') => {
          setInitialOrgScope(scope);
          setAuthPortal('organization');
          navigateAuthHistory('login', '/login');
        }}
        onOpenSuperAdminLogin={() => {
          setAuthPortal('super_admin');
          navigateAuthHistory('super_admin_login', '/super-admin-login');
        }}
        onRefreshToSplash={handleRefreshToSplash}
      />
    );
  }

  return (
    <>
      <AuthenticatedWorkspace
        requestedView={requestedView}
        onSyncRoute={navigateToView}
      />
      {exitHintVisible ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed left-1/2 -translate-x-1/2 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-6 z-[70] px-4 py-2 rounded-full bg-slate-900/95 text-white text-xs font-medium shadow-lg border border-white/15 whitespace-nowrap pointer-events-none"
        >
          Press back again to exit · Danna Back kuma don fita
        </div>
      ) : null}
    </>
  );
}

export default function App() {
  return (
    <PlatformProvider>
      <M2GlobalThemeProvider>
        <PlatformRouter />
      </M2GlobalThemeProvider>
    </PlatformProvider>
  );
}
