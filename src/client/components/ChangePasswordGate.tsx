import { Eye, EyeOff, KeyRound, LogOut, ShieldAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { usePlatform } from '../context/PlatformContext.tsx';

export function ChangePasswordGate() {
  const { principal, effectiveRole, changeInitialPassword, signOutUser } =
    usePlatform();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!currentPassword) {
      setError('Enter your temporary password.');
      return;
    }
    if (newPassword.length < 10) {
      setError('New password must be at least 10 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setSubmitting(true);
    try {
      await changeInitialPassword(currentPassword, newPassword);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to update your password.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-role-theme={effectiveRole}
      className="min-h-dvh bg-[var(--m2-bg-app)] text-[var(--m2-text-primary)] flex items-center justify-center p-4"
    >
      <div className="m2-blue-card w-full max-w-md bg-white border-[1.5px] rounded-2xl overflow-hidden">
        <div className="m2-gradient-section-header px-5 py-4 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              data-header-badge="true"
              className="w-10 h-10 rounded-xl bg-[#0F58A8] border border-[#0A3E78] text-white flex items-center justify-center shrink-0"
            >
              <KeyRound className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-lg font-bold">
                Change Temporary Password
              </h1>
              <p className="text-xs opacity-90">
                {principal?.assignedUid ? (
                  <span className="font-mono font-semibold mr-1.5">
                    {principal.assignedUid}
                  </span>
                ) : null}
                Required before workspace access
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void signOutUser()}
            className="min-h-[36px] px-3 py-1 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign Out</span>
          </button>
        </div>
        <div className="p-6 sm:p-7 space-y-5">

        <div className="bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            For account security, set a permanent password of at least 10 characters with uppercase, lowercase, and numbers.
          </span>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label
              htmlFor="gate-current-password"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Temporary / Current Password
            </label>
            <div className="relative">
              <input
                id="gate-current-password"
                type={showCurrent ? 'text' : 'password'}
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
                className="w-full min-h-[42px] pl-3.5 pr-10 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
              />
              <button
                type="button"
                data-role-plain="true"
                aria-label={showCurrent ? 'Hide password' : 'Show password'}
                onClick={() => setShowCurrent((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-700"
              >
                {showCurrent ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="gate-new-password"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              New Permanent Password
            </label>
            <div className="relative">
              <input
                id="gate-new-password"
                type={showNew ? 'text' : 'password'}
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                placeholder="Min 10 chars, upper, lower, digit"
                className="w-full min-h-[42px] pl-3.5 pr-10 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
              />
              <button
                type="button"
                data-role-plain="true"
                aria-label={showNew ? 'Hide password' : 'Show password'}
                onClick={() => setShowNew((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-700"
              >
                {showNew ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="gate-confirm-password"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Confirm New Password
            </label>
            <input
              id="gate-confirm-password"
              type={showNew ? 'text' : 'password'}
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
              className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2"
            />
          </div>

          {error ? (
            <p role="alert" className="text-xs font-medium text-red-700">
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[44px] px-4 py-2 text-sm font-semibold disabled:opacity-60 rounded-lg"
          >
            {submitting ? 'Updating Password...' : 'Set Permanent Password'}
          </button>
        </form>
        </div>
      </div>
    </div>
  );
}
