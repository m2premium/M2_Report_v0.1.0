import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  OfficialTierCatalogEntry,
  OfficialTierDurationSlot,
  SubscriptionPlanRecord,
} from '../../shared/types/tenant.ts';
import {
  formatBillingMoney,
  type BillingCurrency,
} from '../../shared/config/currency.ts';
import type { OfficialTierCode } from '../../shared/config/subscriptionTiers.ts';
import { ErrorState, LoadingState } from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

interface TierAdminPayload {
  tiers: OfficialTierCatalogEntry[];
  legacyPlans: SubscriptionPlanRecord[];
  supportedCurrencies: BillingCurrency[];
  usdToNgnRate: number;
}

interface DurationDraft {
  priceAmount: string;
  currency: BillingCurrency;
  isActive: boolean;
  description: string;
  maxUsers: string;
  maxMonthlyRecords: string;
  validation: boolean;
  collect: boolean;
  analysis: boolean;
}

function slotKey(tierCode: string, durationMonths: number): string {
  return `${tierCode}:${durationMonths}`;
}

function buildDraftFromSlot(slot: OfficialTierDurationSlot): DurationDraft {
  const plan = slot.plan;
  if (!plan) {
    return {
      priceAmount: '',
      currency: 'NGN',
      isActive: true,
      description: '',
      maxUsers: String(slot.defaultMaxUsers ?? 25),
      maxMonthlyRecords: '',
      validation: true,
      collect: true,
      analysis: true,
    };
  }
  const currency: BillingCurrency =
    plan.currency === 'USD' ? 'USD' : 'NGN';
  return {
    priceAmount: (plan.priceCents / 100).toFixed(2),
    currency,
    isActive: plan.isActive,
    description: plan.description ?? '',
    maxUsers: String(plan.maxUsers),
    maxMonthlyRecords:
      plan.features.maxMonthlyRecords !== null &&
      plan.features.maxMonthlyRecords !== undefined
        ? String(plan.features.maxMonthlyRecords)
        : '',
    validation: plan.features.validation,
    collect: plan.features.collect,
    analysis: plan.features.analysis,
  };
}

export default function AdminPlansView() {
  const { apiClient } = usePlatform();

  const [tiers, setTiers] = useState<OfficialTierCatalogEntry[]>([]);
  const [legacyPlans, setLegacyPlans] = useState<SubscriptionPlanRecord[]>([]);
  const [selectedTierCode, setSelectedTierCode] =
    useState<OfficialTierCode>('m2_starter');
  const [drafts, setDrafts] = useState<Record<string, DurationDraft>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [showLegacy, setShowLegacy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<TierAdminPayload>(
        '/admin/subscription-tiers',
      );
      setTiers(res.data.tiers);
      setLegacyPlans(res.data.legacyPlans);

      const nextDrafts: Record<string, DurationDraft> = {};
      for (const tier of res.data.tiers) {
        for (const slot of tier.durations) {
          nextDrafts[slotKey(tier.tierCode, slot.durationMonths)] =
            buildDraftFromSlot(slot);
        }
      }
      setDrafts(nextDrafts);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load subscription tier configuration.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const updateDraft = (
    tierCode: OfficialTierCode,
    durationMonths: number,
    patch: Partial<DurationDraft>,
  ) => {
    const key = slotKey(tierCode, durationMonths);
    setDrafts((prev) => ({
      ...prev,
      [key]: {
        ...(prev[key] ?? {
          priceAmount: '',
          currency: 'NGN',
          isActive: true,
          description: '',
          maxUsers: '25',
          maxMonthlyRecords: '',
          validation: true,
          collect: true,
          analysis: true,
        }),
        ...patch,
      },
    }));
  };

  const handleSaveDuration = async (
    e: FormEvent,
    tier: OfficialTierCatalogEntry,
    slot: OfficialTierDurationSlot,
  ) => {
    e.preventDefault();
    const key = slotKey(tier.tierCode, slot.durationMonths);
    const draft = drafts[key];
    if (!draft) return;

    const numericPrice = Number(draft.priceAmount);
    if (!draft.priceAmount.trim() || Number.isNaN(numericPrice) || numericPrice < 1) {
      setError(
        `Enter an explicit price (at least 1.00) for ${tier.name} — ${slot.durationLabel}.`,
      );
      return;
    }

    const parsedMaxUsers = Number(draft.maxUsers);
    if (!Number.isInteger(parsedMaxUsers) || parsedMaxUsers < 1) {
      setError('Max users must be a whole number of at least 1.');
      return;
    }

    const parsedMaxRecords = draft.maxMonthlyRecords.trim()
      ? Number(draft.maxMonthlyRecords)
      : null;
    if (
      parsedMaxRecords !== null &&
      (!Number.isInteger(parsedMaxRecords) || parsedMaxRecords < 1)
    ) {
      setError('Monthly record limit must be empty or a positive integer.');
      return;
    }

    setSavingKey(key);
    setError(null);
    setNotice(null);

    try {
      await apiClient.put(
        `/admin/subscription-tiers/${tier.tierCode}/durations/${slot.durationMonths}`,
        {
          priceCents: Math.round(numericPrice * 100),
          currency: draft.currency,
          isActive: draft.isActive,
          description: draft.description.trim() || null,
          maxUsers: parsedMaxUsers,
          features: {
            validation: draft.validation,
            collect: draft.collect,
            analysis: draft.analysis,
            exportFormats: ['csv', 'json', 'xlsx'],
            maxMonthlyRecords: parsedMaxRecords,
          },
        },
      );
      setNotice(
        `${tier.name} — ${slot.durationLabel} saved (${formatBillingMoney(
          Math.round(numericPrice * 100),
          draft.currency,
        )} · ${draft.isActive ? 'Active' : 'Inactive'}).`,
      );
      await loadCatalog();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to save subscription duration configuration.',
      );
    } finally {
      setSavingKey(null);
    }
  };

  if (loading && tiers.length === 0) {
    return (
      <LoadingState label="Loading official subscription tiers..." rows={3} />
    );
  }

  const activeTier =
    tiers.find((t) => t.tierCode === selectedTierCode) ?? tiers[0] ?? null;

  return (
    <div className="space-y-6">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            Subscription Tiers
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-white/85">
            Configure the three official plans, their permitted durations, and Organization User limits (Team Admin excluded). Every paid subscription includes an automatic 25-day free grace period after paid expiry.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadCatalog()}
          className="m2-tactile-btn min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          Refresh
        </button>
      </header>

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 rounded-lg text-sm">
          {notice}
        </div>
      ) : null}

      {/* Tier selector: exactly 3 official tiers */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {tiers.map((tier) => {
          const isSelected = tier.tierCode === activeTier?.tierCode;
          const configuredCount = tier.durations.filter((d) => d.configured).length;
          return (
            <button
              key={tier.tierCode}
              type="button"
              onClick={() => setSelectedTierCode(tier.tierCode)}
              className={`m2-blue-card text-left bg-white border-[1.5px] rounded-xl p-5 transition-all cursor-pointer ${
                isSelected
                  ? 'ring-2 ring-blue-600 border-blue-600 shadow-md'
                  : 'border-slate-200 hover:border-blue-400'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900">
                  {tier.name}
                </h2>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                    configuredCount === tier.durations.length
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {configuredCount}/{tier.durations.length} priced
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-600">{tier.tagline}</p>
              <p className="mt-3 text-xs font-semibold text-blue-700">
                Permitted durations:{' '}
                {tier.durations.map((d) => d.durationLabel).join(' · ')}
              </p>
            </button>
          );
        })}
      </section>

      {/* Only the two permitted durations for the selected tier */}
      {activeTier ? (
        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                {activeTier.name} — Permitted Durations
              </h2>
              <p className="text-xs text-slate-500">
                Showing only {activeTier.durations.map((d) => d.durationLabel).join(' and ')}. Each duration is priced independently.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {activeTier.durations.map((slot) => {
              const key = slotKey(activeTier.tierCode, slot.durationMonths);
              const draft = drafts[key] ?? buildDraftFromSlot(slot);
              const isSaving = savingKey === key;

              return (
                <form
                  key={key}
                  onSubmit={(e) => void handleSaveDuration(e, activeTier, slot)}
                  className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden flex flex-col"
                >
                  <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold text-slate-900">
                        {activeTier.name} — {slot.durationLabel}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {slot.plan
                          ? `Current: ${formatBillingMoney(slot.plan.priceCents, slot.plan.currency)} · ${slot.plan.subscribedOrgCount ?? 0} active org(s)`
                          : 'Not priced yet — enter a price below to enable'}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-semibold px-2.5 py-1 rounded-md shrink-0 ${
                        !slot.configured
                          ? 'bg-slate-200 text-slate-700'
                          : draft.isActive
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {!slot.configured
                        ? 'Unconfigured'
                        : draft.isActive
                          ? 'Active'
                          : 'Inactive'}
                    </span>
                  </div>

                  <div className="p-5 space-y-4 flex-1">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Subscription Price *
                        </label>
                        <input
                          type="number"
                          min="1"
                          step="0.01"
                          required
                          placeholder="Enter price"
                          value={draft.priceAmount}
                          onChange={(e) =>
                            updateDraft(activeTier.tierCode, slot.durationMonths, {
                              priceAmount: e.target.value,
                            })
                          }
                          className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Currency
                        </label>
                        <select
                          value={draft.currency}
                          onChange={(e) =>
                            updateDraft(activeTier.tierCode, slot.durationMonths, {
                              currency: e.target.value as BillingCurrency,
                            })
                          }
                          className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                        >
                          <option value="NGN">₦ NGN (Naira)</option>
                          <option value="USD">$ USD (Dollar)</option>
                        </select>
                      </div>

                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <label className="block text-xs font-semibold text-slate-700">
                            Organization Users Limit (Team Admin excluded)
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft(activeTier.tierCode, slot.durationMonths, {
                                maxUsers: String(slot.defaultMaxUsers),
                              })
                            }
                            className="text-[11px] font-semibold text-blue-700 hover:underline whitespace-nowrap cursor-pointer"
                          >
                            Restore Default ({slot.defaultMaxUsers})
                          </button>
                        </div>
                        <input
                          type="number"
                          min={1}
                          required
                          value={draft.maxUsers}
                          onChange={(e) =>
                            updateDraft(activeTier.tierCode, slot.durationMonths, {
                              maxUsers: e.target.value,
                            })
                          }
                          className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                        />
                        <p className="mt-1 text-[11px] text-slate-500">
                          Official default: {slot.defaultMaxUsers} org users (+ Team Admin). Changing this default affects new subscriptions only.
                        </p>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Monthly Record Limit (Optional)
                        </label>
                        <input
                          type="number"
                          min={1}
                          placeholder="Unlimited"
                          value={draft.maxMonthlyRecords}
                          onChange={(e) =>
                            updateDraft(activeTier.tierCode, slot.durationMonths, {
                              maxMonthlyRecords: e.target.value,
                            })
                          }
                          className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Plan Description (Optional)
                      </label>
                      <input
                        type="text"
                        maxLength={240}
                        placeholder={`Describe ${activeTier.name} (${slot.durationLabel})`}
                        value={draft.description}
                        onChange={(e) =>
                          updateDraft(activeTier.tierCode, slot.durationMonths, {
                            description: e.target.value,
                          })
                        }
                        className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>

                    <div className="space-y-2 pt-1">
                      <p className="text-xs font-semibold text-slate-700">
                        Permitted Modules
                      </p>
                      <div className="flex flex-wrap items-center gap-5 text-sm text-slate-700">
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={draft.validation}
                            onChange={(e) =>
                              updateDraft(
                                activeTier.tierCode,
                                slot.durationMonths,
                                { validation: e.target.checked },
                              )
                            }
                          />
                          Validation
                        </label>
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={draft.collect}
                            onChange={(e) =>
                              updateDraft(
                                activeTier.tierCode,
                                slot.durationMonths,
                                { collect: e.target.checked },
                              )
                            }
                          />
                          Collect
                        </label>
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={draft.analysis}
                            onChange={(e) =>
                              updateDraft(
                                activeTier.tierCode,
                                slot.durationMonths,
                                { analysis: e.target.checked },
                              )
                            }
                          />
                          Analysis
                        </label>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-3 border-t border-slate-100 gap-4">
                      <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.isActive}
                          onChange={(e) =>
                            updateDraft(
                              activeTier.tierCode,
                              slot.durationMonths,
                              { isActive: e.target.checked },
                            )
                          }
                        />
                        Available for organizations
                      </label>

                      <button
                        type="submit"
                        disabled={isSaving}
                        className="m2-tactile-btn min-h-[40px] px-5 py-2 text-sm font-semibold rounded-lg disabled:opacity-50 cursor-pointer"
                      >
                        {isSaving ? 'Saving...' : 'Save Configuration'}
                      </button>
                    </div>
                  </div>
                </form>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Preserved Legacy / Historical Plans (read-only) */}
      {legacyPlans.length > 0 ? (
        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowLegacy((v) => !v)}
            className="w-full px-5 py-3.5 text-left flex items-center justify-between bg-slate-50 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <span className="text-sm font-semibold text-slate-800">
              Archived Legacy Plans ({legacyPlans.length})
            </span>
            <span className="text-xs font-medium text-blue-700">
              {showLegacy ? 'Hide' : 'Show'}
            </span>
          </button>

          {showLegacy ? (
            <div className="overflow-x-auto border-t border-slate-200">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3">Plan Name</th>
                    <th className="px-4 py-3">Historical Price</th>
                    <th className="px-4 py-3">Duration</th>
                    <th className="px-4 py-3">Max Users</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {legacyPlans.map((plan) => (
                    <tr key={plan.id}>
                      <td className="px-4 py-3 font-medium text-slate-800">
                        {plan.name}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-700">
                        {formatBillingMoney(plan.priceCents, plan.currency)}
                      </td>
                      <td className="px-4 py-3 text-slate-600 capitalize">
                        {plan.durationType} ({plan.durationDays}d)
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-600">
                        {plan.maxUsers}
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold text-slate-500">
                        {plan.isActive ? 'Active' : 'Archived'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
