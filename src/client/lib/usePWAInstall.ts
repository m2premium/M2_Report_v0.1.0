import { useCallback, useEffect, useRef, useState } from 'react';
import {
  deriveInstallState,
  detectInstallPlatformFromUserAgent,
  isNewerAppVersion,
  validatePublicUpdateManifest,
  type AppInstallState,
  type AppUpdateManifest,
  type DesktopOsId,
  type InstallPlatformId,
  type PlatformDistributionInfo,
} from '../../shared/utils/appInstall.ts';

export type {
  AppInstallState,
  AppUpdateManifest,
  DesktopOsId,
  InstallPlatformId,
  PlatformDistributionInfo,
};

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

export interface PWAReadinessCheckResult {
  readonly swReady: boolean;
  readonly manifestOk: boolean;
  readonly iconsOk: boolean;
  readonly integrityOk: boolean;
  readonly hasUpdate: boolean;
  readonly version: string | null;
  readonly releaseNotes: string | null;
  readonly checkedAt: string;
}

const INSTALLED_VERSION_KEY = 'm2_installed_app_version';
const ACKNOWLEDGED_UPDATE_KEY = 'm2_acknowledged_update_version';
const PWA_SYNC_EVENT = 'm2-pwa-state-updated';

function readStorage(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

function notifyPwaStateChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PWA_SYNC_EVENT));
  }
}

async function verifyManifestDigest(manifest: AppUpdateManifest): Promise<boolean> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    return /^[a-f0-9]{64}$/i.test(manifest.integrityDigest);
  }
  try {
    const canonical = JSON.stringify({
      appName: manifest.appName,
      shortName: manifest.shortName,
      version: manifest.version,
      previousVersion: manifest.previousVersion,
      apiVersion: manifest.apiVersion,
      releaseNotes: manifest.releaseNotes,
      updatedAt: manifest.updatedAt,
      httpsRequired: manifest.httpsRequired,
      platforms: manifest.platforms,
    });
    const encoded = new TextEncoder().encode(canonical);
    const hashBuffer = await window.crypto.subtle.digest('SHA-256', encoded);
    const computedHex = Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return computedHex === manifest.integrityDigest.toLowerCase();
  } catch {
    return false;
  }
}

function detectUnsavedWork(): boolean {
  if (typeof document === 'undefined') return false;
  // Explicit opt-in markers set by active editors/submissions
  if (document.querySelector('[data-unsaved="true"], [data-submitting="true"]')) {
    return true;
  }
  // Detect user-typed text inside visible forms on the active view
  const inputs = document.querySelectorAll<
    HTMLInputElement | HTMLTextAreaElement
  >('main form input:not([type="hidden"]):not([type="search"]):not([readonly]), main form textarea:not([readonly])');
  for (const el of inputs) {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      if (el.checked !== el.defaultChecked) return true;
    } else if (el.value !== el.defaultValue && el.value.trim().length > 0) {
      return true;
    }
  }
  return false;
}

const DEFAULT_FALLBACK_PLATFORMS: AppUpdateManifest['platforms'] = {
  android: {
    pwaSupported: true,
    nativePackageStatus: 'not_configured',
    packageUrl: null,
    packageLabel: null,
    missingRequirements: [
      'Android SDK & Gradle build toolchain not installed in this environment',
      'Signed APK/AAB release keystore not configured',
    ],
  },
  ios: {
    pwaSupported: true,
    nativePackageStatus: 'not_configured',
    packageUrl: null,
    packageLabel: null,
    missingRequirements: [
      'macOS & Xcode build environment not available',
      'Apple Developer Program signing certificate & provisioning profile not configured',
    ],
  },
  desktop: {
    pwaSupported: true,
    nativePackageStatus: 'not_configured',
    packageUrl: null,
    packageLabel: null,
    missingRequirements: [
      'Native desktop bundler (Electron or Tauri) not configured',
      'Windows/macOS code-signing certificates not configured',
    ],
  },
};

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);
  const [installFailed, setInstallFailed] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [isSecureContext, setIsSecureContext] = useState(true);
  const [isIOS, setIsIOS] = useState(false);
  const [detectedPlatform, setDetectedPlatform] =
    useState<InstallPlatformId>('desktop');
  const [desktopOs, setDesktopOs] = useState<DesktopOsId>('unknown');
  const [detectedPlatformLabel, setDetectedPlatformLabel] = useState('Computer');

  const [appName, setAppName] = useState<string>(() =>
    typeof document !== 'undefined' && document.title.trim()
      ? document.title.trim()
      : 'App',
  );
  const [currentVersion, setCurrentVersion] = useState<string | null>(() =>
    readStorage(INSTALLED_VERSION_KEY),
  );
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  const [releaseNotes, setReleaseNotes] = useState<string | null>(null);
  const [manifestIntegrityOk, setManifestIntegrityOk] = useState<boolean>(false);
  const [manifestOk, setManifestOk] = useState<boolean>(true);
  const [versionChecked, setVersionChecked] = useState<boolean>(false);
  const [platformAvailability, setPlatformAvailability] = useState<
    AppUpdateManifest['platforms']
  >(DEFAULT_FALLBACK_PLATFORMS);

  const [hasUpdate, setHasUpdate] = useState(false);
  const [acknowledgedVersion, setAcknowledgedVersion] = useState<string | null>(
    () => readStorage(ACKNOWLEDGED_UPDATE_KEY),
  );
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [isApplyingUpdate, setIsApplyingUpdate] = useState(false);

  const waitingWorkerRef = useRef<ServiceWorker | null>(null);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const baselineVersionRef = useRef<string | null>(
    readStorage(INSTALLED_VERSION_KEY),
  );
  const isApplyingUpdateRef = useRef(false);

  const inspectUpdateManifest = useCallback(async (): Promise<{
    version: string | null;
    releaseNotes: string | null;
    integrityOk: boolean;
    newerVersionAvailable: boolean;
  }> => {
    try {
      const res = await fetch('/api/v1/app/update-manifest', {
        cache: 'no-store',
      });
      if (!res.ok) {
        // Graceful fallback to /api/v1/meta if update manifest endpoint is absent
        const metaRes = await fetch('/api/v1/meta', { cache: 'no-store' });
        if (!metaRes.ok) {
          return {
            version: baselineVersionRef.current,
            releaseNotes: null,
            integrityOk: false,
            newerVersionAvailable: false,
          };
        }
        const metaJson = (await metaRes.json()) as {
          data?: { appName?: string; version?: string };
          appName?: string;
          version?: string;
        };
        const metaAppName = metaJson?.data?.appName ?? metaJson?.appName;
        if (typeof metaAppName === 'string' && metaAppName.trim()) {
          setAppName(metaAppName.trim());
        }
        const metaVersion = metaJson?.data?.version ?? metaJson?.version ?? null;
        if (typeof metaVersion === 'string' && metaVersion.trim()) {
          const clean = metaVersion.trim();
          setLatestVersion(clean);
          setVersionChecked(true);
          if (!baselineVersionRef.current) {
            baselineVersionRef.current = clean;
            setCurrentVersion(clean);
            writeStorage(INSTALLED_VERSION_KEY, clean);
            return {
              version: clean,
              releaseNotes: null,
              integrityOk: false,
              newerVersionAvailable: false,
            };
          }
          const isNewer = isNewerAppVersion(baselineVersionRef.current, clean);
          return {
            version: clean,
            releaseNotes: null,
            integrityOk: false,
            newerVersionAvailable: isNewer,
          };
        }
        return {
          version: baselineVersionRef.current,
          releaseNotes: null,
          integrityOk: false,
          newerVersionAvailable: false,
        };
      }

      const envelope = (await res.json()) as { data?: unknown };
      const parsed = validatePublicUpdateManifest(envelope?.data ?? envelope);
      if (!parsed) {
        setManifestIntegrityOk(false);
        return {
          version: baselineVersionRef.current,
          releaseNotes: null,
          integrityOk: false,
          newerVersionAvailable: false,
        };
      }

      const integrityOk = await verifyManifestDigest(parsed);
      setManifestIntegrityOk(integrityOk);
      if (!integrityOk) {
        // Refuse to act on unverified/tampered manifests
        return {
          version: baselineVersionRef.current,
          releaseNotes: null,
          integrityOk: false,
          newerVersionAvailable: false,
        };
      }

      setAppName(parsed.appName);
      setPlatformAvailability(parsed.platforms);
      setLatestVersion(parsed.version);
      setReleaseNotes(parsed.releaseNotes);
      setVersionChecked(true);

      if (!baselineVersionRef.current) {
        baselineVersionRef.current = parsed.version;
        setCurrentVersion(parsed.version);
        writeStorage(INSTALLED_VERSION_KEY, parsed.version);
        return {
          version: parsed.version,
          releaseNotes: parsed.releaseNotes,
          integrityOk: true,
          newerVersionAvailable: false,
        };
      }

      const newer = isNewerAppVersion(baselineVersionRef.current, parsed.version);
      return {
        version: parsed.version,
        releaseNotes: parsed.releaseNotes,
        integrityOk: true,
        newerVersionAvailable: newer,
      };
    } catch {
      return {
        version: baselineVersionRef.current,
        releaseNotes: null,
        integrityOk: false,
        newerVersionAvailable: false,
      };
    }
  }, []);

  const attachRegistrationListeners = useCallback(
    (reg: ServiceWorkerRegistration) => {
      registrationRef.current = reg;
      if (reg.waiting && navigator.serviceWorker?.controller) {
        waitingWorkerRef.current = reg.waiting;
        setHasUpdate(true);
      }

      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (
            installing.state === 'installed' &&
            navigator.serviceWorker?.controller
          ) {
            waitingWorkerRef.current = reg.waiting ?? installing;
            setHasUpdate(true);
            notifyPwaStateChanged();
          }
        });
      });
    },
    [],
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const secure =
      Boolean(window.isSecureContext) ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1';
    setIsSecureContext(secure);

    const checkStandalone = () => {
      const standalone =
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as { standalone?: boolean }).standalone === true;
      setIsInstalled(standalone);
    };
    checkStandalone();

    const platformInfo = detectInstallPlatformFromUserAgent(
      window.navigator.userAgent,
      (window.navigator as { platform?: string }).platform,
      window.navigator.maxTouchPoints ?? 0,
    );
    setDetectedPlatform(platformInfo.platform);
    setDesktopOs(platformInfo.desktopOs);
    setDetectedPlatformLabel(platformInfo.label);
    setIsIOS(platformInfo.platform === 'ios');

    const handleBeforeInstall = (event: Event) => {
      event.preventDefault();
      setInstallFailed(false);
      setInstallError(null);
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setIsInstalling(false);
      setInstallFailed(false);
      setInstallError(null);
      setDeferredPrompt(null);
      notifyPwaStateChanged();
    };

    const handleControllerChange = () => {
      if (isApplyingUpdateRef.current) {
        if (latestVersion) {
          writeStorage(INSTALLED_VERSION_KEY, latestVersion);
        }
        window.location.reload();
      }
    };

    const handleSyncEvent = () => {
      setAcknowledgedVersion(readStorage(ACKNOWLEDGED_UPDATE_KEY));
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener(PWA_SYNC_EVENT, handleSyncEvent);

    let mounted = true;
    void inspectUpdateManifest().then((result) => {
      if (mounted && result.newerVersionAvailable) {
        setHasUpdate(true);
      }
    });

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        handleControllerChange,
      );
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (mounted && reg) {
            attachRegistrationListeners(reg);
          }
        })
        .catch(() => {
          // Ignore SW lookup failures in restricted contexts
        });
    }

    const updateTimer = window.setInterval(() => {
      void (async () => {
        const meta = await inspectUpdateManifest();
        if (mounted && meta.newerVersionAvailable) {
          setHasUpdate(true);
          notifyPwaStateChanged();
        }
        if (registrationRef.current) {
          try {
            await registrationRef.current.update();
          } catch {
            // Offline or unreachable — ignore quietly
          }
        }
      })();
    }, 5 * 60 * 1000);

    return () => {
      mounted = false;
      window.clearInterval(updateTimer);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener(PWA_SYNC_EVENT, handleSyncEvent);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener(
          'controllerchange',
          handleControllerChange,
        );
      }
    };
  }, [attachRegistrationListeners, inspectUpdateManifest, latestVersion]);

  const promptInstall = useCallback(async () => {
    if (!deferredPrompt) return false;
    setIsInstalling(true);
    setInstallFailed(false);
    setInstallError(null);
    try {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setIsInstalled(true);
        setDeferredPrompt(null);
        notifyPwaStateChanged();
        return true;
      }
      return false;
    } catch (err) {
      setInstallFailed(true);
      setInstallError(
        err instanceof Error
          ? err.message
          : 'Installation could not be completed by your browser.',
      );
      return false;
    } finally {
      setIsInstalling(false);
    }
  }, [deferredPrompt]);

  const checkForUpdate = useCallback(async (): Promise<PWAReadinessCheckResult> => {
    setIsCheckingUpdate(true);
    try {
      let swReady = false;
      let swHasWaiting = Boolean(waitingWorkerRef.current);

      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        try {
          const reg =
            registrationRef.current ??
            (await navigator.serviceWorker.getRegistration());
          if (reg) {
            swReady = true;
            registrationRef.current = reg;
            await reg.update();
            if (reg.waiting && navigator.serviceWorker.controller) {
              waitingWorkerRef.current = reg.waiting;
              swHasWaiting = true;
            }
          }
        } catch {
          // Offline or blocked
        }
      }

      let manifestAvailable = false;
      try {
        const manifestRes = await fetch('/manifest.webmanifest', {
          cache: 'no-store',
        });
        manifestAvailable = manifestRes.ok;
      } catch {
        manifestAvailable = false;
      }
      setManifestOk(manifestAvailable);

      let iconsOk = false;
      try {
        const iconRes = await fetch('/pwa-192x192.png', { method: 'HEAD' });
        iconsOk = iconRes.ok;
      } catch {
        iconsOk = false;
      }

      const meta = await inspectUpdateManifest();
      const detectedUpdate = swHasWaiting || meta.newerVersionAvailable;
      if (detectedUpdate) {
        setHasUpdate(true);
        notifyPwaStateChanged();
      } else {
        setHasUpdate(false);
      }

      return {
        swReady,
        manifestOk: manifestAvailable,
        iconsOk,
        integrityOk: meta.integrityOk,
        hasUpdate: detectedUpdate,
        version: meta.version,
        releaseNotes: meta.releaseNotes,
        checkedAt: new Date().toISOString(),
      };
    } finally {
      setIsCheckingUpdate(false);
    }
  }, [inspectUpdateManifest]);

  const acknowledgeUpdate = useCallback(() => {
    const versionKey = latestVersion ?? 'sw-pending';
    writeStorage(ACKNOWLEDGED_UPDATE_KEY, versionKey);
    setAcknowledgedVersion(versionKey);
    notifyPwaStateChanged();
  }, [latestVersion]);

  const applyUpdate = useCallback(async () => {
    isApplyingUpdateRef.current = true;
    setIsApplyingUpdate(true);
    try {
      if (latestVersion) {
        writeStorage(INSTALLED_VERSION_KEY, latestVersion);
        setCurrentVersion(latestVersion);
      }
      writeStorage(ACKNOWLEDGED_UPDATE_KEY, '');
      setAcknowledgedVersion(null);
      setHasUpdate(false);
      notifyPwaStateChanged();

      const waiting =
        waitingWorkerRef.current ?? registrationRef.current?.waiting ?? null;
      if (waiting) {
        waiting.postMessage({ type: 'SKIP_WAITING' });
        window.setTimeout(() => {
          window.location.reload();
        }, 1200);
        return;
      }
      if (registrationRef.current) {
        await registrationRef.current.update();
      }
      window.location.reload();
    } catch {
      window.location.reload();
    }
  }, [latestVersion]);

  const canInstall = Boolean(deferredPrompt) && !isInstalled;
  const updateVersionKey = latestVersion ?? 'sw-pending';
  const isUpdateAcknowledged =
    hasUpdate &&
    Boolean(acknowledgedVersion) &&
    acknowledgedVersion === updateVersionKey;
  const showUpdateBadge = hasUpdate && !isUpdateAcknowledged;

  const installState: AppInstallState = deriveInstallState({
    isSecureContext,
    isInstalling,
    isApplyingUpdate,
    installFailed,
    hasUpdate,
    isInstalled,
    canInstall,
    isIOS,
    manifestOk,
    versionChecked,
  });

  return {
    appName,
    canInstall,
    isInstalled,
    isInstalling,
    installFailed,
    installError,
    isSecureContext,
    isIOS,
    detectedPlatform,
    desktopOs,
    detectedPlatformLabel,
    installState,
    currentVersion,
    appVersion: currentVersion ?? latestVersion,
    latestVersion,
    releaseNotes,
    manifestIntegrityOk,
    platformAvailability,
    hasUpdate,
    showUpdateBadge,
    isUpdateAcknowledged,
    isCheckingUpdate,
    isApplyingUpdate,
    promptInstall,
    checkForUpdate,
    acknowledgeUpdate,
    applyUpdate,
    hasUnsavedWork: detectUnsavedWork,
  };
}
