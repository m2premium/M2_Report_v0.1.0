import {
  Camera,
  CheckCircle2,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { UserVerificationRecordSummary } from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

type GpsPermissionState = 'idle' | 'requesting' | 'granted' | 'denied' | 'error';

export default function VerificationView() {
  const { apiClient, activeOrganizationId, effectiveRole, principal } =
    usePlatform();
  const isAdmin = effectiveRole === 'super_admin' || effectiveRole === 'org_admin';

  const [savedRecord, setSavedRecord] =
    useState<UserVerificationRecordSummary | null>(null);
  const [orgRecords, setOrgRecords] = useState<UserVerificationRecordSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Explicit user consent
  const [consentGranted, setConsentGranted] = useState(false);

  // Face Capture Engine state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [capturedImageDataUrl, setCapturedImageDataUrl] = useState<string | null>(
    null,
  );
  const [faceMessage, setFaceMessage] = useState<string | null>(null);

  // GPS Authorization Engine state
  const [gpsStatus, setGpsStatus] = useState<GpsPermissionState>('idle');
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [gpsCoords, setGpsCoords] = useState<{
    latitude: number;
    longitude: number;
    accuracyMeters: number | null;
    timestamp: string;
  } | null>(null);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCameraStream();
    };
  }, [stopCameraStream]);

  const loadVerificationState = useCallback(async () => {
    if (!activeOrganizationId) {
      setSavedRecord(null);
      setOrgRecords([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const meRes = await apiClient.get<{
        record: UserVerificationRecordSummary | null;
      }>('/org/verification/me');
      setSavedRecord(meRes.data.record);

      if (isAdmin) {
        const orgRes = await apiClient.get<{
          items: UserVerificationRecordSummary[];
        }>('/org/verification/records');
        setOrgRecords(orgRes.data.items);
      } else {
        setOrgRecords([]);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load verification records.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId, isAdmin]);

  useEffect(() => {
    void loadVerificationState();
  }, [loadVerificationState]);

  const handleStartCamera = async () => {
    setCameraError(null);
    setFaceMessage(null);

    if (!consentGranted) {
      setCameraError('Grant explicit consent above before enabling camera.');
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      setCameraError(
        'Camera capture API is not available in this browser or context.',
      );
      return;
    }

    try {
      stopCameraStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      setCapturedImageDataUrl(null);
      setCameraActive(true);
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `Camera permission denied or unavailable: ${err.message}`
          : 'Unable to access camera device.',
      );
    }
  };

  useEffect(() => {
    if (cameraActive && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => undefined);
    }
  }, [cameraActive]);

  const handleCaptureFace = () => {
    setCameraError(null);
    const video = videoRef.current;
    if (!video || !cameraActive) {
      setCameraError('Start camera preview before capturing.');
      return;
    }

    const width = video.videoWidth || 480;
    const height = video.videoHeight || 360;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setCameraError('Unable to initialize image capture canvas.');
      return;
    }

    ctx.drawImage(video, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    setCapturedImageDataUrl(dataUrl);
    setFaceMessage('Face photo captured (FACE CAPTURE ONLY · Verification: NOT VERIFIED).');
    stopCameraStream();
  };

  const handleRetakeFace = () => {
    setCapturedImageDataUrl(null);
    setFaceMessage(null);
    void handleStartCamera();
  };

  const handleAuthorizeGps = () => {
    setGpsError(null);
    if (!consentGranted) {
      setGpsError('Grant explicit consent above before authorizing GPS.');
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsStatus('error');
      setGpsError('Geolocation is not supported in this browser.');
      return;
    }

    setGpsStatus('requesting');
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setGpsCoords({
          latitude: Number(position.coords.latitude.toFixed(6)),
          longitude: Number(position.coords.longitude.toFixed(6)),
          accuracyMeters: Number.isFinite(position.coords.accuracy)
            ? Math.round(position.coords.accuracy)
            : null,
          timestamp: new Date(position.timestamp || Date.now()).toISOString(),
        });
        setGpsStatus('granted');
        setGpsError(null);
      },
      (geoErr) => {
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setGpsStatus('denied');
          setGpsError(
            'GPS permission denied. Enable location access and click Retry.',
          );
        } else {
          setGpsStatus('error');
          setGpsError(
            geoErr.message || 'Unable to acquire GPS coordinates. Try again.',
          );
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 12_000,
        maximumAge: 0,
      },
    );
  };

  const handleSaveVerification = async () => {
    setError(null);
    setBanner(null);

    if (!consentGranted) {
      setError('Explicit consent is required before saving verification data.');
      return;
    }
    if (!capturedImageDataUrl && !gpsCoords) {
      setError('Capture a face photo or authorize GPS coordinates first.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiClient.post<{ record: UserVerificationRecordSummary }>(
        '/org/verification/capture',
        {
          consentGranted: true,
          consentTimestamp: new Date().toISOString(),
          faceCaptureDataUrl: capturedImageDataUrl ?? undefined,
          gpsLatitude: gpsCoords?.latitude ?? undefined,
          gpsLongitude: gpsCoords?.longitude ?? undefined,
          gpsAccuracyMeters: gpsCoords?.accuracyMeters ?? undefined,
          gpsCaptureTimestamp: gpsCoords?.timestamp ?? undefined,
        },
      );
      setSavedRecord(res.data.record);
      setCapturedImageDataUrl(null);
      setBanner(
        'Encrypted verification record saved (Status: FACE CAPTURE ONLY · NOT VERIFIED).',
      );
      if (isAdmin) {
        await loadVerificationState();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to save encrypted verification record.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteOwnRecord = async () => {
    setError(null);
    setBanner(null);
    setSaving(true);
    try {
      await apiClient.delete('/org/verification/me');
      setSavedRecord(null);
      setCapturedImageDataUrl(null);
      setGpsCoords(null);
      setGpsStatus('idle');
      setBanner('Your verification capture and GPS coordinates were permanently cleared.');
      if (isAdmin) {
        await loadVerificationState();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to delete verification record.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleAdminDeleteMemberRecord = async (userId: string) => {
    setError(null);
    setBanner(null);
    setSaving(true);
    try {
      await apiClient.delete(`/org/verification/records/${userId}`);
      setBanner('Selected member verification record cleared.');
      await loadVerificationState();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to delete member verification record.',
      );
    } finally {
      setSaving(false);
    }
  };

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No organization selected"
        description="Select an organization workspace to complete Geo-Biometric capture."
      />
    );
  }

  if (loading) {
    return <LoadingState label="Loading security verification..." rows={3} />;
  }

  return (
    <div className="space-y-5">
      <div className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            Geo-Biometric Security
          </h1>
          <p className="mt-1 text-xs sm:text-sm">
            Consent-based Face Capture & GPS Authorization ·{' '}
            {principal?.assignedUid ? (
              <span className="font-mono font-semibold text-[#03152B]">
                UID: {principal.assignedUid}
              </span>
            ) : null}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            data-header-badge="true"
            className="px-3 py-1.5 text-xs font-mono font-bold rounded-lg bg-[#0F58A8] border border-[#0A3E78] text-white shadow-xs"
          >
            FACE CAPTURE ONLY · NOT VERIFIED
          </span>
        </div>
      </div>

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
      ) : null}
      {error ? <ErrorState message={error} /> : null}

      {/* Consent Banner */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
        <label className="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={consentGranted}
            onChange={(e) => setConsentGranted(e.target.checked)}
            className="mt-1 w-4 h-4 rounded border-slate-300"
          />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-900">
              Explicit Security Capture Consent Required
            </p>
            <p className="text-xs text-slate-600">
              I consent to capture a live photograph (FACE CAPTURE ONLY — not biometric identity matching) and my current GPS coordinates, encrypted and stored under organization retention policy.
            </p>
          </div>
        </label>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Face Capture Engine */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Camera className="w-4 h-4 text-slate-700" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900">
                Face Capture Engine
              </h2>
            </div>
            <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-300">
              FACE CAPTURE ONLY
            </span>
          </div>

          <div className="aspect-video w-full bg-slate-900 rounded-lg overflow-hidden flex items-center justify-center border border-slate-200">
            {cameraActive ? (
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="w-full h-full object-cover"
              />
            ) : capturedImageDataUrl ? (
              <img
                src={capturedImageDataUrl}
                alt="Captured face preview"
                className="w-full h-full object-cover"
              />
            ) : (
              <p className="text-xs text-slate-300 px-4 text-center">
                Grant consent and start camera preview to capture a photo.
              </p>
            )}
          </div>

          {cameraError ? (
            <p role="alert" className="text-xs font-medium text-red-700">
              {cameraError}
            </p>
          ) : null}

          {faceMessage ? (
            <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{faceMessage}</span>
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            {!cameraActive && !capturedImageDataUrl ? (
              <button
                type="button"
                onClick={() => void handleStartCamera()}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
              >
                Enable Camera
              </button>
            ) : null}

            {cameraActive ? (
              <>
                <button
                  type="button"
                  onClick={handleCaptureFace}
                  className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
                >
                  Capture Face
                </button>
                <button
                  type="button"
                  onClick={stopCameraStream}
                  className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  Stop Camera
                </button>
              </>
            ) : null}

            {capturedImageDataUrl ? (
              <button
                type="button"
                onClick={handleRetakeFace}
                className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Retake</span>
              </button>
            ) : null}
          </div>
        </section>

        {/* GPS Authorization Engine */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 text-slate-700" aria-hidden="true" />
                <h2 className="text-base font-semibold text-slate-900">
                  GPS Authorization
                </h2>
              </div>
              <span className="text-xs font-mono capitalize text-slate-600">
                Status: {gpsStatus}
              </span>
            </div>

            <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/70 space-y-2 min-h-[140px] flex flex-col justify-center">
              {gpsStatus === 'granted' && gpsCoords ? (
                <div className="space-y-1.5">
                  <p className="text-sm font-bold text-emerald-700 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>GPS Auth Success.</span>
                  </p>
                  <p className="text-xs font-mono font-semibold text-slate-900">
                    Geo-Coordinate Scanned: {gpsCoords.latitude}, {gpsCoords.longitude}
                  </p>
                  <p className="text-xs font-mono text-slate-600">
                    Accuracy: {gpsCoords.accuracyMeters !== null ? `±${gpsCoords.accuracyMeters}m` : 'N/A'} · Captured: {new Date(gpsCoords.timestamp).toLocaleString()}
                  </p>
                </div>
              ) : gpsError ? (
                <div className="space-y-1.5 text-xs text-red-700">
                  <p className="font-semibold flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>GPS Authorization Failed</span>
                  </p>
                  <p>{gpsError}</p>
                </div>
              ) : (
                <p className="text-xs text-slate-600">
                  Click Authorize GPS below to verify live browser coordinates.
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={handleAuthorizeGps}
              disabled={gpsStatus === 'requesting'}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
            >
              {gpsStatus === 'requesting'
                ? 'Requesting GPS...'
                : gpsStatus === 'denied' || gpsStatus === 'error'
                  ? 'Retry GPS Authorization'
                  : 'Authorize GPS'}
            </button>

            <button
              type="button"
              disabled={saving || !consentGranted || (!capturedImageDataUrl && !gpsCoords)}
              onClick={() => void handleSaveVerification()}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg"
            >
              {saving ? 'Encrypting & Saving...' : 'Save Verification Record'}
            </button>
          </div>
        </section>
      </div>

      {/* Stored Encrypted Verification Status */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">
            My Verification Record
          </h2>
          {savedRecord && !savedRecord.deletedAt ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleDeleteOwnRecord()}
              className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg inline-flex items-center gap-1.5 self-start sm:self-auto"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Delete My Verification Data</span>
            </button>
          ) : null}
        </div>

        {!savedRecord || savedRecord.deletedAt ? (
          <p className="text-xs text-slate-600">
            No active face capture or GPS coordinate record saved yet.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <p className="text-slate-500">Face Capture Status</p>
              <p className="mt-1 font-mono font-bold text-slate-900">
                {savedRecord.faceCaptureStatus}
              </p>
              {savedRecord.faceCaptureReference ? (
                <p className="mt-0.5 font-mono text-slate-500">
                  Ref: {savedRecord.faceCaptureReference}
                </p>
              ) : null}
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <p className="text-slate-500">Biometric Match Status</p>
              <p className="mt-1 font-mono font-bold text-amber-800">
                {savedRecord.verificationStatus}
              </p>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <p className="text-slate-500">Encrypted GPS Coordinate</p>
              <p className="mt-1 font-mono font-semibold text-slate-900">
                {savedRecord.gpsLatitude !== null && savedRecord.gpsLongitude !== null
                  ? `${savedRecord.gpsLatitude}, ${savedRecord.gpsLongitude}`
                  : 'Not captured'}
              </p>
              {savedRecord.gpsAccuracyMeters !== null ? (
                <p className="mt-0.5 font-mono text-slate-500">
                  ±{savedRecord.gpsAccuracyMeters}m
                </p>
              ) : null}
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <p className="text-slate-500">Consent & Retention</p>
              <p className="mt-1 font-mono text-slate-900">
                {savedRecord.consentTimestamp
                  ? new Date(savedRecord.consentTimestamp).toLocaleDateString()
                  : 'Granted'}
              </p>
              {savedRecord.retentionExpiresAt ? (
                <p className="mt-0.5 font-mono text-slate-500">
                  Expires: {new Date(savedRecord.retentionExpiresAt).toLocaleDateString()}
                </p>
              ) : null}
            </div>
          </div>
        )}
      </section>

      {/* Admin Organization Verification Audit */}
      {isAdmin ? (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Organization Verification Records
            </h2>
            <span className="text-xs font-mono text-slate-500">
              {orgRecords.length} record{orgRecords.length === 1 ? '' : 's'}
            </span>
          </div>
          {orgRecords.length === 0 ? (
            <p className="p-5 text-xs text-slate-600">
              No organization members have saved verification captures yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-600">
                    <th className="py-2.5 px-4">User</th>
                    <th className="py-2.5 px-4">Face Capture</th>
                    <th className="py-2.5 px-4">GPS Scan</th>
                    <th className="py-2.5 px-4">Verification</th>
                    <th className="py-2.5 px-4">Consent</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {orgRecords.map((rec) => (
                    <tr key={rec.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4">
                        <p className="font-semibold text-slate-900">
                          {rec.userDisplayName || rec.userEmail}
                        </p>
                        <p className="font-mono text-slate-500">
                          {rec.userAssignedUid ?? rec.userEmail}
                        </p>
                      </td>
                      <td className="py-2.5 px-4 font-mono">
                        {rec.faceCaptureStatus}
                      </td>
                      <td className="py-2.5 px-4 font-mono">
                        {rec.gpsLatitude !== null && rec.gpsLongitude !== null
                          ? `${rec.gpsLatitude}, ${rec.gpsLongitude}`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-amber-800">
                        {rec.verificationStatus}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">
                        {rec.consentTimestamp
                          ? new Date(rec.consentTimestamp).toLocaleDateString()
                          : rec.deletedAt
                            ? 'Cleared'
                            : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        {!rec.deletedAt ? (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() =>
                              void handleAdminDeleteMemberRecord(rec.userId)
                            }
                            className="min-h-[32px] px-2.5 py-1 text-xs font-medium text-red-700 border border-red-200 rounded-md hover:bg-red-50"
                          >
                            Clear
                          </button>
                        ) : (
                          <span className="text-slate-400">Cleared</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
