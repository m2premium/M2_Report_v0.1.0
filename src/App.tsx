import { ArrowRight, BarChart3, ClipboardList, ShieldCheck } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { type ModuleDefinition } from './shared/registry/moduleRegistry.ts';
import { AnchoredTiltButton } from './client/components/AnchoredTiltButton.tsx';
import { AppShell } from './client/components/AppShell.tsx';
import { ChangePasswordGate } from './client/components/ChangePasswordGate.tsx';
import { LoginView, type LoginPortal } from './client/components/LoginView.tsx';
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
const AttendanceGpsView = lazy(
  () => import('./client/views/AttendanceGpsView.tsx'),
);
const VerificationView = lazy(
  () => import('./client/views/VerificationView.tsx'),
);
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

const LANDING_PILLARS = [
  {
    title: 'Validation',
    description: 'Verify and fix records.',
    icon: ShieldCheck,
    topBarClass: 'bg-[image:var(--m2-grad-surface)]',
    cardClass:
      'm2-blue-card border-[var(--m2-border-subtle)] hover:border-[var(--m2-border-strong)]',
    iconClass:
      'bg-[var(--m2-accent-soft)] border-[var(--m2-border-strong)] text-[var(--m2-text-accent)]',
    arrowClass: 'text-[var(--m2-text-accent)]',
  },
  {
    title: 'Collect',
    description: 'Capture field data.',
    icon: ClipboardList,
    topBarClass: 'bg-[image:var(--m2-grad-surface)]',
    cardClass:
      'm2-blue-card border-[var(--m2-border-subtle)] hover:border-[var(--m2-border-strong)]',
    iconClass:
      'bg-[var(--m2-accent-soft)] border-[var(--m2-border-strong)] text-[var(--m2-text-accent)]',
    arrowClass: 'text-[var(--m2-text-accent)]',
  },
  {
    title: 'Report',
    description: 'Review and export reports.',
    icon: BarChart3,
    topBarClass: 'bg-[image:var(--m2-grad-surface)]',
    cardClass:
      'm2-blue-card border-[var(--m2-border-subtle)] hover:border-[var(--m2-border-strong)]',
    iconClass:
      'bg-[var(--m2-accent-soft)] border-[var(--m2-border-strong)] text-[var(--m2-text-accent)]',
    arrowClass: 'text-[var(--m2-text-accent)]',
  },
] as const;

function UnauthenticatedShell({
  onOpenLogin,
  onOpenSuperAdminLogin,
}: {
  onOpenLogin: (initialScope?: 'team_admin' | 'user') => void;
  onOpenSuperAdminLogin: () => void;
}) {
  const { sessionExpiredMessage } = usePlatform();

  return (
    <div className="m2-app-canvas h-dvh overflow-y-auto bg-[var(--m2-bg-app)] text-[var(--m2-text-primary)] flex flex-col">
      <header className="m2-gradient-header sticky top-0 z-30 border-b-[1.5px]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-6">
          <a
            href="#top"
            className="inline-flex items-center gap-2.5 text-base font-bold tracking-tight text-[var(--m2-navy-text)] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--m2-border-focus)]"
          >
            <span
              data-header-badge="true"
              className="w-7 h-7 rounded-lg border text-xs font-bold flex items-center justify-center shrink-0"
            >
              M2
            </span>
            <span>M2 Report</span>
          </a>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => onOpenLogin('user')}
              className="m2-tactile-btn min-h-[40px] px-5 py-1.5 text-sm font-semibold rounded-lg whitespace-nowrap shrink-0"
            >
              Sign In
            </button>
          </div>
        </div>
      </header>

      <main
        id="top"
        className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 flex flex-col justify-center gap-4"
      >
        <h1 className="sr-only">M2 Report</h1>
        {sessionExpiredMessage ? (
          <div className="max-w-2xl">
            <ErrorState
              title="Session expired"
              message={sessionExpiredMessage}
            />
          </div>
        ) : null}

        <section
          aria-label="Core capabilities"
          className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5"
        >
          {LANDING_PILLARS.map((item) => {
            const Icon = item.icon;
            return (
              <AnchoredTiltButton
                key={item.title}
                type="button"
                data-card-surface="true"
                onClick={() =>
                  onOpenLogin(item.title === 'Collect' ? 'team_admin' : 'user')
                }
                className={`group w-full text-left cursor-pointer rounded-2xl overflow-hidden bg-white border-[1.5px] transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--m2-border-focus)] ${item.cardClass}`}
              >
                <div className={`h-1.5 w-full ${item.topBarClass}`} aria-hidden="true" />
                <div className="p-5 sm:p-6 space-y-3">
                  <div
                    className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${item.iconClass}`}
                  >
                    <Icon className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
                        {item.title}
                      </h2>
                      <ArrowRight
                        className={`w-4 h-4 shrink-0 transition-transform duration-200 group-hover:translate-x-1 ${item.arrowClass}`}
                        aria-hidden="true"
                      />
                    </div>
                    <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                      {item.description}
                    </p>
                  </div>
                </div>
              </AnchoredTiltButton>
            );
          })}
        </section>
      </main>

      <footer className="border-t border-[var(--m2-border-subtle)] bg-white/95 px-4 sm:px-6 py-3.5 text-xs text-slate-600 shadow-[var(--m2-shadow-card)]">
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => onOpenLogin('user')}
              className="m2-tactile-btn min-h-[38px] px-4 py-1.5 text-xs sm:text-sm font-semibold rounded-lg cursor-pointer whitespace-nowrap"
            >
              User Login
            </button>
            <button
              type="button"
              onClick={() => onOpenLogin('team_admin')}
              className="m2-tactile-btn min-h-[38px] px-4 py-1.5 text-xs sm:text-sm font-semibold rounded-lg cursor-pointer whitespace-nowrap"
            >
              Team Admin Login
            </button>
          </div>
          <button
            type="button"
            onClick={onOpenSuperAdminLogin}
            className="m2-tactile-btn min-h-[38px] px-4 py-1.5 text-xs sm:text-sm font-semibold rounded-lg cursor-pointer whitespace-nowrap"
          >
            M2 Report Super Admin
          </button>
        </div>
      </footer>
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

  const isSuperAdmin = effectiveRole === 'super_admin';
  const visibleModulesList = isSuperAdmin
    ? modules
    : effectiveRole === 'org_admin'
      ? modules.filter((m) => m.id !== 'm2-core')
      : modules.filter((m) => m.id !== 'm2-core' && m.authorized !== false);

  const authorizedModuleIds = new Set(visibleModulesList.map((m) => m.id));
  const requestedNavItem = getNavItemById(requestedView, effectiveRole);
  const isModuleAuthorized =
    effectiveRole !== 'org_user' ||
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
                      : selectedModule.id === 'm2-reporting'
                        ? () => handleNavigate('reports')
                        : selectedModule.id === 'm2-sync-jobs'
                          ? () => handleNavigate('sync_jobs')
                          : selectedModule.id === 'm2-attendance-gps'
                            ? () => handleNavigate('attendance_gps')
                            : selectedModule.id === 'm2-skin'
                              ? () => handleNavigate('skin')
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
              } else if (mod.id === 'm2-reporting') {
                handleNavigate('reports');
              } else if (mod.id === 'm2-sync-jobs') {
                handleNavigate('sync_jobs');
              } else if (mod.id === 'm2-attendance-gps') {
                handleNavigate('attendance_gps');
              } else if (mod.id === 'm2-skin') {
                handleNavigate('skin');
              } else {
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
                    } else if (m.id === 'm2-reporting') {
                      handleNavigate('reports');
                    } else if (m.id === 'm2-sync-jobs') {
                      handleNavigate('sync_jobs');
                    } else if (m.id === 'm2-attendance-gps') {
                      handleNavigate('attendance_gps');
                    } else if (m.id === 'm2-skin') {
                      handleNavigate('skin');
                    } else {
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
            <OrgBillingView mode="plans" />
          )
        ) : requestedView === 'billing' ? (
          <AdminBillingView mode="billing" />
        ) : requestedView === 'payments' ? (
          effectiveRole === 'super_admin' ? (
            <AdminBillingView mode="payments" />
          ) : (
            <OrgBillingView mode="payments" />
          )
        ) : requestedView === 'subscription' ? (
          <OrgBillingView mode="subscription" />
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
        ) : requestedView === 'reports' ? (
          <ReportingView />
        ) : requestedView === 'sync_jobs' ? (
          <SyncJobsView onNavigate={handleNavigate} />
        ) : requestedView === 'attendance_gps' ? (
          <AttendanceGpsView />
        ) : requestedView === 'skin' ? (
          <M2SkinView />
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
        ) : requestedView === 'verification' ? (
          <VerificationView />
        ) : requestedView === 'personnel' ? (
          <PersonnelCredentialsView />
        ) : requestedView === 'activity' ? (
          <PersonalActivityView />
        ) : requestedView === 'notifications' ? (
          <NotificationsView onNavigate={handleNavigate} />
        ) : requestedView === 'settings' ? (
          <SettingsView onNavigate={handleNavigate} />
        ) : requestedView === 'help' ? (
          <HelpSupportView onNavigate={handleNavigate} />
        ) : null}
      </Suspense>
    </AppShell>
  );
}

function PlatformRouter() {
  const { isAuthenticated, authLoading, sessionExpiredMessage } = usePlatform();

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

  useEffect(() => {
    const onPopState = () => {
      const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
      if (pathname === '/super-admin-login') {
        setAuthPortal('super_admin');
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
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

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
        p === '/reset-password'
      ) {
        setRequestedView('overview');
      }
    }
  }, [isAuthenticated, sessionExpiredMessage]);

  useEffect(() => {
    if (isAuthenticated) {
      const p = window.location.pathname.replace(/\/+$/, '') || '/';
      if (
        p === '/' ||
        p === '/login' ||
        p === '/super-admin-login' ||
        p === '/activate' ||
        p === '/reset-password'
      ) {
        setRequestedView('overview');
        window.history.replaceState(null, '', pathnameForView('overview'));
      }
    }
  }, [isAuthenticated]);

  const navigateToView = (view: NavViewId) => {
    setRequestedView(view);
    const nextPath = pathnameForView(view);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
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

  if (!isAuthenticated) {
    if (authPortal || sessionExpiredMessage) {
      return (
        <LoginView
          portal={authPortal ?? 'organization'}
          initialAccessScope={initialOrgScope}
          onCancel={() => {
            setAuthPortal(null);
            if (window.location.pathname !== '/') {
              window.history.pushState(null, '', '/');
            }
          }}
        />
      );
    }
    return (
      <UnauthenticatedShell
        onOpenLogin={(scope = 'user') => {
          setInitialOrgScope(scope);
          setAuthPortal('organization');
          window.history.pushState(null, '', '/login');
        }}
        onOpenSuperAdminLogin={() => {
          setAuthPortal('super_admin');
          window.history.pushState(null, '', '/super-admin-login');
        }}
      />
    );
  }

  return (
    <AuthenticatedWorkspace
      requestedView={requestedView}
      onSyncRoute={navigateToView}
    />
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
