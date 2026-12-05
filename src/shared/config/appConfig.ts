import type { ApiVersion } from '../types/common.ts';

export interface AppConfig {
  readonly appName: string;
  readonly defaultApiVersion: ApiVersion;
  readonly supportedApiVersions: readonly ApiVersion[];
  readonly pagination: {
    readonly defaultLimit: number;
    readonly maxLimit: number;
  };
  readonly fileProcessing: {
    readonly defaultChunkSizeBytes: number;
    readonly maxSingleUploadBytes: number;
  };
  readonly platforms: readonly ('web' | 'android' | 'ios' | 'tablet')[];
}

export const APP_CONFIG: AppConfig = {
  appName: 'M2 Report',
  defaultApiVersion: 'v1',
  supportedApiVersions: ['v1'],
  pagination: {
    defaultLimit: 25,
    maxLimit: 100,
  },
  fileProcessing: {
    defaultChunkSizeBytes: 512 * 1024, // 512 KB chunks for low-end mobile resilience
    maxSingleUploadBytes: 25 * 1024 * 1024,
  },
  platforms: ['web', 'android', 'ios', 'tablet'],
} as const;
