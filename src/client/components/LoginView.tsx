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

const PORTAL_THEME = {
  super_admin: {
    pageBg: 'bg-gradient-to-br from-blue-50 via-slate-50 to-blue-100/80',
    iconBadge:
      'bg-blue-700 border-blue-950/60 shadow-[0_10px_25px_-5px_rgba(29,78,216,0.45)]',
    card: 'border-blue-600 shadow-[0_24px_55px_-10px_rgba(29,78,216,0.42)]',
    topBar: 'bg-gradient-to-r from-blue-500 via-blue-600 to-blue-700',
    primaryBtn:
      'bg-blue-700 hover:bg-blue-800 border-blue-950/60 shadow-[0_12px_28px_-5px_rgba(29,78,216,0.48)] focus-visible:outline-blue-700',
    secondaryBtn:
      'text-blue-900 hover:text-blue-950 bg-blue-50 hover:bg-blue-100 border-blue-600 shadow-[0_10px_22px_-5px_rgba(29,78,216,0.35)] focus-visible:outline-blue-700',
    linkText: 'text-blue-700 hover:text-blue-900 focus-visible:outline-blue-700',
    inputFocus: 'focus:ring-blue-700',
  },
  team_admin: {
    pageBg: 'bg-gradient-to-br from-purple-50 via-slate-50 to-purple-100/75',
    iconBadge:
      'bg-purple-700 border-purple-950/60 shadow-[0_10px_25px_-5px_rgba(126,34,206,0.45)]',
    card: 'border-purple-600 shadow-[0_24px_55px_-10px_rgba(126,34,206,0.42)]',
    topBar: 'bg-gradient-to-r from-purple-500 via-violet-600 to-purple-700',
    primaryBtn:
      'bg-purple-700 hover:bg-purple-800 border-purple-950/60 shadow-[0_12px_28px_-5px_rgba(126,34,206,0.48)] focus-visible:outline-purple-700',
    secondaryBtn:
      'text-purple-900 hover:text-purple-950 bg-purple-50 hover:bg-purple-100 border-purple-600 shadow-[0_10px_22px_-5px_rgba(126,34,206,0.35)] focus-visible:outline-purple-700',
    linkText:
      'text-purple-700 hover:text-purple-900 focus-visible:outline-purple-700',
    inputFocus: 'focus:ring-purple-700',
  },
  user: {
    pageBg: 'bg-gradient-to-br from-amber-50 via-slate-50 to-yellow-100/75',
    iconBadge:
      'bg-amber-600 border-amber-950/60 shadow-[0_10px_25px_-5px_rgba(217,119,6,0.45)]',
    card: 'border-amber-500 shadow-[0_24px_55px_-10px_rgba(217,119,6,0.42)]',
    topBar: 'bg-gradient-to-r from-amber-400 via-yellow-500 to-amber-600',
    primaryBtn:
      'bg-amber-700 hover:bg-amber-800 border-amber-950/60 shadow-[0_12px_28px_-5px_rgba(217,119,6,0.48)] focus-visible:outline-amber-700',
    secondaryBtn:
      'text-amber-900 hover:text-amber-950 bg-amber-50 hover:bg-amber-100 border-amber-600 shadow-[0_10px_22px_-5px_rgba(217,119,6,0.35)] focus-visible:outline-amber-700',
    linkText:
      'text-amber-800 hover:text-amber-950 focus-visible:outline-amber-700',
    inputFocus: 'focus:ring-amber-600',
  },
} as const;

export function LoginView({
  portal = 'organization',
  onCancel,
}: {
  portal?: LoginPortal;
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
    'team_admin',
  );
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
    if (!trimmedId || trimmedId.length < 2) {
      setErrorMessage('Please enter your UID, Login ID, or email.');
      return;
    }
    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    const accessScope: LoginAccessScope = isSuperAdminPortal
      ? 'super_admin'
      : orgAccessScope;

    setSubmitting(true);
    try {
      await loginWithPassword(trimmedId, password, accessScope);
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
  const theme = isSuperAdminPortal
    ? PORTAL_THEME.super_admin
    : orgAccessScope === 'team_admin'
      ? PORTAL_THEME.team_admin
      : PORTAL_THEME.user;

  return (
    <div
      className={`min-h-dvh flex flex-col justify-center px-4 py-3 sm:py-4 sm:px-6 ${theme.pageBg}`}
    >
      <div className="w-full max-w-md mx-auto space-y-3 sm:space-y-4">
        <div className="text-center space-y-1.5">
          <div
            className={`mx-auto w-10 h-10 rounded-xl text-white border-[3px] flex items-center justify-center ${theme.iconBadge}`}
          >
            {isSuperAdminPortal ? (
              <Shield className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Lock className="w-4 h-4" aria-hidden="true" />
            )}
          </div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            {isSuperAdminPortal ? 'M2 Report Super Admin' : 'M2 Report'}
          </h1>
        </div>

        <div
          className={`bg-white border-[5px] rounded-2xl overflow-hidden ${theme.card}`}
        >
          <div className={`h-1.5 w-full ${theme.topBar}`} />
          <div className="p-4 sm:p-5 space-y-3.5">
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
                className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-2.5 text-sm text-red-900"
              >
                <AlertCircle
                  className="w-4 h-4 text-red-600 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <span>{displayError}</span>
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
              <div className="flex items-center gap-1 p-1 bg-blue-50 border-2 border-blue-200 rounded-lg">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-md border-2 transition-colors whitespace-nowrap ${
                    mode === 'login'
                      ? 'bg-white text-blue-900 border-blue-600 shadow-[0_4px_12px_-3px_rgba(29,78,216,0.32)]'
                      : 'text-blue-700 border-transparent hover:text-blue-900'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('bootstrap')}
                  className={`flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-md border-2 transition-colors whitespace-nowrap ${
                    mode === 'bootstrap'
                      ? 'bg-white text-blue-900 border-blue-600 shadow-[0_4px_12px_-3px_rgba(29,78,216,0.32)]'
                      : 'text-blue-700 border-transparent hover:text-blue-900'
                  }`}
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
                  className={`m2-tactile-btn min-h-[46px] px-3 py-2 rounded-xl border-[3px] text-xs font-extrabold tracking-wide flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-purple-700 ${
                    orgAccessScope === 'team_admin'
                      ? 'bg-purple-700 text-white border-purple-950 shadow-[0_10px_22px_-4px_rgba(126,34,206,0.52)]'
                      : 'bg-purple-50 text-purple-900 border-purple-500 shadow-[0_6px_14px_-4px_rgba(126,34,206,0.28)] hover:bg-purple-100'
                  }`}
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
                  className={`m2-tactile-btn min-h-[46px] px-3 py-2 rounded-xl border-[3px] text-xs font-extrabold tracking-wide flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-700 ${
                    orgAccessScope === 'user'
                      ? 'bg-amber-600 text-white border-amber-950 shadow-[0_10px_22px_-4px_rgba(217,119,6,0.52)]'
                      : 'bg-amber-50 text-amber-900 border-amber-500 shadow-[0_6px_14px_-4px_rgba(217,119,6,0.28)] hover:bg-amber-100'
                  }`}
                >
                  <Users className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>B. USER</span>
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
                    UID / Login ID / Email
                  </label>
                  <input
                    id="login-identifier"
                    type="text"
                    autoComplete="username"
                    required
                    value={loginIdentifier}
                    onChange={(e) => setLoginIdentifier(e.target.value)}
                    placeholder="Enter UID (e.g. CRC-002-M2), Login ID, or email"
                    className={`w-full min-h-[42px] px-3.5 py-1.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 ${theme.inputFocus}`}
                  />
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
                      className={`text-xs font-medium rounded ${theme.linkText}`}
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
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-md focus-visible:outline-2 focus-visible:outline-blue-700"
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
                  className={`m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 border-[4px] rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 ${theme.primaryBtn}`}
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
                    className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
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
                    className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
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
                    className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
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
                      className="w-full min-h-[42px] pl-3.5 pr-12 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-md focus-visible:outline-2 focus-visible:outline-blue-700"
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
                  className={`m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 border-[4px] rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 ${PORTAL_THEME.super_admin.primaryBtn}`}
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
                  className={`m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 border-[4px] rounded-lg ${theme.primaryBtn}`}
                >
                  {submitting ? 'Submitting...' : 'Request Reset'}
                </button>

                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="font-medium text-slate-600 hover:text-slate-900"
                  >
                    Back to Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => switchMode('reset_confirm')}
                    className={`font-medium ${theme.linkText}`}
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
                    className="w-full min-h-[42px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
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
                      className="w-full min-h-[42px] pl-3.5 pr-12 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      aria-label={
                        showNewPassword ? 'Hide password' : 'Show password'
                      }
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-md"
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
                    className="w-full min-h-[42px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className={`m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 border-[4px] rounded-lg ${theme.primaryBtn}`}
                >
                  {submitting ? 'Updating...' : 'Update Password'}
                </button>

                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`w-full text-xs font-medium border-[3px] rounded-lg py-2 transition-colors ${theme.secondaryBtn}`}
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
                    className={`m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold text-white border-[4px] rounded-lg ${theme.primaryBtn}`}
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
                          <span className="font-mono font-bold text-blue-900">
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
                        className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-md"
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
                    className={`m2-tactile-btn w-full min-h-[44px] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 border-[4px] rounded-lg ${theme.primaryBtn}`}
                  >
                    {submitting ? 'Activating...' : 'Activate Account & Set Password'}
                  </button>

                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className={`w-full text-xs font-medium border-[3px] rounded-lg py-2 transition-colors ${theme.secondaryBtn}`}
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
              className={`m2-tactile-btn inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2 text-sm font-semibold border-[3px] rounded-xl whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 ${theme.secondaryBtn}`}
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
