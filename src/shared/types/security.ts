export type HealthState =
  | 'OPERATIONAL'
  | 'WARNING'
  | 'DEGRADED'
  | 'FAILED'
  | 'MAINTENANCE';

export type SecurityAlertSeverity = 'INFO' | 'WARNING' | 'HIGH' | 'CRITICAL';

export type SecurityAlertCategory =
  | 'auth'
  | 'rbac'
  | 'tenant'
  | 'job'
  | 'sync'
  | 'export'
  | 'email'
  | 'storage'
  | 'database'
  | 'update'
  | 'retention'
  | 'config';

export type SecurityAlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';

export interface SecurityAlertRecord {
  readonly id: string;
  readonly alertCode: string;
  readonly severity: SecurityAlertSeverity;
  readonly category: SecurityAlertCategory;
  readonly organizationId: string | null;
  readonly organizationName?: string | null;
  readonly targetUserId: string | null;
  readonly title: string;
  readonly message: string;
  readonly status: SecurityAlertStatus;
  readonly occurrenceCount: number;
  readonly sourceRef: string | null;
  readonly metadata: Record<string, unknown>;
  readonly emailDispatched: boolean;
  readonly emailDispatchStatus: string | null;
  readonly acknowledgedAt: string | null;
  readonly resolvedAt: string | null;
  readonly lastOccurredAt: string;
  readonly createdAt: string;
}

export interface ServiceHealthCheckItem {
  readonly key: string;
  readonly label: string;
  readonly status: HealthState;
  readonly latencyMs: number | null;
  readonly message: string;
  readonly requiresConfiguration: boolean;
  readonly metrics?: Record<string, number | string | boolean | null>;
}

export interface AuditIntegrityReport {
  readonly verified: boolean;
  readonly totalChecked: number;
  readonly chainedCount: number;
  readonly legacyUnchainedCount: number;
  readonly brokenEntryIds: readonly string[];
  readonly latestEventHash: string | null;
  readonly checkedAt: string;
}

export interface SystemHealthOverview {
  readonly overallStatus: HealthState;
  readonly checkedAt: string;
  readonly uptimeSeconds: number;
  readonly checks: readonly ServiceHealthCheckItem[];
  readonly migrationParity: {
    readonly allExpectedTablesPresent: boolean;
    readonly expectedTableCount: number;
    readonly missingTables: readonly string[];
  };
  readonly securityConfiguration: {
    readonly status: HealthState;
    readonly items: readonly {
      readonly key: string;
      readonly label: string;
      readonly configured: boolean;
      readonly state: 'CONFIGURED' | 'REQUIRES_CONFIGURATION';
      readonly note: string;
    }[];
  };
}

export interface AdminSessionRecord {
  readonly sessionId: string;
  readonly userId: string;
  readonly userEmail: string;
  readonly userDisplayName: string | null;
  readonly userRole: string;
  readonly organizationId: string | null;
  readonly organizationName: string | null;
  readonly authMethod: 'password' | 'firebase';
  readonly accessScope: string | null;
  readonly ipSummary: string | null;
  readonly deviceSummary: string | null;
  readonly createdAt: string;
  readonly lastActivityAt: string;
  readonly expiresAt: string;
  readonly isCurrent: boolean;
}

export interface PlatformBackupRecord {
  readonly id: string;
  readonly backupCode: string;
  readonly backupType: 'PRE_UPDATE' | 'MANUAL' | 'SCHEDULED';
  readonly triggerModuleId: string | null;
  readonly tableCounts: Record<string, number>;
  readonly checksumSha256: string;
  readonly status: 'CREATED' | 'VERIFIED' | 'RESTORE_TESTED' | 'FAILED';
  readonly restoreTestedAt: string | null;
  readonly restoreTestPassed: boolean | null;
  readonly restoreTestDetails: Record<string, unknown> | null;
  readonly notes: string | null;
  readonly createdAt: string;
}

export interface DataRetentionRunRecord {
  readonly id: string;
  readonly runCode: string;
  readonly scope: 'platform' | 'organization';
  readonly organizationId: string | null;
  readonly dryRun: boolean;
  readonly status: 'COMPLETED' | 'FAILED';
  readonly purgedSessions: number;
  readonly purgedResetTokens: number;
  readonly purgedExpiredInvites: number;
  readonly purgedUploadSessions: number;
  readonly purgedExpiredExports: number;
  readonly purgedVerificationRecords: number;
  readonly details: Record<string, unknown>;
  readonly createdAt: string;
}

export interface SecurityOverviewSuperAdmin {
  readonly scope: 'super_admin';
  readonly generatedAt: string;
  readonly kpis: {
    readonly openAlerts: number;
    readonly criticalAlerts: number;
    readonly failedLogins24h: number;
    readonly lockedAccounts: number;
    readonly activeSessions: number;
    readonly suspendedOrganizations: number;
    readonly failedJobs: number;
    readonly failedExports: number;
    readonly syncConflicts: number;
    readonly failedEmails: number;
  };
  readonly systemHealth: SystemHealthOverview;
  readonly auditIntegrity: AuditIntegrityReport;
  readonly recentEvents: readonly {
    readonly id: string;
    readonly action: string;
    readonly organizationId: string | null;
    readonly actorRole: string | null;
    readonly resourceType: string;
    readonly resourceId: string | null;
    readonly ipSummary: string | null;
    readonly deviceSummary: string | null;
    readonly eventHash: string | null;
    readonly createdAt: string;
  }[];
  readonly lockedUsers: readonly {
    readonly userId: string;
    readonly email: string;
    readonly displayName: string | null;
    readonly failedAttempts: number;
    readonly lockedUntil: string | null;
  }[];
  readonly organizationStatuses: readonly {
    readonly organizationId: string;
    readonly name: string;
    readonly code: string;
    readonly status: string;
    readonly subscriptionStatus: string;
    readonly openAlerts: number;
  }[];
  readonly alerts: readonly SecurityAlertRecord[];
  readonly activeSessions: readonly AdminSessionRecord[];
  readonly backups: readonly PlatformBackupRecord[];
  readonly retentionRuns: readonly DataRetentionRunRecord[];
}

export interface SecurityOverviewOrgAdmin {
  readonly scope: 'org_admin';
  readonly organizationId: string;
  readonly organizationName: string;
  readonly generatedAt: string;
  readonly kpis: {
    readonly openAlerts: number;
    readonly failedLogins24h: number;
    readonly lockedMembers: number;
    readonly suspendedMembers: number;
    readonly pendingActivations: number;
    readonly activeSessions: number;
    readonly attendanceExceptions: number;
  };
  readonly auditIntegrity: AuditIntegrityReport;
  readonly alerts: readonly SecurityAlertRecord[];
  readonly recentEvents: readonly {
    readonly id: string;
    readonly action: string;
    readonly actorRole: string | null;
    readonly resourceType: string;
    readonly resourceId: string | null;
    readonly result: string;
    readonly createdAt: string;
  }[];
  readonly lockedOrSuspendedMembers: readonly {
    readonly userId: string;
    readonly email: string;
    readonly displayName: string | null;
    readonly accountStatus: string;
    readonly membershipStatus: string;
    readonly failedAttempts: number;
    readonly lockedUntil: string | null;
  }[];
  readonly activeSessions: readonly AdminSessionRecord[];
  readonly retentionRuns: readonly DataRetentionRunRecord[];
}

export interface SecurityOverviewUser {
  readonly scope: 'org_user';
  readonly generatedAt: string;
  readonly accountStatusLabel: string;
  readonly passwordStatus: {
    readonly mustChangePassword: boolean;
    readonly lastChangedLabel: string;
  };
  readonly activeSessions: readonly {
    readonly sessionId: string;
    readonly signInMethod: string;
    readonly deviceLabel: string;
    readonly signedInAt: string;
    readonly lastActiveAt: string;
    readonly expiresAt: string;
    readonly isCurrent: boolean;
  }[];
  readonly recentSignInActivity: readonly {
    readonly id: string;
    readonly eventLabel: string;
    readonly deviceLabel: string;
    readonly timestamp: string;
  }[];
  readonly notifications: readonly {
    readonly id: string;
    readonly title: string;
    readonly message: string;
    readonly severity: SecurityAlertSeverity;
    readonly status: SecurityAlertStatus;
    readonly timestamp: string;
  }[];
}

export type RoleScopedSecurityOverview =
  | SecurityOverviewSuperAdmin
  | SecurityOverviewOrgAdmin
  | SecurityOverviewUser;
