import { Building2, CheckCircle2, Edit3, Plus, Power } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  PaymentAccountStatus,
  SubscriptionPaymentAccountRecord,
} from '../../shared/types/subscriptionRequest.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import { EmptyState, ErrorState, LoadingState } from './StateViews.tsx';

interface AccountFormState {
  bankName: string;
  accountName: string;
  accountNumber: string;
  accountType: string;
  paymentInstructions: string;
  showAlt: boolean;
  altBankName: string;
  altAccountName: string;
  altAccountNumber: string;
  altAccountType: string;
  altPaymentInstructions: string;
  status: PaymentAccountStatus;
}

const EMPTY_FORM: AccountFormState = {
  bankName: '',
  accountName: '',
  accountNumber: '',
  accountType: 'Corporate Current',
  paymentInstructions:
    'Include your Organization UID in the transfer narration and upload your bank receipt after payment. Subscription activates only after manual Super Admin verification.',
  showAlt: false,
  altBankName: '',
  altAccountName: '',
  altAccountNumber: '',
  altAccountType: '',
  altPaymentInstructions: '',
  status: 'ACTIVE',
};

export function AdminPaymentAccountSettings() {
  const { apiClient } = usePlatform();

  const [accounts, setAccounts] = useState<SubscriptionPaymentAccountRecord[]>(
    [],
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<AccountFormState>(EMPTY_FORM);

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{
        items: SubscriptionPaymentAccountRecord[];
      }>('/admin/payment-accounts');
      setAccounts(res.data.items);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load payment account settings.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const startCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setShowForm(true);
    setError(null);
    setNotice(null);
  };

  const startEdit = (acct: SubscriptionPaymentAccountRecord) => {
    setEditingId(acct.id);
    setForm({
      bankName: acct.bankName,
      accountName: acct.accountName,
      accountNumber: acct.accountNumber,
      accountType: acct.accountType,
      paymentInstructions: acct.paymentInstructions,
      showAlt: Boolean(acct.altBankName || acct.altAccountNumber),
      altBankName: acct.altBankName ?? '',
      altAccountName: acct.altAccountName ?? '',
      altAccountNumber: acct.altAccountNumber ?? '',
      altAccountType: acct.altAccountType ?? '',
      altPaymentInstructions: acct.altPaymentInstructions ?? '',
      status: acct.status,
    });
    setShowForm(true);
    setError(null);
    setNotice(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        bankName: form.bankName.trim(),
        accountName: form.accountName.trim(),
        accountNumber: form.accountNumber.trim(),
        accountType: form.accountType.trim(),
        paymentInstructions: form.paymentInstructions.trim(),
        altBankName: form.showAlt ? form.altBankName.trim() || null : null,
        altAccountName: form.showAlt
          ? form.altAccountName.trim() || null
          : null,
        altAccountNumber: form.showAlt
          ? form.altAccountNumber.trim() || null
          : null,
        altAccountType: form.showAlt
          ? form.altAccountType.trim() || null
          : null,
        altPaymentInstructions: form.showAlt
          ? form.altPaymentInstructions.trim() || null
          : null,
        status: form.status,
      };

      if (editingId) {
        await apiClient.put(`/admin/payment-accounts/${editingId}`, payload);
        setNotice(
          'Subscription payment account updated. New requests will use the latest active account configuration.',
        );
      } else {
        await apiClient.post('/admin/payment-accounts', payload);
        setNotice(
          'Subscription payment account saved. Organizations will see the active details when making payment requests.',
        );
      }
      setShowForm(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      await loadAccounts();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to save payment account configuration.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (acct: SubscriptionPaymentAccountRecord) => {
    const nextStatus: PaymentAccountStatus =
      acct.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    setBusyId(acct.id);
    setError(null);
    setNotice(null);
    try {
      await apiClient.patch(`/admin/payment-accounts/${acct.id}/status`, {
        status: nextStatus,
      });
      setNotice(
        nextStatus === 'ACTIVE'
          ? `${acct.bankName} is now the active subscription payment account.`
          : `${acct.bankName} has been deactivated. New requests cannot use it.`,
      );
      await loadAccounts();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to update payment account status.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const activeCount = accounts.filter((a) => a.status === 'ACTIVE').length;

  return (
    <section className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-blue-800" />
            <h2 className="text-base font-bold text-slate-900">
              Subscription Payment Account Settings
            </h2>
          </div>
          <p className="text-xs text-slate-600">
            Configure the centralized bank account details shown to Team Admins
            during Subscribe, Renew Subscription, and Change Plan requests.
            Existing submitted requests keep their original payment account
            snapshot.
          </p>
        </div>
        <button
          type="button"
          onClick={startCreate}
          className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-blue-800 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-900 shrink-0 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          Add Payment Account
        </button>
      </div>

      {notice ? (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      ) : null}

      {error ? (
        <ErrorState
          title="Payment account error"
          message={error}
          onRetry={() => void loadAccounts()}
        />
      ) : null}

      {!loading && activeCount === 0 ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          <strong>No active payment account:</strong> Organizations cannot submit
          new subscription payment requests until an account below is set to{' '}
          <strong>ACTIVE</strong>.
        </div>
      ) : null}

      {showForm ? (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="rounded-xl border border-blue-200 bg-white p-5 space-y-4"
        >
          <h3 className="text-sm font-bold text-slate-900">
            {editingId
              ? 'Edit Payment Account Configuration'
              : 'New Payment Account Configuration'}
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-slate-700">Bank Name *</span>
              <input
                type="text"
                required
                value={form.bankName}
                onChange={(e) =>
                  setForm((f) => ({ ...f, bankName: e.target.value }))
                }
                placeholder="e.g. Zenith Bank PLC"
                className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-slate-700">
                Account Name *
              </span>
              <input
                type="text"
                required
                value={form.accountName}
                onChange={(e) =>
                  setForm((f) => ({ ...f, accountName: e.target.value }))
                }
                placeholder="e.g. M2 Report Limited"
                className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-slate-700">
                Account Number *
              </span>
              <input
                type="text"
                required
                value={form.accountNumber}
                onChange={(e) =>
                  setForm((f) => ({ ...f, accountNumber: e.target.value }))
                }
                placeholder="e.g. 1012345678"
                className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 font-mono text-sm"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-slate-700">
                Account Type *
              </span>
              <input
                type="text"
                required
                value={form.accountType}
                onChange={(e) =>
                  setForm((f) => ({ ...f, accountType: e.target.value }))
                }
                placeholder="e.g. Corporate Current / Savings"
                className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
              />
            </label>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="font-semibold text-slate-700">
              Payment Instructions *
            </span>
            <textarea
              required
              rows={3}
              value={form.paymentInstructions}
              onChange={(e) =>
                setForm((f) => ({ ...f, paymentInstructions: e.target.value }))
              }
              className="w-full rounded-lg border border-slate-300 p-3 text-sm"
            />
          </label>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={form.showAlt}
              onChange={(e) =>
                setForm((f) => ({ ...f, showAlt: e.target.checked }))
              }
            />
            Include optional alternative payment account
          </label>

          {form.showAlt ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
              <p className="text-xs font-bold text-slate-800">
                Alternative Payment Account
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={form.altBankName}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, altBankName: e.target.value }))
                  }
                  placeholder="Alternative Bank Name"
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
                />
                <input
                  type="text"
                  value={form.altAccountName}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, altAccountName: e.target.value }))
                  }
                  placeholder="Alternative Account Name"
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
                />
                <input
                  type="text"
                  value={form.altAccountNumber}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      altAccountNumber: e.target.value,
                    }))
                  }
                  placeholder="Alternative Account Number"
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm"
                />
                <input
                  type="text"
                  value={form.altAccountType}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, altAccountType: e.target.value }))
                  }
                  placeholder="Alternative Account Type"
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-sm"
                />
              </div>
              <textarea
                rows={2}
                value={form.altPaymentInstructions}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    altPaymentInstructions: e.target.value,
                  }))
                }
                placeholder="Alternative payment instructions (optional)"
                className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm"
              />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
              Status:
              <select
                value={form.status}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    status: e.target.value as PaymentAccountStatus,
                  }))
                }
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold"
              >
                <option value="ACTIVE">ACTIVE (Used for new requests)</option>
                <option value="INACTIVE">INACTIVE</option>
              </select>
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setEditingId(null);
                }}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[38px] rounded-lg bg-blue-800 px-4 text-xs font-semibold text-white hover:bg-blue-900 disabled:opacity-50 cursor-pointer"
              >
                {saving
                  ? 'Saving...'
                  : editingId
                    ? 'Save Changes'
                    : 'Save Payment Account'}
              </button>
            </div>
          </div>
        </form>
      ) : null}

      {loading ? (
        <LoadingState label="Loading payment account configurations..." rows={3} />
      ) : accounts.length === 0 ? (
        <EmptyState
          title="No payment accounts configured"
          description="Add a bank account configuration so newly registered and renewing organizations know where to transfer subscription payments."
        />
      ) : (
        <div className="space-y-3">
          {accounts.map((acct) => (
            <div
              key={acct.id}
              className={`rounded-xl border p-4 space-y-3 bg-white ${
                acct.status === 'ACTIVE'
                  ? 'border-emerald-300 ring-1 ring-emerald-100'
                  : 'border-slate-200'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <h4 className="text-sm font-bold text-slate-900">
                      {acct.bankName}
                    </h4>
                    <span
                      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-bold ${
                        acct.status === 'ACTIVE'
                          ? 'border-emerald-200 bg-emerald-100 text-emerald-900'
                          : 'border-slate-200 bg-slate-100 text-slate-700'
                      }`}
                    >
                      {acct.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700">
                    {acct.accountName} ·{' '}
                    <span className="font-mono font-bold">
                      {acct.accountNumber}
                    </span>{' '}
                    · {acct.accountType}
                  </p>
                  <p className="text-xs text-slate-600 whitespace-pre-line">
                    {acct.paymentInstructions}
                  </p>
                  {acct.altAccountNumber ? (
                    <p className="text-xs text-slate-500">
                      Alternative: {acct.altBankName} — {acct.altAccountName} (
                      <span className="font-mono">{acct.altAccountNumber}</span>)
                    </p>
                  ) : null}
                  <p className="text-[11px] text-slate-400">
                    Last updated {new Date(acct.updatedAt).toLocaleString()}
                    {acct.updatedByEmail ? ` by ${acct.updatedByEmail}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => startEdit(acct)}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    Edit
                  </button>
                  <button
                    type="button"
                    disabled={busyId === acct.id}
                    onClick={() => void handleToggleStatus(acct)}
                    className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-3 text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                      acct.status === 'ACTIVE'
                        ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                        : 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                    }`}
                  >
                    <Power className="h-3.5 w-3.5" />
                    {acct.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
