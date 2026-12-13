import {
  Activity,
  BarChart3,
  Bell,
  Building2,
  Check,
  ChevronDown,
  ClipboardList,
  Clock,
  CreditCard,
  Download,
  FileSpreadsheet,
  FolderOpen,
  Gauge,
  HelpCircle,
  History,
  Inbox,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  MailPlus,
  MapPin,
  Menu,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  RefreshCw,
  ScrollText,
  Send,
  Settings,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  UserCircle2,
  Users,
  Wallet,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ModuleId } from '../../shared/registry/moduleRegistry.ts';
import type {
  PersonnelProfileBundle,
  WorkflowNotificationRecord,
} from '../../shared/types/tenant.ts';
import {
  getGroupedNavigationForRole,
  getNavItemById,
  getRoleDisplayLabel,
  type NavViewId,
} from '../config/navigation.ts';
import { useM2GlobalTheme } from '../context/M2GlobalThemeProvider.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';
import {
  loadWorkspaceUiPreferences,
  saveWorkspaceUiPreferences,
} from '../views/SettingsView.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';

const NAV_ICONS: Record<NavViewId, typeof LayoutDashboard> = {
  overview: LayoutDashboard,
  validation: ShieldCheck,
  collect: ClipboardList,
  analysis: BarChart3,
  reports: FileSpreadsheet,
  sync_jobs: RefreshCw,
  attendance_gps: Clock,
  skin: Palette,
  security: ShieldAlert,
  modules: Layers,
  queue: Inbox,
  my_submissions: Send,
  submission_history: History,
  files: FolderOpen,
  exports: Download,
  verification: MapPin,
  organizations: Building2,
  users: Users,
  invites: MailPlus,
  permissions: SlidersHorizontal,
  org_profile: Settings2,
  team: Gauge,
  roles: KeyRound,
  plans: CreditCard,
  billing: Wallet,
  subscription: CreditCard,
  payments: Receipt,
  audit: ScrollText,
  activity: Activity,
  notifications: Bell,
  personnel: UserCircle2,
  settings: Settings,
  help: HelpCircle,
};

function getUserInitials(
  displayName: string | null | undefined,
  loginId: string | null | undefined,
  email: string | null | undefined,
): string {
  const source = (displayName || loginId || email || 'M2').trim();
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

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
    apiClient,
    principal,
    memberships,
    activeOrganizationId,
    activeMembership,
    setActiveOrganizationId,
    effectiveRole,
    modules,
    signOutUser,
    isOnline,
    pendingOfflineCount,
    requiresReviewOfflineCount,
    isSyncingOfflineQueue,
    offlineSyncNotice,
    clearOfflineSyncNotice,
  } = usePlatform();

  const {
    isPreviewing,
    displayedTheme,
    canManageGlobalTheme,
    mutating: skinMutating,
    applyGlobalTheme,
    clearPreview,
  } = useM2GlobalTheme();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(
    () => loadWorkspaceUiPreferences(principal?.userId).compactSidebar,
  );
  const [notifPopoverOpen, setNotifPopoverOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  const [notifications, setNotifications] = useState<
    WorkflowNotificationRecord[]
  >([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(null);

  const notifPopoverRef = useRef<HTMLDivElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  const authorizedModuleIds = useMemo(() => {
    const ids = new Set<ModuleId>();
    for (const m of modules) {
      if (effectiveRole !== 'org_user' || m.authorized !== false) {
        ids.add(m.id);
      }
    }
    return ids;
  }, [modules, effectiveRole]);

  const navGroups = useMemo(
    () => getGroupedNavigationForRole(effectiveRole, authorizedModuleIds),
    [effectiveRole, authorizedModuleIds],
  );

  const currentNavItem = useMemo(
    () => getNavItemById(activeView, effectiveRole),
    [activeView, effectiveRole],
  );

  const loadHeaderNotifications = useCallback(async () => {
    if (!activeOrganizationId) {
      setNotifications([]);
      setUnreadNotifications(0);
      return;
    }
    try {
      const res = await apiClient.get<{
        items: WorkflowNotificationRecord[];
        unreadCount: number;
      }>('/org/notifications?unreadOnly=true&limit=5');
      setNotifications(res.data.items);
      setUnreadNotifications(res.data.unreadCount);
    } catch {
      // Keep header unobtrusive if notification fetch fails
    }
  }, [apiClient, activeOrganizationId]);

  useEffect(() => {
    void loadHeaderNotifications();
  }, [loadHeaderNotifications]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onNotifUpdate = () => {
      void loadHeaderNotifications();
    };
    const onPrefsUpdate = () => {
      setSidebarCollapsed(
        loadWorkspaceUiPreferences(principal?.userId).compactSidebar,
      );
    };
    window.addEventListener('m2-notifications-updated', onNotifUpdate);
    window.addEventListener('m2-workspace-prefs-updated', onPrefsUpdate);
    return () => {
      window.removeEventListener('m2-notifications-updated', onNotifUpdate);
      window.removeEventListener('m2-workspace-prefs-updated', onPrefsUpdate);
    };
  }, [loadHeaderNotifications, principal?.userId]);

  useEffect(() => {
    if (!principal?.userId) {
      setAvatarDataUrl(null);
      return;
    }
    let active = true;
    apiClient
      .get<PersonnelProfileBundle>('/personnel/me')
      .then((res) => {
        if (active) {
          setAvatarDataUrl(res.data.avatarDataUrl ?? null);
        }
      })
      .catch(() => {
        if (active) setAvatarDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [apiClient, principal?.userId, activeView]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileMenuOpen(false);
        setNotifPopoverOpen(false);
        setAccountMenuOpen(false);
      }
    };
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        notifPopoverOpen &&
        notifPopoverRef.current &&
        target &&
        !notifPopoverRef.current.contains(target)
      ) {
        setNotifPopoverOpen(false);
      }
      if (
        accountMenuOpen &&
        accountMenuRef.current &&
        target &&
        !accountMenuRef.current.contains(target)
      ) {
        setAccountMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handleClickOutside);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handleClickOutside);
    };
  }, [notifPopoverOpen, accountMenuOpen]);

  const handleSelectView = (view: NavViewId) => {
    onNavigate(view);
    setMobileMenuOpen(false);
    setNotifPopoverOpen(false);
    setAccountMenuOpen(false);
  };

  const handleToggleSidebar = () => {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    const currentPrefs = loadWorkspaceUiPreferences(principal?.userId);
    saveWorkspaceUiPreferences(principal?.userId, {
      ...currentPrefs,
      compactSidebar: next,
    });
  };

  const handleMarkNotificationRead = async (id: string) => {
    try {
      await apiClient.post(
        `/org/notifications/${encodeURIComponent(id)}/read`,
        {},
      );
      setNotifications((prev) => prev.filter((item) => item.id !== id));
      setUnreadNotifications((prev) => Math.max(0, prev - 1));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('m2-notifications-updated'));
      }
    } catch {
      // Ignore transient error
    }
  };

  const displayName =
    principal?.displayName || principal?.loginId || principal?.email || 'User';
  const initials = getUserInitials(
    principal?.displayName,
    principal?.loginId,
    principal?.email,
  );
  const totalAlertCount =
    unreadNotifications +
    (requiresReviewOfflineCount > 0 ? requiresReviewOfflineCount : 0) +
    (!isOnline && pendingOfflineCount > 0 ? 1 : 0);

  const renderSidebar = (isMobileDrawer: boolean) => {
    const collapsed = !isMobileDrawer && sidebarCollapsed;
    return (
      <div
        data-role-sidebar=""
        className="m2-gradient-sidebar flex flex-col h-full select-none"
      >
        {/* Brand Header */}
        <div
          className={`h-16 px-4 flex items-center border-b border-[var(--m2-border-subtle)] shrink-0 ${
            collapsed ? 'justify-center' : 'justify-between gap-2'
          }`}
        >
          <button
            type="button"
            onClick={() => handleSelectView('overview')}
            className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-left min-w-0 cursor-pointer"
            title="M2 Report Dashboard"
          >
            <div
              data-header-badge="true"
              className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 font-bold text-sm tracking-tight shadow-xs"
            >
              M2
            </div>
            {!collapsed ? (
              <div className="min-w-0">
                <p className="text-sm font-bold tracking-tight text-[var(--m2-navy-text)] truncate">
                  M2 Report
                </p>
                <p className="text-[11px] font-medium text-[var(--m2-navy-muted)] truncate">
                  {getRoleDisplayLabel(effectiveRole)}
                </p>
              </div>
            ) : null}
          </button>

          {isMobileDrawer ? (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {/* Organization Workspace Selector */}
        {!collapsed ? (
          <div className="px-3.5 py-3 border-b border-[var(--m2-border-subtle)] space-y-2 shrink-0">
            {memberships.length > 0 ? (
              <div>
                <label
                  htmlFor={
                    isMobileDrawer
                      ? 'mobile-workspace-org-select'
                      : 'workspace-org-select'
                  }
                  className="block text-[11px] font-semibold text-[var(--m2-navy-muted)] mb-1"
                >
                  Organization / Facility
                </label>
                <select
                  id={
                    isMobileDrawer
                      ? 'mobile-workspace-org-select'
                      : 'workspace-org-select'
                  }
                  value={activeOrganizationId ?? ''}
                  onChange={(e) =>
                    setActiveOrganizationId(e.target.value || null)
                  }
                  className="w-full min-h-[38px] px-2.5 py-1.5 text-xs font-semibold text-[var(--m2-text-primary)] bg-[var(--m2-bg-input)] border-[1.5px] border-[var(--m2-border-strong)] rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--m2-border-focus)]"
                >
                  {memberships.map((m) => (
                    <option
                      key={m.organizationId}
                      value={m.organizationId}
                      className="text-slate-900 bg-white"
                    >
                      {m.organizationName}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p className="text-xs font-medium text-[var(--m2-navy-muted)]">
                {effectiveRole === 'super_admin'
                  ? 'Platform Governance Scope'
                  : 'No organization assigned'}
              </p>
            )}
          </div>
        ) : null}

        {/* Vertical Module Navigation */}
        <nav
          aria-label="Workspace navigation"
          className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5"
        >
          {navGroups.map((group) => (
            <div key={group.id} className="space-y-1.5">
              {!collapsed ? (
                <p className="px-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-[var(--m2-navy-muted)]">
                  {group.title}
                </p>
              ) : null}
              <div className="space-y-1.5">
                {group.items.map((item) => {
                  const Icon = NAV_ICONS[item.id] ?? LayoutDashboard;
                  const isActive = item.id === activeView;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectView(item.id)}
                      aria-current={isActive ? 'page' : undefined}
                      data-role-nav-active={isActive ? 'true' : undefined}
                      title={collapsed ? item.label : undefined}
                      className={`w-full min-h-[44px] px-3 py-2 rounded-lg text-sm transition-colors flex items-center ${
                        collapsed ? 'justify-center' : 'justify-between gap-2.5'
                      } whitespace-nowrap cursor-pointer ${
                        isActive ? 'font-semibold' : 'font-medium'
                      }`}
                    >
                      <span
                        className={`flex items-center ${
                          collapsed ? 'justify-center' : 'gap-2.5 min-w-0'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                        {!collapsed ? (
                          <span className="truncate">{item.label}</span>
                        ) : null}
                      </span>

                      {!collapsed &&
                      item.id === 'notifications' &&
                      totalAlertCount > 0 ? (
                        <span
                          data-badge="true"
                          className="px-1.5 py-0.5 text-[11px] font-mono tabular-nums font-semibold border rounded"
                        >
                          {totalAlertCount}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Sidebar User Footer */}
        <div className="p-3 border-t border-[var(--m2-border-subtle)] shrink-0">
          {collapsed ? (
            <button
              type="button"
              onClick={() => handleSelectView('personnel')}
              title={`${displayName} — Open User Profile`}
              className="w-full min-h-[44px] flex items-center justify-center rounded-lg cursor-pointer"
            >
              {avatarDataUrl ? (
                <img
                  src={avatarDataUrl}
                  alt={displayName}
                  className="w-8 h-8 rounded-full object-cover border border-[var(--m2-border-strong)]"
                />
              ) : (
                <span
                  data-badge="true"
                  className="w-8 h-8 rounded-full border text-xs font-bold flex items-center justify-center"
                >
                  {initials}
                </span>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleSelectView('personnel')}
              className="w-full text-left p-2 rounded-lg flex items-center gap-2.5 transition-colors cursor-pointer"
            >
              {avatarDataUrl ? (
                <img
                  src={avatarDataUrl}
                  alt={displayName}
                  className="w-9 h-9 rounded-full object-cover border border-[var(--m2-border-strong)] shrink-0"
                />
              ) : (
                <span
                  data-badge="true"
                  className="w-9 h-9 rounded-full border text-xs font-bold flex items-center justify-center shrink-0"
                >
                  {initials}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold truncate">
                  {displayName}
                </p>
                <p className="text-[11px] font-mono opacity-85 truncate">
                  {principal?.assignedUid || principal?.loginId || principal?.email}
                </p>
              </div>
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      data-role-theme={effectiveRole}
      className="m2-app-canvas h-dvh overflow-hidden bg-[var(--m2-bg-app)] text-[var(--m2-text-primary)] flex"
    >
      {/* Desktop Collapsible Sidebar */}
      <aside
        className={`hidden lg:block shrink-0 h-full transition-all duration-200 ${
          sidebarCollapsed ? 'w-[76px]' : 'w-64'
        }`}
      >
        {renderSidebar(false)}
      </aside>

      {/* Mobile & Tablet Slide-over Navigation Drawer */}
      {mobileMenuOpen ? (
        <div
          className="fixed inset-0 z-50 lg:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-72 max-w-[85vw] h-full shadow-xl z-10 flex flex-col">
            {renderSidebar(true)}
          </div>
        </div>
      ) : null}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Global Blue-to-White Gradient Top Header */}
        <header
          data-role-header=""
          className="m2-gradient-header shrink-0 z-30 h-16 border-b-[1.5px] px-3 sm:px-6 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden min-h-[44px] min-w-[44px] -ml-1 flex items-center justify-center rounded-lg"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={handleToggleSidebar}
              aria-label={
                sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'
              }
              className="hidden lg:inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg cursor-pointer"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="w-4 h-4" aria-hidden="true" />
              )}
            </button>

            <div className="flex items-center gap-2.5 min-w-0">
              <div
                data-header-badge="true"
                className="lg:hidden w-8 h-8 rounded-lg border text-xs font-bold flex items-center justify-center shrink-0"
              >
                M2
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm min-w-0">
                  <span className="font-bold text-[var(--m2-navy-text)] truncate">
                    Welcome, {displayName}
                  </span>
                  <span className="hidden sm:inline text-[var(--m2-navy-muted)] opacity-65" aria-hidden="true">
                    /
                  </span>
                  <span className="hidden sm:inline text-xs font-semibold text-[var(--m2-navy-muted)] truncate">
                    {currentNavItem.label}
                  </span>
                </div>
                <p className="text-[11px] font-medium text-[var(--m2-navy-muted)] truncate">
                  {activeMembership
                    ? `${activeMembership.organizationName} (${activeMembership.organizationCode})`
                    : 'M2 Report Workspace'}
                  {principal?.assignedUid ? ` · ${principal.assignedUid}` : ''}
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            {/* Sync / Connectivity Shortcut */}
            <button
              type="button"
              onClick={() => handleSelectView('sync_jobs')}
              title={
                isOnline
                  ? 'Connected — Open Synchronization & Background Jobs'
                  : 'Offline — Open Offline Sync Queue'
              }
              className="min-h-[38px] hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isSyncingOfflineQueue ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : isOnline ? (
                <Wifi className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="tabular-nums">
                {!isOnline
                  ? pendingOfflineCount > 0
                    ? `Offline (${pendingOfflineCount})`
                    : 'Offline'
                  : isSyncingOfflineQueue
                    ? 'Syncing...'
                    : pendingOfflineCount + requiresReviewOfflineCount > 0
                      ? `Sync (${pendingOfflineCount + requiresReviewOfflineCount})`
                      : 'Online'}
              </span>
            </button>

            <PWAInstallButton />

            {/* Functional Notification Bell & Popover */}
            <div className="relative" ref={notifPopoverRef}>
              <button
                type="button"
                onClick={() => {
                  setAccountMenuOpen(false);
                  setNotifPopoverOpen((prev) => !prev);
                }}
                aria-label="Open notifications"
                aria-expanded={notifPopoverOpen}
                className="relative min-h-[42px] min-w-[42px] flex items-center justify-center rounded-lg cursor-pointer"
              >
                <Bell className="w-4 h-4" aria-hidden="true" />
                {totalAlertCount > 0 ? (
                  <span
                    data-badge="true"
                    className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full border text-[10px] font-mono tabular-nums font-bold flex items-center justify-center shadow-xs"
                  >
                    {totalAlertCount > 99 ? '99+' : totalAlertCount}
                  </span>
                ) : null}
              </button>

              {notifPopoverOpen ? (
                <div
                  role="region"
                  aria-label="Notifications preview"
                  className="m2-blue-card absolute right-0 mt-2 w-80 sm:w-96 bg-white text-slate-900 border-[1.5px] rounded-xl z-40 overflow-hidden"
                >
                  <div className="m2-gradient-section-header px-4 py-3 flex items-center justify-between gap-2">
                    <span className="text-xs font-bold">
                      Notifications
                    </span>
                    <button
                      type="button"
                      onClick={() => handleSelectView('notifications')}
                      className="px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer"
                    >
                      View all
                    </button>
                  </div>

                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                    {!isOnline || pendingOfflineCount > 0 ? (
                      <div className="px-4 py-3 bg-amber-50/70 text-xs text-amber-950 flex items-center justify-between gap-2">
                        <span className="tabular-nums">
                          {!isOnline
                            ? 'Offline mode active.'
                            : `${pendingOfflineCount} offline draft(s) queued.`}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleSelectView('sync_jobs')}
                          className="px-2.5 py-1 rounded-md text-xs font-semibold shrink-0 cursor-pointer"
                        >
                          Sync
                        </button>
                      </div>
                    ) : null}

                    {notifications.length === 0 ? (
                      <p className="p-4 text-xs text-slate-500">
                        No unread workflow notifications.
                      </p>
                    ) : (
                      notifications.map((n) => (
                        <div
                          key={n.id}
                          className="px-4 py-3 text-xs space-y-1.5 hover:bg-blue-50/40"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="font-semibold text-slate-900">
                              {n.title}
                            </p>
                            <button
                              type="button"
                              onClick={() =>
                                void handleMarkNotificationRead(n.id)
                              }
                              className="px-2 py-0.5 rounded-md text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                            >
                              <Check className="w-3 h-3" aria-hidden="true" />
                              Read
                            </button>
                          </div>
                          <p className="text-slate-600 line-clamp-2">
                            {n.message}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : null}
            </div>

            {/* User Profile / Account Dropdown Menu */}
            <div className="relative" ref={accountMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setNotifPopoverOpen(false);
                  setAccountMenuOpen((prev) => !prev);
                }}
                aria-expanded={accountMenuOpen}
                aria-label="Open account menu"
                className="min-h-[42px] pl-1.5 pr-2.5 py-1 rounded-lg flex items-center gap-2 cursor-pointer"
              >
                {avatarDataUrl ? (
                  <img
                    src={avatarDataUrl}
                    alt={displayName}
                    className="w-7 h-7 rounded-full object-cover border border-[var(--m2-border-strong)] shrink-0"
                  />
                ) : (
                  <span
                    data-badge="true"
                    className="w-7 h-7 rounded-full border text-[11px] font-bold flex items-center justify-center shrink-0"
                  >
                    {initials}
                  </span>
                )}
                <div className="hidden sm:block text-left max-w-[130px]">
                  <p className="text-xs font-semibold truncate leading-tight">
                    {displayName}
                  </p>
                  <p className="text-[10px] opacity-85 truncate leading-tight">
                    {getRoleDisplayLabel(effectiveRole)}
                  </p>
                </div>
                <ChevronDown
                  className="w-3.5 h-3.5 shrink-0"
                  aria-hidden="true"
                />
              </button>

              {accountMenuOpen ? (
                <div
                  role="menu"
                  aria-label="Account menu"
                  className="m2-blue-card absolute right-0 mt-2 w-64 bg-white text-slate-900 border-[1.5px] rounded-xl z-40 overflow-hidden text-xs"
                >
                  <div className="m2-gradient-section-header px-3.5 py-2.5">
                    <p className="font-bold truncate">
                      {displayName}
                    </p>
                    <p className="opacity-85 truncate mt-0.5 text-[11px]">
                      {principal?.email}
                    </p>
                    {principal?.assignedUid ? (
                      <p className="font-mono text-[11px] font-semibold mt-0.5">
                        {principal.assignedUid}
                      </p>
                    ) : null}
                  </div>

                  <div className="p-2 space-y-1.5">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => handleSelectView('personnel')}
                      className="w-full px-3 py-2 text-left rounded-lg font-medium flex items-center gap-2.5 cursor-pointer"
                    >
                      <UserCircle2 className="w-4 h-4" aria-hidden="true" />
                      <span>User Profile</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => handleSelectView('activity')}
                      className="w-full px-3 py-2 text-left rounded-lg font-medium flex items-center gap-2.5 cursor-pointer"
                    >
                      <Activity className="w-4 h-4" aria-hidden="true" />
                      <span>My Activities</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => handleSelectView('settings')}
                      className="w-full px-3 py-2 text-left rounded-lg font-medium flex items-center gap-2.5 cursor-pointer"
                    >
                      <Settings className="w-4 h-4" aria-hidden="true" />
                      <span>Settings</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => handleSelectView('help')}
                      className="w-full px-3 py-2 text-left rounded-lg font-medium flex items-center gap-2.5 cursor-pointer"
                    >
                      <HelpCircle className="w-4 h-4" aria-hidden="true" />
                      <span>Help &amp; Support</span>
                    </button>

                    <div className="my-1 border-t border-blue-200" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void signOutUser()}
                      className="w-full px-3 py-2 text-left rounded-lg font-semibold flex items-center gap-2.5 cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" aria-hidden="true" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Direct Logout Button on Desktop */}
            <button
              type="button"
              onClick={() => void signOutUser()}
              className="hidden lg:inline-flex min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Logout</span>
            </button>
          </div>
        </header>

        {!isOnline ? (
          <div
            role="status"
            className="shrink-0 bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2 text-xs font-medium text-amber-900 flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 min-w-0">
              <WifiOff
                className="w-4 h-4 text-amber-700 shrink-0"
                aria-hidden="true"
              />
              <span>
                Offline Mode — Cached forms and local drafts remain protected locally and will queue for sync when reconnected.
              </span>
            </div>
            {pendingOfflineCount > 0 ? (
              <button
                type="button"
                data-role-plain="true"
                onClick={() => handleSelectView('sync_jobs')}
                className="px-2.5 py-1 rounded bg-amber-100 hover:bg-amber-200 text-amber-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                Queue ({pendingOfflineCount})
              </button>
            ) : null}
          </div>
        ) : offlineSyncNotice ? (
          <div
            role="status"
            className="shrink-0 bg-emerald-50 border-b border-emerald-200 px-4 sm:px-6 py-2 text-xs font-medium text-emerald-900 flex items-center justify-between gap-3"
          >
            <span>{offlineSyncNotice}</span>
            <button
              type="button"
              data-role-plain="true"
              onClick={clearOfflineSyncNotice}
              aria-label="Dismiss sync notification"
              className="p-1 text-emerald-800 hover:text-emerald-950 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {isPreviewing ? (
          <div
            role="status"
            className="shrink-0 bg-[var(--m2-accent-soft)] border-b border-[var(--m2-border-strong)] px-4 sm:px-6 py-2 text-xs font-medium text-[var(--m2-text-primary)] flex flex-wrap items-center justify-between gap-2.5"
          >
            <span>
              Live Preview active: <strong>{displayedTheme.name}</strong> (only visible in your session until applied globally).
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {canManageGlobalTheme ? (
                <button
                  type="button"
                  onClick={() => void applyGlobalTheme(displayedTheme.id)}
                  disabled={skinMutating}
                  className="px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap cursor-pointer"
                >
                  {skinMutating ? 'Applying...' : 'Apply Globally'}
                </button>
              ) : null}
              <button
                type="button"
                onClick={clearPreview}
                disabled={skinMutating}
                className="px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap cursor-pointer"
              >
                Exit Preview
              </button>
            </div>
          </div>
        ) : null}

        <div className="flex-1 overflow-y-auto">
          <main className="px-4 sm:px-6 lg:px-8 py-6 sm:py-8 max-w-7xl w-full mx-auto">
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
