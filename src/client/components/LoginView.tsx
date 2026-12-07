import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { M2ApiClientError } from '../../shared/api/client.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

type AuthPanelMode =
  | 'login'
  | 'bootstrap'
  | 'reset_request'
  | 'reset_confirm'
  | 'accept_invite';

interface InvitePreview {
  email: string;
  displayName: string | null;
  organizationName: string;
  invitedRole: 'org_admin' | 'org_user';
  expiresAt: string;
  requiresNewPassword: boolean;
}

export function LoginView({ onCancel }: { onCancel?: () => void }) {
  const {
    apiClient,
    loginWithPassword,
    claimInitialAdmin,
    signInWithGoogle,
    sessionError,
    sessionExpiredMessage,
    clearSessionAlerts,
  } = usePlatform();

  const [mode, setMode] = useState<AuthPanelMode>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('inviteToken') ? 'accept_invite' : 'login';
  });
  const [bootstrapRequired, setBootstrapRequired] = useState(false);

  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  const [inviteToken, setInviteToken] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('inviteToken') ?? '';
  });
  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(
    null,
  );
  const [invitePassword, setInvitePassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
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
  }, [apiClient]);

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

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      await loginWithPassword(trimmedEmail, password);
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

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMessage('Please enter a valid administrator email address.');
      return;
    }
    if (password.length < 10) {
      setErrorMessage('Password must be at least 10 characters long.');
      return;
    }

    setSubmitting(true);
    try {
      await claimInitialAdmin({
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

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.post<{ accepted: true; message: string }>(
        '/auth/password-reset/request',
        { email: trimmedEmail },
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

    setSubmitting(true);
    try {
      await apiClient.post('/auth/password-reset/confirm', {
        token: resetToken.trim(),
        newPassword,
      });
      setResetToken('');
      setNewPassword('');
      setMode('login');
      setSuccessMessage(
        'Your password has been updated. Sign in with your new password.',
      );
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
      setErrorMessage('Please enter a valid invitation token.');
      return;
    }
    if (!invitePassword) {
      setErrorMessage('Please enter a password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.post<{
        organizationName: string;
        member: { email: string };
      }>('/auth/invitations/accept', {
        token: inviteToken.trim(),
        displayName: displayName.trim() || null,
        password: invitePassword,
      });
      setEmail(res.data.member.email);
      setInviteToken('');
      setInvitePassword('');
      setInvitePreview(null);
      setMode('login');
      setSuccessMessage(
        `Joined ${res.data.organizationName}. Sign in with your password.`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Unable to accept organization invitation.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = errorMessage || sessionError;

  return (
    <div className="min-h-dvh bg-gradient-to-br from-blue-50 via-slate-50 to-purple-50/70 flex flex-col justify-center px-4 py-3 sm:py-4 sm:px-6">
      <div className="w-full max-w-md mx-auto space-y-3 sm:space-y-4">
        <div className="text-center space-y-1">
          <div className="mx-auto w-10 h-10 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white border-[3px] border-blue-950/50 shadow-[0_10px_25px_-5px_rgba(30,58,138,0.45)] flex items-center justify-center">
            <Lock className="w-4 h-4" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            M2 Report
          </h1>
          <p className="text-xs sm:text-sm text-slate-600">
            {mode === 'bootstrap'
              ? 'Configure the initial Super Admin account for this platform'
              : mode === 'reset_request'
                ? 'Request a password reset for your workspace account'
                : mode === 'reset_confirm'
                  ? 'Complete password reset using your issued reset token'
                  : mode === 'accept_invite'
                    ? 'Accept your organization invitation to activate access'
                    : 'Sign in to access your organization workspace'}
          </p>
        </div>

        <div className="bg-white border-[5px] border-blue-500 rounded-2xl shadow-[0_24px_55px_-10px_rgba(30,58,138,0.42)] overflow-hidden">
          <div className="h-1.5 w-full bg-gradient-to-r from-amber-400 via-purple-600 to-blue-600" />
          <div className="p-4 sm:p-5 space-y-3.5">
          {sessionExpiredMessage ? (
            <div
              role="alert"
              className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 flex items-start gap-2.5 text-sm text-amber-900"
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
              className="bg-red-50 border border-red-200 rounded-lg p-3.5 flex items-start gap-2.5 text-sm text-red-900"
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
              className="bg-emerald-50 border border-emerald-200 rounded-lg p-3.5 flex items-start gap-2.5 text-sm text-emerald-900"
            >
              <CheckCircle2
                className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>{successMessage}</span>
            </div>
          ) : null}

          {bootstrapRequired && (mode === 'login' || mode === 'bootstrap') ? (
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`flex-1 min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => switchMode('bootstrap')}
                className={`flex-1 min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === 'bootstrap'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Initial Admin Setup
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
                  htmlFor="login-email"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Email address
                </label>
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@organization.com"
                  className="w-full min-h-[40px] px-3.5 py-1.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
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
                    className="text-xs font-medium text-blue-700 hover:text-blue-900 focus-visible:outline-2 focus-visible:outline-blue-700 rounded"
                  >
                    Forgot password?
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
                    placeholder="Enter your password"
                    className="w-full min-h-[40px] pl-3.5 pr-12 py-1.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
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
                className="w-full min-h-[42px] px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-blue-700 to-indigo-700 hover:from-blue-800 hover:to-indigo-800 disabled:opacity-60 border-[4px] border-blue-950/60 rounded-lg shadow-[0_12px_28px_-5px_rgba(30,58,138,0.5)] hover:shadow-[0_16px_34px_-4px_rgba(30,58,138,0.6)] transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
              >
                {submitting ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          ) : null}

          {mode === 'bootstrap' ? (
            <form
              onSubmit={(e) => void handleBootstrapSubmit(e)}
              className="space-y-4"
              noValidate
            >
              <div>
                <label
                  htmlFor="bootstrap-name"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Full name
                </label>
                <input
                  id="bootstrap-name"
                  type="text"
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Platform Administrator"
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label
                  htmlFor="bootstrap-email"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Administrator email
                </label>
                <input
                  id="bootstrap-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@organization.com"
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label
                  htmlFor="bootstrap-password"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Administrator password
                </label>
                <div className="relative">
                  <input
                    id="bootstrap-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Min 10 chars, upper, lower, and digit"
                    className="w-full min-h-[44px] pl-3.5 pr-12 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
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
                <p className="mt-1.5 text-xs text-slate-500">
                  Must be at least 10 characters with uppercase, lowercase, and
                  a number.
                </p>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 border-[4px] border-blue-950/60 rounded-lg shadow-[0_12px_28px_-5px_rgba(30,58,138,0.5)] hover:shadow-[0_16px_34px_-4px_rgba(30,58,138,0.6)] transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
              >
                {submitting ? 'Creating Admin...' : 'Create Super Admin Account'}
              </button>
            </form>
          ) : null}

          {mode === 'reset_request' ? (
            <form
              onSubmit={(e) => void handleResetRequestSubmit(e)}
              className="space-y-4"
              noValidate
            >
              <div>
                <label
                  htmlFor="reset-email"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Account email address
                </label>
                <input
                  id="reset-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@organization.com"
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 border-[4px] border-blue-950/60 rounded-lg shadow-[0_12px_28px_-5px_rgba(30,58,138,0.5)] hover:shadow-[0_16px_34px_-4px_rgba(30,58,138,0.6)] transition-all"
              >
                {submitting ? 'Submitting...' : 'Request Password Reset'}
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
                  className="font-medium text-blue-700 hover:text-blue-900"
                >
                  Enter Reset Token
                </button>
              </div>
            </form>
          ) : null}

          {mode === 'reset_confirm' ? (
            <form
              onSubmit={(e) => void handleResetConfirmSubmit(e)}
              className="space-y-4"
              noValidate
            >
              <div>
                <label
                  htmlFor="reset-token"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Reset token
                </label>
                <input
                  id="reset-token"
                  type="text"
                  required
                  value={resetToken}
                  onChange={(e) => setResetToken(e.target.value)}
                  placeholder="Paste issued reset token"
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label
                  htmlFor="reset-new-password"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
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
                    placeholder="Min 10 chars, upper, lower, and digit"
                    className="w-full min-h-[44px] pl-3.5 pr-12 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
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

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 border-[4px] border-blue-950/60 rounded-lg shadow-[0_12px_28px_-5px_rgba(30,58,138,0.5)] hover:shadow-[0_16px_34px_-4px_rgba(30,58,138,0.6)] transition-all"
              >
                {submitting ? 'Updating Password...' : 'Update Password'}
              </button>

              <button
                type="button"
                onClick={() => switchMode('login')}
                className="w-full text-xs font-medium text-slate-600 hover:text-slate-900 border-[3px] border-slate-400 rounded-lg shadow-[0_8px_18px_-4px_rgba(15,23,42,0.2)] py-2 transition-all"
              >
                Back to Sign In
              </button>
            </form>
          ) : null}

          {mode === 'accept_invite' ? (
            <form
              onSubmit={(e) => void handleAcceptInviteSubmit(e)}
              className="space-y-4"
              noValidate
            >
              <div>
                <label
                  htmlFor="invite-token-input"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Invitation token
                </label>
                <input
                  id="invite-token-input"
                  type="text"
                  required
                  value={inviteToken}
                  onChange={(e) => setInviteToken(e.target.value)}
                  placeholder="Paste organization invitation token"
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              {invitePreview ? (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-700 space-y-1">
                  <p>
                    Organization:{' '}
                    <span className="font-semibold text-slate-900">
                      {invitePreview.organizationName}
                    </span>
                  </p>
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
                        ? 'Organization Admin'
                        : 'Organization User'}
                    </span>
                  </p>
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="invite-display-name"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Full name
                </label>
                <input
                  id="invite-display-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label
                  htmlFor="invite-password-input"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  {invitePreview?.requiresNewPassword === false
                    ? 'Existing account password'
                    : 'Create password'}
                </label>
                <input
                  id="invite-password-input"
                  type="password"
                  required
                  value={invitePassword}
                  onChange={(e) => setInvitePassword(e.target.value)}
                  placeholder="Min 10 chars, upper, lower, and digit"
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 border-[4px] border-blue-950/60 rounded-lg shadow-[0_12px_28px_-5px_rgba(30,58,138,0.5)] hover:shadow-[0_16px_34px_-4px_rgba(30,58,138,0.6)] transition-all"
              >
                {submitting ? 'Activating...' : 'Accept Invitation'}
              </button>

              <button
                type="button"
                onClick={() => switchMode('login')}
                className="w-full text-xs font-medium text-slate-600 hover:text-slate-900 border-[3px] border-slate-400 rounded-lg shadow-[0_8px_18px_-4px_rgba(15,23,42,0.2)] py-2 transition-all"
              >
                Back to Sign In
              </button>
            </form>
          ) : null}

          {mode === 'login' ? (
            <div className="pt-3 border-t border-slate-200 space-y-2.5">
              <button
                type="button"
                onClick={() => void signInWithGoogle()}
                className="w-full min-h-[42px] px-4 py-2 text-sm font-medium text-slate-800 bg-white border-[4px] border-slate-500 hover:border-slate-600 hover:bg-slate-50 rounded-lg shadow-[0_12px_26px_-5px_rgba(15,23,42,0.3)] hover:shadow-[0_16px_32px_-4px_rgba(15,23,42,0.38)] transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
              >
                Continue with Google
              </button>
              <button
                type="button"
                onClick={() => switchMode('accept_invite')}
                className="w-full min-h-[40px] px-3 py-1.5 text-xs font-semibold text-blue-700 hover:text-blue-900 bg-blue-50/70 hover:bg-blue-50 border-[3px] border-blue-400 hover:border-blue-500 rounded-lg shadow-[0_10px_22px_-5px_rgba(29,78,216,0.3)] transition-all"
              >
                Have an organization invite token? Accept Invite
              </button>
            </div>
          ) : null}
          </div>
        </div>

        {onCancel ? (
          <div className="text-center">
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2 text-base font-semibold text-blue-700 hover:text-blue-900 bg-blue-50 hover:bg-blue-100 border-[4px] border-blue-600 hover:border-blue-700 rounded-xl shadow-[0_14px_30px_-5px_rgba(29,78,216,0.42)] hover:shadow-[0_18px_36px_-4px_rgba(29,78,216,0.52)] transition-all whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              <ArrowLeft className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span>Return to description page</span>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
