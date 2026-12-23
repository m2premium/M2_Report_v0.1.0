import { AlertTriangle, Building2, Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { formatBillingMoney } from '../../shared/config/currency.ts';
import type {
  ActivePaymentAccountView,
  PaymentAccountSnapshot,
} from '../../shared/types/subscriptionRequest.ts';

export function PaymentAccountCard({
  account,
  requestedPlanName,
  requestedDurationLabel,
  configuredPriceCents,
  configuredCurrency,
  paymentReference,
  compact = false,
}: {
  account: ActivePaymentAccountView | PaymentAccountSnapshot | null | undefined;
  requestedPlanName?: string | null;
  requestedDurationLabel?: string | null;
  configuredPriceCents?: number | null;
  configuredCurrency?: string | null;
  paymentReference?: string | null;
  compact?: boolean;
}) {
  const [copiedField, setCopiedField] = useState<'primary' | 'alt' | 'ref' | null>(
    null,
  );

  const handleCopy = async (text: string, field: 'primary' | 'alt' | 'ref') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 2000);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        setCopiedField(field);
        window.setTimeout(() => setCopiedField(null), 2000);
      } finally {
        textarea.remove();
      }
    }
  };

  if (!account) {
    return (
      <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
        <div className="flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700 mt-0.5" />
          <div className="space-y-1 text-sm">
            <p className="font-bold">Payment Account Not Configured</p>
            <p className="text-xs leading-relaxed text-amber-900">
              No active Super Admin bank payment account is currently configured.
              Subscription payment requests cannot be submitted until an
              authorized Super Admin activates a payment account.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`rounded-xl border border-blue-200 bg-blue-50/70 ${compact ? 'p-4' : 'p-5'} space-y-4`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Building2 className="h-5 w-5 text-blue-800 shrink-0" />
          <div>
            <h4 className="text-sm font-bold text-slate-900">
              Official M2 Report Payment Account Details
            </h4>
            <p className="text-xs text-slate-600">
              Transfer payment to the account below, then submit your transfer
              reference and receipt for manual Super Admin verification.
            </p>
          </div>
        </div>
        {paymentReference ? (
          <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-white px-3 py-1.5">
            <div className="text-[11px]">
              <span className="text-slate-500">M2 Reference: </span>
              <span className="font-mono font-bold text-slate-900">
                {paymentReference}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy(paymentReference, 'ref')}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold text-blue-800 hover:bg-blue-50 cursor-pointer"
            >
              {copiedField === 'ref' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-700" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </>
              )}
            </button>
          </div>
        ) : null}
      </div>

      {(requestedPlanName || configuredPriceCents) && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg border border-blue-200 bg-white px-3 py-2.5 text-xs">
          <div>
            <span className="block text-[11px] font-medium text-slate-500">
              Requested Plan
            </span>
            <span className="font-semibold text-slate-900">
              {requestedPlanName ?? '—'}
            </span>
          </div>
          <div>
            <span className="block text-[11px] font-medium text-slate-500">
              Duration
            </span>
            <span className="font-semibold text-slate-900">
              {requestedDurationLabel ?? '—'}
            </span>
          </div>
          <div>
            <span className="block text-[11px] font-medium text-slate-500">
              Configured Amount
            </span>
            <span className="font-bold text-blue-900">
              {configuredPriceCents && configuredCurrency
                ? formatBillingMoney(configuredPriceCents, configuredCurrency)
                : 'Configured upon selection'}
            </span>
          </div>
        </div>
      )}

      <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <span className="block text-[11px] font-medium text-slate-500">
              Bank Name
            </span>
            <span className="text-sm font-semibold text-slate-900">
              {account.bankName}
            </span>
          </div>
          <div>
            <span className="block text-[11px] font-medium text-slate-500">
              Account Type
            </span>
            <span className="text-sm font-semibold text-slate-900">
              {account.accountType}
            </span>
          </div>
          <div>
            <span className="block text-[11px] font-medium text-slate-500">
              Account Name
            </span>
            <span className="text-sm font-semibold text-slate-900">
              {account.accountName}
            </span>
          </div>
          <div>
            <span className="block text-[11px] font-medium text-slate-500">
              Account Number
            </span>
            <div className="mt-0.5 flex flex-wrap items-center gap-2">
              <span className="font-mono text-base font-bold tracking-wide text-slate-900">
                {account.accountNumber}
              </span>
              <button
                type="button"
                onClick={() => void handleCopy(account.accountNumber, 'primary')}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-blue-300 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-900 hover:bg-blue-100 cursor-pointer"
              >
                {copiedField === 'primary' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-700" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy Account Number
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
        <div className="border-t border-slate-100 pt-2.5 text-xs">
          <span className="block text-[11px] font-medium text-slate-500 mb-0.5">
            Payment Instructions
          </span>
          <p className="text-slate-700 whitespace-pre-line leading-relaxed">
            {account.paymentInstructions}
          </p>
        </div>
      </div>

      {account.altAccountNumber && account.altBankName ? (
        <div className="rounded-lg border border-slate-200 bg-white/90 p-3.5 space-y-2 text-xs">
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Alternative Payment Account
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <span className="text-slate-500">Bank: </span>
              <span className="font-semibold text-slate-900">
                {account.altBankName} ({account.altAccountType ?? 'Account'})
              </span>
            </div>
            <div>
              <span className="text-slate-500">Name: </span>
              <span className="font-semibold text-slate-900">
                {account.altAccountName ?? '—'}
              </span>
            </div>
            <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
              <span className="text-slate-500">Account Number: </span>
              <span className="font-mono font-bold text-slate-900">
                {account.altAccountNumber}
              </span>
              <button
                type="button"
                onClick={() => void handleCopy(account.altAccountNumber!, 'alt')}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer"
              >
                {copiedField === 'alt' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-700" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copy Account Number
                  </>
                )}
              </button>
            </div>
          </div>
          {account.altPaymentInstructions ? (
            <p className="text-slate-600 whitespace-pre-line">
              {account.altPaymentInstructions}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
