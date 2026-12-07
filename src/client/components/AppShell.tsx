import { Menu, WifiOff, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import {
  getNavigationForRole,
  getRoleDisplayLabel,
  type NavViewId,
} from '../config/navigation.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import { useOnlineStatus } from '../lib/useOnlineStatus.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

export function AppShell({
  activeView,
  onNavigate,
  children,
}: {
  activeView: NavViewId;
  onNavigate: (view: NavViewId) => void;
  children: ReactNode;
}) {
  const {
    principal,
    memberships,
    activeOrganizationId,
    setActiveOrganizationId,
    effectiveRole,
    signOutUser,
  } = usePlatform();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const isOnline = useOnlineStatus();

  const navItems = getNavigationForRole(effectiveRole);
  const currentNavItem =
    navItems.find((item) => item.id === activeView) ?? navItems[0];

  useEffect(() => {
    if (!mobileMenuOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen]);

  const handleSelectView = (view: NavViewId) => {
    onNavigate(view);
    setMobileMenuOpen(false);
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200 overflow-y-auto">
      <div className="h-14 px-5 flex items-center border-b border-slate-200">
        <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
          M2 Report
        </span>
      </div>

      <div className="px-4 py-4 border-b border-slate-100 space-y-3">
        <div>
          <p className="text-xs font-medium text-slate-500">Signed in role</p>
          <p className="mt-0.5 text-sm font-semibold text-slate-900">
            {getRoleDisplayLabel(effectiveRole)}
          </p>
        </div>

        {memberships.length > 0 ? (
          <div>
            <label
              htmlFor="workspace-org-select"
              className="block text-xs font-medium text-slate-500 mb-1"
            >
              Organization workspace
            </label>
            <select
              id="workspace-org-select"
              value={activeOrganizationId ?? ''}
              onChange={(e) =>
                setActiveOrganizationId(e.target.value || null)
              }
              className="w-full min-h-[40px] px-3 py-1.5 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
            >
              {memberships.map((m) => (
                <option key={m.organizationId} value={m.organizationId}>
                  {m.organizationName}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            No organization assigned yet
          </p>
        )}
      </div>

      <nav aria-label="Workspace navigation" className="flex-1 p-3 space-y-1">
        {navItems.map((item) => {
          const isActive = item.id === activeView;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectView(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full text-left px-3.5 py-2.5 min-h-[44px] rounded-lg text-sm transition-colors flex items-center justify-between whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                isActive
                  ? 'bg-blue-50 text-blue-800 font-semibold'
                  : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900 font-medium'
              }`}
            >
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-200">
        <p className="text-xs font-medium text-slate-900 truncate">
          {principal?.displayName || principal?.email}
        </p>
        <p className="text-xs text-slate-500 truncate mt-0.5">
          {principal?.email}
        </p>
      </div>
    </div>
  );

  return (
    <div className="h-dvh overflow-hidden bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 h-full">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen ? (
        <div
          className="fixed inset-0 z-50 lg:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-72 max-w-[85vw] h-full bg-white shadow-xl z-10 flex flex-col">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="absolute top-2.5 right-3 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-700"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
            {sidebarContent}
          </div>
        </div>
      ) : null}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        <header className="shrink-0 z-30 h-14 bg-white border-b-2 border-slate-300 shadow-xs px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-700"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="font-semibold text-slate-900 whitespace-nowrap lg:hidden">
                M2 Report
              </span>
              <span className="text-slate-400 lg:hidden" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-slate-700 truncate">
                {currentNavItem?.label ?? 'Overview'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => void signOutUser()}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 hover:text-slate-900 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              Sign Out
            </button>
          </div>
        </header>

        {!isOnline ? (
          <div
            role="status"
            className="shrink-0 bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2 text-xs font-medium text-amber-900 flex items-center gap-2"
          >
            <WifiOff className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
            <span>
              Offline Mode — Cached forms and local drafts remain available and will queue for sync when reconnected.
            </span>
          </div>
        ) : null}

        <div className="flex-1 overflow-y-auto">
          <main className="px-4 sm:px-6 lg:px-8 py-6 sm:py-8 max-w-6xl w-full mx-auto">
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
