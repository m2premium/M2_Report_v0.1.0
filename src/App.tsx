import { lazy, Suspense, useEffect, useState } from 'react';
import {
  getAuthoritativeModules,
  type ModuleDefinition,
} from './shared/registry/moduleRegistry.ts';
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

function UnauthenticatedShell({ onOpenLogin }: { onOpenLogin: () => void }) {
  const { modules, sessionExpiredMessage } = usePlatform();
  const displayModules = (
    modules.length > 0 ? modules : getAuthoritativeModules()
  ).filter((m) => m.id !== 'm2-core');

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200 px-6 py-3.5">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-8">
          <a
            href="#top"
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            M2 Report
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600"
          >
            <a
              href="#modules"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Modules
            </a>
            <a
              href="#architecture"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Architecture
            </a>
            <a
              href="#security"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Security
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={onOpenLogin}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              Sign In
            </button>
          </div>
        </div>
      </header>

      <main
        id="top"
        className="flex-1 max-w-6xl w-full mx-auto px-6 py-12 sm:py-16 space-y-16"
      >
        <section className="max-w-3xl space-y-5">
          <p className="text-sm font-medium text-blue-800">
            Multi-Tenant Data Platform Foundation
          </p>
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-slate-900 leading-tight">
            Unified validation, collection, and analysis for structured
            operations.
          </h1>
          <p className="text-base sm:text-lg text-slate-600 leading-relaxed">
            M2 Report provides isolated organization workspaces, role-based
            governance, and modular workflows designed for desktop browsers,
            tablets, and mobile devices.
          </p>

          {sessionExpiredMessage ? (
            <ErrorState
              title="Session expired"
              message={sessionExpiredMessage}
            />
          ) : null}

          <div className="pt-2">
            <button
              type="button"
              onClick={onOpenLogin}
              className="min-h-[44px] px-6 py-3 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              Sign In to Workspace
            </button>
          </div>
        </section>

        <section id="modules" className="space-y-5">
          <div className="border-b border-slate-200 pb-3">
            <h2 className="text-xl font-semibold text-slate-900">
              Core Platform Modules
            </h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {displayModules.map((mod) => (
              <ModuleCard key={mod.id} module={mod} />
            ))}
          </div>
        </section>

        <section
          id="architecture"
          className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-slate-200"
        >
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-2">
            <h3 className="text-base font-semibold text-slate-900">
              Multi-Tenant Isolation
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Every organization workspace enforces server-verified membership
              checks, isolated data boundaries, and explicit role permissions for
              Super Admins, Organization Admins, and Organization Users.
            </p>
          </div>

          <div
            id="security"
            className="bg-white border border-slate-200 rounded-xl p-6 space-y-2"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Protected Role Access
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Role-scoped navigation, password hashing, lockout protections, and
              auditable sessions keep administrative and organization workflows
              strictly separated.
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white px-6 py-5 text-xs text-slate-500">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>M2 Report</span>
          <span>Multi-Tenant Organization Governance</span>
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
          />
        ) : requestedView === 'overview' ? (
          <OverviewView
            onSelectModule={(mod) => setSelectedModule(mod)}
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
                  onSelect={(m) => setSelectedModule(m)}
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
