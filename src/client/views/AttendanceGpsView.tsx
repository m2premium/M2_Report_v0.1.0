import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Globe2,
  History,
  Lock,
  LogIn,
  LogOut,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Upload,
  Users,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  NIGERIA_STATES_AND_LGAS,
  buildNigeriaLgaCode,
} from '../../shared/data/nigeriaLgas.ts';
import type {
  AttendanceGpsLocationResolved,
  AttendanceGpsOverviewResponse,
  AttendanceOperationalStatus,
  AttendanceSessionRecord,
  LgaBoundarySummary,
} from '../../shared/types/attendanceGps.ts';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type {
  ExportJobRecord,
  OrganizationMemberRecord,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';
import { useBackHandler } from '../lib/backNavigation.ts';

type WorkspaceTab = 'workspace' | 'history' | 'org_admin' | 'super_admin';

const STATUS_DISPLAY: Record<
  AttendanceOperationalStatus,
  { label: string; className: string }
> = {
  NOT_CLOCKED_IN: {
    label: 'Not Clocked In',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
  },
  CLOCKED_IN: {
    label: 'Clocked In',
    className: 'bg-blue-50 text-blue-800 border-blue-300',
  },
  WORKING: {
    label: 'Working',
    className: 'bg-blue-100 text-blue-900 border-blue-400',
  },
  EIGHT_HOURS_COMPLETED: {
    label: '8 Hours Completed',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-300',
  },
  CLOCKED_OUT: {
    label: 'Clocked Out',
    className: 'bg-emerald-100 text-emerald-900 border-emerald-400',
  },
  LOCATION_RESTRICTED: {
    label: 'Location Restricted',
    className: 'bg-red-50 text-red-800 border-red-300',
  },
  GPS_PERMISSION_DENIED: {
    label: 'GPS Permission Denied',
    className: 'bg-red-100 text-red-900 border-red-400',
  },
  GPS_INACCURATE: {
    label: 'GPS Inaccurate',
    className: 'bg-amber-50 text-amber-800 border-amber-300',
  },
  ATTENDANCE_EXCEPTION: {
    label: 'Attendance Exception',
    className: 'bg-red-50 text-red-900 border-red-400',
  },
  ADMIN_OVERRIDE: {
    label: 'Admin Override',
    className: 'bg-amber-100 text-amber-900 border-amber-400',
  },
};

function formatHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

function makeOfflineCacheKey(orgId: string, userId: string): string {
  return `m2_attendance_active_snapshot_${orgId}_${userId}`;
}

class GpsAcquisitionError extends Error {
  readonly code: 'PERMISSION_DENIED' | 'UNSUPPORTED' | 'UNAVAILABLE';
  constructor(
    code: 'PERMISSION_DENIED' | 'UNSUPPORTED' | 'UNAVAILABLE',
    message: string,
  ) {
    super(message);
    this.code = code;
  }
}

function acquireBrowserCoordinates(): Promise<{
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  clientTimestamp: string;
}> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(
        new GpsAcquisitionError(
          'UNSUPPORTED',
          'GPS location capture is not supported on this device browser.',
        ),
      );
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          latitude: Number(position.coords.latitude.toFixed(6)),
          longitude: Number(position.coords.longitude.toFixed(6)),
          accuracyMeters: Number.isFinite(position.coords.accuracy)
            ? Math.round(position.coords.accuracy)
            : null,
          clientTimestamp: new Date(
            position.timestamp || Date.now(),
          ).toISOString(),
        });
      },
      (geoErr) => {
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          reject(
            new GpsAcquisitionError(
              'PERMISSION_DENIED',
              'Location permission was denied. Enable browser location access for this site and retry.',
            ),
          );
          return;
        }
        reject(
          new GpsAcquisitionError(
            'UNAVAILABLE',
            geoErr.message || 'Unable to acquire live GPS coordinates.',
          ),
        );
      },
      {
        enableHighAccuracy: true,
        timeout: 15_000,
        maximumAge: 0,
      },
    );
  });
}

function OperationalStatusBadge({
  status,
}: {
  status: AttendanceOperationalStatus;
}) {
  const meta = STATUS_DISPLAY[status] ?? STATUS_DISPLAY.NOT_CLOCKED_IN;
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-md border text-[11px] font-semibold tracking-wide ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}

export default function AttendanceGpsView() {
  const {
    apiClient,
    activeOrganizationId,
    activeMembership,
    effectiveRole,
    principal,
    isOnline,
  } = usePlatform();

  const isOrgAdmin =
    effectiveRole === 'org_admin' || effectiveRole === 'super_admin';
  const isSuperAdmin = effectiveRole === 'super_admin';

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('workspace');
  useBackHandler(activeTab !== 'workspace', () => setActiveTab('workspace'));
  const [overview, setOverview] =
    useState<AttendanceGpsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Explicit user location consent
  const [consentGranted, setConsentGranted] = useState(false);

  // GPS Capture & Shift Clocking
  const [capturingGps, setCapturingGps] = useState(false);
  const [latestResolvedGps, setLatestResolvedGps] =
    useState<AttendanceGpsLocationResolved | null>(null);
  const [clockBusy, setClockBusy] = useState(false);
  const [clientStatusOverride, setClientStatusOverride] =
    useState<AttendanceOperationalStatus | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // History & Module 006 Export state
  const [historyItems, setHistoryItems] = useState<AttendanceSessionRecord[]>(
    [],
  );
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [filterFromDate, setFilterFromDate] = useState('');
  const [filterToDate, setFilterToDate] = useState('');
  const [filterLgaCode, setFilterLgaCode] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterUserId, setFilterUserId] = useState('');
  const [filterOrgId, setFilterOrgId] = useState('');
  const [exportBusyFormat, setExportBusyFormat] = useState<
    'csv' | 'xlsx' | 'pdf' | null
  >(null);

  // Organization Admin states
  const [orgMembers, setOrgMembers] = useState<
    readonly OrganizationMemberRecord[]
  >([]);
  const [assignUserId, setAssignUserId] = useState('');
  const [assignStateName, setAssignStateName] = useState(
    NIGERIA_STATES_AND_LGAS[0].stateName,
  );
  const [assignLgaCode, setAssignLgaCode] = useState('');
  const [assignNotes, setAssignNotes] = useState('');
  const [assignmentBusy, setAssignmentBusy] = useState(false);

  const [policyStateName, setPolicyStateName] = useState(
    NIGERIA_STATES_AND_LGAS[0].stateName,
  );
  const [policyDefaultLgaCode, setPolicyDefaultLgaCode] = useState('');
  const [policyMaxAccuracy, setPolicyMaxAccuracy] = useState('150');
  const [policyExpectedClockIn, setPolicyExpectedClockIn] = useState('');
  const [policyMaxSpeed, setPolicyMaxSpeed] = useState('250');
  const [policyRequireConsent, setPolicyRequireConsent] = useState(true);
  const [policyBusy, setPolicyBusy] = useState(false);

  const [overrideTarget, setOverrideTarget] =
    useState<AttendanceSessionRecord | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideBusy, setOverrideBusy] = useState(false);

  // Super Admin Boundary Management states
  const [directoryStateFilter, setDirectoryStateFilter] = useState('Lagos');
  const [directorySearch, setDirectorySearch] = useState('');
  const [directoryLgas, setDirectoryLgas] = useState<LgaBoundarySummary[]>([]);
  const [directoryConfiguredCount, setDirectoryConfiguredCount] = useState(0);
  const [directoryTotalCount, setDirectoryTotalCount] = useState(774);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [syncingLgaCode, setSyncingLgaCode] = useState<string | null>(null);

  const [geoJsonText, setGeoJsonText] = useState('');
  const [geoJsonSourceName, setGeoJsonSourceName] = useState(
    'Authoritative Nigerian LGA GeoJSON',
  );
  const [geoJsonFallbackLga, setGeoJsonFallbackLga] = useState('');
  const [importingGeoJson, setImportingGeoJson] = useState(false);

  const loadOverview = useCallback(async () => {
    if (!activeOrganizationId) {
      setOverview(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<AttendanceGpsOverviewResponse>(
        '/attendance-gps/overview',
      );
      setOverview(res.data);
      const parsedServerNow = Date.parse(res.data.dailySummary.serverNowIso);
      if (Number.isFinite(parsedServerNow)) {
        setServerOffsetMs(parsedServerNow - Date.now());
      }
      setPolicyMaxAccuracy(String(res.data.policy.maxGpsAccuracyMeters));
      setPolicyExpectedClockIn(res.data.policy.expectedClockInTime ?? '');
      setPolicyMaxSpeed(String(res.data.policy.maxSpeedKmh));
      setPolicyRequireConsent(res.data.policy.requireExplicitConsent);
      setPolicyDefaultLgaCode(res.data.policy.defaultLgaCode ?? '');
      if (res.data.policy.defaultStateName) {
        setPolicyStateName(res.data.policy.defaultStateName);
      }

      if (principal?.userId && typeof window !== 'undefined') {
        const key = makeOfflineCacheKey(activeOrganizationId, principal.userId);
        if (res.data.activeSession) {
          window.localStorage.setItem(
            key,
            JSON.stringify({
              activeSession: res.data.activeSession,
              dailySummary: res.data.dailySummary,
            }),
          );
        } else {
          window.localStorage.removeItem(key);
        }
      }
    } catch (err) {
      // Offline snapshot fallback so active timer keeps displaying safely
      if (principal?.userId && typeof window !== 'undefined') {
        const raw = window.localStorage.getItem(
          makeOfflineCacheKey(activeOrganizationId, principal.userId),
        );
        if (raw) {
          try {
            const cached = JSON.parse(raw) as {
              activeSession: AttendanceSessionRecord;
              dailySummary: AttendanceGpsOverviewResponse['dailySummary'];
            };
            setOverview((prev) =>
              prev
                ? {
                    ...prev,
                    activeSession: cached.activeSession,
                    dailySummary: cached.dailySummary,
                  }
                : null,
            );
          } catch {
            // Ignore corrupt cache
          }
        }
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to refresh Attendance & GPS data.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId, principal?.userId]);

  const loadOrgMembers = useCallback(async () => {
    if (!activeOrganizationId || !isOrgAdmin) {
      setOrgMembers([]);
      return;
    }
    try {
      const res = await apiClient.get<
        PaginatedResult<OrganizationMemberRecord>
      >('/org/users?limit=100');
      setOrgMembers(res.data.items);
      if (!assignUserId && res.data.items.length > 0) {
        setAssignUserId(res.data.items[0].userId);
      }
    } catch {
      // Optional enrichment for member selector
    }
  }, [apiClient, activeOrganizationId, isOrgAdmin, assignUserId]);

  const loadHistory = useCallback(async () => {
    if (!activeOrganizationId) return;
    setHistoryLoading(true);
    try {
      const params = new URLSearchParams();
      if (filterFromDate) params.set('fromDate', filterFromDate);
      if (filterToDate) params.set('toDate', filterToDate);
      if (filterLgaCode) params.set('lgaCode', filterLgaCode);
      if (filterStatus) params.set('status', filterStatus);
      if (isOrgAdmin && filterUserId) params.set('filterUserId', filterUserId);
      if (isSuperAdmin && filterOrgId) {
        params.set('filterOrganizationId', filterOrgId);
      }
      params.set('limit', '100');

      const res = await apiClient.get<{
        items: AttendanceSessionRecord[];
        total: number;
      }>(`/attendance-gps/history?${params.toString()}`);
      setHistoryItems(res.data.items);
      setHistoryTotal(res.data.total);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load attendance history.',
      );
    } finally {
      setHistoryLoading(false);
    }
  }, [
    apiClient,
    activeOrganizationId,
    filterFromDate,
    filterToDate,
    filterLgaCode,
    filterStatus,
    filterUserId,
    filterOrgId,
    isOrgAdmin,
    isSuperAdmin,
  ]);

  const loadLgaDirectory = useCallback(async () => {
    if (!activeOrganizationId) return;
    setDirectoryLoading(true);
    try {
      const params = new URLSearchParams();
      if (directoryStateFilter) params.set('stateName', directoryStateFilter);
      if (directorySearch.trim()) params.set('search', directorySearch.trim());
      const res = await apiClient.get<{
        lgas: LgaBoundarySummary[];
        configuredCount: number;
        totalNigerianLgaCount: number;
      }>(`/attendance-gps/lga-directory?${params.toString()}`);
      setDirectoryLgas(res.data.lgas);
      setDirectoryConfiguredCount(res.data.configuredCount);
      setDirectoryTotalCount(res.data.totalNigerianLgaCount);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load Nigerian LGA boundary directory.',
      );
    } finally {
      setDirectoryLoading(false);
    }
  }, [apiClient, activeOrganizationId, directoryStateFilter, directorySearch]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (isOrgAdmin) {
      void loadOrgMembers();
    }
  }, [isOrgAdmin, loadOrgMembers]);

  useEffect(() => {
    if (activeTab === 'history') {
      void loadHistory();
    } else if (activeTab === 'super_admin' && isSuperAdmin) {
      void loadLgaDirectory();
    }
  }, [activeTab, isSuperAdmin, loadHistory, loadLgaDirectory]);

  // Live 1-second timer tick derived from server clock offset while clocked in
  useEffect(() => {
    if (!overview?.activeSession) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [overview?.activeSession]);

  const liveTiming = useMemo(() => {
    if (!overview) {
      return {
        activeElapsed: 0,
        totalToday: 0,
        remainingToday: 28800,
        dailyLimit: 28800,
        eightHoursCompleted: false,
        canClockOutNow: false,
        progressPercent: 0,
        operationalStatus: 'NOT_CLOCKED_IN' as AttendanceOperationalStatus,
      };
    }

    const dailyLimit = overview.dailySummary.dailyLimitSeconds;
    const completedToday = overview.dailySummary.completedSecondsToday;
    const active = overview.activeSession;

    let activeElapsed = 0;
    let canClockOutNow = false;
    let eightHoursCompleted = overview.dailySummary.eightHoursCompleted;
    let operationalStatus = overview.dailySummary.operationalStatus;

    if (active && active.status === 'CLOCKED_IN') {
      const syncedNow = nowMs + serverOffsetMs;
      const clockInMs = Date.parse(active.clockInAt);
      const rawElapsed = Math.max(
        0,
        Math.floor((syncedNow - clockInMs) / 1000),
      );
      const cap = Math.max(
        0,
        Math.min(active.targetShiftSeconds, dailyLimit - completedToday),
      );
      activeElapsed = Math.min(rawElapsed, cap);
      canClockOutNow = rawElapsed >= active.targetShiftSeconds;
      eightHoursCompleted = canClockOutNow;
      operationalStatus = canClockOutNow
        ? 'EIGHT_HOURS_COMPLETED'
        : rawElapsed < 60
          ? 'CLOCKED_IN'
          : 'WORKING';
    }

    const totalToday = Math.min(dailyLimit, completedToday + activeElapsed);
    const remainingToday =
      active && active.status === 'CLOCKED_IN'
        ? Math.max(0, active.targetShiftSeconds - activeElapsed)
        : Math.max(0, dailyLimit - totalToday);
    const progressPercent = Math.min(
      100,
      Math.round((totalToday / dailyLimit) * 100),
    );

    return {
      activeElapsed,
      totalToday,
      remainingToday,
      dailyLimit,
      eightHoursCompleted,
      canClockOutNow,
      progressPercent,
      operationalStatus: clientStatusOverride ?? operationalStatus,
    };
  }, [overview, nowMs, serverOffsetMs, clientStatusOverride]);

  const assignStateLgas = useMemo(() => {
    const found = NIGERIA_STATES_AND_LGAS.find(
      (s) => s.stateName === assignStateName,
    );
    if (!found) return [];
    return found.lgas.map((lgaName) => ({
      lgaCode: buildNigeriaLgaCode(found.stateCode, lgaName),
      lgaName,
    }));
  }, [assignStateName]);

  const policyStateLgas = useMemo(() => {
    const found = NIGERIA_STATES_AND_LGAS.find(
      (s) => s.stateName === policyStateName,
    );
    if (!found) return [];
    return found.lgas.map((lgaName) => ({
      lgaCode: buildNigeriaLgaCode(found.stateCode, lgaName),
      lgaName,
    }));
  }, [policyStateName]);

  const recordClientGpsError = async (
    eventType: 'GPS_PERMISSION_DENIED' | 'GPS_INACCURATE',
    message: string,
  ) => {
    setClientStatusOverride(eventType);
    try {
      await apiClient.post('/attendance-gps/events/gps-status', {
        eventType,
        message,
      });
    } catch {
      // Non-fatal if offline
    }
  };

  const handleCaptureGps = async () => {
    setError(null);
    setBanner(null);
    setClientStatusOverride(null);

    if (overview?.policy.requireExplicitConsent && !consentGranted) {
      setError(
        'Please confirm the location capture consent checkbox before acquiring GPS coordinates.',
      );
      return;
    }

    setCapturingGps(true);
    try {
      const coords = await acquireBrowserCoordinates();
      const res = await apiClient.post<{
        resolved: AttendanceGpsLocationResolved;
      }>('/attendance-gps/capture', {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracyMeters: coords.accuracyMeters,
        purpose: 'gps_capture',
        consentGranted: true,
        clientTimestamp: coords.clientTimestamp,
      });
      setLatestResolvedGps(res.data.resolved);
      setBanner(
        res.data.resolved.lgaCode
          ? `GPS verified inside ${res.data.resolved.lgaName}, ${res.data.resolved.stateName}.`
          : `GPS captured (${res.data.resolved.latitude}, ${res.data.resolved.longitude}). No active polygon boundary covers this coordinate yet.`,
      );
      await loadOverview();
    } catch (err) {
      if (
        err instanceof GpsAcquisitionError &&
        err.code === 'PERMISSION_DENIED'
      ) {
        await recordClientGpsError('GPS_PERMISSION_DENIED', err.message);
      }
      setError(
        err instanceof Error ? err.message : 'Unable to capture GPS coordinates.',
      );
    } finally {
      setCapturingGps(false);
    }
  };

  const handleClockIn = async () => {
    setError(null);
    setBanner(null);
    setClientStatusOverride(null);

    if (overview?.policy.requireExplicitConsent && !consentGranted) {
      setError(
        'Please review and tick the explicit location capture consent checkbox before Clock In.',
      );
      return;
    }

    setClockBusy(true);
    try {
      const coords = await acquireBrowserCoordinates();
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `ci-${Date.now()}`;

      const res = await apiClient.post<{
        session: AttendanceSessionRecord;
      }>('/attendance-gps/clock-in', {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracyMeters: coords.accuracyMeters,
        consentGranted: true,
        clientTimestamp: coords.clientTimestamp,
        idempotencyKey,
      });

      setNowMs(Date.now());
      setBanner(
        `Clock In confirmed (${res.data.session.attendanceRef}) in ${res.data.session.clockInLga}, ${res.data.session.clockInState}. Your 8-hour shift timer has started.`,
      );
      await loadOverview();
    } catch (err) {
      if (
        err instanceof GpsAcquisitionError &&
        err.code === 'PERMISSION_DENIED'
      ) {
        await recordClientGpsError('GPS_PERMISSION_DENIED', err.message);
      }
      setError(err instanceof Error ? err.message : 'Clock In failed.');
      await loadOverview();
    } finally {
      setClockBusy(false);
    }
  };

  const handleClockOut = async () => {
    setError(null);
    setBanner(null);
    setClientStatusOverride(null);

    if (overview?.policy.requireExplicitConsent && !consentGranted) {
      setError(
        'Please confirm location capture consent to verify your LGA for Clock Out.',
      );
      return;
    }

    setClockBusy(true);
    try {
      const coords = await acquireBrowserCoordinates();
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `co-${Date.now()}`;

      const res = await apiClient.post<{
        session: AttendanceSessionRecord;
      }>('/attendance-gps/clock-out', {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracyMeters: coords.accuracyMeters,
        consentGranted: true,
        clientTimestamp: coords.clientTimestamp,
        idempotencyKey,
      });

      setBanner(
        `Clock Out confirmed (${res.data.session.attendanceRef}) inside ${res.data.session.clockOutLga}. Total recorded duration: ${formatHms(res.data.session.workedSeconds)}.`,
      );
      await loadOverview();
    } catch (err) {
      if (
        err instanceof GpsAcquisitionError &&
        err.code === 'PERMISSION_DENIED'
      ) {
        await recordClientGpsError('GPS_PERMISSION_DENIED', err.message);
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Clock Out rejected. Verify 8-hour completion and Clock-In LGA location.',
      );
      await loadOverview();
    } finally {
      setClockBusy(false);
    }
  };

  const handleExportAttendance = async (format: 'csv' | 'xlsx' | 'pdf') => {
    setError(null);
    setBanner(null);
    setExportBusyFormat(format);
    try {
      const createRes = await apiClient.post<ExportJobRecord>('/org/exports', {
        sourceModuleId: 'm2-attendance-gps',
        resourceType: 'attendance_report',
        format,
        title: `Attendance Report ${filterFromDate || 'All'}`,
        filters: {
          fromDate: filterFromDate || undefined,
          toDate: filterToDate || undefined,
          lgaCode: filterLgaCode || undefined,
          status: filterStatus || undefined,
          filterUserId:
            isOrgAdmin && filterUserId ? Number(filterUserId) : undefined,
          filterOrganizationId:
            isSuperAdmin && filterOrgId ? Number(filterOrgId) : undefined,
        },
        formattingOptions:
          format === 'pdf'
            ? {
                orientation: 'landscape',
                includeSummary: true,
                includePageNumbers: true,
              }
            : undefined,
      });

      const jobId = createRes.data.id;
      await apiClient.post('/org/exports/process', {});

      let finalJob = createRes.data;
      for (let attempt = 0; attempt < 8; attempt++) {
        const pollRes = await apiClient.get<ExportJobRecord>(
          `/org/exports/${jobId}`,
        );
        finalJob = pollRes.data;
        if (
          finalJob.status === 'COMPLETED' ||
          finalJob.status === 'FAILED'
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 700));
      }

      if (finalJob.status === 'COMPLETED' && finalJob.outputFileId) {
        const { blob, fileName } = await apiClient.downloadBlob(
          `/org/exports/${finalJob.id}/download`,
        );
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download =
          fileName || `${finalJob.exportCode.toLowerCase()}.${format}`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
        setBanner(
          `Attendance ${format.toUpperCase()} export (${finalJob.exportCode}) downloaded.`,
        );
      } else if (finalJob.status === 'FAILED') {
        throw new Error(
          finalJob.errorMessage || 'Attendance export generation failed.',
        );
      } else {
        setBanner(
          `Attendance export "${finalJob.exportCode}" is queued in the Exports tab.`,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to export attendance report.',
      );
    } finally {
      setExportBusyFormat(null);
    }
  };

  const handleAssignUserLga = async (event: FormEvent) => {
    event.preventDefault();
    if (!assignUserId || !assignLgaCode) {
      setError('Select both a member and an official Nigerian LGA.');
      return;
    }
    setError(null);
    setBanner(null);
    setAssignmentBusy(true);
    try {
      const res = await apiClient.post('/attendance-gps/assignments', {
        userId: Number(assignUserId),
        lgaCode: assignLgaCode,
        notes: assignNotes.trim() || null,
      });
      setBanner(
        `Assigned work LGA ${(res.data as { lgaName: string }).lgaName} successfully.`,
      );
      setAssignNotes('');
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to assign work LGA.',
      );
    } finally {
      setAssignmentBusy(false);
    }
  };

  const handleUpdatePolicy = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);
    setPolicyBusy(true);
    try {
      await apiClient.put('/attendance-gps/policy', {
        defaultLgaCode: policyDefaultLgaCode || null,
        maxGpsAccuracyMeters: Number(policyMaxAccuracy),
        expectedClockInTime: policyExpectedClockIn.trim() || null,
        maxSpeedKmh: Number(policyMaxSpeed),
        requireExplicitConsent: policyRequireConsent,
      });
      setBanner('Organization attendance geofencing policy updated.');
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to update attendance policy.',
      );
    } finally {
      setPolicyBusy(false);
    }
  };

  const handleSubmitOverride = async (event: FormEvent) => {
    event.preventDefault();
    if (!overrideTarget) return;
    setError(null);
    setBanner(null);
    setOverrideBusy(true);
    try {
      await apiClient.post(
        `/attendance-gps/sessions/${overrideTarget.id}/override`,
        {
          reason: overrideReason.trim(),
        },
      );
      setBanner(
        `Admin override recorded for ${overrideTarget.attendanceRef} with full audit trail.`,
      );
      setOverrideTarget(null);
      setOverrideReason('');
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to apply administrator override.',
      );
    } finally {
      setOverrideBusy(false);
    }
  };

  const handleImportGeoJson = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);
    setImportingGeoJson(true);
    try {
      const parsed = JSON.parse(geoJsonText) as unknown;
      const res = await apiClient.post<{
        importedCount: number;
        skippedCount: number;
      }>('/attendance-gps/boundaries/import', {
        geoJson: parsed,
        sourceName: geoJsonSourceName.trim(),
        fallbackLgaCode: geoJsonFallbackLga || undefined,
      });
      setBanner(
        `Imported ${res.data.importedCount} authoritative LGA boundary polygon(s).`,
      );
      setGeoJsonText('');
      await Promise.all([loadLgaDirectory(), loadOverview()]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Invalid GeoJSON or unable to import LGA boundaries.',
      );
    } finally {
      setImportingGeoJson(false);
    }
  };

  const handleGeoJsonFileSelect = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setGeoJsonText(text);
    } catch {
      setError('Unable to read selected GeoJSON file.');
    }
  };

  const handleSyncOsmBoundary = async (lgaCode: string) => {
    setError(null);
    setBanner(null);
    setSyncingLgaCode(lgaCode);
    try {
      const res = await apiClient.post<LgaBoundarySummary>(
        '/attendance-gps/boundaries/sync-osm',
        { lgaCode },
      );
      setBanner(
        `Synchronized boundary polygon for ${res.data.lgaName}, ${res.data.stateName} (${res.data.vertexCount} vertices).`,
      );
      await Promise.all([loadLgaDirectory(), loadOverview()]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to synchronize authoritative LGA boundary polygon.',
      );
    } finally {
      setSyncingLgaCode(null);
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No organization selected"
        description="Select an organization workspace to use Attendance & GPS."
      />
    );
  }

  if (loading && !overview) {
    return <LoadingState label="Loading Attendance & GPS..." rows={4} />;
  }

  const activeSession = overview?.activeSession ?? null;
  const assignedLga = overview?.assignedLga ?? null;
  const geofenceReady = overview?.geofenceReady ?? false;

  return (
    <div className="space-y-5">
      {/* Global Blue-to-White Gradient Header Banner */}
      <div className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              Attendance &amp; GPS Geofencing
            </h1>
            {!isOnline ? (
              <span
                data-badge="true"
                className="px-2.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[11px] font-bold"
              >
                Offline Cache Active
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-xs sm:text-sm">
            GPS-only attendance: morning Clock In &amp; evening Clock Out with 8 hours in between
            {principal?.assignedUid ? (
              <>
                {' '}
                ·{' '}
                <span className="font-mono font-bold">
                  UID: {principal.assignedUid}
                </span>
              </>
            ) : null}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadOverview()}
          className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-2 shrink-0 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-selected={activeTab === 'workspace'}
          onClick={() => setActiveTab('workspace')}
          className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-2 cursor-pointer"
        >
          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Attendance Workspace</span>
        </button>

        <button
          type="button"
          aria-selected={activeTab === 'history'}
          onClick={() => setActiveTab('history')}
          className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-2 cursor-pointer"
        >
          <History className="w-3.5 h-3.5" aria-hidden="true" />
          <span>History &amp; Reports</span>
        </button>

        {isOrgAdmin ? (
          <button
            type="button"
            aria-selected={activeTab === 'org_admin'}
            onClick={() => setActiveTab('org_admin')}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-2 cursor-pointer"
          >
            <Users className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Organization Admin</span>
          </button>
        ) : null}

        {isSuperAdmin ? (
          <button
            type="button"
            aria-selected={activeTab === 'super_admin'}
            onClick={() => setActiveTab('super_admin')}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-2 cursor-pointer"
          >
            <Globe2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Platform &amp; LGA Boundaries</span>
          </button>
        ) : null}
      </div>

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
      ) : null}
      {error ? <ErrorState message={error} /> : null}

      {/* TAB 1: USER WORKSPACE & LIVE TIMER */}
      {activeTab === 'workspace' && overview ? (
        <div className="space-y-5">
          {/* Assigned Organization & LGA Geofence Status */}
          <section
            className={`rounded-xl border p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
              geofenceReady
                ? 'bg-white border-slate-200'
                : 'bg-red-50/70 border-red-300'
            }`}
          >
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <OperationalStatusBadge status={liveTiming.operationalStatus} />
                <span className="text-xs font-semibold text-slate-700">
                  Organization:{' '}
                  {activeMembership?.organizationName ??
                    `Org #${activeOrganizationId}`}
                </span>
                {assignedLga ? (
                  <span className="text-xs font-semibold text-blue-800">
                    · Assigned LGA: {assignedLga.lgaName},{' '}
                    {assignedLga.stateName}
                  </span>
                ) : null}
              </div>
              <p
                className={`text-xs ${
                  geofenceReady ? 'text-slate-600' : 'text-red-800 font-medium'
                }`}
              >
                {overview.geofenceStatusMessage}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 font-mono tabular-nums shrink-0">
              <span>Max GPS Accuracy: ±{overview.policy.maxGpsAccuracyMeters}m</span>
              {overview.policy.expectedClockInTime ? (
                <span>Shift Start: {overview.policy.expectedClockInTime} UTC</span>
              ) : null}
            </div>
          </section>

          {/* Main Grid: Active Shift + GPS Capture */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Clock In -> Active Shift -> 8-Hour Timer -> Clock Out */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 flex flex-col justify-between">
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Clock className="w-4 h-4 text-blue-700" aria-hidden="true" />
                    <h2 className="text-base font-semibold text-slate-900">
                      Daily Attendance &amp; 8-Hour Timer
                    </h2>
                  </div>
                  <OperationalStatusBadge
                    status={liveTiming.operationalStatus}
                  />
                </div>

                {/* Live Timer Readout */}
                <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/80 space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-3">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        Live Elapsed Working Time
                      </p>
                      <p className="text-3xl sm:text-4xl font-bold font-mono tabular-nums text-slate-900">
                        {formatHms(
                          activeSession
                            ? liveTiming.activeElapsed
                            : liveTiming.totalToday,
                        )}
                      </p>
                    </div>
                    <div className="text-right text-xs font-mono tabular-nums text-slate-700 space-y-0.5">
                      <p>
                        Total Today: {formatHms(liveTiming.totalToday)} / 08:00:00
                      </p>
                      <p
                        className={
                          liveTiming.canClockOutNow
                            ? 'text-emerald-700 font-semibold'
                            : 'text-slate-600'
                        }
                      >
                        Remaining: {formatHms(liveTiming.remainingToday)}
                      </p>
                    </div>
                  </div>

                  <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        liveTiming.eightHoursCompleted
                          ? 'bg-emerald-600'
                          : 'bg-blue-700'
                      }`}
                      style={{ width: `${liveTiming.progressPercent}%` }}
                    />
                  </div>

                  {activeSession ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-xs">
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <p className="text-[11px] text-slate-500">Clock In Time</p>
                        <p className="font-mono font-semibold text-slate-900 tabular-nums">
                          {new Date(activeSession.clockInAt).toLocaleString()}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Ref: {activeSession.attendanceRef}
                        </p>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <p className="text-[11px] text-slate-500">
                          Expected 8-Hour Completion
                        </p>
                        <p className="font-mono font-semibold text-slate-900 tabular-nums">
                          {new Date(
                            activeSession.expectedClockOutAt,
                          ).toLocaleString()}
                        </p>
                        <p className="text-[11px] text-emerald-700 mt-0.5">
                          {activeSession.clockInGpsStatus}
                        </p>
                      </div>
                      <div className="sm:col-span-2 bg-blue-50/70 border border-blue-200 rounded-lg p-2.5 flex items-start gap-2">
                        <Lock
                          className="w-4 h-4 text-red-600 shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                        <div className="space-y-0.5">
                          <p className="font-semibold text-slate-900">
                            Same-LGA Lock: {activeSession.clockInLga},{' '}
                            {activeSession.clockInState}
                          </p>
                          <p className="text-slate-600">
                            {liveTiming.canClockOutNow
                              ? `8-hour requirement satisfied. Clock Out inside ${activeSession.clockInLga} to close your shift.`
                              : `Clock Out remains locked until 8 hours elapse (${formatHms(liveTiming.remainingToday)} remaining) and must happen inside ${activeSession.clockInLga}.`}
                          </p>
                        </div>
                      </div>
                      {activeSession.lastBlockedClockOutReason ? (
                        <div className="sm:col-span-2 bg-red-50 border border-red-200 rounded-lg p-2.5 text-red-800 flex items-start gap-2">
                          <ShieldAlert
                            className="w-4 h-4 shrink-0 mt-0.5"
                            aria-hidden="true"
                          />
                          <span>{activeSession.lastBlockedClockOutReason}</span>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <p className="text-[11px] text-slate-500">
                          Clock-In Location Status
                        </p>
                        <p className="font-semibold text-slate-900">
                          {overview.mySessions[0]?.workDate ===
                          overview.dailySummary.workDate
                            ? overview.mySessions[0].clockInGpsStatus
                            : geofenceReady
                              ? 'Ready for Polygon Verification'
                              : 'Configuration Incomplete'}
                        </p>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <p className="text-[11px] text-slate-500">
                          Clock-Out Location Status
                        </p>
                        <p className="font-semibold text-slate-900">
                          {overview.mySessions[0]?.workDate ===
                          overview.dailySummary.workDate
                            ? overview.mySessions[0].clockOutGpsStatus
                            : 'Pending Clock In'}
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {/* Explicit Consent & Privacy Notice */}
                <div className="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-2 text-xs">
                  <div className="flex items-start gap-2">
                    <ShieldCheck
                      className="w-4 h-4 text-blue-700 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <p className="text-slate-700 leading-relaxed">
                      <strong>Location Privacy Notice:</strong> GPS coordinates
                      are captured only when you explicitly click{' '}
                      <strong>Clock In</strong>, <strong>Clock Out</strong>, or{' '}
                      <strong>Capture GPS Coordinates</strong> (no continuous or
                      background tracking). Coordinates are encrypted at rest and
                      verified solely against your assigned Nigerian LGA
                      polygon.
                    </p>
                  </div>
                  <label className="flex items-center gap-2 font-medium text-slate-900 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={consentGranted}
                      onChange={(e) => setConsentGranted(e.target.checked)}
                      className="w-4 h-4 accent-blue-700"
                    />
                    <span>
                      I consent to single-event GPS location capture for LGA
                      attendance verification.
                    </span>
                  </label>
                </div>
              </div>

              {/* Primary Clock In / Clock Out Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={
                    clockBusy ||
                    Boolean(activeSession) ||
                    overview.dailySummary.dailyLimitReached ||
                    !geofenceReady
                  }
                  onClick={() => void handleClockIn()}
                  className="min-h-[48px] px-5 py-3 text-sm font-bold rounded-xl border border-[#1677D2] inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <LogIn className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {clockBusy && !activeSession
                      ? 'Verifying LGA...'
                      : activeSession
                        ? 'Session Active'
                        : overview.dailySummary.dailyLimitReached
                          ? '8h Completed Today'
                          : 'Clock In'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={
                    clockBusy || !activeSession || !liveTiming.canClockOutNow
                  }
                  onClick={() => void handleClockOut()}
                  className="min-h-[48px] px-5 py-3 text-sm font-bold rounded-xl border border-[#1677D2] inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {clockBusy && activeSession
                      ? 'Verifying LGA...'
                      : activeSession && !liveTiming.canClockOutNow
                        ? `Clock Out (${formatHms(liveTiming.remainingToday)} left)`
                        : 'Clock Out'}
                  </span>
                </button>
              </div>
            </section>

            {/* Independent GPS Capture + Monthly Summary */}
            <div className="space-y-5">
              {/* Monthly Summary KPIs */}
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-slate-900">
                    Monthly Attendance Summary ({overview.monthlySummary.month})
                  </h2>
                  <span className="text-xs font-mono text-slate-500">
                    {overview.monthlySummary.totalHoursWorked}h recorded
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs tabular-nums">
                  <div className="border border-slate-200 rounded-lg p-3 bg-slate-50">
                    <p className="text-slate-500">Days Attended</p>
                    <p className="text-lg font-bold font-mono text-slate-900">
                      {overview.monthlySummary.totalDaysAttended}
                    </p>
                  </div>
                  <div className="border border-slate-200 rounded-lg p-3 bg-slate-50">
                    <p className="text-slate-500">Completed 8h Shifts</p>
                    <p className="text-lg font-bold font-mono text-emerald-700">
                      {overview.monthlySummary.completedEightHourSessions}
                    </p>
                  </div>
                  <div className="border border-slate-200 rounded-lg p-3 bg-slate-50">
                    <p className="text-slate-500">Total Hours Worked</p>
                    <p className="text-lg font-bold font-mono text-blue-700">
                      {overview.monthlySummary.totalHoursWorked} hrs
                    </p>
                  </div>
                  <div className="border border-slate-200 rounded-lg p-3 bg-slate-50">
                    <p className="text-slate-500">Late Arrivals</p>
                    <p className="text-lg font-bold font-mono text-amber-700">
                      {overview.monthlySummary.lateArrivalCount}
                    </p>
                  </div>
                  <div className="border border-slate-200 rounded-lg p-3 bg-slate-50">
                    <p className="text-slate-500">Missed / Incomplete</p>
                    <p className="text-lg font-bold font-mono text-red-700">
                      {overview.monthlySummary.missedOrIncompleteCount}
                    </p>
                  </div>
                  <div className="border border-slate-200 rounded-lg p-3 bg-slate-50">
                    <p className="text-slate-500">Admin Overrides</p>
                    <p className="text-lg font-bold font-mono text-slate-900">
                      {overview.monthlySummary.overrideCount}
                    </p>
                  </div>
                </div>
              </section>

              {/* Independent GPS Coordinate Capture */}
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <MapPin className="w-4 h-4 text-blue-700" aria-hidden="true" />
                    <h2 className="text-base font-semibold text-slate-900">
                      GPS Coordinate Check
                    </h2>
                  </div>
                  <span className="text-xs font-mono text-slate-600">
                    {latestResolvedGps
                      ? latestResolvedGps.lgaName
                      : overview.myGpsCaptures[0]?.lgaName ?? 'Ready'}
                  </span>
                </div>

                {latestResolvedGps || overview.myGpsCaptures[0] ? (
                  <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50 text-xs space-y-1">
                    {(() => {
                      const cap = latestResolvedGps
                        ? {
                            lgaName: latestResolvedGps.lgaName,
                            stateName: latestResolvedGps.stateName,
                            latitude: latestResolvedGps.latitude,
                            longitude: latestResolvedGps.longitude,
                            accuracyMeters: latestResolvedGps.accuracyMeters,
                            displayAddress: latestResolvedGps.displayAddress,
                          }
                        : overview.myGpsCaptures[0];
                      return (
                        <>
                          <p className="font-bold text-slate-900">
                            {cap.lgaName}
                            {cap.stateName ? `, ${cap.stateName}` : ''}
                          </p>
                          <p className="font-mono text-slate-700 tabular-nums">
                            {cap.latitude}, {cap.longitude}
                            {cap.accuracyMeters !== null
                              ? ` (±${cap.accuracyMeters}m)`
                              : ''}
                          </p>
                          <p className="text-slate-500">{cap.displayAddress}</p>
                        </>
                      );
                    })()}
                  </div>
                ) : (
                  <p className="text-xs text-slate-600">
                    Test your live GPS coordinates against configured Nigerian
                    LGA polygon boundaries before starting work.
                  </p>
                )}

                <button
                  type="button"
                  disabled={capturingGps}
                  onClick={() => void handleCaptureGps()}
                  className="min-h-[42px] px-4 py-2 text-xs font-semibold rounded-lg border border-[#1677D2] inline-flex items-center gap-2 cursor-pointer"
                >
                  <Navigation className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {capturingGps
                      ? 'Acquiring Live GPS...'
                      : 'Capture GPS Coordinates'}
                  </span>
                </button>
              </section>
            </div>
          </div>

          {/* User Exceptions / Late Arrival / Incomplete Notices */}
          {overview.myExceptions.length > 0 ? (
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between">
                <h2 className="text-base font-bold">
                  My Attendance Alerts &amp; Exceptions
                </h2>
                <span className="text-xs font-mono font-semibold tabular-nums">
                  {overview.myExceptions.length} event(s)
                </span>
              </div>
              <div className="divide-y divide-slate-100 text-xs">
                {overview.myExceptions.slice(0, 8).map((ex) => (
                  <div
                    key={ex.id}
                    className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <OperationalStatusBadge status={ex.operationalStatus} />
                        <span className="font-mono text-slate-500">
                          {ex.eventType}
                        </span>
                      </div>
                      <p className="text-slate-800">{ex.message}</p>
                    </div>
                    <span className="font-mono text-slate-500 shrink-0 tabular-nums">
                      {new Date(ex.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* Recent My Attendance Sessions */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between">
              <h2 className="text-base font-bold">
                Recent Personal Attendance Sessions
              </h2>
              <span className="text-xs font-mono font-semibold tabular-nums">
                {overview.mySessions.length} record(s)
              </span>
            </div>
            {overview.mySessions.length === 0 ? (
              <p className="p-5 text-xs text-slate-600">
                No attendance sessions recorded yet. Confirm consent and tap
                Clock In inside your assigned Nigerian LGA to begin.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-600">
                      <th className="py-2.5 px-4">Reference</th>
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-4">Assigned / Clock-In LGA</th>
                      <th className="py-2.5 px-4">Clock In</th>
                      <th className="py-2.5 px-4">Clock Out</th>
                      <th className="py-2.5 px-4">Duration</th>
                      <th className="py-2.5 px-4">GPS Status</th>
                      <th className="py-2.5 px-4">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {overview.mySessions.slice(0, 15).map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono text-slate-700">
                          {s.attendanceRef}
                        </td>
                        <td className="py-2.5 px-4 font-mono">{s.workDate}</td>
                        <td className="py-2.5 px-4 font-medium text-slate-900">
                          {s.clockInLga}
                          {s.clockInState ? `, ${s.clockInState}` : ''}
                        </td>
                        <td className="py-2.5 px-4 font-mono">
                          {new Date(s.clockInAt).toLocaleTimeString()}
                          {s.isLateArrival ? (
                            <span className="ml-1.5 text-[10px] font-bold text-amber-700">
                              (+{s.lateMinutes}m late)
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2.5 px-4 font-mono">
                          {s.clockOutAt
                            ? new Date(s.clockOutAt).toLocaleTimeString()
                            : '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">
                          {s.status === 'CLOCKED_IN'
                            ? formatHms(liveTiming.activeElapsed)
                            : formatHms(s.workedSeconds)}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600">
                          In: {s.clockInGpsStatus} / Out: {s.clockOutGpsStatus}
                        </td>
                        <td className="py-2.5 px-4">
                          <OperationalStatusBadge status={s.operationalStatus} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : null}

      {/* TAB 2: ATTENDANCE HISTORY & REPORTS + MODULE 006 EXPORTS */}
      {activeTab === 'history' ? (
        <div className="space-y-5">
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Attendance History &amp; Reports
                </h2>
                <p className="text-xs text-slate-600">
                  Filter attendance sessions and generate CSV, Excel, or PDF
                  exports through the platform export engine.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={exportBusyFormat !== null}
                  onClick={() => void handleExportAttendance('csv')}
                  className="min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg border border-[#1677D2] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {exportBusyFormat === 'csv' ? 'Exporting...' : 'Export CSV'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={exportBusyFormat !== null}
                  onClick={() => void handleExportAttendance('xlsx')}
                  className="min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg border border-[#1677D2] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {exportBusyFormat === 'xlsx'
                      ? 'Exporting...'
                      : 'Export XLSX'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={exportBusyFormat !== null}
                  onClick={() => void handleExportAttendance('pdf')}
                  className="min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg border border-[#1677D2] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {exportBusyFormat === 'pdf' ? 'Exporting...' : 'Export PDF'}
                  </span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  From Date
                </label>
                <input
                  type="date"
                  value={filterFromDate}
                  onChange={(e) => setFilterFromDate(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  To Date
                </label>
                <input
                  type="date"
                  value={filterToDate}
                  onChange={(e) => setFilterToDate(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  LGA Code / Name
                </label>
                <input
                  type="text"
                  placeholder="e.g. NG-LA-IKEJA"
                  value={filterLgaCode}
                  onChange={(e) => setFilterLgaCode(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Status
                </label>
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">All Statuses</option>
                  <option value="CLOCKED_IN">Clocked In</option>
                  <option value="WORKING">Working</option>
                  <option value="EIGHT_HOURS_COMPLETED">8 Hours Completed</option>
                  <option value="CLOCKED_OUT">Clocked Out</option>
                  <option value="ADMIN_OVERRIDE">Admin Override</option>
                </select>
              </div>
              {isOrgAdmin ? (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Personnel
                  </label>
                  <select
                    value={filterUserId}
                    onChange={(e) => setFilterUserId(e.target.value)}
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">All Personnel</option>
                    {orgMembers.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.displayName || m.email}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              {isSuperAdmin ? (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Organization ID
                  </label>
                  <input
                    type="number"
                    min="1"
                    placeholder="Active Org"
                    value={filterOrgId}
                    onChange={(e) => setFilterOrgId(e.target.value)}
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  />
                </div>
              ) : null}
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => void loadHistory()}
                  className="w-full min-h-[38px] px-4 py-2 text-xs font-semibold rounded-lg border border-[#1677D2] cursor-pointer"
                >
                  Apply Filters
                </button>
              </div>
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Matching Attendance Records
              </h3>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {historyTotal} total
              </span>
            </div>

            {historyLoading ? (
              <LoadingState label="Querying attendance history..." rows={4} />
            ) : historyItems.length === 0 ? (
              <p className="p-5 text-xs text-slate-600">
                No attendance records match the current filters.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-600">
                      <th className="py-2.5 px-4">Reference</th>
                      <th className="py-2.5 px-4">User / UID</th>
                      <th className="py-2.5 px-4">Organization</th>
                      <th className="py-2.5 px-4">Assigned LGA</th>
                      <th className="py-2.5 px-4">Clock In</th>
                      <th className="py-2.5 px-4">Clock Out</th>
                      <th className="py-2.5 px-4">Duration</th>
                      <th className="py-2.5 px-4">GPS Verification</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4">Override</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {historyItems.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono">
                          {s.attendanceRef}
                        </td>
                        <td className="py-2.5 px-4">
                          <p className="font-semibold text-slate-900">
                            {s.userDisplayName || s.userEmail}
                          </p>
                          <p className="font-mono text-slate-500">
                            {s.userAssignedUid ?? s.userEmail}
                          </p>
                        </td>
                        <td className="py-2.5 px-4 text-slate-700">
                          {s.organizationName ?? `Org #${s.organizationId}`}
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-900">
                          {s.clockInLga}
                          {s.clockInState ? `, ${s.clockInState}` : ''}
                        </td>
                        <td className="py-2.5 px-4 font-mono">
                          {new Date(s.clockInAt).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 font-mono">
                          {s.clockOutAt
                            ? new Date(s.clockOutAt).toLocaleString()
                            : '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono font-semibold">
                          {s.status === 'CLOCKED_IN'
                            ? 'In Progress'
                            : formatHms(s.workedSeconds)}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600">
                          In: {s.clockInGpsStatus} / Out: {s.clockOutGpsStatus}
                        </td>
                        <td className="py-2.5 px-4">
                          <OperationalStatusBadge status={s.operationalStatus} />
                        </td>
                        <td className="py-2.5 px-4 text-slate-700">
                          {s.overrideApplied ? (
                            <span className="font-medium text-amber-800">
                              {s.overrideReason}
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : null}

      {/* TAB 3: ORGANIZATION ADMIN DASHBOARD */}
      {activeTab === 'org_admin' && isOrgAdmin && overview ? (
        <div className="space-y-5">
          {overview.organizationDashboard ? (
            <section className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
              {[
                {
                  label: 'Total Employees',
                  value: overview.organizationDashboard.totalEmployees,
                },
                {
                  label: 'Present Today',
                  value: overview.organizationDashboard.presentToday,
                },
                {
                  label: 'Not Yet Clocked In',
                  value: overview.organizationDashboard.notYetClockedIn,
                },
                {
                  label: 'Currently Working',
                  value: overview.organizationDashboard.currentlyWorking,
                },
                {
                  label: 'Completed 8h Sessions',
                  value: overview.organizationDashboard.completedEightHourSessions,
                },
                {
                  label: 'Attendance Exceptions',
                  value: overview.organizationDashboard.attendanceExceptions,
                },
                {
                  label: 'Late Arrivals',
                  value: overview.organizationDashboard.lateArrivals,
                },
                {
                  label: 'Missing Clock Outs',
                  value: overview.organizationDashboard.missingClockOuts,
                },
              ].map((kpi) => (
                <div
                  key={kpi.label}
                  className="bg-white border border-slate-200 rounded-xl p-4"
                >
                  <p className="text-slate-500 font-medium">{kpi.label}</p>
                  <p className="mt-1 text-2xl font-bold font-mono text-slate-900">
                    {kpi.value}
                  </p>
                </div>
              ))}
            </section>
          ) : null}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Assign Member Work LGA */}
            <form
              onSubmit={handleAssignUserLga}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs"
            >
              <h2 className="text-base font-semibold text-slate-900">
                Assign Employee Work LGA
              </h2>
              <p className="text-slate-600">
                Assign each personnel member inside your organization to an
                authorized Nigerian LGA.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-medium text-slate-700 mb-1">
                    Personnel Member
                  </label>
                  <select
                    value={assignUserId}
                    onChange={(e) => setAssignUserId(e.target.value)}
                    required
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select member...</option>
                    {orgMembers.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.displayName || m.email} ({m.assignedUid || m.email})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Nigerian State
                  </label>
                  <select
                    value={assignStateName}
                    onChange={(e) => {
                      setAssignStateName(e.target.value);
                      setAssignLgaCode('');
                    }}
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  >
                    {NIGERIA_STATES_AND_LGAS.map((st) => (
                      <option key={st.stateCode} value={st.stateName}>
                        {st.stateName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Work LGA
                  </label>
                  <select
                    value={assignLgaCode}
                    onChange={(e) => setAssignLgaCode(e.target.value)}
                    required
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select LGA...</option>
                    {assignStateLgas.map((lga) => (
                      <option key={lga.lgaCode} value={lga.lgaCode}>
                        {lga.lgaName}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-medium text-slate-700 mb-1">
                    Assignment Notes (optional)
                  </label>
                  <input
                    type="text"
                    value={assignNotes}
                    onChange={(e) => setAssignNotes(e.target.value)}
                    placeholder="Field office posting or deployment note"
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={assignmentBusy}
                className="min-h-[40px] px-4 py-2 font-semibold rounded-lg border border-[#1677D2] cursor-pointer"
              >
                {assignmentBusy ? 'Saving Assignment...' : 'Assign Work LGA'}
              </button>
            </form>

            {/* Organization Geofence Policy */}
            <form
              onSubmit={handleUpdatePolicy}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs"
            >
              <h2 className="text-base font-semibold text-slate-900">
                Organization Attendance Policy
              </h2>
              <p className="text-slate-600">
                Configure organization default LGA, GPS accuracy tolerance, and
                expected shift start time.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Default State
                  </label>
                  <select
                    value={policyStateName}
                    onChange={(e) => {
                      setPolicyStateName(e.target.value);
                      setPolicyDefaultLgaCode('');
                    }}
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  >
                    {NIGERIA_STATES_AND_LGAS.map((st) => (
                      <option key={st.stateCode} value={st.stateName}>
                        {st.stateName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Default Organization LGA
                  </label>
                  <select
                    value={policyDefaultLgaCode}
                    onChange={(e) => setPolicyDefaultLgaCode(e.target.value)}
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">None (per-user required)</option>
                    {policyStateLgas.map((lga) => (
                      <option key={lga.lgaCode} value={lga.lgaCode}>
                        {lga.lgaName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Max GPS Accuracy (meters)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={1000}
                    value={policyMaxAccuracy}
                    onChange={(e) => setPolicyMaxAccuracy(e.target.value)}
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Expected Clock In (HH:mm UTC)
                  </label>
                  <input
                    type="text"
                    placeholder="08:00"
                    value={policyExpectedClockIn}
                    onChange={(e) => setPolicyExpectedClockIn(e.target.value)}
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Impossible Travel Limit (km/h)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={1000}
                    value={policyMaxSpeed}
                    onChange={(e) => setPolicyMaxSpeed(e.target.value)}
                    className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                  />
                </div>
                <label className="flex items-center gap-2 font-medium text-slate-800 pt-5">
                  <input
                    type="checkbox"
                    checked={policyRequireConsent}
                    onChange={(e) => setPolicyRequireConsent(e.target.checked)}
                    className="w-4 h-4 accent-blue-700"
                  />
                  <span>Require Explicit Consent</span>
                </label>
              </div>

              <button
                type="submit"
                disabled={policyBusy}
                className="min-h-[40px] px-4 py-2 font-semibold rounded-lg border border-[#1677D2] cursor-pointer"
              >
                {policyBusy ? 'Saving Policy...' : 'Save Attendance Policy'}
              </button>
            </form>
          </div>

          {/* Organization Attendance By LGA & Daily Trends */}
          {overview.organizationDashboard ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Attendance by LGA
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2 px-4">LGA</th>
                        <th className="py-2 px-4">State</th>
                        <th className="py-2 px-4">Total Sessions</th>
                        <th className="py-2 px-4">Active Now</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {overview.organizationDashboard.attendanceByLga.length ===
                      0 ? (
                        <tr>
                          <td colSpan={4} className="py-4 px-4 text-slate-500">
                            No LGA sessions recorded yet.
                          </td>
                        </tr>
                      ) : (
                        overview.organizationDashboard.attendanceByLga.map(
                          (row) => (
                            <tr key={`${row.lgaCode ?? row.lgaName}`}>
                              <td className="py-2 px-4 font-medium">
                                {row.lgaName}
                              </td>
                              <td className="py-2 px-4">
                                {row.stateName ?? '—'}
                              </td>
                              <td className="py-2 px-4 font-mono">
                                {row.totalSessions}
                              </td>
                              <td className="py-2 px-4 font-mono">
                                {row.activeSessions}
                              </td>
                            </tr>
                          ),
                        )
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Daily Attendance Trends
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2 px-4">Date</th>
                        <th className="py-2 px-4">Clock Ins</th>
                        <th className="py-2 px-4">Completed 8h</th>
                        <th className="py-2 px-4">Exceptions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {overview.organizationDashboard.dailyTrends.length ===
                      0 ? (
                        <tr>
                          <td colSpan={4} className="py-4 px-4 text-slate-500">
                            No daily trend data yet.
                          </td>
                        </tr>
                      ) : (
                        overview.organizationDashboard.dailyTrends.map((tr) => (
                          <tr key={tr.date}>
                            <td className="py-2 px-4 font-mono">{tr.date}</td>
                            <td className="py-2 px-4 font-mono">{tr.clockIns}</td>
                            <td className="py-2 px-4 font-mono">
                              {tr.completedEightHours}
                            </td>
                            <td className="py-2 px-4 font-mono">
                              {tr.exceptions}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          ) : null}

          {/* Active LGA Assignments Table */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between">
              <h3 className="text-sm font-bold">
                Organization Member LGA Assignments
              </h3>
              <span className="text-xs font-mono font-semibold">
                {overview.organizationAssignments.length} assigned
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-4">Personnel</th>
                    <th className="py-2.5 px-4">Work LGA</th>
                    <th className="py-2.5 px-4">Source</th>
                    <th className="py-2.5 px-4">Boundary Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.organizationAssignments.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-4 px-4 text-slate-500">
                        No LGA assignments configured yet.
                      </td>
                    </tr>
                  ) : (
                    overview.organizationAssignments.map((a) => (
                      <tr key={`${a.userId}-${a.lgaCode}`}>
                        <td className="py-2.5 px-4">
                          <p className="font-semibold text-slate-900">
                            {a.userDisplayName || a.userEmail}
                          </p>
                          <p className="font-mono text-slate-500">
                            {a.userAssignedUid ?? a.userEmail}
                          </p>
                        </td>
                        <td className="py-2.5 px-4 font-medium">
                          {a.lgaName}, {a.stateName} ({a.lgaCode})
                        </td>
                        <td className="py-2.5 px-4 font-mono">{a.source}</td>
                        <td className="py-2.5 px-4">
                          {a.boundaryConfigured ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Polygon Active
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-red-700 font-semibold">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Boundary Missing
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Organization Attendance Log with Admin Override */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between">
              <h3 className="text-sm font-bold">
                Organization Attendance Sessions &amp; Overrides
              </h3>
              <span className="text-xs font-mono font-semibold tabular-nums">
                {overview.organizationSessions.length} session(s)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-4">Ref</th>
                    <th className="py-2.5 px-4">Personnel</th>
                    <th className="py-2.5 px-4">Date</th>
                    <th className="py-2.5 px-4">Clock-In LGA</th>
                    <th className="py-2.5 px-4">Worked</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {overview.organizationSessions.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-4 px-4 text-slate-500">
                        No organization sessions recorded yet.
                      </td>
                    </tr>
                  ) : (
                    overview.organizationSessions.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono">
                          {s.attendanceRef}
                        </td>
                        <td className="py-2.5 px-4">
                          <p className="font-semibold text-slate-900">
                            {s.userDisplayName || s.userEmail}
                          </p>
                          <p className="font-mono text-slate-500">
                            {s.userAssignedUid ?? s.userEmail}
                          </p>
                        </td>
                        <td className="py-2.5 px-4 font-mono">{s.workDate}</td>
                        <td className="py-2.5 px-4">
                          {s.clockInLga}, {s.clockInState}
                        </td>
                        <td className="py-2.5 px-4 font-mono">
                          {s.status === 'CLOCKED_IN'
                            ? 'In Progress'
                            : formatHms(s.workedSeconds)}
                        </td>
                        <td className="py-2.5 px-4">
                          <OperationalStatusBadge status={s.operationalStatus} />
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {s.status === 'CLOCKED_IN' ? (
                            <button
                              type="button"
                              onClick={() => {
                                setOverrideTarget(s);
                                setOverrideReason('');
                              }}
                              className="px-3 py-1.5 text-[11px] font-semibold rounded-md border border-[#1677D2] cursor-pointer"
                            >
                              Admin Override
                            </button>
                          ) : s.overrideApplied ? (
                            <span className="text-[11px] text-amber-800 font-medium">
                              Overridden
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Override Modal */}
          {overrideTarget ? (
            <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
              <form
                onSubmit={handleSubmitOverride}
                className="m2-blue-card bg-white border-[1.5px] rounded-2xl max-w-md w-full overflow-hidden shadow-xl"
              >
                <div className="m2-gradient-section-header px-5 py-3.5 space-y-1">
                  <h3 className="text-base font-bold">
                    Authorized Administrator Override
                  </h3>
                  <p className="text-xs opacity-90">
                    Session {overrideTarget.attendanceRef} (
                    {overrideTarget.userDisplayName || overrideTarget.userEmail}
                    ). Original Clock-In timestamp and coordinates remain
                    immutable and an audit event will be recorded.
                  </p>
                </div>

                <div className="p-5 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Mandatory Override Reason (min 8 characters)
                  </label>
                  <textarea
                    required
                    minLength={8}
                    maxLength={500}
                    rows={3}
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Explain the exceptional circumstance requiring manual shift closure..."
                    className="w-full p-2.5 text-xs border border-slate-300 rounded-lg bg-white"
                  />
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setOverrideTarget(null)}
                    className="px-4 py-2 text-xs font-semibold rounded-lg border border-[#1677D2] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={overrideBusy}
                    className="px-4 py-2 text-xs font-semibold rounded-lg border border-[#1677D2] cursor-pointer"
                  >
                    {overrideBusy ? 'Applying...' : 'Confirm Override'}
                  </button>
                </div>
                </div>
              </form>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* TAB 4: SUPER ADMIN PLATFORM & BOUNDARIES CONSOLE */}
      {activeTab === 'super_admin' && isSuperAdmin && overview ? (
        <div className="space-y-5">
          {overview.superAdminDashboard ? (
            <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs tabular-nums">
              {[
                {
                  label: 'Orgs Using Attendance',
                  value: overview.superAdminDashboard.organizationsUsingAttendance,
                },
                {
                  label: 'Total Clock Ins',
                  value: overview.superAdminDashboard.totalClockIns,
                },
                {
                  label: 'Total Clock Outs',
                  value: overview.superAdminDashboard.totalClockOuts,
                },
                {
                  label: 'Active Sessions',
                  value: overview.superAdminDashboard.activeWorkSessions,
                },
                {
                  label: 'Exceptions',
                  value: overview.superAdminDashboard.attendanceExceptions,
                },
                {
                  label: 'LGA Boundaries Active',
                  value: `${overview.superAdminDashboard.configuredLgaBoundaryCount} / ${overview.superAdminDashboard.totalNigerianLgaCount}`,
                },
              ].map((kpi) => (
                <div
                  key={kpi.label}
                  className="bg-white border border-slate-200 rounded-xl p-4"
                >
                  <p className="text-slate-500 font-medium">{kpi.label}</p>
                  <p className="mt-1 text-xl font-bold font-mono text-slate-900">
                    {kpi.value}
                  </p>
                </div>
              ))}
            </section>
          ) : null}

          {overview.superAdminDashboard ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="m2-gradient-section-header px-5 py-3 flex items-center gap-2">
                  <Building2 className="w-4 h-4" />
                  <h3 className="text-sm font-bold">
                    Organization Attendance Trends
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2 px-4">Organization</th>
                        <th className="py-2 px-4">Clock Ins</th>
                        <th className="py-2 px-4">Active</th>
                        <th className="py-2 px-4">Completed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {overview.superAdminDashboard.organizationTrends.map(
                        (org) => (
                          <tr key={org.organizationId}>
                            <td className="py-2 px-4 font-medium">
                              {org.organizationName} ({org.organizationCode})
                            </td>
                            <td className="py-2 px-4 font-mono">
                              {org.totalClockIns}
                            </td>
                            <td className="py-2 px-4 font-mono">
                              {org.activeSessions}
                            </td>
                            <td className="py-2 px-4 font-mono">
                              {org.completedSessions}
                            </td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="m2-gradient-section-header px-5 py-3 flex items-center gap-2">
                  <MapPin className="w-4 h-4" />
                  <h3 className="text-sm font-bold">
                    Platform LGA Distribution
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2 px-4">State</th>
                        <th className="py-2 px-4">LGA</th>
                        <th className="py-2 px-4">Sessions</th>
                        <th className="py-2 px-4">Active</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {overview.superAdminDashboard.lgaDistribution.map((d) => (
                        <tr key={`${d.stateName}-${d.lgaName}`}>
                          <td className="py-2 px-4">{d.stateName}</td>
                          <td className="py-2 px-4 font-medium">{d.lgaName}</td>
                          <td className="py-2 px-4 font-mono">
                            {d.sessionCount}
                          </td>
                          <td className="py-2 px-4 font-mono">
                            {d.activeCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          ) : null}

          {/* GeoJSON Authoritative Boundary Import */}
          <form
            onSubmit={handleImportGeoJson}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Import Authoritative Nigerian LGA GeoJSON Polygons
                </h2>
                <p className="text-slate-600">
                  Upload GeoJSON FeatureCollection / Feature / Polygon boundary
                  datasets. Single points or approximate circles are rejected.
                </p>
              </div>
              <label className="m2-btn-gradient inline-flex items-center gap-1.5 px-3 py-2 rounded-lg font-semibold cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>Load .geojson File</span>
                <input
                  type="file"
                  accept=".json,.geojson,application/geo+json,application/json"
                  onChange={handleGeoJsonFileSelect}
                  className="hidden"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Boundary Dataset Source Name
                </label>
                <input
                  type="text"
                  required
                  value={geoJsonSourceName}
                  onChange={(e) => setGeoJsonSourceName(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Fallback LGA Code (for single raw Polygon)
                </label>
                <input
                  type="text"
                  placeholder="Optional e.g. NG-LA-IKEJA"
                  value={geoJsonFallbackLga}
                  onChange={(e) => setGeoJsonFallbackLga(e.target.value)}
                  className="w-full min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                />
              </div>
            </div>

            <textarea
              required
              rows={5}
              value={geoJsonText}
              onChange={(e) => setGeoJsonText(e.target.value)}
              placeholder='Paste GeoJSON FeatureCollection or Polygon here (with stateName / lgaName or lgaCode properties)...'
              className="w-full p-3 font-mono text-[11px] border border-slate-300 rounded-lg bg-slate-50"
            />

            <button
              type="submit"
              disabled={importingGeoJson}
              className="min-h-[40px] px-4 py-2 font-semibold rounded-lg border border-[#1677D2] cursor-pointer"
            >
              {importingGeoJson
                ? 'Validating & Importing Polygons...'
                : 'Import Authoritative LGA Boundaries'}
            </button>
          </form>

          {/* 37-State / 774-LGA Directory & OSM Sync */}
          <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold">
                  Nigerian States &amp; LGAs Geofence Directory
                </h3>
                <p className="text-xs opacity-90">
                  {directoryConfiguredCount} of {directoryTotalCount} official
                  LGAs have active boundary polygons configured.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={directoryStateFilter}
                  onChange={(e) => setDirectoryStateFilter(e.target.value)}
                  className="min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">All 36 States + FCT</option>
                  {NIGERIA_STATES_AND_LGAS.map((st) => (
                    <option key={st.stateCode} value={st.stateName}>
                      {st.stateName} ({st.lgas.length})
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="Search LGA or code..."
                  value={directorySearch}
                  onChange={(e) => setDirectorySearch(e.target.value)}
                  className="min-h-[38px] px-2.5 border border-slate-300 rounded-lg bg-white"
                />
                <button
                  type="button"
                  onClick={() => void loadLgaDirectory()}
                  className="min-h-[38px] px-3 py-1.5 font-semibold rounded-lg border border-[#1677D2] cursor-pointer"
                >
                  Search
                </button>
              </div>
            </div>

            {directoryLoading ? (
              <LoadingState label="Loading LGA directory..." rows={4} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="py-2.5 px-4">LGA Code</th>
                      <th className="py-2.5 px-4">State</th>
                      <th className="py-2.5 px-4">LGA</th>
                      <th className="py-2.5 px-4">Boundary Status</th>
                      <th className="py-2.5 px-4">Vertices / Source</th>
                      <th className="py-2.5 px-4 text-right">Sync</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {directoryLgas.slice(0, 120).map((lga) => (
                      <tr key={lga.lgaCode} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono">{lga.lgaCode}</td>
                        <td className="py-2.5 px-4">{lga.stateName}</td>
                        <td className="py-2.5 px-4 font-medium text-slate-900">
                          {lga.lgaName}
                        </td>
                        <td className="py-2.5 px-4">
                          {lga.hasBoundary ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              ACTIVE ({lga.geometryType})
                            </span>
                          ) : (
                            <span className="text-red-700 font-medium">
                              INCOMPLETE
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">
                          {lga.hasBoundary
                            ? `${lga.vertexCount} pts · ${lga.sourceName}`
                            : 'No boundary polygon loaded'}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            disabled={syncingLgaCode === lga.lgaCode}
                            onClick={() =>
                              void handleSyncOsmBoundary(lga.lgaCode)
                            }
                            className="px-3 py-1.5 text-[11px] font-semibold rounded-md border border-[#1677D2] cursor-pointer"
                          >
                            {syncingLgaCode === lga.lgaCode
                              ? 'Syncing...'
                              : 'Sync Polygon'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
