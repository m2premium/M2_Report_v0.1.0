import { ArrowRight, BarChart3, ClipboardList, ShieldCheck } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { type ModuleDefinition } from './shared/registry/moduleRegistry.ts';
import { AppShell } from './client/components/AppShell.tsx';
import { LoginView } from './client/components/LoginView.tsx';
import { ModuleCard } from './client/components/ModuleCard.tsx';
import { ErrorState, LoadingState } from './client/components/StateViews.tsx';
import {
  canRoleAccessView,
  pathnameForView,
  viewFromPathname,
  type NavViewId,
} from './client/config/navigation.ts';
import {
  PlatformProvider,
  usePlatform,
} from './client/context/PlatformContext.tsx';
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

const LANDING_PILLARS = [
  {
    number: '01',
    title: 'Validation',
    description: 'Check, correct, and verify records.',
    icon: ShieldCheck,
    cardClass:
      'bg-gradient-to-b from-amber-50/95 via-white to-white border-[5px] border-amber-500 shadow-[0_20px_45px_-8px_rgba(180,83,9,0.42)] hover:border-amber-600 hover:shadow-[0_24px_50px_-6px_rgba(180,83,9,0.52)]',
    topBarClass: 'bg-gradient-to-r from-amber-400 via-yellow-500 to-amber-600',
    iconBoxClass: 'bg-amber-100 text-amber-700 border-[3px] border-amber-400 shadow-md shadow-amber-900/20',
    numberClass: 'text-amber-700',
    titleClass: 'text-amber-950',
  },
  {
    number: '02',
    title: 'Collect',
    description: 'Capture and sync field data.',
    icon: ClipboardList,
    cardClass:
      'bg-gradient-to-b from-purple-50/95 via-white to-white border-[5px] border-purple-500 shadow-[0_20px_45px_-8px_rgba(107,33,168,0.42)] hover:border-purple-600 hover:shadow-[0_24px_50px_-6px_rgba(107,33,168,0.52)]',
    topBarClass: 'bg-gradient-to-r from-purple-500 via-violet-500 to-purple-700',
    iconBoxClass: 'bg-purple-100 text-purple-700 border-[3px] border-purple-400 shadow-md shadow-purple-900/20',
    numberClass: 'text-purple-700',
    titleClass: 'text-purple-950',
  },
  {
    number: '03',
    title: 'Report',
    description: 'Review and export structured reports.',
    icon: BarChart3,
    cardClass:
      'bg-gradient-to-b from-blue-50/95 via-white to-white border-[5px] border-blue-500 shadow-[0_20px_45px_-8px_rgba(29,78,216,0.42)] hover:border-blue-600 hover:shadow-[0_24px_50px_-6px_rgba(29,78,216,0.52)]',
    topBarClass: 'bg-gradient-to-r from-blue-500 via-sky-500 to-blue-700',
    iconBoxClass: 'bg-blue-100 text-blue-700 border-[3px] border-blue-400 shadow-md shadow-blue-900/20',
    numberClass: 'text-blue-700',
    titleClass: 'text-blue-950',
  },
] as const;

function UnauthenticatedShell({ onOpenLogin }: { onOpenLogin: () => void }) {
  const { sessionExpiredMessage } = usePlatform();

  return (
    <div className="h-dvh overflow-y-auto bg-gradient-to-br from-slate-50 via-white to-blue-50/60 text-slate-900 flex flex-col">
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b-[3px] border-blue-500 shadow-[0_6px_20px_-4px_rgba(30,58,138,0.28)] px-4 sm:px-6 py-2.5">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-6">
          <a
            href="#top"
            className="min-h-[40px] inline-flex items-center px-4 py-1.5 text-base font-extrabold tracking-tight text-white bg-blue-700 hover:bg-blue-800 border-[3px] border-blue-950/60 rounded-lg shadow-[0_8px_20px_-4px_rgba(30,58,138,0.45)] transition-all whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            M2 Report
          </a>

          <div className="shrink-0">
            <button
              type="button"
              onClick={onOpenLogin}
              className="min-h-[40px] px-5 py-1.5 text-sm font-extrabold text-white bg-blue-700 hover:bg-blue-800 border-[3px] border-blue-950/60 rounded-lg shadow-[0_8px_20px_-4px_rgba(30,58,138,0.45)] transition-all whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              Sign In
            </button>
          </div>
        </div>
      </header>

      <main
        id="top"
        className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-4 sm:py-6 flex flex-col justify-center gap-4"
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
          className="grid grid-cols-1 md:grid-cols-3 gap-3.5 sm:gap-6"
        >
          {LANDING_PILLARS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.title}
                type="button"
                onClick={onOpenLogin}
                className={`group w-full text-left cursor-pointer rounded-2xl border overflow-hidden transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${item.cardClass}`}
              >
                <div className={`h-2 w-full ${item.topBarClass}`} />
                <div className="p-4 sm:p-5 space-y-2.5 sm:space-y-3.5">
                  <div className="flex items-center justify-between gap-4">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${item.iconBoxClass}`}
                    >
                      <Icon className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <span
                      className={`text-sm font-mono font-semibold tabular-nums ${item.numberClass}`}
                    >
                      {item.number}
                    </span>
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className={`text-xl sm:text-2xl font-bold tracking-tight ${item.titleClass}`}>
                        {item.title}
                      </h2>
                      <ArrowRight
                        className={`w-5 h-5 shrink-0 transition-transform duration-200 group-hover:translate-x-1 ${item.numberClass}`}
                        aria-hidden="true"
                      />
                    </div>
                    <p className="text-xs sm:text-sm text-slate-700 leading-snug sm:leading-relaxed">
                      {item.description}
                    </p>
                  </div>
                </div>
              </button>
            );
          })}
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white px-4 sm:px-6 py-2.5 sm:py-3 text-xs text-slate-500">
        <div className="max-w-5xl mx-auto">
          <span>M2 Report</span>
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
  } = usePlatform();

  const [selectedModule, setSelectedModule] =
    useState<ModuleDefinition | null>(null);

  const handleNavigate = (view: NavViewId) => {
    setSelectedModule(null);
    onSyncRoute(view);
  };

  if (sessionLoading && !principal) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full">
          <LoadingState label="Verifying workspace session..." rows={2} />
        </div>
      </div>
    );
  }

  if (sessionError && !principal) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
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

  const isAuthorizedForView = canRoleAccessView(effectiveRole, requestedView);
  const isAdmin =
    effectiveRole === 'super_admin' || effectiveRole === 'org_admin';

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
            <div>
              <h1 className="text-2xl font-bold text-slate-900">
                {isAdmin ? 'Module Registry' : 'Assigned Modules'}
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                Select a module to inspect its workspace readiness and
                boundaries.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {(isAdmin
                ? modules
                : modules.filter((m) => m.id !== 'm2-core')
              ).map((mod) => (
                <ModuleCard
                  key={mod.id}
                  module={mod}
                  showTechnicalDetails={isAdmin}
                  onSelect={(m) => {
                    if (m.id === 'm2-validation') {
                      handleNavigate('validation');
                    } else if (m.id === 'm2-collect') {
                      handleNavigate('collect');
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
        ) : requestedView === 'activity' ? (
          <PersonalActivityView />
        ) : null}
      </Suspense>
    </AppShell>
  );
}

function PlatformRouter() {
  const { isAuthenticated, authLoading, sessionExpiredMessage } = usePlatform();

  const [showLogin, setShowLogin] = useState<boolean>(() => {
    const initial = viewFromPathname(window.location.pathname);
    const params = new URLSearchParams(window.location.search);
    return (
      window.location.pathname === '/login' ||
      initial !== null ||
      params.has('inviteToken')
    );
  });
  const [requestedView, setRequestedView] = useState<NavViewId>(
    () => viewFromPathname(window.location.pathname) ?? 'overview',
  );

  useEffect(() => {
    const onPopState = () => {
      const next = viewFromPathname(window.location.pathname);
      if (next) {
        setRequestedView(next);
      } else if (window.location.pathname === '/login') {
        setShowLogin(true);
      } else {
        setShowLogin(false);
        setRequestedView('overview');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!isAuthenticated && sessionExpiredMessage) {
      setShowLogin(true);
    }
  }, [isAuthenticated, sessionExpiredMessage]);

  const navigateToView = (view: NavViewId) => {
    setRequestedView(view);
    const nextPath = pathnameForView(view);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full">
          <LoadingState label="Initializing M2 Report..." rows={2} />
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    if (showLogin || sessionExpiredMessage) {
      return (
        <LoginView
          onCancel={() => {
            setShowLogin(false);
            if (window.location.pathname !== '/') {
              window.history.pushState(null, '', '/');
            }
          }}
        />
      );
    }
    return (
      <UnauthenticatedShell
        onOpenLogin={() => {
          setShowLogin(true);
          window.history.pushState(null, '', '/login');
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
      <PlatformRouter />
    </PlatformProvider>
  );
}
