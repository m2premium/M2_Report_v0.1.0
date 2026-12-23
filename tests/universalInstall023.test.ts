import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorHandlerMiddleware } from '../src/server/errors/AppError.ts';
import { requestContextMiddleware } from '../src/server/middleware/auth.ts';
import { createV1Router } from '../src/server/routes/v1/index.ts';
import {
  compareAppVersions,
  deriveInstallState,
  detectInstallPlatformFromUserAgent,
  isNewerAppVersion,
  isValidHttpsPackageUrl,
  validatePublicUpdateManifest,
  type AppUpdateManifest,
} from '../src/shared/utils/appInstall.ts';

describe('M2-UNIVERSAL-INSTALL-023: Universal Install App & Update Center', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(requestContextMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/v1', createV1Router());
    app.use(errorHandlerMiddleware);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('compares semantic versions accurately', () => {
    expect(compareAppVersions('0.3.0', '0.3.0')).toBe(0);
    expect(compareAppVersions('0.3.0', '0.4.0')).toBe(-1);
    expect(compareAppVersions('1.2.0', '1.1.9')).toBe(1);
    expect(compareAppVersions('v0.3.1', '0.3.0')).toBe(1);
    expect(isNewerAppVersion('0.3.0', '0.3.1')).toBe(true);
    expect(isNewerAppVersion('0.3.1', '0.3.0')).toBe(false);
    expect(isNewerAppVersion(null, '0.3.0')).toBe(false);
  });

  it('detects Android, iPhone/iPad (including iPadOS), Windows, macOS, Linux, and ChromeOS', () => {
    expect(
      detectInstallPlatformFromUserAgent(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0',
      ).platform,
    ).toBe('android');

    expect(
      detectInstallPlatformFromUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/605.1.15',
      ).platform,
    ).toBe('ios');

    const iPadOS = detectInstallPlatformFromUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15',
      'MacIntel',
      5,
    );
    expect(iPadOS.platform).toBe('ios');
    expect(iPadOS.label).toContain('iPad');

    const win = detectInstallPlatformFromUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0',
      'Win32',
    );
    expect(win.platform).toBe('desktop');
    expect(win.desktopOs).toBe('windows');

    const mac = detectInstallPlatformFromUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) Chrome/126.0',
      'MacIntel',
      0,
    );
    expect(mac.platform).toBe('desktop');
    expect(mac.desktopOs).toBe('macos');

    const linux = detectInstallPlatformFromUserAgent(
      'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0',
      'Linux x86_64',
    );
    expect(linux.platform).toBe('desktop');
    expect(linux.desktopOs).toBe('linux');

    const cros = detectInstallPlatformFromUserAgent(
      'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/126.0',
    );
    expect(cros.platform).toBe('desktop');
    expect(cros.desktopOs).toBe('chromeos');
  });

  it('derives all 8 canonical install states accurately', () => {
    const base = {
      isSecureContext: true,
      isInstalling: false,
      isApplyingUpdate: false,
      installFailed: false,
      hasUpdate: false,
      isInstalled: false,
      canInstall: false,
      isIOS: false,
      manifestOk: true,
      versionChecked: true,
    };

    expect(deriveInstallState(base)).toBe('NOT_INSTALLED');
    expect(deriveInstallState({ ...base, canInstall: true })).toBe('INSTALL_AVAILABLE');
    expect(deriveInstallState({ ...base, isIOS: true, manifestOk: true })).toBe('INSTALL_AVAILABLE');
    expect(deriveInstallState({ ...base, isInstalling: true })).toBe('INSTALLING');
    expect(deriveInstallState({ ...base, isApplyingUpdate: true })).toBe('INSTALLING');
    expect(deriveInstallState({ ...base, isInstalled: true, versionChecked: false })).toBe('INSTALLED');
    expect(deriveInstallState({ ...base, isInstalled: true, versionChecked: true })).toBe('UP_TO_DATE');
    expect(deriveInstallState({ ...base, isInstalled: true, hasUpdate: true })).toBe('UPDATE_AVAILABLE');
    expect(deriveInstallState({ ...base, installFailed: true })).toBe('INSTALLATION_FAILED');
    expect(deriveInstallState({ ...base, isSecureContext: false })).toBe('PLATFORM_NOT_SUPPORTED');
  });

  it('validates HTTPS package URLs and rejects insecure or malformed manifests', () => {
    expect(isValidHttpsPackageUrl('https://cdn.example.com/app.apk')).toBe(true);
    expect(isValidHttpsPackageUrl('http://cdn.example.com/app.apk')).toBe(false);
    expect(isValidHttpsPackageUrl('javascript:alert(1)')).toBe(false);
    expect(isValidHttpsPackageUrl(null)).toBe(false);

    expect(validatePublicUpdateManifest(null)).toBeNull();
    expect(validatePublicUpdateManifest({ appName: 'X', version: 'not-semver' })).toBeNull();
    expect(
      validatePublicUpdateManifest({
        appName: 'X',
        shortName: 'X',
        version: '1.0.0',
        releaseNotes: 'test',
        integrityDigest: 'bad-digest',
        platforms: {},
      }),
    ).toBeNull();

    const sanitized = validatePublicUpdateManifest({
      appName: 'M2 Report',
      shortName: 'M2 Report',
      version: '0.3.0',
      releaseNotes: 'Test notes',
      integrityDigest: 'a'.repeat(64),
      platforms: {
        android: {
          pwaSupported: true,
          nativePackageStatus: 'available',
          packageUrl: 'http://insecure.example.com/app.apk',
          packageLabel: 'APK',
          missingRequirements: [],
        },
        ios: {
          pwaSupported: true,
          nativePackageStatus: 'not_configured',
          packageUrl: null,
          packageLabel: null,
          missingRequirements: ['Xcode missing'],
        },
        desktop: {
          pwaSupported: true,
          nativePackageStatus: 'not_configured',
          packageUrl: null,
          packageLabel: null,
          missingRequirements: [],
        },
      },
    });
    expect(sanitized?.platforms.android.nativePackageStatus).toBe('not_configured');
    expect(sanitized?.platforms.android.packageUrl).toBeNull();
  });

  it('serves a verified read-only GET /api/v1/app/update-manifest and versioned GET /api/v1/meta', async () => {
    const manifestRes = await fetch(`${baseUrl}/api/v1/app/update-manifest`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('cache-control')).toContain('no-store');

    const manifestJson = (await manifestRes.json()) as { data: AppUpdateManifest };
    const manifest = manifestJson.data;
    expect(manifest.appName).toBe('M2 Report');
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(manifest.httpsRequired).toBe(true);
    expect(manifest.platforms.android.pwaSupported).toBe(true);
    expect(manifest.platforms.android.packageUrl).toBeNull();
    expect(manifest.platforms.ios.nativePackageStatus).toBe('not_configured');
    expect(manifest.platforms.ios.packageUrl).toBeNull();
    expect(manifest.platforms.desktop.nativePackageStatus).toBe('not_configured');
    expect(manifest.platforms.desktop.packageUrl).toBeNull();

    // Verify canonical SHA-256 digest matches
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
    const expectedDigest = crypto.createHash('sha256').update(canonical).digest('hex');
    expect(manifest.integrityDigest).toBe(expectedDigest);

    // Verify /api/v1/meta exposes appName and version
    const metaRes = await fetch(`${baseUrl}/api/v1/meta`);
    expect(metaRes.status).toBe(200);
    const metaJson = (await metaRes.json()) as {
      data: { appName: string; shortName: string; version: string };
    };
    expect(metaJson.data.appName).toBe('M2 Report');
    expect(metaJson.data.version).toMatch(/^\d+\.\d+\.\d+/);

    // Verify update publishing remains strictly protected (401 without auth)
    const publishRes = await fetch(`${baseUrl}/api/v1/admin/updates/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(publishRes.status).toBe(401);
  });

  it('includes all required PWA PNG and SVG icon assets in public/', () => {
    const publicDir = path.resolve(import.meta.dirname, '..', 'public');
    for (const file of [
      'icon.svg',
      'apple-touch-icon.png',
      'pwa-192x192.png',
      'pwa-512x512.png',
      'pwa-maskable-512x512.png',
    ]) {
      const fullPath = path.join(publicDir, file);
      expect(fs.existsSync(fullPath), `Missing ${file}`).toBe(true);
      expect(fs.statSync(fullPath).size).toBeGreaterThan(200);
    }
  });
});
