import {
  Camera,
  CreditCard,
  Eye,
  EyeOff,
  FileBadge2,
  Globe,
  KeyRound,
  Landmark,
  Search,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserCog,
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
import type {
  AuditEventRecord,
  PaginatedResult,
} from '../../shared/types/common.ts';
import type {
  ActiveSessionSummary,
  PersonnelDirectoryEntry,
  PersonnelProfileBundle,
} from '../../shared/types/tenant.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';
import { useBackHandler } from '../lib/backNavigation.ts';
import {
  useAppLanguage,
  type AppLanguage,
} from '../lib/languagePreference.ts';

type PersonnelTab = 'registry' | 'modification' | 'financial' | 'security';

const ALLOWED_AVATAR_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);
const MAX_AVATAR_FILE_BYTES = 300 * 1024;

function getInitials(name: string | null, email: string): string {
  const source = (name || email || 'M2').trim();
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function formatStatusLabel(status: string | null | undefined): string {
  if (!status) return 'Unknown';
  return status
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export default function PersonnelCredentialsView() {
  const {
    apiClient,
    principal,
    effectiveRole,
    activeOrganizationId,
    refreshSession,
  } = usePlatform();

  const canBrowseDirectory =
    effectiveRole === 'super_admin' || effectiveRole === 'org_admin';

  const [appLanguage, setAppLanguage] = useAppLanguage(principal?.userId);
  const [languageNotice, setLanguageNotice] = useState<string | null>(null);

  const handleSelectLanguage = (lang: AppLanguage) => {
    setAppLanguage(lang);
    setLanguageNotice(
      lang === 'ha'
        ? 'An zaɓi harshen Hausa.'
        : 'Language updated to English.',
    );
  };

  const [selectedUserId, setSelectedUserId] = useState<'me' | string>('me');
  const [directory, setDirectory] = useState<PersonnelDirectoryEntry[]>([]);
  const [directorySearch, setDirectorySearch] = useState('');
  const [debouncedDirectorySearch, setDebouncedDirectorySearch] = useState('');

  const [profile, setProfile] = useState<PersonnelProfileBundle | null>(null);
  const [activeTab, setActiveTab] = useState<PersonnelTab>('registry');
  useBackHandler(activeTab !== 'registry', () => setActiveTab('registry'));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Section B: Modification form state
  const [displayName, setDisplayName] = useState('');
  const [primaryPhone, setPrimaryPhone] = useState('');
  const [departmentTeam, setDepartmentTeam] = useState('');
  const [address, setAddress] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [gender, setGender] = useState('');
  const [qualifications, setQualifications] = useState('');
  const [emergencyContactName, setEmergencyContactName] = useState('');
  const [emergencyContactPhone, setEmergencyContactPhone] = useState('');
  const [bio, setBio] = useState('');
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  // Section C: Financial / Bank Details state
  const [bankName, setBankName] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [bankAccountName, setBankAccountName] = useState('');
  const [accountNumberInput, setAccountNumberInput] = useState('');
  const [revealedAccountNumber, setRevealedAccountNumber] = useState<
    string | null
  >(null);
  const [revealingFinancial, setRevealingFinancial] = useState(false);
  const [savingFinancial, setSavingFinancial] = useState(false);

  // Section D: Security (Reset) state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showChangePasswords, setShowChangePasswords] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);

  const [resetRequestIdentifier, setResetRequestIdentifier] = useState('');
  const [resetTokenInput, setResetTokenInput] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [submittingReset, setSubmittingReset] = useState(false);

  const [sessions, setSessions] = useState<ActiveSessionSummary[]>([]);
  const [activity, setActivity] =
    useState<PaginatedResult<AuditEventRecord> | null>(null);
  const [securityLoading, setSecurityLoading] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedDirectorySearch(directorySearch.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [directorySearch]);

  const hydrateFormsFromProfile = useCallback((p: PersonnelProfileBundle) => {
    setDisplayName(p.displayName ?? '');
    setPrimaryPhone(p.primaryPhone ?? '');
    setDepartmentTeam(p.departmentTeam ?? '');
    setAddress(p.address ?? '');
    setDateOfBirth(p.dateOfBirth ?? '');
    setGender(p.gender ?? '');
    setQualifications(p.qualifications ?? '');
    setEmergencyContactName(p.emergencyContactName ?? '');
    setEmergencyContactPhone(p.emergencyContactPhone ?? '');
    setBio(p.bio ?? '');
    setAvatarDataUrl(p.avatarDataUrl ?? null);

    setBankName(p.financial.bankName ?? '');
    setBankCode(p.financial.bankCode ?? '');
    setBankAccountName(p.financial.bankAccountName ?? '');
    setAccountNumberInput('');
    setRevealedAccountNumber(null);

    setResetRequestIdentifier(p.assignedUid || p.email || p.loginId || '');
  }, []);

  const loadDirectory = useCallback(async () => {
    if (!canBrowseDirectory) {
      setDirectory([]);
      return;
    }
    try {
      const params = new URLSearchParams();
      if (debouncedDirectorySearch) {
        params.set('q', debouncedDirectorySearch);
      }
      if (effectiveRole === 'org_admin' && activeOrganizationId) {
        params.set('organizationId', activeOrganizationId);
      }
      const query = params.toString();
      const res = await apiClient.get<{ items: PersonnelDirectoryEntry[] }>(
        `/personnel/directory${query ? `?${query}` : ''}`,
      );
      setDirectory(res.data.items);
    } catch {
      // Directory selector is supplemental; error surfaced cleanly if profile load fails
    }
  }, [
    apiClient,
    canBrowseDirectory,
    debouncedDirectorySearch,
    effectiveRole,
    activeOrganizationId,
  ]);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError(null);
    setRevealedAccountNumber(null);
    try {
      const target =
        selectedUserId === 'me' || selectedUserId === principal?.userId
          ? 'me'
          : selectedUserId;
      const res = await apiClient.get<PersonnelProfileBundle>(
        `/personnel/${encodeURIComponent(target)}`,
      );
      setProfile(res.data);
      hydrateFormsFromProfile(res.data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load personnel credentials profile.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, selectedUserId, principal?.userId, hydrateFormsFromProfile]);

  const loadSecurityData = useCallback(async () => {
    setSecurityLoading(true);
    try {
      const [sessionsRes, activityRes] = await Promise.all([
        apiClient.get<{ sessions: ActiveSessionSummary[] }>('/auth/sessions'),
        apiClient.get<PaginatedResult<AuditEventRecord>>(
          '/user/activity?page=1&limit=8',
        ),
      ]);
      setSessions(sessionsRes.data.sessions);
      setActivity(activityRes.data);
    } catch {
      // Keep non-blocking
    } finally {
      setSecurityLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const isOwnProfile = Boolean(
    profile && principal && profile.userId === principal.userId,
  );

  useEffect(() => {
    if (activeTab === 'security' && isOwnProfile) {
      void loadSecurityData();
    }
  }, [activeTab, isOwnProfile, loadSecurityData]);

  const targetEndpointId = useMemo(() => {
    if (!profile) return 'me';
    return isOwnProfile ? 'me' : profile.userId;
  }, [profile, isOwnProfile]);

  const handleAvatarUpload = (event: ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = event.target.files?.[0];
    if (!file) return;

    if (!ALLOWED_AVATAR_MIME_TYPES.has(file.type)) {
      setError('Profile photo must be a PNG, JPEG, or WebP image.');
      event.target.value = '';
      return;
    }
    if (file.size > MAX_AVATAR_FILE_BYTES) {
      setError('Profile photo must be 300 KB or smaller.');
      event.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAvatarDataUrl(reader.result);
      }
    };
    reader.onerror = () => {
      setError('Unable to read the selected image file.');
    };
    reader.readAsDataURL(file);
  };

  const handleSaveProfile = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);

    if (displayName.trim() && displayName.trim().length < 2) {
      setError('Full name must be at least 2 characters.');
      return;
    }

    setSavingProfile(true);
    try {
      const res = await apiClient.put<PersonnelProfileBundle>(
        `/personnel/${encodeURIComponent(targetEndpointId)}`,
        {
          displayName: displayName.trim() || null,
          primaryPhone: primaryPhone.trim() || null,
          departmentTeam: departmentTeam.trim() || null,
          address: address.trim() || null,
          dateOfBirth: dateOfBirth.trim() || null,
          gender: gender.trim() || null,
          qualifications: qualifications.trim() || null,
          emergencyContactName: emergencyContactName.trim() || null,
          emergencyContactPhone: emergencyContactPhone.trim() || null,
          bio: bio.trim() || null,
          avatarDataUrl: avatarDataUrl ?? null,
        },
      );
      setProfile(res.data);
      hydrateFormsFromProfile(res.data);
      setBanner(
        `Personnel profile updated (${res.data.completion.percentage}% complete).`,
      );
      if (isOwnProfile) {
        await refreshSession();
      }
      await loadDirectory();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to save personnel profile modifications.',
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveFinancial = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);

    const digitsOnly = accountNumberInput.replace(/\s+/g, '');
    if (bankName.trim().length < 2) {
      setError('Bank name is required.');
      return;
    }
    if (bankAccountName.trim().length < 2) {
      setError('Account holder name is required.');
      return;
    }
    if (digitsOnly.length < 6) {
      setError('Enter the full bank account number (minimum 6 characters).');
      return;
    }

    setSavingFinancial(true);
    try {
      const res = await apiClient.put<PersonnelProfileBundle>(
        `/personnel/${encodeURIComponent(targetEndpointId)}/financial`,
        {
          bankName: bankName.trim(),
          bankCode: bankCode.trim() || null,
          bankAccountName: bankAccountName.trim(),
          accountNumber: digitsOnly,
        },
      );
      setProfile(res.data);
      hydrateFormsFromProfile(res.data);
      setBanner(
        `Encrypted bank details saved (masked as ${res.data.financial.maskedAccountNumber ?? '****'}).`,
      );
      await loadDirectory();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to save encrypted bank details.',
      );
    } finally {
      setSavingFinancial(false);
    }
  };

  const handleToggleRevealFinancial = async () => {
    setError(null);
    if (revealedAccountNumber) {
      setRevealedAccountNumber(null);
      return;
    }
    setRevealingFinancial(true);
    try {
      const res = await apiClient.post<{
        bankName: string;
        bankCode: string | null;
        bankAccountName: string;
        accountNumber: string;
        maskedAccountNumber: string;
      }>(`/personnel/${encodeURIComponent(targetEndpointId)}/financial/reveal`, {});
      setRevealedAccountNumber(res.data.accountNumber);
      if (isOwnProfile) {
        void loadSecurityData();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to reveal bank account number.',
      );
    } finally {
      setRevealingFinancial(false);
    }
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);

    if (!currentPassword) {
      setError('Enter your current password.');
      return;
    }
    if (newPassword.length < 10) {
      setError('New password must be at least 10 characters.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setChangingPassword(true);
    try {
      await apiClient.post('/auth/change-password', {
        currentPassword,
        newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setBanner('Password updated successfully.');
      await loadSecurityData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to change password.',
      );
    } finally {
      setChangingPassword(false);
    }
  };

  const handleRequestPasswordReset = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);
    if (!resetRequestIdentifier.trim()) {
      setError('Enter your UID, Login ID, or email address.');
      return;
    }
    setSubmittingReset(true);
    try {
      const res = await apiClient.post<{ accepted: true; message: string }>(
        '/auth/password-reset/request',
        { identifier: resetRequestIdentifier.trim() },
      );
      setBanner(res.data.message);
      await loadSecurityData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to send password reset email.',
      );
    } finally {
      setSubmittingReset(false);
    }
  };

  const handleConfirmPasswordReset = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);
    if (resetTokenInput.trim().length < 16) {
      setError('Enter a valid password reset token.');
      return;
    }
    if (resetNewPassword.length < 10) {
      setError('New password must be at least 10 characters.');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setSubmittingReset(true);
    try {
      await apiClient.post('/auth/password-reset/confirm', {
        token: resetTokenInput.trim(),
        newPassword: resetNewPassword,
      });
      setResetTokenInput('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setBanner('Password updated via reset token.');
      await loadSecurityData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to confirm password reset.',
      );
    } finally {
      setSubmittingReset(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setError(null);
    setBanner(null);
    try {
      await apiClient.delete(`/auth/sessions/${encodeURIComponent(sessionId)}`);
      setBanner('Session revoked.');
      await loadSecurityData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to revoke session.',
      );
    }
  };

  if (loading && !profile) {
    return <LoadingState label="Loading Personnel Credentials..." rows={4} />;
  }

  return (
    <div className="space-y-6">
      {/* Global Blue-to-White Gradient Personnel Credentials Header */}
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3.5">
            <div
              data-header-badge="true"
              className="w-12 h-12 rounded-xl bg-[#0F58A8] border border-[#0A3E78] text-white flex items-center justify-center shrink-0 shadow-xs"
            >
              <FileBadge2 className="w-6 h-6" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                Personnel Credentials
              </h1>
              <p className="mt-1 text-xs sm:text-sm">
                Authoritative identity registry, profile modification, encrypted
                bank details, and security controls.
              </p>
            </div>
          </div>

          {profile ? (
            <div
              data-header-uid-card="true"
              className="bg-white/95 border-[1.5px] border-[#1677D2] rounded-xl px-4 py-2.5 text-xs space-y-0.5 shrink-0 shadow-[0_4px_12px_-4px_rgba(22,119,210,0.28)]"
            >
              <p className="text-[#0E335E] uppercase tracking-wider text-[11px] font-semibold">
                Assigned Personnel UID
              </p>
              <p className="font-mono text-base font-bold text-[#03152B] tabular-nums">
                {profile.assignedUid ?? 'Unassigned'}
              </p>
            </div>
          ) : null}
        </div>
      </header>

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
      ) : null}
      {error ? (
        <ErrorState message={error} onRetry={() => void loadProfile()} />
      ) : null}

      {/* Admin Personnel Directory Selector (Strictly Super Admin & Org Admin) */}
      {canBrowseDirectory ? (
        <section
          aria-label="Personnel directory selector"
          className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-700" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-slate-900">
                {effectiveRole === 'super_admin'
                  ? 'Platform Personnel Directory'
                  : 'Organization Personnel Directory'}
              </h2>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <div className="relative">
                <Search
                  className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label="Search personnel by UID, name, or email"
                  value={directorySearch}
                  onChange={(e) => setDirectorySearch(e.target.value)}
                  placeholder="Search UID, name, or email..."
                  className="w-full sm:w-64 min-h-[40px] pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
              <button
                type="button"
                onClick={() => setSelectedUserId('me')}
                className={`min-h-[40px] px-3.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                  selectedUserId === 'me' ||
                  selectedUserId === principal?.userId
                    ? 'bg-blue-700 text-white border-blue-800'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                My Profile
              </button>
            </div>
          </div>

          {directory.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-52 overflow-y-auto pr-1">
              {directory.map((entry) => {
                const isSelected = profile?.userId === entry.userId;
                return (
                  <button
                    key={entry.userId}
                    type="button"
                    onClick={() => setSelectedUserId(entry.userId)}
                    className={`min-h-[44px] text-left px-3 py-2 rounded-lg border transition-colors flex items-center justify-between gap-2 ${
                      isSelected
                        ? 'bg-blue-50 border-blue-600 text-blue-950'
                        : 'bg-slate-50/70 border-slate-200 hover:bg-slate-100 text-slate-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">
                        {entry.displayName || entry.loginId || entry.email}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 truncate">
                        {entry.assignedUid ?? entry.email}
                      </p>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums font-semibold text-blue-800 shrink-0">
                      {entry.completionPercentage}%
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}

      {!profile ? (
        <EmptyState
          title="Personnel profile unavailable"
          description="Select an authorized profile or sign in again."
        />
      ) : (
        <>
          {/* Personnel Summary Card with Real Completion Tracker */}
          <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <div className="w-20 h-20 rounded-2xl border-2 border-blue-200 bg-blue-50 overflow-hidden flex items-center justify-center shrink-0">
                  {profile.avatarDataUrl ? (
                    <img
                      src={profile.avatarDataUrl}
                      alt={`${profile.displayName || profile.email} avatar`}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="text-xl font-bold text-blue-800">
                      {getInitials(profile.displayName, profile.email)}
                    </span>
                  )}
                </div>

                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg sm:text-xl font-bold text-slate-900">
                      {profile.displayName || profile.loginId || profile.email}
                    </h2>
                    {profile.assignedUid ? (
                      <span className="px-2 py-0.5 text-xs font-mono font-semibold bg-blue-50 text-blue-900 border border-blue-200 rounded">
                        {profile.assignedUid}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-sm text-slate-600 break-all">
                    {profile.email}
                    {profile.loginId ? ` · Login ID: ${profile.loginId}` : ''}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                    <span>
                      Role:{' '}
                      <strong className="text-slate-900">
                        {profile.roleLabel}
                      </strong>
                    </span>
                    <span>
                      Organization:{' '}
                      <strong className="text-slate-900">
                        {profile.organizationName ?? 'Platform'}
                        {profile.organizationUid
                          ? ` (${profile.organizationUid})`
                          : ''}
                      </strong>
                    </span>
                    <span>
                      Status:{' '}
                      <strong
                        className={
                          profile.accountStatus === 'active'
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                        }
                      >
                        {formatStatusLabel(profile.accountStatus)}
                      </strong>
                    </span>
                    <span className="font-mono tabular-nums">
                      Registered:{' '}
                      {new Date(profile.registrationDate).toLocaleDateString()}
                    </span>
                  </div>
                </div>
              </div>

              {/* Real Profile Completion Tracker */}
              <div className="lg:w-80 bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 shrink-0">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700">
                    Profile Completion
                  </span>
                  <span className="font-mono font-bold tabular-nums text-blue-800">
                    {profile.completion.percentage}% (
                    {profile.completion.completedFields}/
                    {profile.completion.totalFields})
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-valuenow={profile.completion.percentage}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Personnel profile completion"
                  className="h-2.5 w-full bg-slate-200 rounded-full overflow-hidden"
                >
                  <div
                    className="h-full bg-blue-700 transition-all duration-300"
                    style={{ width: `${profile.completion.percentage}%` }}
                  />
                </div>
                {profile.completion.missingFields.length > 0 ? (
                  <p className="text-[11px] text-slate-600 leading-snug">
                    Remaining:{' '}
                    {profile.completion.missingFields.join(', ')}
                  </p>
                ) : (
                  <p className="text-[11px] font-medium text-emerald-700">
                    All personnel credentials fields completed.
                  </p>
                )}
              </div>
            </div>
          </section>

          {/* Language Preference (English / Hausa) — available inside every role's own Profile */}
          {selectedUserId === 'me' || profile.userId === principal?.userId ? (
            <section
              aria-label="Language Preference"
              className="bg-white border border-slate-200 rounded-2xl px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-200 text-blue-800 flex items-center justify-center shrink-0">
                  <Globe className="w-4 h-4" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900">
                    Language / Harshe
                  </h3>
                  <p className="text-xs text-slate-600">
                    Choose your preferred language (English or Hausa).
                  </p>
                  {languageNotice ? (
                    <p
                      role="status"
                      className="mt-1 text-xs font-medium text-emerald-700"
                    >
                      {languageNotice}
                    </p>
                  ) : null}
                </div>
              </div>

              <div
                role="group"
                aria-label="Select display language"
                className="inline-flex items-center gap-2 shrink-0"
              >
                <button
                  type="button"
                  aria-pressed={appLanguage === 'en'}
                  onClick={() => handleSelectLanguage('en')}
                  className={`min-h-[40px] px-4 py-1.5 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                    appLanguage === 'en'
                      ? 'bg-blue-700 text-white border-blue-800 shadow-sm'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  English
                </button>
                <button
                  type="button"
                  aria-pressed={appLanguage === 'ha'}
                  onClick={() => handleSelectLanguage('ha')}
                  className={`min-h-[40px] px-4 py-1.5 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                    appLanguage === 'ha'
                      ? 'bg-blue-700 text-white border-blue-800 shadow-sm'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  Hausa
                </button>
              </div>
            </section>
          ) : null}

          {/* 4 Section Tabs */}
          <div
            role="tablist"
            aria-label="Personnel Credentials Sections"
            className="grid grid-cols-2 lg:grid-cols-4 gap-2.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'registry'}
              onClick={() => setActiveTab('registry')}
              className={`min-h-[44px] px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
                activeTab === 'registry'
                  ? 'bg-blue-700 text-white border-blue-800 shadow-sm'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <UserCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>A. Profile Registry</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'modification'}
              onClick={() => setActiveTab('modification')}
              className={`min-h-[44px] px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
                activeTab === 'modification'
                  ? 'bg-blue-700 text-white border-blue-800 shadow-sm'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <UserCog className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>B. Modification</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'financial'}
              onClick={() => setActiveTab('financial')}
              className={`min-h-[44px] px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
                activeTab === 'financial'
                  ? 'bg-blue-700 text-white border-blue-800 shadow-sm'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Landmark className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>C. Financial / Bank</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'security'}
              onClick={() => setActiveTab('security')}
              className={`min-h-[44px] px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
                activeTab === 'security'
                  ? 'bg-blue-700 text-white border-blue-800 shadow-sm'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <KeyRound className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>D. Security (Reset)</span>
            </button>
          </div>

          {/* Section A: Profile Registry (Read-Only Structured Registry) */}
          {activeTab === 'registry' ? (
            <section
              aria-label="Profile Registry"
              className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5 overflow-hidden"
            >
              <div className="m2-gradient-section-header -mx-5 -mt-5 sm:-mx-6 sm:-mt-6 px-5 py-4 sm:px-6 flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold">
                    Section A — Profile Registry
                  </h3>
                  <p className="text-xs opacity-90">
                    Read-only authoritative personnel record tied to your assigned UID.
                  </p>
                </div>
                {profile.canEditProfile ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab('modification')}
                    className="min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap"
                  >
                    Edit Profile
                  </button>
                ) : null}
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Full Name
                  </dt>
                  <dd className="mt-1 font-semibold text-slate-900">
                    {profile.displayName || '—'}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Generated UID
                  </dt>
                  <dd className="mt-1 font-mono font-semibold text-blue-900">
                    {profile.assignedUid || '—'}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Email Address
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900 break-all">
                    {profile.email}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Login ID
                  </dt>
                  <dd className="mt-1 font-mono text-slate-900">
                    {profile.loginId || '—'}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Phone / WhatsApp Number
                  </dt>
                  <dd className="mt-1 font-mono text-slate-900">
                    {profile.primaryPhone || '—'}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Organization &amp; Org UID
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">
                    {profile.organizationName || 'Platform'}
                    {profile.organizationUid ? ` · ${profile.organizationUid}` : ''}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">Role</dt>
                  <dd className="mt-1 font-semibold text-slate-900">
                    {profile.roleLabel}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Account / Membership Status
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">
                    {formatStatusLabel(profile.accountStatus)}
                    {profile.membershipStatus
                      ? ` (${formatStatusLabel(profile.membershipStatus)})`
                      : ''}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Registration Date
                  </dt>
                  <dd className="mt-1 font-mono tabular-nums text-slate-900">
                    {new Date(profile.registrationDate).toLocaleString()}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Department / Team
                  </dt>
                  <dd className="mt-1 text-slate-900">
                    {profile.departmentTeam || '—'}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Date of Birth / Gender
                  </dt>
                  <dd className="mt-1 text-slate-900">
                    {profile.dateOfBirth || '—'}
                    {profile.gender ? ` · ${profile.gender}` : ''}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Qualifications
                  </dt>
                  <dd className="mt-1 text-slate-900">
                    {profile.qualifications || '—'}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl sm:col-span-2">
                  <dt className="text-xs font-medium text-slate-500">
                    Address
                  </dt>
                  <dd className="mt-1 text-slate-900">
                    {profile.address || '—'}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                  <dt className="text-xs font-medium text-slate-500">
                    Emergency Contact
                  </dt>
                  <dd className="mt-1 text-slate-900">
                    {profile.emergencyContactName || '—'}
                    {profile.emergencyContactPhone
                      ? ` (${profile.emergencyContactPhone})`
                      : ''}
                  </dd>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl sm:col-span-2 lg:col-span-3">
                  <dt className="text-xs font-medium text-slate-500">
                    Professional Bio / Notes
                  </dt>
                  <dd className="mt-1 text-slate-900 whitespace-pre-wrap">
                    {profile.bio || '—'}
                  </dd>
                </div>
              </dl>
            </section>
          ) : null}

          {/* Section B: Modification */}
          {activeTab === 'modification' ? (
            <section
              aria-label="Profile Modification"
              className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5 overflow-hidden"
            >
              <div className="m2-gradient-section-header -mx-5 -mt-5 sm:-mx-6 sm:-mt-6 px-5 py-4 sm:px-6">
                <h3 className="text-base font-bold">
                  Section B — Profile Modification
                </h3>
                <p className="text-xs opacity-90">
                  Update permitted personnel fields and profile photo. Assigned UID,
                  organization scope, and role remain strictly locked.
                </p>
              </div>

              {!profile.canEditProfile ? (
                <EmptyState
                  title="Read-only personnel profile"
                  description="Your current role cannot modify this personnel record."
                />
              ) : (
                <form
                  onSubmit={(e) => void handleSaveProfile(e)}
                  className="space-y-5"
                  noValidate
                >
                  {/* Profile Photo Upload */}
                  <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-3.5">
                      <div className="w-16 h-16 rounded-xl border border-slate-300 bg-white overflow-hidden flex items-center justify-center shrink-0">
                        {avatarDataUrl ? (
                          <img
                            src={avatarDataUrl}
                            alt="Selected profile avatar preview"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Camera
                            className="w-6 h-6 text-slate-400"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-slate-900">
                          Profile Photo
                        </p>
                        <p className="text-xs text-slate-600">
                          PNG, JPEG, or WebP up to 300 KB.
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <label className="min-h-[44px] px-4 py-2 text-xs font-semibold text-blue-800 bg-white border border-blue-300 hover:bg-blue-50 rounded-lg cursor-pointer inline-flex items-center">
                        <span>Upload Photo</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          onChange={handleAvatarUpload}
                          className="sr-only"
                        />
                      </label>
                      {avatarDataUrl ? (
                        <button
                          type="button"
                          onClick={() => setAvatarDataUrl(null)}
                          className="min-h-[44px] px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg inline-flex items-center gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Remove</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <div>
                      <label
                        htmlFor="mod-display-name"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Full Name
                      </label>
                      <input
                        id="mod-display-name"
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Dr. Ada Lovelace"
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="mod-phone"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Phone / WhatsApp Number
                      </label>
                      <input
                        id="mod-phone"
                        type="tel"
                        value={primaryPhone}
                        onChange={(e) => setPrimaryPhone(e.target.value)}
                        placeholder="+234 800 000 0000"
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="mod-department"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Department / Team
                      </label>
                      <input
                        id="mod-department"
                        type="text"
                        value={departmentTeam}
                        onChange={(e) => setDepartmentTeam(e.target.value)}
                        placeholder="Clinical Operations"
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="mod-dob"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Date of Birth
                      </label>
                      <input
                        id="mod-dob"
                        type="date"
                        value={dateOfBirth}
                        onChange={(e) => setDateOfBirth(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="mod-gender"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Gender
                      </label>
                      <input
                        id="mod-gender"
                        type="text"
                        value={gender}
                        onChange={(e) => setGender(e.target.value)}
                        placeholder="Optional"
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="mod-qualifications"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Qualifications
                      </label>
                      <input
                        id="mod-qualifications"
                        type="text"
                        value={qualifications}
                        onChange={(e) => setQualifications(e.target.value)}
                        placeholder="MPH, B.Sc Nursing"
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div className="sm:col-span-2 lg:col-span-3">
                      <label
                        htmlFor="mod-address"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Address
                      </label>
                      <input
                        id="mod-address"
                        type="text"
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        placeholder="Street address, city, region"
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="mod-emergency-name"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Emergency Contact Name
                      </label>
                      <input
                        id="mod-emergency-name"
                        type="text"
                        value={emergencyContactName}
                        onChange={(e) => setEmergencyContactName(e.target.value)}
                        placeholder="Next of kin / contact"
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="mod-emergency-phone"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Emergency Contact Phone
                      </label>
                      <input
                        id="mod-emergency-phone"
                        type="tel"
                        value={emergencyContactPhone}
                        onChange={(e) =>
                          setEmergencyContactPhone(e.target.value)
                        }
                        placeholder="+234 800 000 0001"
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div className="sm:col-span-2 lg:col-span-3">
                      <label
                        htmlFor="mod-bio"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Bio / Role Notes
                      </label>
                      <textarea
                        id="mod-bio"
                        rows={3}
                        value={bio}
                        onChange={(e) => setBio(e.target.value)}
                        placeholder="Brief summary of responsibilities and credentials..."
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingProfile}
                      className="min-h-[44px] px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors"
                    >
                      {savingProfile
                        ? 'Saving Modifications...'
                        : 'Save Profile Modifications'}
                    </button>
                  </div>
                </form>
              )}
            </section>
          ) : null}

          {/* Section C: Financial / Bank Details */}
          {activeTab === 'financial' ? (
            <section
              aria-label="Financial and Bank Details"
              className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-6 overflow-hidden"
            >
              <div className="m2-gradient-section-header -mx-5 -mt-5 sm:-mx-6 sm:-mt-6 px-5 py-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold">
                    Section C — Financial / Bank Details
                  </h3>
                  <p className="text-xs opacity-90">
                    Bank account numbers are encrypted at rest with AES-256-GCM and
                    masked by default. Reveal actions are logged in the audit trail.
                  </p>
                </div>
                <span
                  data-badge="true"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold bg-white/95 text-[#03152B] border border-[#1677D2] rounded-lg shrink-0"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[#1677D2]" aria-hidden="true" />
                  <span>Encrypted at Rest</span>
                </span>
              </div>

              {/* Current Masked Financial Record */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <CreditCard
                      className="w-5 h-5 text-blue-700 shrink-0"
                      aria-hidden="true"
                    />
                    <div>
                      <p className="text-sm font-semibold text-slate-900">
                        {profile.financial.hasBankDetails
                          ? profile.financial.bankName
                          : 'No bank account recorded yet'}
                      </p>
                      <p className="text-xs text-slate-600">
                        {profile.financial.hasBankDetails
                          ? `Account Name: ${profile.financial.bankAccountName}${
                              profile.financial.bankCode
                                ? ` · Code: ${profile.financial.bankCode}`
                                : ''
                            }`
                          : 'Add verified bank payout details using the form below.'}
                      </p>
                    </div>
                  </div>

                  {profile.financial.hasBankDetails &&
                  profile.canRevealFinancial ? (
                    <button
                      type="button"
                      disabled={revealingFinancial}
                      onClick={() => void handleToggleRevealFinancial()}
                      className="min-h-[44px] px-4 py-2 text-xs font-semibold text-blue-900 bg-white border border-blue-300 hover:bg-blue-50 rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      {revealedAccountNumber ? (
                        <>
                          <EyeOff className="w-4 h-4" aria-hidden="true" />
                          <span>Hide Account Number</span>
                        </>
                      ) : (
                        <>
                          <Eye className="w-4 h-4" aria-hidden="true" />
                          <span>
                            {revealingFinancial
                              ? 'Revealing...'
                              : 'Reveal Account Number'}
                          </span>
                        </>
                      )}
                    </button>
                  ) : null}
                </div>

                {profile.financial.hasBankDetails ? (
                  <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-600">
                      Account Number
                    </span>
                    <span className="font-mono text-base font-bold tabular-nums text-slate-900 select-all">
                      {revealedAccountNumber
                        ? revealedAccountNumber
                        : profile.financial.maskedAccountNumber ?? '****'}
                    </span>
                  </div>
                ) : null}
              </div>

              {/* Update Bank Details Form */}
              {profile.canManageFinancial ? (
                <form
                  onSubmit={(e) => void handleSaveFinancial(e)}
                  className="space-y-4 border-t border-slate-200 pt-5"
                  noValidate
                >
                  <h4 className="text-sm font-semibold text-slate-900">
                    {profile.financial.hasBankDetails
                      ? 'Update Bank Details'
                      : 'Add Bank Details'}
                  </h4>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="fin-bank-name"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Bank Name
                      </label>
                      <input
                        id="fin-bank-name"
                        type="text"
                        required
                        value={bankName}
                        onChange={(e) => setBankName(e.target.value)}
                        placeholder="First Bank of Example"
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="fin-bank-code"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Bank / Sort Code (optional)
                      </label>
                      <input
                        id="fin-bank-code"
                        type="text"
                        value={bankCode}
                        onChange={(e) => setBankCode(e.target.value)}
                        placeholder="011"
                        className="w-full min-h-[44px] px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="fin-account-name"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Account Holder Name
                      </label>
                      <input
                        id="fin-account-name"
                        type="text"
                        required
                        value={bankAccountName}
                        onChange={(e) => setBankAccountName(e.target.value)}
                        placeholder="Full legal account name"
                        className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="fin-account-number"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Account Number
                      </label>
                      <input
                        id="fin-account-number"
                        type="password"
                        autoComplete="off"
                        required
                        value={accountNumberInput}
                        onChange={(e) => setAccountNumberInput(e.target.value)}
                        placeholder="Enter full account number"
                        className="w-full min-h-[44px] px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingFinancial}
                      className="min-h-[44px] px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors"
                    >
                      {savingFinancial
                        ? 'Encrypting & Saving...'
                        : 'Save Encrypted Bank Details'}
                    </button>
                  </div>
                </form>
              ) : (
                <p className="text-xs text-slate-600">
                  You do not have permission to modify financial details for this
                  account.
                </p>
              )}
            </section>
          ) : null}

          {/* Section D: Security (Reset) */}
          {activeTab === 'security' ? (
            <section
              aria-label="Security and Password Reset"
              className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-6 overflow-hidden"
            >
              <div className="m2-gradient-section-header -mx-5 -mt-5 sm:-mx-6 sm:-mt-6 px-5 py-4 sm:px-6">
                <h3 className="text-base font-bold">
                  Section D — Security (Reset)
                </h3>
                <p className="text-xs opacity-90">
                  Change your password, request an M2 password reset link, and review
                  active sessions and personal security activity.
                </p>
              </div>

              {!isOwnProfile ? (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-3 text-sm text-slate-700">
                  <p>
                    You are currently inspecting{' '}
                    <strong>{profile.displayName || profile.email}</strong> (
                    <span className="font-mono">{profile.assignedUid}</span>).
                    Self-service password change, session management, and personal
                    activity logs are scoped to the signed-in owner.
                  </p>
                  <button
                    type="button"
                    onClick={() => setSelectedUserId('me')}
                    className="min-h-[44px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
                  >
                    Switch to My Security Settings
                  </button>
                </div>
              ) : (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {/* Change Password */}
                    <form
                      onSubmit={(e) => void handleChangePassword(e)}
                      className="border border-slate-200 rounded-xl p-5 space-y-3.5"
                      noValidate
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="text-sm font-semibold text-slate-900">
                          Change Password
                        </h4>
                        <button
                          type="button"
                          onClick={() =>
                            setShowChangePasswords((prev) => !prev)
                          }
                          className="text-xs font-medium text-blue-700 hover:underline"
                        >
                          {showChangePasswords ? 'Hide' : 'Show'}
                        </button>
                      </div>

                      <div>
                        <label
                          htmlFor="sec-current-pwd"
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          Current Password
                        </label>
                        <input
                          id="sec-current-pwd"
                          type={showChangePasswords ? 'text' : 'password'}
                          autoComplete="current-password"
                          value={currentPassword}
                          onChange={(e) => setCurrentPassword(e.target.value)}
                          className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="sec-new-pwd"
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          New Password (min 10 chars, upper, lower, digit)
                        </label>
                        <input
                          id="sec-new-pwd"
                          type={showChangePasswords ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="sec-confirm-pwd"
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          Confirm New Password
                        </label>
                        <input
                          id="sec-confirm-pwd"
                          type={showChangePasswords ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={confirmNewPassword}
                          onChange={(e) =>
                            setConfirmNewPassword(e.target.value)
                          }
                          className="w-full min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={changingPassword}
                        className="w-full min-h-[44px] px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
                      >
                        {changingPassword ? 'Updating...' : 'Update Password'}
                      </button>
                    </form>

                    {/* Request / Confirm Password Reset */}
                    <div className="border border-slate-200 rounded-xl p-5 space-y-4">
                      <form
                        onSubmit={(e) => void handleRequestPasswordReset(e)}
                        className="space-y-3"
                        noValidate
                      >
                        <h4 className="text-sm font-semibold text-slate-900">
                          Email Password Reset Link
                        </h4>
                        <p className="text-xs text-slate-600">
                          Sends a single-use reset link containing your UID and
                          expiring confirmation route to your verified email.
                        </p>
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            aria-label="Account UID or email for reset"
                            value={resetRequestIdentifier}
                            onChange={(e) =>
                              setResetRequestIdentifier(e.target.value)
                            }
                            placeholder="UID, Login ID, or email"
                            className="flex-1 min-h-[44px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                          />
                          <button
                            type="submit"
                            disabled={submittingReset}
                            className="min-h-[44px] px-4 py-2 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-300 hover:bg-blue-100 rounded-lg whitespace-nowrap"
                          >
                            Send Reset Link
                          </button>
                        </div>
                      </form>

                      <form
                        onSubmit={(e) => void handleConfirmPasswordReset(e)}
                        className="border-t border-slate-200 pt-4 space-y-2.5"
                        noValidate
                      >
                        <p className="text-xs font-semibold text-slate-800">
                          Confirm Existing Reset Token
                        </p>
                        <input
                          type="text"
                          aria-label="Reset token"
                          value={resetTokenInput}
                          onChange={(e) => setResetTokenInput(e.target.value)}
                          placeholder="Paste reset token"
                          className="w-full min-h-[40px] px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
                        />
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="password"
                            aria-label="Reset new password"
                            value={resetNewPassword}
                            onChange={(e) =>
                              setResetNewPassword(e.target.value)
                            }
                            placeholder="New password"
                            className="min-h-[40px] px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                          />
                          <input
                            type="password"
                            aria-label="Confirm reset new password"
                            value={resetConfirmPassword}
                            onChange={(e) =>
                              setResetConfirmPassword(e.target.value)
                            }
                            placeholder="Confirm password"
                            className="min-h-[40px] px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={submittingReset}
                          className="min-h-[40px] px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg"
                        >
                          Apply Reset Token
                        </button>
                      </form>
                    </div>
                  </div>

                  {/* Active Sessions */}
                  <div className="space-y-3">
                    <h4 className="text-sm font-semibold text-slate-900">
                      Active Sessions
                    </h4>
                    {securityLoading ? (
                      <LoadingState label="Loading sessions..." rows={2} />
                    ) : sessions.length === 0 ? (
                      <EmptyState
                        title="No tracked sessions"
                        description="Active sign-in sessions appear here."
                      />
                    ) : (
                      <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                        {sessions.map((s) => (
                          <div
                            key={s.sessionId}
                            className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                          >
                            <div>
                              <p className="font-semibold text-slate-900">
                                {s.isCurrent ? 'Current session' : 'Active session'}{' '}
                                ·{' '}
                                <span className="capitalize text-slate-600">
                                  {s.authMethod}
                                </span>
                              </p>
                              <p className="font-mono tabular-nums text-slate-500">
                                Expires {new Date(s.expiresAt).toLocaleString()}
                              </p>
                            </div>
                            {!s.isCurrent ? (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleRevokeSession(s.sessionId)
                                }
                                className="min-h-[38px] px-3 py-1.5 font-medium text-red-700 bg-red-50 hover:bg-red-100 rounded-lg whitespace-nowrap"
                              >
                                Revoke Session
                              </button>
                            ) : (
                              <span className="font-semibold text-emerald-700">
                                Active now
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Personal Security Activity */}
                  <div className="space-y-3">
                    <h4 className="text-sm font-semibold text-slate-900">
                      Recent Security &amp; Credential Activity
                    </h4>
                    {!activity || activity.items.length === 0 ? (
                      <EmptyState
                        title="No recent security activity"
                        description="Password, session, and credential events appear here."
                      />
                    ) : (
                      <div className="border border-slate-200 rounded-xl overflow-hidden">
                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-600">
                                <th className="py-2.5 px-4">Timestamp</th>
                                <th className="py-2.5 px-4">Action</th>
                                <th className="py-2.5 px-4">Resource</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {activity.items.map((ev) => (
                                <tr key={ev.id} className="hover:bg-slate-50">
                                  <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                    {new Date(ev.createdAt).toLocaleString()}
                                  </td>
                                  <td className="py-2.5 px-4 font-mono text-slate-900">
                                    {ev.action}
                                  </td>
                                  <td className="py-2.5 px-4 text-slate-700">
                                    {ev.resourceType}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
