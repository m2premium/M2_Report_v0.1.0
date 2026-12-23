export type InstallPlatformId = 'android' | 'ios' | 'desktop';

export type DesktopOsId = 'windows' | 'macos' | 'linux' | 'chromeos' | 'unknown';

export type AppInstallState =
  | 'NOT_INSTALLED'
  | 'INSTALL_AVAILABLE'
  | 'INSTALLING'
  | 'INSTALLED'
  | 'UPDATE_AVAILABLE'
  | 'UP_TO_DATE'
  | 'INSTALLATION_FAILED'
  | 'PLATFORM_NOT_SUPPORTED';

export type NativePackageStatus = 'available' | 'not_configured';

export interface PlatformDistributionInfo {
  readonly pwaSupported: boolean;
  readonly nativePackageStatus: NativePackageStatus;
  readonly packageUrl: string | null;
  readonly packageLabel: string | null;
  readonly missingRequirements: readonly string[];
}

export interface AppUpdateManifest {
  readonly appName: string;
  readonly shortName: string;
  readonly version: string;
  readonly previousVersion: string | null;
  readonly apiVersion: string;
  readonly releaseNotes: string;
  readonly updatedAt: string;
  readonly httpsRequired: boolean;
  readonly integrityDigest: string;
  readonly platforms: {
    readonly android: PlatformDistributionInfo;
    readonly ios: PlatformDistributionInfo;
    readonly desktop: PlatformDistributionInfo;
  };
}

export interface DetectedPlatformInfo {
  readonly platform: InstallPlatformId;
  readonly desktopOs: DesktopOsId;
  readonly label: string;
}

/**
 * Compares two semantic version strings (e.g. "0.3.0" vs "0.4.1").
 * Returns -1 if a < b, 0 if equal, 1 if a > b.
 */
export function compareAppVersions(a: string, b: string): number {
  const cleanA = a.trim().replace(/^v/i, '').split('-')[0] ?? '';
  const cleanB = b.trim().replace(/^v/i, '').split('-')[0] ?? '';
  const pa = cleanA.split('.').map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  const pb = cleanB.split('.').map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  const maxLen = Math.max(3, pa.length, pb.length);
  for (let i = 0; i < maxLen; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) {
      return diff < 0 ? -1 : 1;
    }
  }
  return 0;
}

export function isNewerAppVersion(
  installedVersion: string | null | undefined,
  latestVersion: string | null | undefined,
): boolean {
  if (!installedVersion || !latestVersion) {
    return false;
  }
  return compareAppVersions(latestVersion, installedVersion) > 0;
}

/**
 * Detects client platform (Android, iPhone/iPad, or Computer) and desktop OS.
 */
export function detectInstallPlatformFromUserAgent(
  userAgent: string,
  platformHint?: string,
  maxTouchPoints = 0,
): DetectedPlatformInfo {
  const ua = (userAgent || '').toLowerCase();
  const hint = (platformHint || '').toLowerCase();

  // iPadOS 13+ may report as Macintosh with touch points
  const isIOS =
    /iphone|ipad|ipod/.test(ua) ||
    (/macintosh/.test(ua) && maxTouchPoints > 1);
  if (isIOS) {
    return {
      platform: 'ios',
      desktopOs: 'unknown',
      label: /ipad/.test(ua) || (/macintosh/.test(ua) && maxTouchPoints > 1)
        ? 'iPad (iPadOS)'
        : 'iPhone (iOS)',
    };
  }

  if (/android/.test(ua)) {
    return {
      platform: 'android',
      desktopOs: 'unknown',
      label: 'Android',
    };
  }

  let desktopOs: DesktopOsId = 'unknown';
  let label = 'Computer';

  if (/cros/.test(ua)) {
    desktopOs = 'chromeos';
    label = 'Computer (ChromeOS)';
  } else if (/win/.test(hint) || /windows/.test(ua)) {
    desktopOs = 'windows';
    label = 'Computer (Windows)';
  } else if (/mac/.test(hint) || /mac os x|macintosh/.test(ua)) {
    desktopOs = 'macos';
    label = 'Computer (macOS)';
  } else if (/linux/.test(hint) || /linux|x11/.test(ua)) {
    desktopOs = 'linux';
    label = 'Computer (Linux)';
  }

  return {
    platform: 'desktop',
    desktopOs,
    label,
  };
}

export function isValidHttpsPackageUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validatePublicUpdateManifest(
  raw: unknown,
): AppUpdateManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<AppUpdateManifest>;
  if (
    typeof candidate.appName !== 'string' ||
    !candidate.appName.trim() ||
    typeof candidate.shortName !== 'string' ||
    !candidate.shortName.trim() ||
    typeof candidate.version !== 'string' ||
    !/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(candidate.version.trim()) ||
    typeof candidate.releaseNotes !== 'string' ||
    typeof candidate.integrityDigest !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(candidate.integrityDigest.trim()) ||
    !candidate.platforms ||
    typeof candidate.platforms !== 'object'
  ) {
    return null;
  }

  const sanitizePlatform = (
    p: PlatformDistributionInfo | undefined,
  ): PlatformDistributionInfo => {
    if (!p || typeof p !== 'object') {
      return {
        pwaSupported: true,
        nativePackageStatus: 'not_configured',
        packageUrl: null,
        packageLabel: null,
        missingRequirements: ['Platform build configuration missing.'],
      };
    }
    const validUrl = isValidHttpsPackageUrl(p.packageUrl) ? p.packageUrl : null;
    const isAvailable = p.nativePackageStatus === 'available' && Boolean(validUrl);
    return {
      pwaSupported: Boolean(p.pwaSupported),
      nativePackageStatus: isAvailable ? 'available' : 'not_configured',
      packageUrl: isAvailable ? validUrl : null,
      packageLabel:
        isAvailable && typeof p.packageLabel === 'string'
          ? p.packageLabel.trim()
          : null,
      missingRequirements: Array.isArray(p.missingRequirements)
        ? p.missingRequirements.filter(
            (item): item is string => typeof item === 'string' && item.trim().length > 0,
          )
        : [],
    };
  };

  return {
    appName: candidate.appName.trim(),
    shortName: candidate.shortName.trim(),
    version: candidate.version.trim(),
    previousVersion:
      typeof candidate.previousVersion === 'string' && candidate.previousVersion.trim()
        ? candidate.previousVersion.trim()
        : null,
    apiVersion:
      typeof candidate.apiVersion === 'string' && candidate.apiVersion.trim()
        ? candidate.apiVersion.trim()
        : 'v1',
    releaseNotes: candidate.releaseNotes.trim(),
    updatedAt:
      typeof candidate.updatedAt === 'string' && candidate.updatedAt.trim()
        ? candidate.updatedAt.trim()
        : new Date(0).toISOString(),
    httpsRequired: candidate.httpsRequired !== false,
    integrityDigest: candidate.integrityDigest.trim().toLowerCase(),
    platforms: {
      android: sanitizePlatform(candidate.platforms.android),
      ios: sanitizePlatform(candidate.platforms.ios),
      desktop: sanitizePlatform(candidate.platforms.desktop),
    },
  };
}

export function deriveInstallState(input: {
  readonly isSecureContext: boolean;
  readonly isInstalling: boolean;
  readonly isApplyingUpdate: boolean;
  readonly installFailed: boolean;
  readonly hasUpdate: boolean;
  readonly isInstalled: boolean;
  readonly canInstall: boolean;
  readonly isIOS: boolean;
  readonly manifestOk: boolean;
  readonly versionChecked: boolean;
}): AppInstallState {
  if (input.isInstalling || input.isApplyingUpdate) {
    return 'INSTALLING';
  }
  if (input.installFailed) {
    return 'INSTALLATION_FAILED';
  }
  if (input.hasUpdate) {
    return 'UPDATE_AVAILABLE';
  }
  if (!input.isSecureContext) {
    return 'PLATFORM_NOT_SUPPORTED';
  }
  if (input.isInstalled) {
    return input.versionChecked ? 'UP_TO_DATE' : 'INSTALLED';
  }
  if (input.canInstall || (input.isIOS && input.manifestOk)) {
    return 'INSTALL_AVAILABLE';
  }
  return 'NOT_INSTALLED';
}

export function getInstallStateDisplayLabel(state: AppInstallState): string {
  switch (state) {
    case 'NOT_INSTALLED':
      return 'Not Installed';
    case 'INSTALL_AVAILABLE':
      return 'Install Available';
    case 'INSTALLING':
      return 'Installing...';
    case 'INSTALLED':
      return 'Installed';
    case 'UPDATE_AVAILABLE':
      return 'Update Available';
    case 'UP_TO_DATE':
      return 'Up to Date';
    case 'INSTALLATION_FAILED':
      return 'Installation Failed';
    case 'PLATFORM_NOT_SUPPORTED':
      return 'Platform Not Supported';
  }
}
