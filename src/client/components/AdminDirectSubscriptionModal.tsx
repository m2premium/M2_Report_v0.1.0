import { X } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  formatBillingMoney,
  type BillingCurrency,
} from '../../shared/config/currency.ts';
import type { OfficialTierCode } from '../../shared/config/subscriptionTiers.ts';
import type {
  OfficialTierCatalogEntry,
  Organization,
} from '../../shared/types/tenant.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import { ErrorState, LoadingState } from './StateViews.tsx';

export function AdminDirectSubscriptionModal({
  organization,
  actionType,
  onClose,
  onSuccess,
}: {
  organization: Organization;
  actionType: 'RENEWAL' | 'CHANGE_PLAN';
  onClose: () => void;
  onSuccess: (message: string) => void;
}) {
  const { apiClient } = usePlatform();

  const [tiers, setTiers] = useState<OfficialTierCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [tierCode, setTierCode] = useState<OfficialTierCode>('m2_starter');
  const [durationMonths, setDurationMonths] = useState<number>(1);
  const [currency, setCurrency] = useState<BillingCurrency>('NGN');
  const [amountMajor, setAmountMajor] = useState('');
  const [bankRef, setBankRef] = useState('');
  const [paymentDate, setPaymentDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [reason, setReason] = useState('');
  const [paymentVerified, setPaymentVerified] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiClient
      .get<{ tiers: OfficialTierCatalogEntry[] }>('/admin/subscription-tiers')
      .then((res) => {
        if (!active) return;
        setTiers(res.data.tiers);
        const firstTier = res.data.tiers[0];
        if (firstTier) {
          setTierCode(firstTier.tierCode);
          const firstSlot = firstTier.durations[0];
          if (firstSlot) {
            setDurationMonths(firstSlot.durationMonths);
            if (firstSlot.configured && firstSlot.plan) {
              setCurrency(firstSlot.plan.currency as BillingCurrency);
              setAmountMajor((firstSlot.plan.priceCents / 100).toFixed(2));
            }
          }
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load subscription tiers.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiClient]);

  const selectedTier = useMemo(
    () => tiers.find((t) => t.tierCode === tierCode) ?? tiers[0] ?? null,
    [tiers, tierCode],
  );

  const selectedSlot = useMemo(
    () =>
      selectedTier?.durations.find((d) => d.durationMonths === durationMonths) ??
      selectedTier?.durations[0] ??
      null,
    [selectedTier, durationMonths],
  );

  const handleTierChange = (next: OfficialTierCode) => {
    setTierCode(next);
    const tierObj = tiers.find((t) => t.tierCode === next);
    if (tierObj && tierObj.durations.length > 0) {
      const slot = tierObj.durations[0];
      setDurationMonths(slot.durationMonths);
      if (slot.configured && slot.plan) {
        setCurrency(slot.plan.currency as BillingCurrency);
        setAmountMajor((slot.plan.priceCents / 100).toFixed(2));
      }
    }
  };

  const handleDurationChange = (months: number) => {
    setDurationMonths(months);
    const slot = selectedTier?.durations.find(
      (d) => d.durationMonths === months,
    );
    if (slot?.configured && slot.plan) {
      setCurrency(slot.plan.currency as BillingCurrency);
      setAmountMajor((slot.plan.priceCents / 100).toFixed(2));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsedAmt = Number(amountMajor);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      setError('Enter the verified bank transfer amount.');
      return;
    }
    if (bankRef.trim().length < 3) {
      setError('Enter the verified bank transaction reference.');
      return;
    }
    if (!paymentVerified || !confirmed) {
      setError(
        'Confirm both bank payment verification and explicit approval before proceeding.',
      );
      return;
    }

    setSubmitting(true);
    try {
      const endpoint =
        actionType === 'CHANGE_PLAN'
          ? `/admin/organizations/${encodeURIComponent(
              organization.id,
            )}/change-plan`
          : `/admin/organizations/${encodeURIComponent(
              organization.id,
            )}/renew-subscription`;
      await apiClient.post(endpoint, {
        tierCode,
        durationMonths: selectedSlot?.durationMonths ?? durationMonths,
        bankTransactionReference: bankRef.trim(),
        amountPaidCents: Math.round(parsedAmt * 100),
        currency,
        paymentDate,
        paymentVerified: true,
        confirmed: true,
        reason: reason.trim() || null,
      });
      onSuccess(
        `${
          actionType === 'CHANGE_PLAN' ? 'Plan changed' : 'Subscription renewed'
        } for ${organization.name} (${selectedTier?.name ?? tierCode} — ${
          selectedSlot?.durationLabel ?? `${durationMonths} mo`
        }).`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to update organization subscription.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={
        actionType === 'CHANGE_PLAN'
          ? 'Change Organization Plan'
          : 'Renew Organization Subscription'
      }
      className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4"
    >
      <div className="m2-blue-card bg-white border-[1.5px] rounded-2xl w-full max-w-2xl max-h-[90dvh] flex flex-col overflow-hidden">
        <div className="m2-gradient-section-header px-5 py-4 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {actionType === 'CHANGE_PLAN'
                ? 'Change Subscription Plan'
                : 'Renew Organization Subscription'}
            </h2>
            <p className="text-xs text-slate-600">
              {organization.name} ·{' '}
              <span className="font-mono font-semibold">
                {organization.orgUid ?? organization.code}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-black/5 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="p-5 space-y-5 overflow-y-auto"
        >
          {loading ? (
            <LoadingState label="Loading official tiers..." rows={3} />
          ) : (
            <>
              {error ? <ErrorState message={error} /> : null}

              {/* Side-by-side comparison */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1">
                  <p className="font-bold uppercase tracking-wide text-slate-500">
                    Current Subscription
                  </p>
                  <p className="text-sm font-bold text-slate-900 capitalize">
                    {organization.subscriptionTier.replace(/_/g, ' ')}
                  </p>
                  <p className="text-slate-600">
                    Status:{' '}
                    <span className="font-semibold">
                      {organization.subscriptionStatus.replace(/_/g, ' ')}
                    </span>
                  </p>
                  <p className="text-slate-600 font-mono">
                    Current Limit: {organization.seatLimit} org users
                  </p>
                </div>

                <div className="rounded-xl border border-blue-300 bg-blue-50/70 p-3.5 space-y-1">
                  <p className="font-bold uppercase tracking-wide text-blue-800">
                    {actionType === 'CHANGE_PLAN'
                      ? 'Requested New Plan'
                      : 'Renewed Plan'}
                  </p>
                  <p className="text-sm font-bold text-slate-900">
                    {selectedTier?.name ?? tierCode} —{' '}
                    {selectedSlot?.durationLabel ?? `${durationMonths} mo`}
                  </p>
                  <p className="text-slate-700 font-mono">
                    {selectedSlot?.configured && selectedSlot.plan
                      ? `${formatBillingMoney(
                          selectedSlot.plan.priceCents,
                          selectedSlot.plan.currency,
                        )} · ${selectedSlot.plan.maxUsers} org users`
                      : `${selectedSlot?.defaultMaxUsers ?? 0} org users`}
                  </p>
                  <p className="text-[11px] text-blue-900">
                    Fresh 25-day grace period applied after paid term
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Official Subscription Tier *
                  </label>
                  <select
                    value={tierCode}
                    onChange={(e) =>
                      handleTierChange(e.target.value as OfficialTierCode)
                    }
                    className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {tiers.map((t) => (
                      <option key={t.tierCode} value={t.tierCode}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Duration *
                  </label>
                  <select
                    value={selectedSlot?.durationMonths ?? durationMonths}
                    onChange={(e) =>
                      handleDurationChange(Number(e.target.value))
                    }
                    className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {(selectedTier?.durations ?? []).map((slot) => (
                      <option
                        key={slot.durationMonths}
                        value={slot.durationMonths}
                      >
                        {slot.durationLabel} —{' '}
                        {slot.configured && slot.plan
                          ? `${slot.plan.maxUsers} org users (${formatBillingMoney(
                              slot.plan.priceCents,
                              slot.plan.currency,
                            )})`
                          : `${slot.defaultMaxUsers} org users (not priced)`}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Currency *
                  </label>
                  <select
                    value={currency}
                    onChange={(e) =>
                      setCurrency(e.target.value as BillingCurrency)
                    }
                    className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="NGN">₦ Naira (NGN)</option>
                    <option value="USD">$ US Dollar (USD)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Verified Amount Paid *
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    required
                    value={amountMajor}
                    onChange={(e) => setAmountMajor(e.target.value)}
                    className="w-full min-h-[40px] px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Verified Bank Transaction Reference *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={bankRef}
                    onChange={(e) => setBankRef(e.target.value)}
                    placeholder="e.g. NIP-20261220-001234"
                    className="w-full min-h-[40px] px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Payment Date
                  </label>
                  <input
                    type="date"
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Audit Reason / Note (Optional)
                </label>
                <input
                  type="text"
                  maxLength={300}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Reference bank statement verification note"
                  className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="space-y-2 text-xs text-slate-800 border-t border-slate-200 pt-3">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={paymentVerified}
                    onChange={(e) => setPaymentVerified(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    I confirm that I have independently verified this bank
                    transfer payment.
                  </span>
                </label>
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    I explicitly confirm{' '}
                    {actionType === 'CHANGE_PLAN'
                      ? 'changing the subscription plan'
                      : 'renewing the subscription'}{' '}
                    for <strong>{organization.name}</strong>.
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || !paymentVerified || !confirmed}
                  className="m2-tactile-btn min-h-[40px] px-5 py-2 text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  {submitting
                    ? 'Processing...'
                    : actionType === 'CHANGE_PLAN'
                      ? 'Confirm Plan Change'
                      : 'Confirm Renewal'}
                </button>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}
