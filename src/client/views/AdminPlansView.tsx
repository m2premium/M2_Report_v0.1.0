import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  PlanDurationType,
  SubscriptionPlanRecord,
} from '../../shared/types/tenant.ts';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

function formatMoney(priceCents: number, currency: string): string {
  return `${currency} ${(priceCents / 100).toFixed(2)}`;
}

export default function AdminPlansView() {
  const { apiClient } = usePlatform();

  const [plans, setPlans] = useState<SubscriptionPlanRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [priceAmount, setPriceAmount] = useState('49.00');
  const [currency, setCurrency] = useState('GBP');
  const [durationType, setDurationType] = useState<PlanDurationType>('monthly');
  const [durationDays, setDurationDays] = useState('30');
  const [maxUsers, setMaxUsers] = useState('25');
  const [featValidation, setFeatValidation] = useState(true);
  const [featCollect, setFeatCollect] = useState(true);
  const [featAnalysis, setFeatAnalysis] = useState(true);

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{ plans: SubscriptionPlanRecord[] }>(
        '/admin/plans',
      );
      setPlans(res.data.plans);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load subscription plans.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  const resetForm = () => {
    setEditingPlanId(null);
    setCode('');
    setName('');
    setDescription('');
    setPriceAmount('49.00');
    setCurrency('GBP');
    setDurationType('monthly');
    setDurationDays('30');
    setMaxUsers('25');
    setFeatValidation(true);
    setFeatCollect(true);
    setFeatAnalysis(true);
  };

  const handleOpenCreate = () => {
    resetForm();
    setShowForm(true);
    setNotice(null);
  };

  const handleOpenEdit = (plan: SubscriptionPlanRecord) => {
    setEditingPlanId(plan.id);
    setCode(plan.code);
    setName(plan.name);
    setDescription(plan.description ?? '');
    setPriceAmount((plan.priceCents / 100).toFixed(2));
    setCurrency(plan.currency);
    setDurationType(plan.durationType);
    setDurationDays(String(plan.durationDays));
    setMaxUsers(String(plan.maxUsers));
    setFeatValidation(plan.features.validation);
    setFeatCollect(plan.features.collect);
    setFeatAnalysis(plan.features.analysis);
    setShowForm(true);
    setNotice(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const parsedPrice = Math.round(Number(priceAmount) * 100);
      const payload = {
        name,
        description: description || null,
        priceCents: parsedPrice,
        currency,
        durationType,
        durationDays:
          durationType === 'custom' ? Number(durationDays) : undefined,
        maxUsers: Number(maxUsers),
        features: {
          validation: featValidation,
          collect: featCollect,
          analysis: featAnalysis,
          exportFormats: ['csv', 'json', 'xlsx'],
          maxMonthlyRecords: null,
        },
      };

      if (editingPlanId) {
        await apiClient.patch(`/admin/plans/${editingPlanId}`, payload);
        setNotice(`Plan "${name}" updated.`);
      } else {
        await apiClient.post('/admin/plans', {
          code,
          ...payload,
          isActive: true,
        });
        setNotice(`Plan "${name}" created.`);
      }

      setShowForm(false);
      resetForm();
      await loadPlans();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save subscription plan.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (plan: SubscriptionPlanRecord) => {
    setError(null);
    setNotice(null);
    try {
      await apiClient.patch(`/admin/plans/${plan.id}/status`, {
        isActive: !plan.isActive,
      });
      setNotice(
        `Plan "${plan.name}" ${plan.isActive ? 'deactivated' : 'activated'}.`,
      );
      await loadPlans();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update plan status.',
      );
    }
  };

  if (loading && plans.length === 0) {
    return <LoadingState label="Loading subscription plans..." rows={3} />;
  }

  return (
    <div className="space-y-6">
      <header className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">Plans</h1>
          <p className="mt-1 text-xs sm:text-sm text-blue-100">
            Configure subscription pricing, durations, user limits, and module access.
          </p>
        </div>

        <button
          type="button"
          onClick={() => (showForm ? setShowForm(false) : handleOpenCreate())}
          className="min-h-[44px] sm:min-h-[40px] px-4 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          {showForm ? 'Close Form' : 'Create Plan'}
        </button>
      </header>

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 rounded-lg text-sm">
          {notice}
        </div>
      ) : null}

      {showForm ? (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <h2 className="text-base font-semibold text-slate-900">
            {editingPlanId ? 'Edit Subscription Plan' : 'New Subscription Plan'}
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Plan Code
              </label>
              <input
                type="text"
                required
                disabled={Boolean(editingPlanId)}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="TEAM_MONTHLY"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Plan Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Team Plan"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Max Users
              </label>
              <input
                type="number"
                min={1}
                required
                value={maxUsers}
                onChange={(e) => setMaxUsers(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Price
              </label>
              <input
                type="number"
                min="1"
                step="0.01"
                required
                value={priceAmount}
                onChange={(e) => setPriceAmount(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Currency
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="GBP">GBP</option>
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Duration
              </label>
              <select
                value={durationType}
                onChange={(e) =>
                  setDurationType(e.target.value as PlanDurationType)
                }
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="monthly">Monthly (30 days)</option>
                <option value="quarterly">Quarterly (90 days)</option>
                <option value="yearly">Yearly (365 days)</option>
                <option value="custom">Custom Days</option>
              </select>
            </div>

            {durationType === 'custom' ? (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Custom Duration (Days)
                </label>
                <input
                  type="number"
                  min={1}
                  max={3650}
                  required
                  value={durationDays}
                  onChange={(e) => setDurationDays(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
            ) : null}

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Summary (Optional)
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Standard organization access"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 pt-2">
            <label className="inline-flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={featValidation}
                onChange={(e) => setFeatValidation(e.target.checked)}
              />
              M2 Validation
            </label>
            <label className="inline-flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={featCollect}
                onChange={(e) => setFeatCollect(e.target.checked)}
              />
              M2 Collect
            </label>
            <label className="inline-flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={featAnalysis}
                onChange={(e) => setFeatAnalysis(e.target.checked)}
              />
              M2 Analysis
            </label>
          </div>

          <div className="flex items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] sm:min-h-[40px] px-5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
            >
              {submitting
                ? 'Saving...'
                : editingPlanId
                  ? 'Save Changes'
                  : 'Create Plan'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                resetForm();
              }}
              className="min-h-[44px] sm:min-h-[40px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {plans.length === 0 ? (
        <EmptyState
          title="No subscription plans defined"
          description="Create your first subscription plan to set pricing, durations, and user limits."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">Plan</th>
                <th className="px-4 py-3">Price</th>
                <th className="px-4 py-3">Duration</th>
                <th className="px-4 py-3">Max Users</th>
                <th className="px-4 py-3">Subscribed</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {plans.map((plan) => {
                const isExpanded = expandedPlanId === plan.id;
                return (
                  <tr key={plan.id} className="align-top">
                    <td className="px-4 py-3.5">
                      <div className="font-semibold text-slate-900">
                        {plan.name}
                      </div>
                      <div className="text-xs font-mono text-slate-500">
                        {plan.code}
                      </div>
                      {isExpanded ? (
                        <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-600 space-y-1">
                          {plan.description ? <p>{plan.description}</p> : null}
                          <p>
                            Modules:{' '}
                            {[
                              plan.features.validation ? 'Validation' : null,
                              plan.features.collect ? 'Collect' : null,
                              plan.features.analysis ? 'Analysis' : null,
                            ]
                              .filter(Boolean)
                              .join(', ') || 'None'}
                          </p>
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-3.5 font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                      {formatMoney(plan.priceCents, plan.currency)}
                    </td>
                    <td className="px-4 py-3.5 capitalize text-slate-700 whitespace-nowrap">
                      {plan.durationType} ({plan.durationDays}d)
                    </td>
                    <td className="px-4 py-3.5 font-mono tabular-nums text-slate-900">
                      {plan.maxUsers}
                    </td>
                    <td className="px-4 py-3.5 font-mono tabular-nums text-slate-900">
                      {plan.subscribedOrgCount ?? 0}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <span
                        className={`text-xs font-semibold ${
                          plan.isActive ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {plan.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedPlanId(isExpanded ? null : plan.id)
                        }
                        className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
                      >
                        {isExpanded ? 'Hide' : 'Details'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(plan)}
                        className="text-xs font-medium text-blue-700 hover:underline"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleStatus(plan)}
                        className="text-xs font-medium text-slate-700 hover:underline"
                      >
                        {plan.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
