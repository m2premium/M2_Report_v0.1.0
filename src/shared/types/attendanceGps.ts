export type AttendanceSessionStatus =
  | 'CLOCKED_IN'
  | 'CLOCKED_OUT'
  | 'ADMIN_OVERRIDE';

export type AttendanceOperationalStatus =
  | 'NOT_CLOCKED_IN'
  | 'CLOCKED_IN'
  | 'WORKING'
  | 'EIGHT_HOURS_COMPLETED'
  | 'CLOCKED_OUT'
  | 'LOCATION_RESTRICTED'
  | 'GPS_PERMISSION_DENIED'
  | 'GPS_INACCURATE'
  | 'ATTENDANCE_EXCEPTION'
  | 'ADMIN_OVERRIDE';

export type AttendanceGpsVerificationStatus =
  | 'VERIFIED_IN_LGA'
  | 'OUTSIDE_LGA_BLOCKED'
  | 'GEOFENCE_UNCONFIGURED'
  | 'GPS_INACCURATE'
  | 'GPS_PERMISSION_DENIED'
  | 'EXCEPTION_DETECTED'
  | 'ADMIN_OVERRIDE'
  | 'PENDING';

export type GeoJsonPolygonCoordinates = readonly (readonly (readonly [
  number,
  number,
])[])[];

export type GeoJsonMultiPolygonCoordinates =
  readonly GeoJsonPolygonCoordinates[];

export interface LgaBoundaryGeometry {
  readonly type: 'Polygon' | 'MultiPolygon';
  readonly coordinates:
    | GeoJsonPolygonCoordinates
    | GeoJsonMultiPolygonCoordinates;
}

export interface LgaBoundarySummary {
  readonly lgaCode: string;
  readonly stateCode: string;
  readonly stateName: string;
  readonly lgaName: string;
  readonly hasBoundary: boolean;
  readonly geometryType: 'Polygon' | 'MultiPolygon' | null;
  readonly boundingBox: readonly [number, number, number, number] | null; // [southLat, northLat, westLng, eastLng]
  readonly sourceName: string | null;
  readonly boundaryReference: string | null;
  readonly vertexCount: number;
  readonly status: 'ACTIVE' | 'INCOMPLETE';
  readonly updatedAt: string | null;
}

export interface OrganizationAttendancePolicyRecord {
  readonly organizationId: string;
  readonly defaultLgaCode: string | null;
  readonly defaultStateName: string | null;
  readonly defaultLgaName: string | null;
  readonly maxGpsAccuracyMeters: number;
  readonly expectedClockInTime: string | null; // HH:mm
  readonly maxSpeedKmh: number;
  readonly requireExplicitConsent: boolean;
  readonly updatedAt: string | null;
}

export interface UserLgaAssignmentRecord {
  readonly id?: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly userDisplayName: string | null;
  readonly userEmail: string | null;
  readonly userAssignedUid: string | null;
  readonly lgaCode: string;
  readonly stateName: string;
  readonly lgaName: string;
  readonly source: 'user_assignment' | 'organization_default';
  readonly boundaryConfigured: boolean;
  readonly boundaryReference: string | null;
  readonly assignedAt: string | null;
  readonly notes: string | null;
}

export interface AttendanceGpsLocationResolved {
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracyMeters: number | null;
  readonly lgaCode: string | null;
  readonly lgaName: string;
  readonly lgaNormalized: string;
  readonly townName: string | null;
  readonly stateName: string | null;
  readonly countryCode: string | null;
  readonly displayAddress: string;
  readonly boundingBox: readonly [number, number, number, number] | null;
  readonly resolutionSource: 'polygon_geofence' | 'nominatim' | 'unconfigured';
}

export interface GpsCaptureLogRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly userDisplayName: string | null;
  readonly userEmail: string | null;
  readonly userAssignedUid: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly accuracyMeters: number | null;
  readonly lgaCode: string | null;
  readonly lgaName: string;
  readonly townName: string | null;
  readonly stateName: string | null;
  readonly displayAddress: string;
  readonly boundingBox: readonly [number, number, number, number] | null;
  readonly purpose: string;
  readonly verificationStatus: AttendanceGpsVerificationStatus;
  readonly capturedAt: string;
}

export interface AttendanceSessionRecord {
  readonly id: string;
  readonly attendanceRef: string;
  readonly organizationId: string;
  readonly organizationName?: string | null;
  readonly userId: string;
  readonly userDisplayName: string | null;
  readonly userEmail: string | null;
  readonly userAssignedUid: string | null;
  readonly workDate: string;
  readonly status: AttendanceSessionStatus;
  readonly operationalStatus: AttendanceOperationalStatus;
  readonly clockInAt: string;
  readonly expectedClockOutAt: string;
  readonly clockOutAt: string | null;
  readonly targetShiftSeconds: number;
  readonly workedSeconds: number;
  readonly clockInLatitude: number | null;
  readonly clockInLongitude: number | null;
  readonly clockInAccuracyMeters: number | null;
  readonly clockInGpsStatus: AttendanceGpsVerificationStatus;
  readonly clockInLgaCode: string | null;
  readonly clockInLga: string;
  readonly clockInTown: string | null;
  readonly clockInState: string | null;
  readonly clockInDisplayAddress: string | null;
  readonly clockInBoundingBox: readonly [number, number, number, number] | null;
  readonly clockInBoundaryRef: string | null;
  readonly clockOutLatitude: number | null;
  readonly clockOutLongitude: number | null;
  readonly clockOutAccuracyMeters: number | null;
  readonly clockOutGpsStatus: AttendanceGpsVerificationStatus;
  readonly clockOutLgaCode: string | null;
  readonly clockOutLga: string | null;
  readonly clockOutTown: string | null;
  readonly clockOutState: string | null;
  readonly clockOutDisplayAddress: string | null;
  readonly clockOutBoundaryRef: string | null;
  readonly isLateArrival: boolean;
  readonly lateMinutes: number;
  readonly overrideApplied: boolean;
  readonly overrideReason: string | null;
  readonly overrideByUserId: string | null;
  readonly overrideByEmail: string | null;
  readonly overrideAt: string | null;
  readonly lastBlockedClockOutAt: string | null;
  readonly lastBlockedClockOutLga: string | null;
  readonly lastBlockedClockOutReason: string | null;
}

export interface AttendanceDailySummary {
  readonly workDate: string;
  readonly dailyLimitSeconds: number; // 28800 (8 hours)
  readonly completedSecondsToday: number;
  readonly activeElapsedSeconds: number;
  readonly totalWorkedSecondsToday: number;
  readonly remainingSecondsToday: number;
  readonly eightHoursCompleted: boolean;
  readonly dailyLimitReached: boolean;
  readonly canClockOutNow: boolean;
  readonly operationalStatus: AttendanceOperationalStatus;
  readonly expectedClockOutAt: string | null;
  readonly serverNowIso: string;
}

export interface AttendanceMonthlySummary {
  readonly month: string; // YYYY-MM
  readonly totalDaysAttended: number;
  readonly completedEightHourSessions: number;
  readonly totalHoursWorked: number;
  readonly totalWorkedSeconds: number;
  readonly lateArrivalCount: number;
  readonly missedOrIncompleteCount: number;
  readonly overrideCount: number;
}

export interface OrgAttendanceDashboardMetrics {
  readonly totalEmployees: number;
  readonly presentToday: number;
  readonly notYetClockedIn: number;
  readonly currentlyWorking: number;
  readonly completedEightHourSessions: number;
  readonly attendanceExceptions: number;
  readonly lateArrivals: number;
  readonly missingClockOuts: number;
  readonly attendanceByLga: readonly {
    readonly lgaCode: string | null;
    readonly lgaName: string;
    readonly stateName: string | null;
    readonly totalSessions: number;
    readonly activeSessions: number;
  }[];
  readonly dailyTrends: readonly {
    readonly date: string;
    readonly clockIns: number;
    readonly completedEightHours: number;
    readonly exceptions: number;
  }[];
}

export interface SuperAdminAttendanceMetrics {
  readonly organizationsUsingAttendance: number;
  readonly totalClockIns: number;
  readonly totalClockOuts: number;
  readonly activeWorkSessions: number;
  readonly attendanceExceptions: number;
  readonly configuredLgaBoundaryCount: number;
  readonly totalNigerianLgaCount: number;
  readonly organizationTrends: readonly {
    readonly organizationId: string;
    readonly organizationName: string;
    readonly organizationCode: string;
    readonly totalClockIns: number;
    readonly activeSessions: number;
    readonly completedSessions: number;
  }[];
  readonly lgaDistribution: readonly {
    readonly stateName: string;
    readonly lgaName: string;
    readonly sessionCount: number;
    readonly activeCount: number;
  }[];
}

export interface AttendanceExceptionRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly userDisplayName: string | null;
  readonly userEmail: string | null;
  readonly eventType: string;
  readonly operationalStatus: AttendanceOperationalStatus;
  readonly lgaCode: string | null;
  readonly lgaName: string | null;
  readonly message: string;
  readonly accuracyMeters: number | null;
  readonly createdAt: string;
}

export interface AttendanceGpsOverviewResponse {
  readonly activeSession: AttendanceSessionRecord | null;
  readonly dailySummary: AttendanceDailySummary;
  readonly monthlySummary: AttendanceMonthlySummary;
  readonly assignedLga: UserLgaAssignmentRecord | null;
  readonly policy: OrganizationAttendancePolicyRecord;
  readonly geofenceReady: boolean;
  readonly geofenceStatusMessage: string;
  readonly mySessions: readonly AttendanceSessionRecord[];
  readonly myGpsCaptures: readonly GpsCaptureLogRecord[];
  readonly myExceptions: readonly AttendanceExceptionRecord[];
  readonly organizationDashboard: OrgAttendanceDashboardMetrics | null;
  readonly organizationSessions: readonly AttendanceSessionRecord[];
  readonly organizationAssignments: readonly UserLgaAssignmentRecord[];
  readonly organizationExceptions: readonly AttendanceExceptionRecord[];
  readonly superAdminDashboard: SuperAdminAttendanceMetrics | null;
}
