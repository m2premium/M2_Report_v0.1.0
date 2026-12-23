import {
  AlertCircle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Mail,
  Phone,
  ShieldCheck,
  User,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  PublicRegistrationOrganizationInfo,
  PublicUserRegistrationConfirmation,
} from '../../shared/types/tenant.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

function parseRegistrationTargetInput(rawValue: string): {
  token?: string;
  org?: string;
} {
  const trimmed = rawValue.trim();
  if (!trimmed) return {};
  try {
    if (
      /^https?:\/\//i.test(trimmed) ||
      trimmed.includes('?token=') ||
      trimmed.includes('?org=')
    ) {
      const url = trimmed.startsWith('http')
        ? new URL(trimmed)
        : new URL(trimmed, 'http://localhost');
      const tokenParam = url.searchParams.get('token')?.trim();
      const orgParam = url.searchParams.get('org')?.trim();
      if (tokenParam || orgParam) {
        return {
          token: tokenParam || undefined,
          org: orgParam || undefined,
        };
      }
    }
  } catch {
    // Treat as raw code or token
  }
  if (/^[A-Za-z0-9_-]{32,}$/.test(trimmed)) {
    return { token: trimmed };
  }
  return { org: trimmed };
}

export function UserRegistrationView({
  onBackToLogin,
}: {
  onBackToLogin: () => void;
}) {
  const { apiClient, isAuthenticated, signOutUser } = usePlatform();

  const [initialTarget] = useState<{ token: string; org: string }>(() => {
    const params = new URLSearchParams(window.location.search);
    return {
      token: (params.get('token') ?? '').trim(),
      org: (params.get('org') ?? '').trim(),
    };
  });

  const [orgInput, setOrgInput] = useState(
    initialTarget.token || initialTarget.org,
  );
  const [activeToken, setActiveToken] = useState<string | null>(
    initialTarget.token || null,
  );
  const [resolvedOrg, setResolvedOrg] =
    useState<PublicRegistrationOrganizationInfo | null>(null);
  const [resolvingOrg, setResolvingOrg] = useState(
    Boolean(initialTarget.token || initialTarget.org),
  );
  const [orgError, setOrgError] = useState<string | null>(null);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmation, setConfirmation] =
    useState<PublicUserRegistrationConfirmation | null>(null);

  const resolveOrg = useCallback(
    async (target: { token?: string; org?: string }) => {
      const token = target.token?.trim() ?? '';
      const org = target.org?.trim() ?? '';
      if (!token && org.length < 2) {
        setOrgError(
          'Enter a valid Staff Registration Link, Token, or Organization Code provided by your Organization Admin.',
        );
        setResolvedOrg(null);
        return;
      }

      setResolvingOrg(true);
      setOrgError(null);
      try {
        const query = new URLSearchParams();
        if (token) query.set('token', token);
        if (org) query.set('org', org);

        const res = await apiClient.get<{
          organization: PublicRegistrationOrganizationInfo;
        }>(`/auth/user-registration/organization?${query.toString()}`);
        setResolvedOrg(res.data.organization);
        setActiveToken(token || null);
        const nextUrl = token
          ? `/register?token=${encodeURIComponent(token)}`
          : `/register?org=${encodeURIComponent(res.data.organization.registrationCode)}`;
        if (window.location.pathname + window.location.search !== nextUrl) {
          window.history.replaceState(null, '', nextUrl);
        }
      } catch (err) {
        setResolvedOrg(null);
        setActiveToken(null);
        setOrgError(
          err instanceof Error
            ? err.message
            : 'Unable to verify this staff registration link.',
        );
      } finally {
        setResolvingOrg(false);
      }
    },
    [apiClient],
  );

  useEffect(() => {
    if (initialTarget.token || initialTarget.org) {
      void resolveOrg({
        token: initialTarget.token || undefined,
        org: initialTarget.org || undefined,
      });
    }
  }, [initialTarget, resolveOrg]);

  const handleVerifyOrgSubmit = (event: FormEvent) => {
    event.preventDefault();
    void resolveOrg(parseRegistrationTargetInput(orgInput));
  };

  const handleRegistrationSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!resolvedOrg) return;

    setSubmitError(null);
    const cleanName = fullName.trim().replace(/\s+/g, ' ');
    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phoneNumber.trim().replace(/\s+/g, ' ');

    if (cleanName.length < 2 || cleanName.length > 80) {
      setSubmitError('Full Name must be between 2 and 80 characters.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setSubmitError('Please enter a valid Email Address.');
      return;
    }
    const digitsOnly = cleanPhone.replace(/\D/g, '');
    if (
      !/^[+0-9()\s-]{7,32}$/.test(cleanPhone) ||
      digitsOnly.length < 7 ||
      digitsOnly.length > 15
    ) {
      setSubmitError(
        'Please enter a valid Phone Number (7 to 15 digits).',
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.post<{
        registration: PublicUserRegistrationConfirmation;
      }>('/auth/user-registration', {
        ...(activeToken ? { token: activeToken } : {}),
        org: resolvedOrg.registrationCode,
        fullName: cleanName,
        email: cleanEmail,
        phoneNumber: cleanPhone,
      });
      setConfirmation(res.data.registration);
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Unable to submit your registration request. Please verify your details.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh bg-[var(--m2-bg-app)] text-[var(--m2-text-primary)] flex flex-col justify-center px-4 py-6 sm:px-6">
      <div className="w-full max-w-md mx-auto space-y-4">
        <div className="text-center space-y-2">
          <div className="mx-auto w-11 h-11 rounded-xl bg-[#0F58A8] border border-[#0A3E78] text-white flex items-center justify-center shadow-sm">
            <ShieldCheck className="w-5 h-5" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">
            M2 Report — User Registration
          </h1>
          <p className="text-xs text-[var(--m2-text-muted)]">
            Submit your details for Organization Admin review and approval
          </p>
        </div>

        <div className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden">
          <div
            className="h-2.5 w-full bg-[image:var(--m2-grad-surface)] border-b border-[var(--m2-border-subtle)]"
            aria-hidden="true"
          />

          <div className="p-5 sm:p-6 space-y-4">
            {isAuthenticated ? (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-900 space-y-2">
                <p>
                  You are currently signed in to an active M2 Report session. To submit a new registration request safely, you may sign out first or return to your workspace.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void signOutUser()}
                    className="px-3 py-1.5 rounded-md bg-white border border-amber-300 font-semibold text-amber-950 hover:bg-amber-100 cursor-pointer"
                  >
                    Sign Out to Register
                  </button>
                  <button
                    type="button"
                    onClick={onBackToLogin}
                    className="px-3 py-1.5 rounded-md font-semibold text-amber-950 underline cursor-pointer"
                  >
                    Return to Workspace
                  </button>
                </div>
              </div>
            ) : null}

            {confirmation ? (
              <div className="space-y-4">
                <div
                  role="status"
                  className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-2 text-emerald-950"
                >
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <div className="space-y-1">
                      <h2 className="text-sm font-bold">
                        Registration Request Submitted
                      </h2>
                      <p className="text-xs text-emerald-900 leading-relaxed">
                        Your registration request has been sent to the Organization Admin for{' '}
                        <span className="font-semibold">
                          {confirmation.organizationName}
                        </span>
                        . No user account is active yet. Once approved, your permanent User UID and initial password will be sent to{' '}
                        <span className="font-semibold">{confirmation.email}</span>.
                      </p>
                    </div>
                  </div>
                </div>

                <dl className="bg-[var(--m2-bg-subtle)] border border-[var(--m2-border-subtle)] rounded-xl p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[var(--m2-text-muted)]">
                      Registration Reference
                    </dt>
                    <dd className="font-mono font-bold text-[var(--m2-text-primary)] select-all">
                      {confirmation.requestReference}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[var(--m2-text-muted)]">Organization</dt>
                    <dd className="font-semibold text-right">
                      {confirmation.organizationName}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[var(--m2-text-muted)]">Applicant</dt>
                    <dd className="font-medium text-right">
                      {confirmation.fullName}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[var(--m2-text-muted)]">Email</dt>
                    <dd className="font-medium text-right">
                      {confirmation.email}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[var(--m2-text-muted)]">Phone</dt>
                    <dd className="font-medium text-right">
                      {confirmation.phoneNumber}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[var(--m2-text-muted)]">Status</dt>
                    <dd className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold">
                      <ClipboardCheck className="w-3 h-3" aria-hidden="true" />
                      <span>Pending Approval</span>
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  onClick={onBackToLogin}
                  className="m2-tactile-btn w-full min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                  <span>Go to Login</span>
                </button>
              </div>
            ) : resolvingOrg ? (
              <div className="py-8 text-center text-sm text-[var(--m2-text-muted)]">
                Verifying organization registration link...
              </div>
            ) : !resolvedOrg ? (
              <form
                onSubmit={handleVerifyOrgSubmit}
                className="space-y-4"
                noValidate
              >
                {orgError ? (
                  <div
                    role="alert"
                    className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-2 text-xs text-red-900"
                  >
                    <AlertCircle
                      className="w-4 h-4 text-red-600 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <span>{orgError}</span>
                  </div>
                ) : null}

                <div>
                  <label
                    htmlFor="reg-org-code"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Organization Registration Link or UID
                  </label>
                  <input
                    id="reg-org-code"
                    type="text"
                    required
                    value={orgInput}
                    onChange={(e) => setOrgInput(e.target.value)}
                    placeholder="Paste registration link or Organization UID (e.g. M2MULTIP-001-M2)"
                    className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
                  />
                  <p className="mt-1 text-[11px] text-slate-600">
                    Use the registration link or organization code issued by your Organization Admin. You cannot browse other organizations.
                  </p>
                </div>

                <button
                  type="submit"
                  className="m2-tactile-btn w-full min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg cursor-pointer"
                >
                  Verify Organization Link
                </button>
              </form>
            ) : (
              <form
                onSubmit={(e) => void handleRegistrationSubmit(e)}
                className="space-y-3.5"
                noValidate
              >
                <div className="bg-blue-50 border border-blue-200 rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-blue-950">
                  <Building2
                    className="w-4 h-4 text-blue-700 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div className="space-y-0.5">
                    <p className="font-semibold">
                      Registering for: {resolvedOrg.organizationName}
                    </p>
                    {resolvedOrg.organizationUid ? (
                      <p className="font-mono text-[11px] text-blue-800">
                        Organization UID: {resolvedOrg.organizationUid}
                      </p>
                    ) : null}
                    {resolvedOrg.linkCode ? (
                      <p className="text-[11px] text-blue-900">
                        Invite Link: <span className="font-mono font-semibold">{resolvedOrg.linkCode}</span>
                        {resolvedOrg.linkDescription
                          ? ` — ${resolvedOrg.linkDescription}`
                          : ''}
                        {resolvedOrg.remainingRegistrations !== null &&
                        resolvedOrg.remainingRegistrations !== undefined
                          ? ` · ${resolvedOrg.remainingRegistrations} slot(s) remaining`
                          : ''}
                      </p>
                    ) : null}
                  </div>
                </div>

                {submitError ? (
                  <div
                    role="alert"
                    className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-2 text-xs text-red-900"
                  >
                    <AlertCircle
                      className="w-4 h-4 text-red-600 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <span>{submitError}</span>
                  </div>
                ) : null}

                <div>
                  <label
                    htmlFor="reg-full-name"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Full Name <span className="text-red-600">*</span>
                  </label>
                  <div className="relative">
                    <User
                      className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                      aria-hidden="true"
                    />
                    <input
                      id="reg-full-name"
                      type="text"
                      required
                      minLength={2}
                      maxLength={80}
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Enter your full name"
                      className="w-full min-h-[42px] pl-9 pr-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="reg-email"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Email Address <span className="text-red-600">*</span>
                  </label>
                  <div className="relative">
                    <Mail
                      className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                      aria-hidden="true"
                    />
                    <input
                      id="reg-email"
                      type="email"
                      required
                      maxLength={254}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@organization.com"
                      className="w-full min-h-[42px] pl-9 pr-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="reg-phone"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Phone Number <span className="text-red-600">*</span>
                  </label>
                  <div className="relative">
                    <Phone
                      className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                      aria-hidden="true"
                    />
                    <input
                      id="reg-phone"
                      type="tel"
                      required
                      maxLength={32}
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      placeholder="+234 800 000 0000"
                      className="w-full min-h-[42px] pl-9 pr-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {submitting
                    ? 'Submitting Registration...'
                    : 'Submit Registration Request'}
                </button>
              </form>
            )}

            {!confirmation ? (
              <div className="pt-2 border-t border-[var(--m2-border-subtle)] flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={onBackToLogin}
                  className="font-semibold text-[var(--m2-text-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Back to Login</span>
                </button>
                {resolvedOrg && !initialTarget.token && !initialTarget.org ? (
                  <button
                    type="button"
                    onClick={() => {
                      setResolvedOrg(null);
                      setActiveToken(null);
                      setOrgError(null);
                    }}
                    className="text-[var(--m2-text-muted)] hover:underline cursor-pointer"
                  >
                    Change Registration Link
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

export default UserRegistrationView;
