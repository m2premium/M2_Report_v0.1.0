import {
  CheckCircle2,
  Download,
  FileText,
  Printer,
  Share2,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  formatBillingMoney,
  type BillingCurrency,
} from '../../shared/config/currency.ts';
import type { OfficialTierCode } from '../../shared/config/subscriptionTiers.ts';
import type {
  SubscriptionRequestPrefill,
  SubscriptionRequestRecord,
  SubscriptionRequestType,
} from '../../shared/types/subscriptionRequest.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import { PaymentAccountCard } from './PaymentAccountCard.tsx';
import { ErrorState, LoadingState } from './StateViews.tsx';

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'COMPLETED':
    case 'APPROVED':
      return 'bg-emerald-100 text-emerald-900 border-emerald-200';
    case 'PAYMENT_VERIFIED':
      return 'bg-blue-100 text-blue-900 border-blue-200';
    case 'UNDER_REVIEW':
    case 'SUBMITTED':
      return 'bg-amber-100 text-amber-900 border-amber-200';
    case 'REJECTED':
      return 'bg-red-100 text-red-900 border-red-200';
    default:
      return 'bg-slate-100 text-slate-800 border-slate-200';
  }
}

function formatDateInput(iso?: string | null): string {
  if (!iso) {
    return new Date().toISOString().slice(0, 10);
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function formatDisplayDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SubscriptionRequestForm({
  initialRequestType = 'RENEWAL',
  onSubmitted,
}: {
  initialRequestType?: SubscriptionRequestType;
  onSubmitted?: (request: SubscriptionRequestRecord) => void;
}) {
  const { apiClient, activeOrganizationId } = usePlatform();

  const [prefill, setPrefill] = useState<SubscriptionRequestPrefill | null>(null);
  const [history, setHistory] = useState<SubscriptionRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Active form state
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [editingDraftMeta, setEditingDraftMeta] = useState<{
    paymentReference: string | null;
    paymentAccountSnapshot: SubscriptionRequestRecord['paymentAccountSnapshot'];
  } | null>(null);
  const [requestType, setRequestType] =
    useState<SubscriptionRequestType>(initialRequestType);
  const [orgEmail, setOrgEmail] = useState('');
  const [orgPhone, setOrgPhone] = useState('');
  const [requestedTierCode, setRequestedTierCode] =
    useState<OfficialTierCode>('m2_starter');
  const [requestedDurationMonths, setRequestedDurationMonths] =
    useState<number>(1);
  const [amountMajor, setAmountMajor] = useState('');
  const [currency, setCurrency] = useState<BillingCurrency>('NGN');
  const [bankRef, setBankRef] = useState('');
  const [paymentDate, setPaymentDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [notes, setNotes] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [accuracyDeclared, setAccuracyDeclared] = useState(false);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [existingReceiptName, setExistingReceiptName] = useState<string | null>(
    null,
  );
  const [latestSubmitted, setLatestSubmitted] =
    useState<SubscriptionRequestRecord | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setRequestType(initialRequestType);
  }, [initialRequestType]);

  const loadData = useCallback(async () => {
    if (!activeOrganizationId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [prefillRes, historyRes] = await Promise.all([
        apiClient.get<SubscriptionRequestPrefill>(
          '/org/subscription-requests/prefill',
        ),
        apiClient.get<{ items: SubscriptionRequestRecord[] }>(
          '/org/subscription-requests',
        ),
      ]);
      setPrefill(prefillRes.data);
      setHistory(historyRes.data.items);
      setOrgEmail((prev) => prev || prefillRes.data.organization.email || '');
      setOrgPhone((prev) => prev || prefillRes.data.organization.phone || '');

      if (prefillRes.data.currentSubscription?.tierCode) {
        const curTier = prefillRes.data.currentSubscription.tierCode;
        setRequestedTierCode(curTier);
        if (prefillRes.data.currentSubscription.durationMonths) {
          setRequestedDurationMonths(
            prefillRes.data.currentSubscription.durationMonths,
          );
        }
      } else if (prefillRes.data.tiers.length > 0) {
        const firstTier = prefillRes.data.tiers[0];
        setRequestedTierCode(firstTier.tierCode);
        if (firstTier.durations.length > 0) {
          setRequestedDurationMonths(firstTier.durations[0].durationMonths);
        }
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load subscription request form.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient, activeOrganizationId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const selectedTier = useMemo(
    () =>
      prefill?.tiers.find((t) => t.tierCode === requestedTierCode) ??
      prefill?.tiers[0] ??
      null,
    [prefill, requestedTierCode],
  );

  const selectedSlot = useMemo(
    () =>
      selectedTier?.durations.find(
        (d) => d.durationMonths === requestedDurationMonths,
      ) ??
      selectedTier?.durations[0] ??
      null,
    [selectedTier, requestedDurationMonths],
  );

  // Sync currency and price suggestion when user picks a tier/duration (only if creating fresh or empty amount)
  const handleTierChange = (nextTier: OfficialTierCode) => {
    setRequestedTierCode(nextTier);
    const tierObj = prefill?.tiers.find((t) => t.tierCode === nextTier);
    if (tierObj && tierObj.durations.length > 0) {
      const slot = tierObj.durations[0];
      setRequestedDurationMonths(slot.durationMonths);
      if (slot.configured && slot.plan && !editingDraftId) {
        setCurrency(slot.plan.currency as BillingCurrency);
        setAmountMajor((slot.plan.priceCents / 100).toFixed(2));
      }
    }
  };

  const handleDurationChange = (months: number) => {
    setRequestedDurationMonths(months);
    const slot = selectedTier?.durations.find(
      (d) => d.durationMonths === months,
    );
    if (slot?.configured && slot.plan && !editingDraftId) {
      setCurrency(slot.plan.currency as BillingCurrency);
      setAmountMajor((slot.plan.priceCents / 100).toFixed(2));
    }
  };

  const handleReceiptSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    e.target.value = '';
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!['pdf', 'png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
      setError(
        'Unsupported receipt file. Please attach a PDF, PNG, JPG, JPEG, or WEBP file.',
      );
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Receipt file exceeds the 10 MB size limit.');
      return;
    }
    setError(null);
    setReceiptFile(file);
  };

  const loadDraftIntoForm = (draft: SubscriptionRequestRecord) => {
    setEditingDraftId(draft.id);
    setEditingDraftMeta({
      paymentReference: draft.paymentReference ?? null,
      paymentAccountSnapshot: draft.paymentAccountSnapshot ?? null,
    });
    setRequestType(draft.requestType);
    setOrgEmail(draft.organizationEmail);
    setOrgPhone(draft.organizationPhone ?? '');
    setRequestedTierCode(draft.requestedTierCode);
    setRequestedDurationMonths(draft.requestedDurationMonths);
    setAmountMajor((draft.amountPaidCents / 100).toFixed(2));
    setCurrency(draft.currency);
    setBankRef(draft.bankTransactionReference);
    setPaymentDate(formatDateInput(draft.paymentDate));
    setNotes(draft.notes ?? '');
    setTermsAccepted(draft.termsAccepted);
    setAccuracyDeclared(draft.accuracyDeclared);
    setExistingReceiptName(draft.receiptFileName);
    setReceiptFile(null);
    setLatestSubmitted(null);
    setNotice(`Loaded draft ${draft.requestReference}. You may update and submit.`);
  };

  const prefillForResubmit = (rejected: SubscriptionRequestRecord) => {
    setEditingDraftId(null);
    setEditingDraftMeta(null);
    setRequestType(rejected.requestType);
    setOrgEmail(rejected.organizationEmail);
    setOrgPhone(rejected.organizationPhone ?? '');
    setRequestedTierCode(rejected.requestedTierCode);
    setRequestedDurationMonths(rejected.requestedDurationMonths);
    setAmountMajor((rejected.amountPaidCents / 100).toFixed(2));
    setCurrency(rejected.currency);
    setBankRef('');
    setPaymentDate(new Date().toISOString().slice(0, 10));
    setNotes('');
    setTermsAccepted(false);
    setAccuracyDeclared(false);
    setExistingReceiptName(null);
    setReceiptFile(null);
    setLatestSubmitted(null);
    setNotice(
      `Prepared resubmission from rejected request ${rejected.requestReference}. Enter your updated bank reference and upload your receipt.`,
    );
  };

  const resetForm = () => {
    setEditingDraftId(null);
    setEditingDraftMeta(null);
    setBankRef('');
    setNotes('');
    setTermsAccepted(false);
    setAccuracyDeclared(false);
    setReceiptFile(null);
    setExistingReceiptName(null);
    setLatestSubmitted(null);
    setPaymentDate(new Date().toISOString().slice(0, 10));
  };

  const uploadReceiptIfPresent = async (
    requestId: string,
  ): Promise<SubscriptionRequestRecord | null> => {
    if (!receiptFile) return null;
    const mime = receiptFile.type || 'application/octet-stream';
    const res = await apiClient.uploadBinary<{
      request: SubscriptionRequestRecord;
    }>(
      `/org/subscription-requests/${encodeURIComponent(requestId)}/receipt`,
      receiptFile,
      {
        'Content-Type': mime,
        'X-File-Name': encodeURIComponent(receiptFile.name),
        'X-Mime-Type': mime,
      },
    );
    setExistingReceiptName(res.data.request.receiptFileName);
    setReceiptFile(null);
    return res.data.request;
  };

  const handleSaveOrSubmit = async (submitNow: boolean, e?: FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setNotice(null);

    if (!editingDraftMeta?.paymentAccountSnapshot && !prefill?.activePaymentAccount) {
      setError(
        'No active Super Admin bank payment account is configured. Requests cannot be submitted until a payment account is activated.',
      );
      return;
    }

    const parsedAmount = Number(amountMajor);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Enter the exact amount paid for this bank transfer.');
      return;
    }
    if (bankRef.trim().length < 3) {
      setError('Enter the bank transaction reference from your payment receipt.');
      return;
    }
    if (!paymentDate) {
      setError('Select the payment date.');
      return;
    }
    if (submitNow) {
      if (!termsAccepted || !accuracyDeclared) {
        setError(
          'Please accept the Terms & Conditions and confirm payment accuracy before submitting.',
        );
        return;
      }
      if (!receiptFile && !existingReceiptName) {
        setError(
          'Attach your bank payment receipt (PDF, PNG, JPG, or WEBP) before submitting.',
        );
        return;
      }
    }

    const amountPaidCents = Math.round(parsedAmount * 100);
    setSubmitting(true);
    try {
      let currentReq: SubscriptionRequestRecord;

      if (editingDraftId) {
        const updated = await apiClient.patch<{
          request: SubscriptionRequestRecord;
        }>(
          `/org/subscription-requests/${encodeURIComponent(editingDraftId)}`,
          {
            requestType,
            requestedTierCode,
            requestedDurationMonths:
              selectedSlot?.durationMonths ?? requestedDurationMonths,
            organizationPhone: orgPhone.trim() || null,
            organizationEmail: orgEmail.trim() || null,
            amountPaidCents,
            currency,
            bankTransactionReference: bankRef.trim(),
            paymentDate,
            termsAccepted,
            accuracyDeclared,
            notes: notes.trim() || null,
          },
        );
        currentReq = updated.data.request;
      } else {
        const created = await apiClient.post<{
          request: SubscriptionRequestRecord;
        }>('/org/subscription-requests', {
          requestType,
          requestedTierCode,
          requestedDurationMonths:
            selectedSlot?.durationMonths ?? requestedDurationMonths,
          organizationPhone: orgPhone.trim() || null,
          organizationEmail: orgEmail.trim() || null,
          amountPaidCents,
          currency,
          bankTransactionReference: bankRef.trim(),
          paymentDate,
          termsAccepted,
          accuracyDeclared,
          notes: notes.trim() || null,
          submitNow: false,
        });
        currentReq = created.data.request;
        setEditingDraftId(currentReq.id);
      }

      const afterUpload = await uploadReceiptIfPresent(currentReq.id);
      if (afterUpload) {
        currentReq = afterUpload;
      }

      if (submitNow) {
        const submittedRes = await apiClient.post<{
          request: SubscriptionRequestRecord;
        }>(
          `/org/subscription-requests/${encodeURIComponent(currentReq.id)}/submit`,
          {
            termsAccepted: true,
            accuracyDeclared: true,
          },
        );
        currentReq = submittedRes.data.request;
        setLatestSubmitted(currentReq);
        setEditingDraftId(null);
        setBankRef('');
        setNotes('');
        setTermsAccepted(false);
        setAccuracyDeclared(false);
        setExistingReceiptName(null);
        setNotice(
          `Request ${currentReq.requestReference} submitted directly to Super Admin for manual bank payment verification. Your subscription remains unchanged until Super Admin confirms payment.`,
        );
        onSubmitted?.(currentReq);
      } else {
        setNotice(
          `Draft ${currentReq.requestReference} saved. You can attach your receipt and submit when ready.`,
        );
      }

      await loadData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to save subscription request.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadPdf = async (reqRecord: SubscriptionRequestRecord) => {
    setError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/subscription-requests/${encodeURIComponent(reqRecord.id)}/pdf`,
      );
      triggerBlobDownload(
        blob,
        fileName || `${reqRecord.requestReference}.pdf`,
      );
      setNotice(`Downloaded PDF copy ${reqRecord.requestReference}.pdf.`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to download request PDF.',
      );
    }
  };

  const handleSharePdf = async (reqRecord: SubscriptionRequestRecord) => {
    setError(null);
    try {
      const { blob } = await apiClient.downloadBlob(
        `/org/subscription-requests/${encodeURIComponent(reqRecord.id)}/pdf`,
      );
      const pdfFile = new File(
        [blob],
        `${reqRecord.requestReference}.pdf`,
        { type: 'application/pdf' },
      );
      if (
        typeof navigator !== 'undefined' &&
        navigator.share &&
        (!navigator.canShare || navigator.canShare({ files: [pdfFile] }))
      ) {
        await navigator.share({
          title: `M2 Report Subscription Request ${reqRecord.requestReference}`,
          text: `Subscription ${
            reqRecord.requestType === 'SUBSCRIBE'
              ? 'Activation'
              : reqRecord.requestType === 'CHANGE_PLAN'
                ? 'Change Plan'
                : 'Renewal'
          } Request for ${reqRecord.organizationName} (${reqRecord.organizationUid}).`,
          files: [pdfFile],
        });
        setNotice(`Shared ${reqRecord.requestReference}.pdf.`);
      } else {
        triggerBlobDownload(blob, `${reqRecord.requestReference}.pdf`);
        setNotice(
          `Direct sharing is not supported in this browser; ${reqRecord.requestReference}.pdf has been saved to your device so you can share it.`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setError(
        err instanceof Error ? err.message : 'Unable to share request PDF.',
      );
    }
  };

  const handleDownloadReceipt = async (
    reqRecord: SubscriptionRequestRecord,
  ) => {
    setError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/subscription-requests/${encodeURIComponent(reqRecord.id)}/receipt`,
      );
      triggerBlobDownload(
        blob,
        reqRecord.receiptFileName || fileName || 'payment-receipt',
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to download payment receipt.',
      );
    }
  };

  if (loading && !prefill) {
    return (
      <LoadingState
        label="Loading subscription request form..."
        rows={4}
      />
    );
  }

  if (!prefill) {
    return (
      <ErrorState
        title="Subscription Request Unavailable"
        message={error ?? 'Select an active organization workspace first.'}
        onRetry={() => void loadData()}
      />
    );
  }

  const activeBankAccountForDisplay =
    editingDraftMeta?.paymentAccountSnapshot ??
    prefill.activePaymentAccount ??
    null;
  const isPaymentAccountMissing = !activeBankAccountForDisplay;
  const onboarding = prefill.onboarding;

  return (
    <div className="space-y-6">
      {/* Onboarding 10+5 Day Subscription Deadline Banner */}
      {onboarding?.applies && onboarding.status !== 'COMPLETED' ? (
        <div
          className={`rounded-xl border-[1.5px] p-4 text-xs space-y-1 ${
            onboarding.status === 'SUBSCRIPTION_REQUIRED'
              ? 'border-red-300 bg-red-50 text-red-950'
              : onboarding.status === 'RESTRICTED_NOTIFICATION_PERIOD'
                ? 'border-orange-400 bg-orange-50 text-orange-950'
                : 'border-blue-300 bg-blue-50 text-blue-950'
          }`}
        >
          <p className="font-bold">
            {onboarding.status === 'SUBSCRIPTION_REQUIRED'
              ? 'Subscription Required — 15-Day Onboarding Period Ended'
              : onboarding.status === 'RESTRICTED_NOTIFICATION_PERIOD'
                ? `Restricted Notification Period — ${onboarding.daysRemainingInRestricted} Day${onboarding.daysRemainingInRestricted === 1 ? '' : 's'} Remaining`
                : `New Organization Subscription Deadline — ${onboarding.daysRemainingInInitial} Day${onboarding.daysRemainingInInitial === 1 ? '' : 's'} Remaining`}
          </p>
          <p className="leading-relaxed">
            Initial 10-day deadline:{' '}
            <strong>
              {formatDisplayDate(onboarding.subscriptionCompletionDeadline)}
            </strong>
            {onboarding.finalRestrictionAt
              ? ` · Final deadline (after +5-day restricted notice): ${formatDisplayDate(onboarding.finalRestrictionAt)}`
              : ''}
            . Drafts and rejected requests do not stop this deadline. Submit a
            completed request with bank transfer proof for Super Admin review.
          </p>
        </div>
      ) : null}

      {/* Manual verification notice */}
      <div className="rounded-xl border-[1.5px] border-amber-400 bg-amber-50 p-4 flex items-start gap-3">
        <ShieldCheck
          className="w-5 h-5 text-amber-800 shrink-0 mt-0.5"
          aria-hidden="true"
        />
        <div className="text-xs text-amber-950 space-y-1">
          <p className="font-bold">
            Manual Bank Payment &amp; Super Admin Verification Required
          </p>
          <p className="leading-relaxed">
            Submitting this request delivers your payment reference and receipt
            directly to Super Admin. Subscriptions are <strong>never</strong>{' '}
            activated, renewed, or changed automatically — Super Admin verifies
            your bank transfer manually first. Never enter your Organization
            Password in this form.
          </p>
        </div>
      </div>

      {/* Active Super Admin Bank Account Details (displayed BEFORE payment form) */}
      <PaymentAccountCard
        account={activeBankAccountForDisplay}
        requestedPlanName={
          selectedTier && selectedSlot
            ? `${selectedTier.name} — ${selectedSlot.durationLabel}`
            : selectedTier?.name
        }
        requestedDurationLabel={selectedSlot?.durationLabel}
        configuredPriceCents={selectedSlot?.plan?.priceCents ?? null}
        configuredCurrency={selectedSlot?.plan?.currency ?? null}
        paymentReference={
          latestSubmitted?.paymentReference ??
          editingDraftMeta?.paymentReference ??
          null
        }
      />

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-3">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="underline font-semibold cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {/* Latest submitted confirmation card */}
      {latestSubmitted ? (
        <section className="m2-blue-card rounded-2xl border-[1.5px] border-emerald-400 bg-emerald-50/70 p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <CheckCircle2
                className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div>
                <h2 className="text-sm font-bold text-emerald-950">
                  Request Submitted to Super Admin
                </h2>
                <p className="text-xs text-emerald-900 mt-0.5">
                  Reference:{' '}
                  <strong className="font-mono">
                    {latestSubmitted.requestReference}
                  </strong>{' '}
                  · Status:{' '}
                  <strong className="font-mono">{latestSubmitted.status}</strong>
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleDownloadPdf(latestSubmitted)}
                className="min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg bg-white border border-emerald-300 text-emerald-950 hover:bg-emerald-100 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Download PDF
              </button>
              <button
                type="button"
                onClick={() => void handleSharePdf(latestSubmitted)}
                className="min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg bg-white border border-emerald-300 text-emerald-950 hover:bg-emerald-100 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
                Share PDF
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg bg-white border border-emerald-300 text-emerald-950 hover:bg-emerald-100 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                Print
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {/* Main Request Form */}
      <form
        onSubmit={(e) => void handleSaveOrSubmit(true, e)}
        className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden"
      >
        <div className="m2-gradient-section-header px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              M2 REPORT — SUBSCRIPTION{' '}
              {requestType === 'SUBSCRIBE'
                ? 'ACTIVATION'
                : requestType === 'CHANGE_PLAN'
                  ? 'CHANGE PLAN'
                  : 'RENEWAL'}{' '}
              REQUEST
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {editingDraftId
                ? 'Editing saved draft. Complete payment evidence and submit to Super Admin.'
                : 'Complete the form below and attach your bank transfer receipt.'}
            </p>
          </div>
          {editingDraftId ? (
            <button
              type="button"
              onClick={resetForm}
              className="min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Start New Request
            </button>
          ) : null}
        </div>

        <div className="p-5 sm:p-6 space-y-6">
          {/* Request Type Toggle */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setRequestType('SUBSCRIBE')}
              className={`min-h-[40px] px-4 py-2 text-xs font-bold rounded-lg border cursor-pointer ${
                requestType === 'SUBSCRIBE'
                  ? 'bg-[var(--m2-accent-solid)] text-white border-transparent'
                  : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              Subscribe (New Organization)
            </button>
            <button
              type="button"
              onClick={() => setRequestType('RENEWAL')}
              className={`min-h-[40px] px-4 py-2 text-xs font-bold rounded-lg border cursor-pointer ${
                requestType === 'RENEWAL'
                  ? 'bg-[var(--m2-accent-solid)] text-white border-transparent'
                  : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              Renew Current Subscription
            </button>
            <button
              type="button"
              onClick={() => setRequestType('CHANGE_PLAN')}
              className={`min-h-[40px] px-4 py-2 text-xs font-bold rounded-lg border cursor-pointer ${
                requestType === 'CHANGE_PLAN'
                  ? 'bg-[var(--m2-accent-solid)] text-white border-transparent'
                  : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              Change Plan / Upgrade / Downgrade
            </button>
          </div>

          {/* 1. Organization Info (trusted read-only UID & name, NO password) */}
          <fieldset className="space-y-3 border-t border-slate-200 pt-4">
            <legend className="text-xs font-bold uppercase tracking-wide text-slate-600 pr-2">
              1. Organization Details (Verified)
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Organization Name
                </label>
                <input
                  type="text"
                  readOnly
                  value={prefill.organization.name}
                  className="w-full min-h-[40px] px-3 py-2 text-sm bg-slate-100 border border-slate-300 rounded-lg text-slate-700"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Organization UID (Immutable)
                </label>
                <input
                  type="text"
                  readOnly
                  value={prefill.organization.orgUid}
                  className="w-full min-h-[40px] px-3 py-2 text-sm font-mono bg-slate-100 border border-slate-300 rounded-lg text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Contact Email
                </label>
                <input
                  type="email"
                  value={orgEmail}
                  onChange={(e) => setOrgEmail(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Contact Phone
                </label>
                <input
                  type="text"
                  value={orgPhone}
                  onChange={(e) => setOrgPhone(e.target.value)}
                  placeholder="+234..."
                  className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          </fieldset>

          {/* 2. Current Subscription Snapshot */}
          <fieldset className="space-y-3 border-t border-slate-200 pt-4">
            <legend className="text-xs font-bold uppercase tracking-wide text-slate-600 pr-2">
              2. Current Subscription
            </legend>
            {prefill.currentSubscription ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-xl p-4">
                <div>
                  <p className="text-slate-500">Current Plan</p>
                  <p className="font-bold text-slate-900 mt-0.5">
                    {prefill.currentSubscription.planName}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Status</p>
                  <p className="font-bold text-slate-900 mt-0.5">
                    {prefill.currentSubscription.displayStatus.replace(/_/g, ' ')}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Org User Limit</p>
                  <p className="font-bold font-mono text-slate-900 mt-0.5">
                    {prefill.currentSubscription.approvedMaxUsers} users
                  </p>
                  <p className="text-[10px] text-slate-500">
                    Team Admin excluded
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Paid Expiry</p>
                  <p className="font-bold font-mono text-slate-900 mt-0.5">
                    {formatDisplayDate(prefill.currentSubscription.paidExpiresAt)}
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl p-3">
                No previous subscription on record.
              </p>
            )}
          </fieldset>

          {/* 3. Requested Tier & Duration */}
          <fieldset className="space-y-3 border-t border-slate-200 pt-4">
            <legend className="text-xs font-bold uppercase tracking-wide text-slate-600 pr-2">
              3. Requested Subscription Plan
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Subscription Tier *
                </label>
                <select
                  value={requestedTierCode}
                  onChange={(e) =>
                    handleTierChange(e.target.value as OfficialTierCode)
                  }
                  className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                >
                  {prefill.tiers.map((t) => (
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
                  value={selectedSlot?.durationMonths ?? requestedDurationMonths}
                  onChange={(e) => handleDurationChange(Number(e.target.value))}
                  className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                >
                  {(selectedTier?.durations ?? []).map((slot) => (
                    <option key={slot.durationMonths} value={slot.durationMonths}>
                      {slot.durationLabel} — {slot.configured && slot.plan ? slot.plan.maxUsers : slot.defaultMaxUsers} org users
                      {slot.configured && slot.plan
                        ? ` (${formatBillingMoney(
                            slot.plan.priceCents,
                            slot.plan.currency,
                          )})`
                        : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 flex flex-col justify-center">
                <p className="text-[11px] text-slate-500">
                  Configured Rate &amp; User Limit
                </p>
                <p className="text-sm font-bold font-mono text-slate-900">
                  {selectedSlot?.configured && selectedSlot.plan
                    ? `${formatBillingMoney(
                        selectedSlot.plan.priceCents,
                        selectedSlot.plan.currency,
                      )} · ${selectedSlot.plan.maxUsers} org users`
                    : `${selectedSlot?.defaultMaxUsers ?? 0} org users (pricing pending)`}
                </p>
              </div>
            </div>
          </fieldset>

          {/* 4. Bank Payment Details & Receipt Upload */}
          <fieldset className="space-y-4 border-t border-slate-200 pt-4">
            <legend className="text-xs font-bold uppercase tracking-wide text-slate-600 pr-2">
              4. Bank Transfer Payment Details &amp; Receipt
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Currency *
                </label>
                <select
                  value={currency}
                  onChange={(e) =>
                    setCurrency(e.target.value as BillingCurrency)
                  }
                  className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                >
                  <option value="NGN">₦ Naira (NGN)</option>
                  <option value="USD">$ US Dollar (USD)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Amount Paid *
                </label>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={amountMajor}
                  onChange={(e) => setAmountMajor(e.target.value)}
                  placeholder="e.g. 50000.00"
                  className="w-full min-h-[40px] px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Bank Transaction Reference *
                </label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={bankRef}
                  onChange={(e) => setBankRef(e.target.value)}
                  placeholder="e.g. NIP-20261220-001234"
                  className="w-full min-h-[40px] px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Payment Date *
                </label>
                <input
                  type="date"
                  required
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">
                Payment Evidence / Bank Receipt (PDF, PNG, JPG, JPEG, WEBP — max 10 MB) *
              </label>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp"
                onChange={handleReceiptSelected}
                className="hidden"
              />
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 inline-flex items-center gap-2 cursor-pointer"
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {receiptFile || existingReceiptName
                      ? 'Replace Receipt File'
                      : 'Upload Payment Receipt'}
                  </span>
                </button>
                {receiptFile ? (
                  <span className="text-xs font-mono text-emerald-800">
                    Selected: {receiptFile.name} (
                    {(receiptFile.size / 1024).toFixed(1)} KB)
                  </span>
                ) : existingReceiptName ? (
                  <span className="text-xs font-mono text-blue-800">
                    Attached: {existingReceiptName}
                  </span>
                ) : (
                  <span className="text-xs text-slate-500">
                    No file attached yet. Stored privately for Super Admin review only.
                  </span>
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Additional Notes (Optional — never include passwords)
              </label>
              <textarea
                rows={2}
                maxLength={1000}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Any helpful bank transfer details (depositor name, branch, etc.)"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg resize-none"
              />
            </div>
          </fieldset>

          {/* 5. Declarations */}
          <fieldset className="space-y-2.5 border-t border-slate-200 pt-4 text-xs text-slate-800">
            <legend className="text-xs font-bold uppercase tracking-wide text-slate-600 pr-2">
              5. Declaration
            </legend>
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I accept the M2 Report Terms &amp; Conditions and acknowledge that
                subscription renewal or plan changes take effect only after Super
                Admin manually verifies the bank payment.
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={accuracyDeclared}
                onChange={(e) => setAccuracyDeclared(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I confirm that the bank transaction reference, amount paid, and
                uploaded receipt are accurate and authentic.
              </span>
            </label>
          </fieldset>

          {/* Actions */}
          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200">
            <button
              type="submit"
              disabled={submitting || isPaymentAccountMissing}
              className="m2-tactile-btn min-h-[44px] px-5 py-2.5 text-sm font-semibold rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {submitting
                ? 'Submitting...'
                : 'Submit Request to Super Admin'}
            </button>
            <button
              type="button"
              disabled={submitting || isPaymentAccountMissing}
              onClick={() => void handleSaveOrSubmit(false)}
              className="min-h-[44px] px-4 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              Save Draft
            </button>
            {isPaymentAccountMissing ? (
              <span className="text-xs font-medium text-amber-800">
                Submission blocked until Super Admin activates a bank payment account.
              </span>
            ) : null}
          </div>
        </div>
      </form>

      {/* Request History */}
      <section className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden">
        <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">
            Submitted Subscription Requests
          </h3>
          <span className="text-xs font-mono text-slate-600 tabular-nums">
            {history.length} total
          </span>
        </div>

        {history.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">
            No renewal or plan change requests submitted yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <tr>
                  <th className="px-4 py-3">Reference</th>
                  <th className="px-4 py-3">Type / Plan</th>
                  <th className="px-4 py-3">Amount &amp; Bank Ref</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((item) => (
                  <tr key={item.id} className="align-top">
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                      <div>{item.requestReference}</div>
                      <div className="text-[11px] font-sans font-normal text-slate-500">
                        {formatDisplayDate(item.submittedAt ?? item.createdAt)}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">
                        {item.requestType === 'SUBSCRIBE'
                          ? 'New Subscription'
                          : item.requestType === 'CHANGE_PLAN'
                            ? 'Change Plan'
                            : 'Renewal'}
                      </div>
                      <div className="text-slate-600">
                        {item.requestedPlanName} · {item.requestedMaxUsers} org
                        users
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono">
                      <div className="font-semibold text-slate-900">
                        {formatBillingMoney(item.amountPaidCents, item.currency)}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Bank Ref: {item.bankTransactionReference}
                      </div>
                      {item.paymentReference ? (
                        <div className="text-[11px] text-blue-800">
                          M2 Ref: {item.paymentReference}
                        </div>
                      ) : null}
                      {item.paymentAccountSnapshot ? (
                        <div className="text-[10px] font-sans text-slate-500 mt-0.5">
                          {item.paymentAccountSnapshot.bankName} ·{' '}
                          {item.paymentAccountSnapshot.accountNumber}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-bold font-mono ${statusBadgeClass(
                          item.status,
                        )}`}
                      >
                        {item.status.replace(/_/g, ' ')}
                      </span>
                      {item.rejectionReason ? (
                        <p className="text-[11px] text-red-700 mt-1 max-w-[200px]">
                          {item.rejectionReason}
                        </p>
                      ) : null}
                      {item.paymentVerificationNotes ? (
                        <p className="text-[11px] text-slate-600 mt-1 max-w-[200px]">
                          Note: {item.paymentVerificationNotes}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                      {item.status === 'DRAFT' ? (
                        <button
                          type="button"
                          onClick={() => loadDraftIntoForm(item)}
                          className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
                        >
                          Edit Draft
                        </button>
                      ) : null}
                      {item.status === 'REJECTED' ? (
                        <button
                          type="button"
                          onClick={() => prefillForResubmit(item)}
                          className="text-xs font-semibold text-amber-800 hover:underline cursor-pointer"
                        >
                          Resubmit
                        </button>
                      ) : null}
                      {item.receiptFileId ? (
                        <button
                          type="button"
                          onClick={() => void handleDownloadReceipt(item)}
                          className="text-xs font-medium text-slate-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <FileText className="w-3 h-3" aria-hidden="true" />
                          Receipt
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void handleDownloadPdf(item)}
                        className="text-xs font-semibold text-blue-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3 h-3" aria-hidden="true" />
                        PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSharePdf(item)}
                        className="text-xs font-medium text-slate-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Share2 className="w-3 h-3" aria-hidden="true" />
                        Share
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
