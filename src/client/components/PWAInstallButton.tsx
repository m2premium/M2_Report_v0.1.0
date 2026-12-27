import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Info,
  Laptop,
  Loader2,
  PlusSquare,
  RefreshCw,
  Share,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tablet,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  getInstallStateDisplayLabel,
  type AppInstallState,
  type InstallPlatformId,
} from '../../shared/utils/appInstall.ts';
import {
  usePWAInstall,
  type PWAReadinessCheckResult,
} from '../lib/usePWAInstall.ts';

interface PlatformOption {
  readonly id: InstallPlatformId;
  readonly title: string;
  readonly subtitle: string;
  readonly browsers: string;
  readonly Icon: typeof Smartphone;
}

const PLATFORM_OPTIONS: readonly PlatformOption[] = [
  {
    id: 'android',
    title: 'Android',
    subtitle: 'Phone & Tablet',
    browsers: 'Chrome, Edge, Samsung Internet',
    Icon: Smartphone,
  },
  {
    id: 'ios',
    title: 'iPhone / iPad',
    subtitle: 'iOS & iPadOS',
    browsers: 'Safari (Add to Home Screen)',
    Icon: Tablet,
  },
  {
    id: 'desktop',
    title: 'Computer',
    subtitle: 'Windows, macOS & Linux',
    browsers: 'Chrome, Edge, Brave',
    Icon: Laptop,
  },
];

function stateBadgeTone(state: AppInstallState): string {
  switch (state) {
    case 'UPDATE_AVAILABLE':
      return 'bg-amber-100 text-amber-950 border-amber-300';
    case 'INSTALLED':
    case 'UP_TO_DATE':
      return 'bg-emerald-100 text-emerald-950 border-emerald-300';
    case 'INSTALL_AVAILABLE':
      return 'bg-blue-100 text-blue-950 border-blue-300';
    case 'INSTALLING':
      return 'bg-sky-100 text-sky-950 border-sky-300';
    case 'INSTALLATION_FAILED':
    case 'PLATFORM_NOT_SUPPORTED':
      return 'bg-red-100 text-red-950 border-red-300';
    default:
      return 'bg-slate-100 text-slate-800 border-slate-300';
  }
}

function downloadWindowsShortcutFile(appName: string, appUrl: string): void {
  const safeUrl = appUrl.replace(/[\r\n]/g, '');
  const safeFile = appName.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'App';
  const content = `[InternetShortcut]\r\nURL=${safeUrl}\r\nIconIndex=0\r\n`;
  const blob = new Blob([content], { type: 'application/internet-shortcut' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `${safeFile}.url`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(objectUrl);
}

export function PWAInstallButton({
  variant = 'sidebar',
  collapsed = false,
}: {
  variant?: 'sidebar' | 'bottom-nav' | 'header';
  collapsed?: boolean;
}) {
  const {
    appName,
    canInstall,
    isInstalled,
    isInstalling,
    installError,
    isSecureContext,
    detectedPlatform,
    desktopOs,
    detectedPlatformLabel,
    installState,
    currentVersion,
    latestVersion,
    releaseNotes,
    manifestIntegrityOk,
    platformAvailability,
    hasUpdate,
    showUpdateBadge,
    isCheckingUpdate,
    isApplyingUpdate,
    promptInstall,
    checkForUpdate,
    acknowledgeUpdate,
    applyUpdate,
    hasUnsavedWork,
  } = usePWAInstall();

  const [open, setOpen] = useState(false);
  const [selectedPlatform, setSelectedPlatform] =
    useState<InstallPlatformId | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [readiness, setReadiness] = useState<PWAReadinessCheckResult | null>(
    null,
  );
  const [installMessage, setInstallMessage] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [confirmUnsavedReload, setConfirmUnsavedReload] = useState(false);

  const closeModal = useCallback(() => {
    setOpen(false);
    setSelectedPlatform(null);
    setPreparing(false);
    setProgress(0);
    setInstallMessage(null);
    setCopiedLink(false);
    setConfirmUnsavedReload(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, closeModal]);

  const handleSelectPlatform = async (platformId: InstallPlatformId) => {
    setSelectedPlatform(platformId);
    setInstallMessage(null);
    setCopiedLink(false);
    setReadiness(null);
    setPreparing(true);
    setProgress(25);

    const stepTimer = window.setTimeout(() => setProgress(65), 180);
    const result = await checkForUpdate();
    window.clearTimeout(stepTimer);
    setProgress(100);
    setReadiness(result);

    window.setTimeout(() => {
      setPreparing(false);
    }, 220);
  };

  const handleNativeInstall = async () => {
    setInstallMessage(null);
    const installed = await promptInstall();
    if (installed) {
      setInstallMessage(
        `${appName} is now installed on your device. You can launch it directly from your home screen or desktop.`,
      );
    } else if (installError) {
      setInstallMessage(installError);
    } else {
      setInstallMessage(
        'Install prompt was dismissed. You can install anytime using the browser steps below.',
      );
    }
  };

  const handleCopyLink = async () => {
    if (typeof window === 'undefined') return;
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      setInstallMessage(`App Link: ${window.location.origin}`);
    }
  };

  const handleManualUpdateCheck = async () => {
    setInstallMessage(null);
    setConfirmUnsavedReload(false);
    const result = await checkForUpdate();
    setReadiness(result);
    if (result.hasUpdate) {
      setInstallMessage(
        `A newer version${result.version ? ` (v${result.version})` : ''} of ${appName} is ready. Click "Update Now" when you finish your current task.`,
      );
    } else {
      setInstallMessage(`You are already running the latest version of ${appName}.`);
    }
  };

  const handleUpdateNowClick = () => {
    if (hasUnsavedWork()) {
      setConfirmUnsavedReload(true);
      return;
    }
    void applyUpdate();
  };

  const compactLabel = isApplyingUpdate
    ? 'Updating...'
    : isInstalled && !hasUpdate
      ? 'Installed'
      : 'Install App';

  const buttonTitle = showUpdateBadge
    ? `Update available for ${appName} — open Install & Update Center`
    : `Install ${appName} for Android, iPhone/iPad, or Computer`;

  const activePlatformMeta = selectedPlatform
    ? PLATFORM_OPTIONS.find((p) => p.id === selectedPlatform) ?? null
    : null;

  const activeDistribution = selectedPlatform
    ? platformAvailability[selectedPlatform]
    : null;

  const desktopOsDisplay =
    desktopOs === 'windows'
      ? 'Windows'
      : desktopOs === 'macos'
        ? 'macOS'
        : desktopOs === 'linux'
          ? 'Linux'
          : desktopOs === 'chromeos'
            ? 'ChromeOS'
            : 'Desktop';

  const modalContent =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-3 sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-label={`Install ${appName}`}
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                closeModal();
              }
            }}
          >
            <div className="m2-blue-card w-full max-w-lg rounded-2xl border-[1.5px] bg-white overflow-hidden shadow-2xl max-h-[92dvh] flex flex-col">
              {/* Modal Header */}
              <div className="m2-gradient-section-header px-5 py-4 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl border border-[var(--m2-border-strong)] bg-white/90 flex items-center justify-center shrink-0">
                    <Download
                      className="w-4 h-4 text-[var(--m2-text-accent)]"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base font-bold tracking-tight truncate">
                      INSTALL YOUR APP
                    </h2>
                    <p className="text-[11px] font-medium opacity-90 truncate">
                      {appName}
                      {currentVersion ? ` · v${currentVersion}` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeModal}
                  aria-label="Close install dialog"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-5 space-y-4 overflow-y-auto">
                {/* Live Status & Version Strip */}
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-bold uppercase tracking-wide ${stateBadgeTone(installState)}`}
                    >
                      {getInstallStateDisplayLabel(installState)}
                    </span>
                    <span className="text-[11px] text-slate-600">
                      Device: <strong className="text-slate-900">{detectedPlatformLabel}</strong>
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono text-slate-600">
                    <span>
                      Current: <strong>{currentVersion ? `v${currentVersion}` : '—'}</strong>
                    </span>
                    {latestVersion && latestVersion !== currentVersion ? (
                      <span className="text-amber-800 font-bold">
                        Latest: v{latestVersion}
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* HTTPS / Unsupported warning */}
                {!isSecureContext ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-200 bg-red-50 p-3 flex items-start gap-2 text-xs text-red-900"
                  >
                    <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      Direct app installation requires a secure HTTPS connection. Open this app over HTTPS to enable install and offline updates.
                    </span>
                  </div>
                ) : null}

                {/* Update Available Card */}
                {hasUpdate ? (
                  <div
                    role="status"
                    className="rounded-xl border-[1.5px] border-amber-300 bg-amber-50 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2 min-w-0">
                        <Sparkles
                          className="w-4 h-4 text-amber-700 shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-xs font-bold text-amber-950">
                            Update Available{latestVersion ? ` — v${latestVersion}` : ''}
                          </p>
                          {releaseNotes ? (
                            <p className="text-[11px] text-amber-900 leading-relaxed">
                              {releaseNotes}
                            </p>
                          ) : (
                            <p className="text-[11px] text-amber-900">
                              A newer release of {appName} is ready to apply safely.
                            </p>
                          )}
                        </div>
                      </div>
                    </div>

                    {confirmUnsavedReload ? (
                      <div className="rounded-lg border border-amber-400 bg-white p-2.5 space-y-2 text-[11px] text-slate-800">
                        <p className="font-semibold text-amber-950">
                          You may have unsaved form edits on this page. Save or submit your work before reloading, or continue updating now.
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmUnsavedReload(false)}
                            className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-800 font-semibold cursor-pointer"
                          >
                            Keep Working
                          </button>
                          <button
                            type="button"
                            disabled={isApplyingUpdate}
                            onClick={() => void applyUpdate()}
                            className="px-3 py-1.5 rounded-md bg-amber-700 hover:bg-amber-800 text-white font-bold cursor-pointer"
                          >
                            Reload &amp; Update Now
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={isApplyingUpdate}
                          onClick={handleUpdateNowClick}
                          className="min-h-[36px] px-3.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer bg-amber-700 hover:bg-amber-800 text-white"
                        >
                          {isApplyingUpdate ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>{isApplyingUpdate ? 'Updating...' : 'Update Now'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            acknowledgeUpdate();
                            setInstallMessage('Update reminder muted for this version. You can apply it anytime here.');
                          }}
                          className="min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg border border-amber-300 bg-white text-amber-950 hover:bg-amber-100 cursor-pointer"
                        >
                          Remind Later
                        </button>
                      </div>
                    )}
                  </div>
                ) : null}

                {/* Step 1: Choose Platform */}
                {!selectedPlatform ? (
                  <div className="space-y-3">
                    <p className="text-xs sm:text-sm text-slate-600">
                      Choose your device platform to install or download this application.
                    </p>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {PLATFORM_OPTIONS.map((option) => {
                        const Icon = option.Icon;
                        const isDetected = detectedPlatform === option.id;
                        const dist = platformAvailability[option.id];
                        return (
                          <button
                            key={option.id}
                            type="button"
                            data-card-surface="true"
                            onClick={() => void handleSelectPlatform(option.id)}
                            className={`text-left rounded-xl border-[1.5px] p-4 flex flex-col gap-2 transition-all cursor-pointer hover:border-[var(--m2-border-focus)] hover:bg-[var(--m2-bg-hover)] ${
                              isDetected
                                ? 'border-[var(--m2-border-strong)] bg-[var(--m2-accent-soft)]'
                                : 'border-slate-200 bg-white'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="w-10 h-10 rounded-xl border border-[var(--m2-border-subtle)] bg-white flex items-center justify-center shrink-0">
                                <Icon
                                  className="w-5 h-5 text-[var(--m2-text-accent)]"
                                  aria-hidden="true"
                                />
                              </span>
                              {isDetected ? (
                                <span
                                  data-badge="true"
                                  className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide"
                                >
                                  Detected
                                </span>
                              ) : null}
                            </div>
                            <div className="space-y-0.5">
                              <p className="text-sm font-bold text-slate-900">
                                {option.title}
                              </p>
                              <p className="text-[11px] font-medium text-slate-700">
                                {option.id === 'desktop' && isDetected
                                  ? desktopOsDisplay
                                  : option.subtitle}
                              </p>
                              <p className="text-[10px] text-slate-500 leading-snug">
                                {dist.pwaSupported ? 'PWA ready' : option.browsers}
                                {dist.nativePackageStatus === 'available'
                                  ? ' · Native package'
                                  : ''}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {/* Release Notes Preview (when up to date) */}
                    {!hasUpdate && releaseNotes ? (
                      <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[11px] text-slate-600 flex items-start gap-2">
                        <ShieldCheck
                          className={`w-4 h-4 shrink-0 mt-0.5 ${
                            manifestIntegrityOk ? 'text-emerald-700' : 'text-slate-400'
                          }`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 space-y-0.5">
                          <p className="font-semibold text-slate-800">
                            Release Notes{latestVersion ? ` (v${latestVersion})` : ''}
                          </p>
                          <p className="leading-relaxed">{releaseNotes}</p>
                        </div>
                      </div>
                    ) : null}

                    <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-500">
                        Verified updates keep your saved work intact.
                      </span>
                      <button
                        type="button"
                        disabled={isCheckingUpdate}
                        onClick={() => void handleManualUpdateCheck()}
                        className="min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${isCheckingUpdate ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{isCheckingUpdate ? 'Checking...' : 'Check Updates'}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  /* Step 2: Platform Install Flow */
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedPlatform(null);
                          setPreparing(false);
                          setInstallMessage(null);
                        }}
                        className="min-h-[34px] px-2.5 py-1 text-xs font-semibold rounded-lg inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>All Platforms</span>
                      </button>
                      {activePlatformMeta ? (
                        <span className="text-xs font-bold text-slate-800">
                          {activePlatformMeta.title}
                          {selectedPlatform === 'desktop' ? ` (${desktopOsDisplay})` : ''}
                        </span>
                      ) : null}
                    </div>

                    {preparing ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 space-y-3 text-center">
                        <Loader2
                          className="w-6 h-6 mx-auto text-[var(--m2-text-accent)] animate-spin"
                          aria-hidden="true"
                        />
                        <div className="space-y-1">
                          <p className="text-sm font-bold text-slate-900">
                            Checking {activePlatformMeta?.title} compatibility...
                          </p>
                          <p className="text-xs text-slate-600">
                            Verifying manifest, icons, update integrity, and available packages.
                          </p>
                        </div>
                        <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                          <div
                            className="h-full bg-[var(--m2-accent)] transition-all duration-200"
                            style={{ width: `${progress}%` }}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {/* Readiness Checklist */}
                        {readiness ? (
                          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 grid grid-cols-2 gap-2 text-[11px] font-semibold text-emerald-950">
                            <div className="flex items-center gap-1.5">
                              <CheckCircle2
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  readiness.manifestOk ? 'text-emerald-700' : 'text-amber-600'
                                }`}
                                aria-hidden="true"
                              />
                              <span>
                                Manifest: {readiness.manifestOk ? 'Ready' : 'Check Needed'}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <CheckCircle2
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  readiness.iconsOk ? 'text-emerald-700' : 'text-amber-600'
                                }`}
                                aria-hidden="true"
                              />
                              <span>
                                Icons: {readiness.iconsOk ? 'Verified' : 'Standard'}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <CheckCircle2
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  readiness.swReady ? 'text-emerald-700' : 'text-amber-600'
                                }`}
                                aria-hidden="true"
                              />
                              <span>
                                Offline Cache: {readiness.swReady ? 'Active' : 'Browser'}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <ShieldCheck
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  readiness.integrityOk ? 'text-emerald-700' : 'text-amber-600'
                                }`}
                                aria-hidden="true"
                              />
                              <span>
                                Update Feed: {readiness.integrityOk ? 'Verified' : 'Fallback'}
                              </span>
                            </div>
                          </div>
                        ) : null}

                        {/* Android Flow */}
                        {selectedPlatform === 'android' ? (
                          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                            <p className="text-xs font-bold text-slate-900">
                              Android App Installation (PWA)
                            </p>
                            {canInstall ? (
                              <button
                                type="button"
                                disabled={isInstalling}
                                onClick={() => void handleNativeInstall()}
                                className="w-full min-h-[44px] px-4 py-2 text-sm font-bold rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer"
                              >
                                {isInstalling ? (
                                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Download className="w-4 h-4" aria-hidden="true" />
                                )}
                                <span>{isInstalling ? 'Installing...' : 'Install Android App'}</span>
                              </button>
                            ) : null}
                            <ol className="list-decimal list-inside space-y-1.5 text-xs text-slate-700">
                              <li>Open this app in <strong>Google Chrome</strong>, <strong>Edge</strong>, or <strong>Samsung Internet</strong>.</li>
                              <li>Tap the <strong>Menu (⋮)</strong> button.</li>
                              <li>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
                            </ol>
                            {activeDistribution?.nativePackageStatus === 'available' &&
                            activeDistribution.packageUrl ? (
                              <a
                                href={activeDistribution.packageUrl}
                                rel="noopener noreferrer"
                                className="w-full min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-slate-50 inline-flex items-center justify-center gap-1.5 text-slate-900 hover:bg-slate-100"
                              >
                                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>{activeDistribution.packageLabel ?? 'Download Signed APK'}</span>
                              </a>
                            ) : (
                              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-600 flex items-start gap-2">
                                <Info className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
                                <span>
                                  <strong>Signed APK: Not Configured.</strong> Use the PWA installation above for immediate full-screen offline access.
                                </span>
                              </div>
                            )}
                          </div>
                        ) : null}

                        {/* iPhone / iPad Flow */}
                        {selectedPlatform === 'ios' ? (
                          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                            <p className="text-xs font-bold text-slate-900">
                              iPhone / iPad Installation (Safari)
                            </p>
                            <ol className="space-y-2 text-xs text-slate-700">
                              <li className="flex items-start gap-2">
                                <span className="font-bold text-slate-900 shrink-0">1.</span>
                                <span>Open this link in <strong>Safari</strong> on your iPhone or iPad.</span>
                              </li>
                              <li className="flex items-start gap-2">
                                <span className="font-bold text-slate-900 shrink-0">2.</span>
                                <span className="inline-flex flex-wrap items-center gap-1">
                                  Tap the <strong>Share</strong> icon
                                  <Share className="w-3.5 h-3.5 text-slate-700" aria-hidden="true" />
                                  in the toolbar.
                                </span>
                              </li>
                              <li className="flex items-start gap-2">
                                <span className="font-bold text-slate-900 shrink-0">3.</span>
                                <span className="inline-flex flex-wrap items-center gap-1">
                                  Tap <strong>Add to Home Screen</strong>
                                  <PlusSquare className="w-3.5 h-3.5 text-slate-700" aria-hidden="true" />
                                  and confirm <strong>Add</strong>.
                                </span>
                              </li>
                            </ol>
                            {activeDistribution?.nativePackageStatus === 'available' &&
                            activeDistribution.packageUrl ? (
                              <a
                                href={activeDistribution.packageUrl}
                                rel="noopener noreferrer"
                                className="w-full min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-slate-50 inline-flex items-center justify-center gap-1.5 text-slate-900 hover:bg-slate-100"
                              >
                                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>{activeDistribution.packageLabel ?? 'Open iOS Distribution'}</span>
                              </a>
                            ) : (
                              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-600 flex items-start gap-2">
                                <Info className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
                                <span>
                                  <strong>Native IPA: Not Configured.</strong> Use Safari Add to Home Screen above.
                                </span>
                              </div>
                            )}
                          </div>
                        ) : null}

                        {/* Computer / Desktop Flow */}
                        {selectedPlatform === 'desktop' ? (
                          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                            <p className="text-xs font-bold text-slate-900">
                              Computer Installation ({desktopOsDisplay})
                            </p>
                            {canInstall ? (
                              <button
                                type="button"
                                disabled={isInstalling}
                                onClick={() => void handleNativeInstall()}
                                className="w-full min-h-[44px] px-4 py-2 text-sm font-bold rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer"
                              >
                                {isInstalling ? (
                                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Download className="w-4 h-4" aria-hidden="true" />
                                )}
                                <span>{isInstalling ? 'Installing...' : `Install ${appName}`}</span>
                              </button>
                            ) : null}
                            <ol className="list-decimal list-inside space-y-1.5 text-xs text-slate-700">
                              <li>Open {appName} in <strong>Chrome</strong>, <strong>Edge</strong>, or <strong>Brave</strong>.</li>
                              <li>Click the <strong>Install icon</strong> in the address bar (or browser menu → <strong>Install {appName}</strong>).</li>
                              <li>Confirm to pin {appName} to your desktop, taskbar, or dock.</li>
                            </ol>
                            {desktopOs === 'windows' ? (
                              <button
                                type="button"
                                onClick={() =>
                                  downloadWindowsShortcutFile(
                                    appName,
                                    window.location.origin,
                                  )
                                }
                                className="w-full min-h-[38px] px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                              >
                                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Save Windows Browser Shortcut (.url)</span>
                              </button>
                            ) : null}
                            {activeDistribution?.nativePackageStatus === 'available' &&
                            activeDistribution.packageUrl ? (
                              <a
                                href={activeDistribution.packageUrl}
                                rel="noopener noreferrer"
                                className="w-full min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-slate-50 inline-flex items-center justify-center gap-1.5 text-slate-900 hover:bg-slate-100"
                              >
                                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>{activeDistribution.packageLabel ?? 'Download Desktop Installer'}</span>
                              </a>
                            ) : (
                              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-600 flex items-start gap-2">
                                <Info className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
                                <span>
                                  <strong>Native Installer (.exe / .dmg / .AppImage): Not Configured.</strong> Use browser PWA installation above.
                                </span>
                              </div>
                            )}
                          </div>
                        ) : null}

                        {/* Shared utility actions */}
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleCopyLink()}
                            className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{copiedLink ? 'Link Copied!' : 'Copy App Link'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isCheckingUpdate}
                            onClick={() => void handleManualUpdateCheck()}
                            className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${isCheckingUpdate ? 'animate-spin' : ''}`}
                              aria-hidden="true"
                            />
                            <span>
                              {isCheckingUpdate ? 'Checking...' : 'Check Updates'}
                            </span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {installMessage ? (
                  <p
                    role="status"
                    className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-950"
                  >
                    {installMessage}
                  </p>
                ) : null}
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  if (variant === 'bottom-nav') {
    return (
      <>
        <button
          type="button"
          data-pwa-install-btn="true"
          onClick={() => setOpen(true)}
          title={buttonTitle}
          aria-label={
            showUpdateBadge ? 'Install App (update available)' : 'Install App'
          }
          className="relative flex-1 min-w-0 min-h-[52px] px-1 py-1.5 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors cursor-pointer"
        >
          <span className="relative inline-flex items-center justify-center">
            <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
            {showUpdateBadge ? (
              <span
                aria-hidden="true"
                className="absolute -top-1 -right-1.5 w-2.5 h-2.5 rounded-full bg-amber-400 border border-white animate-pulse"
              />
            ) : null}
          </span>
          <span className="truncate max-w-full leading-tight">
            {isApplyingUpdate ? 'Updating' : showUpdateBadge ? 'Update' : 'Install App'}
          </span>
        </button>
        {modalContent}
      </>
    );
  }

  if (variant === 'sidebar') {
    return (
      <>
        <button
          type="button"
          data-pwa-install-btn="true"
          onClick={() => setOpen(true)}
          title={buttonTitle}
          aria-label={
            showUpdateBadge ? 'Install App (update available)' : 'Install App'
          }
          className={`relative w-full min-h-[42px] rounded-lg flex items-center text-xs font-semibold transition-colors cursor-pointer ${
            collapsed ? 'justify-center px-2' : 'justify-between gap-2 px-3'
          }`}
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
            {!collapsed ? <span className="truncate">{compactLabel}</span> : null}
          </span>

          {showUpdateBadge ? (
            collapsed ? (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 w-2.5 h-2.5 rounded-full bg-amber-400 border border-white animate-pulse"
              />
            ) : (
              <span
                data-badge="true"
                className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide shrink-0 animate-pulse"
              >
                Update
              </span>
            )
          ) : !collapsed && isInstalled && !hasUpdate ? (
            <CheckCircle2
              className="w-3.5 h-3.5 text-emerald-600 shrink-0"
              aria-hidden="true"
            />
          ) : null}
        </button>
        {modalContent}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        data-pwa-install-btn="true"
        onClick={() => setOpen(true)}
        title={buttonTitle}
        aria-label={
          showUpdateBadge ? 'Install App (update available)' : 'Install App'
        }
        className="relative inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-2.5 sm:px-3 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
      >
        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{compactLabel}</span>
        {showUpdateBadge ? (
          <span
            aria-hidden="true"
            className="w-2 h-2 rounded-full bg-amber-400 animate-pulse"
          />
        ) : null}
      </button>
      {modalContent}
    </>
  );
}
