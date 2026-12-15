import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Shield,
  Users,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { M2ApiClientError } from '../../shared/api/client.ts';
import type { LoginAccessScope } from '../../shared/types/tenant.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

type AuthPanelMode =
  | 'login'
  | 'bootstrap'
  | 'reset_request'
  | 'reset_confirm'
  | 'accept_invite';

export type LoginPortal = 'organization' | 'super_admin';

interface InvitePreview {
  assignedUid?: string | null;
  email: string;
  displayName: string | null;
  organizationName: string;
  invitedRole: 'org_admin' | 'org_user';
  expiresAt: string;
  requiresNewPassword: boolean;
}

interface ActivationConfirmedState {
  assignedUid: string | null;
  loginId: string | null;
  email: string;
  organizationName: string;
  role: 'org_admin' | 'org_user';
}

const UNIFIED_LOGIN_THEME = {
  pageBg: 'bg-[var(--m2-bg-app)] text-[var(--m2-text-primary)]',
  topBar: 'm2-gradient-section-header',
  iconBadge:
    'bg-[image:var(--m2-grad-primary)] text-[var(--m2-btn-text)] border-[1.5px] border-[var(--m2-border-strong)] shadow-[var(--m2-shadow-btn)]',
  card: 'm2-blue-card border-[1.5px] border-[var(--m2-border-subtle)] shadow-[var(--m2-shadow-card)]',
  inputFocus: 'focus:ring-[var(--m2-border-focus)]',
  uidText: 'text-[var(--m2-text-accent)]',
} as const;

export function LoginView({
  portal = 'organization',
  initialAccessScope = 'team_admin',
  onCancel,
}: {
  portal?: LoginPortal;
  initialAccessScope?: 'team_admin' | 'user';
  onCancel?: () => void;
}) {
  const {
    apiClient,
    loginWithPassword,
    claimInitialAdmin,
    sessionError,
    sessionExpiredMessage,
    clearSessionAlerts,
  } = usePlatform();

  const isSuperAdminPortal = portal === 'super_admin';

  const [mode, setMode] = useState<AuthPanelMode>(() => {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    const params = new URLSearchParams(window.location.search);
    if (!isSuperAdminPortal && pathname === '/reset-password') {
      return 'reset_confirm';
    }
    if (
      !isSuperAdminPortal &&
      (pathname === '/activate' || params.get('inviteToken'))
    ) {
      return 'accept_invite';
    }
    return 'login';
  });
  const [bootstrapRequired, setBootstrapRequired] = useState(false);

  const [orgAccessScope, setOrgAccessScope] = useState<'team_admin' | 'user'>(
    initialAccessScope,
  );
  const [teamAdminLoginStage, setTeamAdminLoginStage] = useState<
    'regular' | 'first_login'
  >('regular');
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [bootstrapEmail, setBootstrapEmail] = useState('');
  const [bootstrapLoginId, setBootstrapLoginId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [resetToken, setResetToken] = useState(() => {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    if (pathname !== '/reset-password') return '';
    return new URLSearchParams(window.location.search).get('token') ?? '';
  });
  const [newPassword, setNewPassword] = useState('');
  const [confirmResetPassword, setConfirmResetPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  const [inviteToken, setInviteToken] = useState<string>(() => {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    const params = new URLSearchParams(window.location.search);
    const fromInviteParam = params.get('inviteToken');
    if (fromInviteParam) return fromInviteParam;
    if (pathname === '/activate') {
      return params.get('token') ?? '';
    }
    return '';
  });
  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(
    null,
  );
  const [invitePassword, setInvitePassword] = useState('');
  const [inviteConfirmPassword, setInviteConfirmPassword] = useState('');
  const [showInvitePassword, setShowInvitePassword] = useState(false);
  const [activationConfirmed, setActivationConfirmed] =
    useState<ActivationConfirmedState | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isSuperAdminPortal) {
      setBootstrapRequired(false);
      return;
    }
    let active = true;
    apiClient
      .get<{ bootstrapRequired: boolean }>('/auth/bootstrap-status')
      .then((res) => {
        if (active && res.data.bootstrapRequired) {
          setBootstrapRequired(true);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [apiClient, isSuperAdminPortal]);

  useEffect(() => {
    setOrgAccessScope(initialAccessScope);
  }, [initialAccessScope]);

  useEffect(() => {
    setErrorMessage(null);
    setSuccessMessage(null);
    clearSessionAlerts();
  }, [portal, clearSessionAlerts]);

  useEffect(() => {
    if (mode !== 'accept_invite' || inviteToken.trim().length < 16) {
      setInvitePreview(null);
      return;
    }
    let active = true;
    apiClient
      .get<InvitePreview>(
        `/auth/invitations/validate?token=${encodeURIComponent(inviteToken.trim())}`,
      )
      .then((res) => {
        if (active) {
          setInvitePreview(res.data);
          setOrgAccessScope(
            res.data.invitedRole === 'org_admin' ? 'team_admin' : 'user',
          );
          setErrorMessage(null);
          if (res.data.displayName) {
            setDisplayName(res.data.displayName);
          }
        }
      })
      .catch((err) => {
        if (active) {
          setInvitePreview(null);
          setErrorMessage(
            err instanceof Error
              ? err.message
              : 'Invitation token is invalid or expired.',
          );
        }
      });
    return () => {
      active = false;
    };
  }, [apiClient, mode, inviteToken]);

  const switchMode = (nextMode: AuthPanelMode) => {
    setMode(nextMode);
    setErrorMessage(null);
    setSuccessMessage(null);
    clearSessionAlerts();
  };

  const handleLoginSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);
    clearSessionAlerts();

    const trimmedId = loginIdentifier.trim();
    const isTeamAdminFirstLogin =
      !isSuperAdminPortal &&
      orgAccessScope === 'team_admin' &&
      teamAdminLoginStage === 'first_login';
    const isTeamAdminRegularLogin =
      !isSuperAdminPortal &&
      orgAccessScope === 'team_admin' &&
      teamAdminLoginStage === 'regular';

    if (!trimmedId || trimmedId.length < 2) {
      setErrorMessage(
        isSuperAdminPortal
          ? 'Please enter your Login ID or email.'
          : isTeamAdminFirstLogin
            ? 'Please enter your registered Organization Email.'
            : isTeamAdminRegularLogin
              ? 'Please enter your Organization UID (e.g. M2MULTIP-001-M2).'
              : 'Please enter your Assigned User UID, Login ID, or email.',
      );
      return;
    }
    if (isTeamAdminFirstLogin && !trimmedId.includes('@')) {
      setErrorMessage(
        'First login requires your registered Organization Email address and initial password.',
      );
      return;
    }
    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    const accessScope: LoginAccessScope = isSuperAdminPortal
      ? 'super_admin'
      : orgAccessScope;
    const loginStage =
      accessScope === 'team_admin' ? teamAdminLoginStage : undefined;

    setSubmitting(true);
    try {
      await loginWithPassword(trimmedId, password, accessScope, loginStage);
    } catch (err) {
      if (err instanceof M2ApiClientError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Unable to sign in. Please verify your credentials.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleBootstrapSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);
    clearSessionAlerts();

    const trimmedEmail = bootstrapEmail.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (password.length < 10) {
      setErrorMessage('Password must be at least 10 characters long.');
      return;
    }

    setSubmitting(true);
    try {
      await claimInitialAdmin({
        loginId: bootstrapLoginId.trim() || undefined,
        email: trimmedEmail,
        displayName: displayName.trim() || undefined,
        password,
      });
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Unable to initialize Super Admin account.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetRequestSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const trimmedId = loginIdentifier.trim();
    if (!trimmedId || trimmedId.length < 2) {
      setErrorMessage('Please enter your Login ID.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.post<{ accepted: true; message: string }>(
        '/auth/password-reset/request',
        { identifier: trimmedId },
      );
      setSuccessMessage(res.data.message);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Unable to submit password reset request.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetConfirmSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (resetToken.trim().length < 16) {
      setErrorMessage('Please enter a valid reset token.');
      return;
    }
    if (newPassword.length < 10) {
      setErrorMessage('New password must be at least 10 characters long.');
      return;
    }
    if (confirmResetPassword && newPassword !== confirmResetPassword) {
      setErrorMessage('New password and confirmation do not match.');
      return;
    }

    setSubmitting(true);
    try {
      await apiClient.post('/auth/password-reset/confirm', {
        token: resetToken.trim(),
        newPassword,
      });
      setResetToken('');
      setNewPassword('');
      setConfirmResetPassword('');
      setMode('login');
      setSuccessMessage('Password updated. Sign in with your new password.');
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Unable to reset password with that token.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcceptInviteSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (inviteToken.trim().length < 16) {
      setErrorMessage('Please enter a valid activation token.');
      return;
    }
    if (!invitePassword || invitePassword.length < 10) {
      setErrorMessage(
        'Password must be at least 10 characters and include uppercase, lowercase, and a number.',
      );
      return;
    }
    if (invitePassword !== inviteConfirmPassword) {
      setErrorMessage('Password and confirmation do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.post<{
        organizationName: string;
        member: {
          email: string;
          loginId?: string | null;
          assignedUid?: string | null;
          memberRole?: 'org_admin' | 'org_user';
        };
      }>('/auth/invitations/accept', {
        token: inviteToken.trim(),
        displayName: displayName.trim() || null,
        password: invitePassword,
      });

      const resolvedUid = res.data.member.assignedUid ?? null;
      const resolvedLogin =
        resolvedUid || res.data.member.loginId || res.data.member.email;

      setLoginIdentifier(resolvedLogin);
      if (res.data.member.memberRole === 'org_admin') {
        setOrgAccessScope('team_admin');
      } else if (res.data.member.memberRole === 'org_user') {
        setOrgAccessScope('user');
      }

      setActivationConfirmed({
        assignedUid: resolvedUid,
        loginId: res.data.member.loginId ?? null,
        email: res.data.member.email,
        organizationName: res.data.organizationName,
        role:
          res.data.member.memberRole ??
          invitePreview?.invitedRole ??
          'org_user',
      });
      setInviteToken('');
      setInvitePassword('');
      setInviteConfirmPassword('');
      setInvitePreview(null);
      setSuccessMessage(
        `Account activated for ${res.data.organizationName}.`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Unable to activate account with this link.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = errorMessage || sessionError;
  const theme = UNIFIED_LOGIN_THEME;

  return (
    <div
      className={`min-h-dvh flex flex-col justify-center px-4 py-3 sm:py-4 sm:px-6 ${theme.pageBg}`}
    >
      <div className="w-full max-w-md mx-auto space-y-3 sm:space-y-4">
        <div className="text-center space-y-2">
          <div
            className={`mx-auto w-10 h-10 rounded-xl flex items-center justify-center ${theme.iconBadge}`}
          >
            {isSuperAdminPortal ? (
              <Shield className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Lock className="w-4 h-4" aria-hidden="true" />
            )}
          </div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--m2-text-primary)]">
            {isSuperAdminPortal ? 'M2 Report Super Admin' : 'M2 Report'}
          </h1>
        </div>

        <div
          className={`bg-white border rounded-2xl overflow-hidden ${theme.card}`}
        >
          <div className="h-2.5 w-full bg-[image:var(--m2-grad-surface)] border-b border-[var(--m2-border-subtle)]" aria-hidden="true" />
          <div className="p-5 sm:p-6 space-y-4">
            {sessionExpiredMessage ? (
              <div
                role="alert"
                className="bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-start gap-2.5 text-sm text-amber-900"
              >
                <AlertCircle
                  className="w-4 h-4 text-amber-700 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <span>{sessionExpiredMessage}</span>
              </div>
            ) : null}

            {displayError ? (
              <div
                role="alert"
                className="bg-red-50 border border-red-200 rounded-lg p-3 space-y-2 text-sm text-red-900"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle
                    className="w-4 h-4 text-red-600 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <span>{displayError}</span>
                </div>
                {!isSuperAdminPortal && orgAccessScope === 'team_admin' ? (
                  teamAdminLoginStage === 'regular' &&
                  /first login|organization email/i.test(displayError) ? (
                    <button
                      type="button"
                      onClick={() => {
                        setTeamAdminLoginStage('first_login');
                        setErrorMessage(null);
                      }}
                      className="text-xs font-semibold underline text-red-950 cursor-pointer"
                    >
                      Switch to First Login (Organization Email)
                    </button>
                  ) : teamAdminLoginStage === 'first_login' &&
                    /organization uid|already completed/i.test(displayError) ? (
                    <button
                      type="button"
                      onClick={() => {
                        setTeamAdminLoginStage('regular');
                        setErrorMessage(null);
                      }}
                      className="text-xs font-semibold underline text-red-950 cursor-pointer"
                    >
                      Switch to Regular Login (Organization UID)
                    </button>
                  ) : null
                ) : null}
              </div>
            ) : null}

            {successMessage ? (
              <div
                role="status"
                className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 flex items-start gap-2.5 text-sm text-emerald-900"
              >
                <CheckCircle2
                  className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <span>{successMessage}</span>
              </div>
            ) : null}

            {isSuperAdminPortal &&
            bootstrapRequired &&
            (mode === 'login' || mode === 'bootstrap') ? (
              <div
                role="tablist"
                aria-label="Super Admin portal mode"
                className="flex items-center gap-1.5 p-1 bg-[var(--m2-bg-subtle)] border border-[var(--m2-border-subtle)] rounded-lg"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  onClick={() => switchMode('login')}
                  className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  Sign In
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'bootstrap'}
                  onClick={() => switchMode('bootstrap')}
                  className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  Initial Setup
                </button>
              </div>
            ) : null}

            {!isSuperAdminPortal && mode === 'login' ? (
              <div
                role="tablist"
                aria-label="Organization access options"
                className="grid grid-cols-2 gap-2.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={orgAccessScope === 'team_admin'}
                  onClick={() => {
                    setOrgAccessScope('team_admin');
                    setErrorMessage(null);
                    clearSessionAlerts();
                  }}
                  className="m2-tactile-btn min-h-[42px] px-3 py-2 rounded-lg text-xs font-bold tracking-wide flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Shield className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>A. TEAM ADMIN</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={orgAccessScope === 'user'}
                  onClick={() => {
                    setOrgAccessScope('user');
                    setErrorMessage(null);
                    clearSessionAlerts();
                  }}
                  className="m2-tactile-btn min-h-[42px] px-3 py-2 rounded-lg text-xs font-bold tracking-wide flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Users className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>B. USER</span>
                </button>
              </div>
            ) : null}

            {!isSuperAdminPortal &&
            mode === 'login' &&
            orgAccessScope === 'team_admin' ? (
              <div
                role="tablist"
                aria-label="Team Admin login stage"
                className="grid grid-cols-2 gap-1.5 p-1 bg-[var(--m2-bg-subtle)] border border-[var(--m2-border-subtle)] rounded-lg"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={teamAdminLoginStage === 'regular'}
                  onClick={() => {
                    setTeamAdminLoginStage('regular');
                    setErrorMessage(null);
                    clearSessionAlerts();
                  }}
                  className={`min-h-[36px] px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    teamAdminLoginStage === 'regular'
                      ? 'bg-[var(--m2-bg-surface)] text-[var(--m2-text-primary)] border border-[var(--m2-border-strong)] shadow-xs'
                      : 'text-[var(--m2-text-muted)]'
                  }`}
                >
                  Regular Login (Org UID)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={teamAdminLoginStage === 'first_login'}
                  onClick={() => {
                    setTeamAdminLoginStage('first_login');
                    setErrorMessage(null);
                    clearSessionAlerts();
                  }}
                  className={`min-h-[36px] px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    teamAdminLoginStage === 'first_login'
                      ? 'bg-[var(--m2-bg-surface)] text-[var(--m2-text-primary)] border border-[var(--m2-border-strong)] shadow-xs'
                      : 'text-[var(--m2-text-muted)]'
                  }`}
                >
                  First Login (Org Email)
                </button>
              </div>
            ) : null}

            {mode === 'login' ? (
              <form
                onSubmit={(e) => void handleLoginSubmit(e)}
                className="space-y-3"
                noValidate
              >
                <div>
                  <label
                    htmlFor="login-identifier"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    {isSuperAdminPortal
                      ? 'Login ID / Email'
                      : orgAccessScope === 'team_admin'
                        ? teamAdminLoginStage === 'first_login'
                          ? 'Registered Organization Email'
                          : 'Organization UID'
                        : 'User UID / Login ID'}
                  </label>
                  <input
                    id="login-identifier"
                    type={
                      !isSuperAdminPortal &&
                      orgAccessScope === 'team_admin' &&
                      teamAdminLoginStage === 'first_login'
                        ? 'email'
                        : 'text'
                    }
                    autoComplete="username"
                    required
                    value={loginIdentifier}
                    onChange={(e) => setLoginIdentifier(e.target.value)}
                    placeholder={
                      isSuperAdminPortal
                        ? 'Enter Login ID or email'
                        : orgAccessScope === 'team_admin'
                          ? teamAdminLoginStage === 'first_login'
                            ? 'Enter registered Organization Email'
                            : 'Enter Organization UID (e.g. M2MULTIP-001-M2)'
                          : 'User UID (e.g. M2MULTIP-002-M2), Login ID, or email'
                    }
                    className={`w-full min-h-[42px] px-3.5 py-1.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                  />
                  {!isSuperAdminPortal && orgAccessScope === 'team_admin' ? (
                    <p className="mt-1 text-[11px] text-slate-600 leading-snug">
                      {teamAdminLoginStage === 'first_login'
                        ? 'First-time organization verification requires your registered Organization Email and initial password. Every sign-in afterward uses ONLY your Organization UID.'
                        : 'Verified Team Admins sign in using ONLY their permanent Organization UID and password (no email needed).'}
                    </p>
                  ) : null}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="login-password"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => switchMode('reset_request')}
                      className="px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer"
                    >
                      Forgot Password?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter password"
                      className={`w-full min-h-[42px] pl-3.5 pr-12 py-1.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-md"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {submitting ? 'Signing in...' : 'Sign In'}
                </button>
              </form>
            ) : null}

            {mode === 'bootstrap' ? (
              <form
                onSubmit={(e) => void handleBootstrapSubmit(e)}
                className="space-y-3.5"
                noValidate
              >
                <div>
                  <label
                    htmlFor="bootstrap-login-id"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Login ID
                  </label>
                    <input
                      id="bootstrap-login-id"
                      type="text"
                      value={bootstrapLoginId}
                      onChange={(e) => setBootstrapLoginId(e.target.value)}
                      placeholder="superadmin"
                      className={`w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                    />
                </div>

                <div>
                  <label
                    htmlFor="bootstrap-email"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Email
                  </label>
                  <input
                    id="bootstrap-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={bootstrapEmail}
                    onChange={(e) => setBootstrapEmail(e.target.value)}
                    placeholder="admin@organization.com"
                    className={`w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                  />
                </div>

                <div>
                  <label
                    htmlFor="bootstrap-name"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Name
                  </label>
                  <input
                    id="bootstrap-name"
                    type="text"
                    autoComplete="name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Super Admin"
                    className={`w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                  />
                </div>

                <div>
                  <label
                    htmlFor="bootstrap-password"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="bootstrap-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Min 10 chars, upper, lower, number"
                      className={`w-full min-h-[42px] pl-3.5 pr-12 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-md"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {submitting ? 'Creating...' : 'Create Super Admin'}
                </button>
              </form>
            ) : null}

            {mode === 'reset_request' ? (
              <form
                onSubmit={(e) => void handleResetRequestSubmit(e)}
                className="space-y-3.5"
                noValidate
              >
                <div>
                  <label
                    htmlFor="reset-identifier"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Login ID
                  </label>
                  <input
                    id="reset-identifier"
                    type="text"
                    autoComplete="username"
                    required
                    value={loginIdentifier}
                    onChange={(e) => setLoginIdentifier(e.target.value)}
                    placeholder="Enter Login ID or email"
                    className={`w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {submitting ? 'Submitting...' : 'Request Reset'}
                </button>

                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="px-2.5 py-1 rounded-md font-medium cursor-pointer"
                  >
                    Back to Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => switchMode('reset_confirm')}
                    className="px-2.5 py-1 rounded-md font-medium cursor-pointer"
                  >
                    Enter Reset Token
                  </button>
                </div>
              </form>
            ) : null}

            {mode === 'reset_confirm' ? (
              <form
                onSubmit={(e) => void handleResetConfirmSubmit(e)}
                className="space-y-3.5"
                noValidate
              >
                <div>
                  <label
                    htmlFor="reset-token"
                    className="block text-sm font-medium text-slate-700 mb-1"
                  >
                    Reset token
                  </label>
                    <input
                      id="reset-token"
                      type="text"
                      required
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                      placeholder="Paste reset token"
                      className={`w-full min-h-[42px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="reset-new-password"
                      className="block text-sm font-medium text-slate-700 mb-1"
                    >
                      New password
                    </label>
                    <div className="relative">
                      <input
                        id="reset-new-password"
                        type={showNewPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        required
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="Min 10 chars, upper, lower, number"
                        className={`w-full min-h-[42px] pl-3.5 pr-12 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword((prev) => !prev)}
                        aria-label={
                          showNewPassword ? 'Hide password' : 'Show password'
                        }
                        className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-md"
                      >
                        {showNewPassword ? (
                          <EyeOff className="w-4 h-4" aria-hidden="true" />
                        ) : (
                          <Eye className="w-4 h-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="reset-confirm-password"
                      className="block text-sm font-medium text-slate-700 mb-1"
                    >
                      Confirm new password
                    </label>
                    <input
                      id="reset-confirm-password"
                      type={showNewPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={confirmResetPassword}
                      onChange={(e) => setConfirmResetPassword(e.target.value)}
                      placeholder="Re-enter new password"
                      className={`w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold disabled:opacity-60 rounded-lg cursor-pointer"
                  >
                    {submitting ? 'Updating...' : 'Update Password'}
                  </button>

                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="w-full text-xs font-medium rounded-lg py-2 transition-colors cursor-pointer"
                  >
                    Back to Sign In
                  </button>
                </form>
              ) : null}

              {mode === 'accept_invite' ? (
                activationConfirmed ? (
                  <div className="space-y-4">
                    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-2 text-xs text-emerald-950">
                      <p className="text-sm font-bold text-emerald-900">
                        Account Activated &amp; Password Set
                      </p>
                      <p>
                        Organization:{' '}
                        <span className="font-semibold">
                          {activationConfirmed.organizationName}
                        </span>
                      </p>
                      {activationConfirmed.assignedUid ? (
                        <p>
                          Assigned UID:{' '}
                          <span className="font-mono text-sm font-bold bg-white px-2 py-0.5 rounded border border-emerald-200">
                            {activationConfirmed.assignedUid}
                          </span>
                        </p>
                      ) : null}
                      <p>
                        Email:{' '}
                        <span className="font-medium">
                          {activationConfirmed.email}
                        </span>
                      </p>
                      <p className="text-emerald-800 pt-1">
                        You can sign in using your Assigned UID or email address.
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        const idToUse =
                          activationConfirmed.assignedUid ||
                          activationConfirmed.loginId ||
                          activationConfirmed.email;
                        setLoginIdentifier(idToUse);
                        setOrgAccessScope(
                          activationConfirmed.role === 'org_admin'
                            ? 'team_admin'
                            : 'user',
                        );
                        setActivationConfirmed(null);
                        setMode('login');
                        if (window.location.pathname !== '/login') {
                          window.history.replaceState(null, '', '/login');
                        }
                      }}
                      className="m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold rounded-lg cursor-pointer"
                    >
                      Return to M2 Report Login
                    </button>
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => void handleAcceptInviteSubmit(e)}
                    className="space-y-3.5"
                    noValidate
                  >
                    {invitePreview ? (
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-700 space-y-1">
                        <p>
                          Organization:{' '}
                          <span className="font-semibold text-slate-900">
                            {invitePreview.organizationName}
                          </span>
                        </p>
                        {invitePreview.assignedUid ? (
                          <p>
                            Generated UID:{' '}
                            <span className={`font-mono font-bold ${theme.uidText}`}>
                              {invitePreview.assignedUid}
                            </span>
                          </p>
                        ) : null}
                        <p>
                          Email:{' '}
                          <span className="font-medium text-slate-900">
                            {invitePreview.email}
                          </span>
                        </p>
                        <p>
                          Role:{' '}
                          <span className="font-medium text-slate-900">
                            {invitePreview.invitedRole === 'org_admin'
                              ? 'Team Admin'
                              : 'User'}
                          </span>
                        </p>
                      </div>
                    ) : null}

                    <div>
                      <label
                        htmlFor="invite-display-name"
                        className="block text-sm font-medium text-slate-700 mb-1"
                      >
                        Name
                      </label>
                      <input
                        id="invite-display-name"
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Full name"
                        className={`w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="invite-password-input"
                        className="block text-sm font-medium text-slate-700 mb-1"
                      >
                        {invitePreview?.requiresNewPassword === false
                          ? 'Password'
                          : 'Create Password'}
                      </label>
                      <div className="relative">
                        <input
                          id="invite-password-input"
                          type={showInvitePassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          required
                          value={invitePassword}
                          onChange={(e) => setInvitePassword(e.target.value)}
                          placeholder="Min 10 chars, upper, lower, number"
                          className={`w-full min-h-[42px] pl-3.5 pr-12 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowInvitePassword((prev) => !prev)}
                          aria-label={
                            showInvitePassword ? 'Hide password' : 'Show password'
                          }
                          className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-md"
                        >
                          {showInvitePassword ? (
                            <EyeOff className="w-4 h-4" aria-hidden="true" />
                          ) : (
                            <Eye className="w-4 h-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="invite-confirm-password-input"
                        className="block text-sm font-medium text-slate-700 mb-1"
                      >
                        Confirm Password
                      </label>
                      <input
                        id="invite-confirm-password-input"
                        type={showInvitePassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        required
                        value={inviteConfirmPassword}
                        onChange={(e) => setInviteConfirmPassword(e.target.value)}
                        placeholder="Re-enter password"
                        className={`w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                      />
                    </div>

                    <ul className="text-[11px] text-slate-600 space-y-0.5 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                      <li className={invitePassword.length >= 10 ? 'text-emerald-700 font-medium' : ''}>
                        • At least 10 characters
                      </li>
                      <li
                        className={
                          /[A-Z]/.test(invitePassword) &&
                          /[a-z]/.test(invitePassword) &&
                          /[0-9]/.test(invitePassword)
                            ? 'text-emerald-700 font-medium'
                            : ''
                        }
                      >
                        • Uppercase letter, lowercase letter, and digit
                      </li>
                      <li
                        className={
                          invitePassword.length > 0 &&
                          invitePassword === inviteConfirmPassword
                            ? 'text-emerald-700 font-medium'
                            : ''
                        }
                      >
                        • Passwords match
                      </li>
                    </ul>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold disabled:opacity-60 rounded-lg cursor-pointer"
                    >
                      {submitting ? 'Activating...' : 'Activate Account & Set Password'}
                    </button>

                    <button
                      type="button"
                      onClick={() => switchMode('login')}
                      className="w-full text-xs font-medium rounded-lg py-2 transition-colors cursor-pointer"
                    >
                      Return to M2 Report Login
                    </button>
                  </form>
                )
              ) : null}
          </div>
        </div>

        {onCancel ? (
          <div className="text-center">
            <button
              type="button"
              onClick={onCancel}
              className="m2-tactile-btn inline-flex items-center justify-center gap-2 min-h-[42px] px-5 py-2 text-sm font-semibold rounded-xl whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Return to description page</span>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
