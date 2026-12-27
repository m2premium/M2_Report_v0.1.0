import {
  AlertTriangle,
  ArrowLeftRight,
  Building2,
  ClipboardList,
  CreditCard,
  Download,
  FileText,
  Lock,
  LogOut,
  Mail,
  MessageSquare,
  Phone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { formatBillingMoney } from '../../shared/config/currency.ts';
import type {
  ActivePaymentAccountView,
  OnboardingSubscriptionSummary,
  SubscriptionRecoveryPortalStatus,
  SubscriptionRequestRecord,
  SubscriptionRequestType,
} from '../../shared/types/subscriptionRequest.ts';
import type { OfficialTierCatalogEntry } from '../../shared/types/tenant.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import { AppRefreshButton } from './AppRefreshButton.tsx';
import { PaymentAccountCard } from './PaymentAccountCard.tsx';
import { RecoverySupportChat } from './RecoverySupportChat.tsx';
import { EmptyState, ErrorState, LoadingState } from './StateViews.tsx';
import { SubscriptionRequestForm } from './SubscriptionRequestForm.tsx';

type PortalTab = 'renew' | 'change_plan' | 'bank' | 'chat' | 'history';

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

function requestStatusBadge(status: string): string {
  switch (status) {
    case 'COMPLETED':
    case 'APPROVED':
      return 'bg-emerald-100 text-emerald-900 border-emerald-200';
    case 'PAYMENT_VERIFIED':
      return 'bg-blue-100 text-blue-900 border-blue-200';
    case 'SUBMITTED':
    case 'UNDER_REVIEW':
      return 'bg-amber-100 text-amber-900 border-amber-200';
    case 'REJECTED':
      return 'bg-red-100 text-red-900 border-red-200';
    default:
      return 'bg-slate-100 text-slate-800 border-slate-200';
  }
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

export function SubscriptionRecoveryPortal({
  recovery,
  onboarding,
  activePaymentAccount,
  tiers,
  onRefresh,
}: {
  recovery?: SubscriptionRecoveryPortalStatus | null;
  onboarding?: OnboardingSubscriptionSummary | null;
  activePaymentAccount?: ActivePaymentAccountView | null;
  tiers?: readonly OfficialTierCatalogEntry[];
  onRefresh: () => void;
}) {
  const { apiClient, signOutUser, principal, activeOrganizationId } = usePlatform();

  const resolvedOnboarding = recovery?.onboarding ?? onboarding ?? null;
  const resolvedBank =
    recovery?.activePaymentAccount ?? activePaymentAccount ?? null;
  const resolvedTiers = recovery?.tiers ?? tiers ?? [];
  const blockReason = recovery?.blockReason ?? 'ONBOARDING_INCOMPLETE';

  const defaultRequestType: SubscriptionRequestType =
    blockReason === 'ONBOARDING_INCOMPLETE' && !recovery?.subscription
      ? 'SUBSCRIBE'
      : 'RENEWAL';

  const [activeTab, setActiveTab] = useState<PortalTab>('renew');
  const [requests, setRequests] = useState<SubscriptionRequestRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!activeOrganizationId) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await apiClient.get<{ items: SubscriptionRequestRecord[] }>(
        '/org/subscription-requests',
      );
      setRequests(res.data.items ?? []);
    } catch (err) {
      setHistoryError(
        err instanceof Error
          ? err.message
          : 'Unable to load previous subscription requests.',
      );
    } finally {
      setHistoryLoading(false);
    }
  }, [apiClient, activeOrganizationId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  // Periodically check status so dashboard restores automatically after Super Admin approval
  useEffect(() => {
    const timer = window.setInterval(() => {
      onRefresh();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [onRefresh]);

  const handleManualCheck = async () => {
    setChecking(true);
    try {
      onRefresh();
      await loadHistory();
    } finally {
      window.setTimeout(() => setChecking(false), 400);
    }
  };

  const handleDownloadPdf = async (reqItem: SubscriptionRequestRecord) => {
    setDownloadingId(`pdf-${reqItem.id}`);
    setHistoryError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/subscription-requests/${encodeURIComponent(reqItem.id)}/pdf`,
      );
      triggerBlobDownload(blob, fileName || `${reqItem.requestReference}.pdf`);
    } catch (err) {
      setHistoryError(
        err instanceof Error ? err.message : 'Unable to download request PDF.',
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDownloadReceipt = async (reqItem: SubscriptionRequestRecord) => {
    setDownloadingId(`rcpt-${reqItem.id}`);
    setHistoryError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/subscription-requests/${encodeURIComponent(reqItem.id)}/receipt`,
      );
      triggerBlobDownload(
        blob,
        fileName || reqItem.receiptFileName || `${reqItem.requestReference}-receipt`,
      );
    } catch (err) {
      setHistoryError(
        err instanceof Error ? err.message : 'Unable to download payment receipt.',
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const statusLabel =
    blockReason === 'SUBSCRIPTION_SUSPENDED'
      ? 'SUSPENDED / PAYMENT REQUIRED'
      : blockReason === 'SUBSCRIPTION_EXPIRED'
        ? 'EXPIRED / PAYMENT REQUIRED'
        : 'SUBSCRIPTION REQUIRED';

  const deadlineTitle =
    blockReason === 'ONBOARDING_INCOMPLETE'
      ? 'Onboarding Completion Deadline'
      : 'Grace Period Status';

  const deadlineDetail =
    blockReason === 'ONBOARDING_INCOMPLETE'
      ? `Initial 10-day deadline: ${formatDisplayDate(
          resolvedOnboarding?.subscriptionCompletionDeadline,
        )} · Final 15-day cutoff: ${formatDisplayDate(
          resolvedOnboarding?.finalRestrictionAt,
        )}`
      : recovery?.subscription?.graceExpiresAt
        ? `${recovery.subscription.gracePeriodDays}-day grace ended ${formatDisplayDate(
            recovery.subscription.graceExpiresAt,
          )}`
        : 'No active grace period remaining';

  const orgName =
    recovery?.organization.name ||
    principal?.displayName ||
    'Your Organization';
  const orgUid = recovery?.organization.orgUid || '—';
  const planName = recovery?.subscription?.planName || 'No Active Plan';
  const expiryDate = formatDisplayDate(recovery?.subscription?.paidExpiresAt);

  const pendingCount = requests.filter((r) =>
    ['SUBMITTED', 'UNDER_REVIEW', 'PAYMENT_VERIFIED', 'APPROVED'].includes(
      r.status,
    ),
  ).length;

  return (
    <div
      data-role-theme="org_admin"
      className="min-h-screen bg-slate-100 text-slate-900"
    >
      {/* Top Recovery Portal Branding Bar (Permanent Team Admin Teal) */}
      <header
        data-role-header="org_admin"
        className="border-b-[1.5px] shadow-xs"
      >
        <div className="mx-auto max-w-6xl px-4 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
            <div
              data-role-header-pill="true"
              className="flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-xl shrink-0"
            >
              <ShieldAlert className="h-5 w-5 sm:h-6 sm:w-6 text-white" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-white">
                  M2 REPORT
                </span>
                <span
                  data-role-header-pill="true"
                  className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider"
                >
                  TEAM ADMIN
                </span>
                <span
                  data-m2-status="restricted"
                  className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-red-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-red-800"
                >
                  <Lock className="h-3 w-3" />
                  ACCESS RESTRICTED
                </span>
              </div>
              <h1 className="text-base sm:text-xl font-bold tracking-tight text-white leading-snug mt-0.5">
                M2 Subscription Recovery Portal
              </h1>
              <p className="text-xs text-white/90 break-words">
                Signed in as{' '}
                <span className="font-semibold text-white">
                  {principal?.email}
                </span>{' '}
                · Team Admin recovery workspace
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={checking}
              onClick={() => void handleManualCheck()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3.5 text-xs font-semibold disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`}
              />
              Check Status
            </button>
            <button
              type="button"
              onClick={() => void signOutUser()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3.5 text-xs font-semibold cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6">
        {/* Clear ACCESS RESTRICTED notice banner */}
        <section
          role="alert"
          className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 sm:p-5 flex items-start gap-3"
        >
          <AlertTriangle className="h-6 w-6 shrink-0 text-amber-700 mt-0.5" />
          <div className="space-y-1.5 text-xs sm:text-sm text-amber-950">
            <p className="font-bold">
              ACCESS RESTRICTED — {statusLabel}
            </p>
            <p className="leading-relaxed text-amber-900">
              {blockReason === 'ONBOARDING_INCOMPLETE'
                ? 'Your organization has passed the 15-day new-organization subscription completion period. Normal Team Admin dashboard controls are paused until Super Admin verifies your bank payment and activates your subscription.'
                : blockReason === 'SUBSCRIPTION_SUSPENDED'
                  ? 'Your organization subscription is currently suspended. Normal Team Admin dashboard controls are paused until Super Admin verifies payment and restores your subscription.'
                  : 'Your organization subscription and free grace period have expired. Normal Team Admin dashboard controls are paused until Super Admin verifies your bank payment and renews your subscription.'}
            </p>
            <p className="text-xs font-medium text-amber-950 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0" />
              Your Team Admin login stays active for recovery. Organization
              Users continue working normally with zero interruption, and all
              organization data and history remain safe.
            </p>
          </div>
        </section>

        {/* Organization & Subscription Status Summary */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Organization
            </p>
            <p className="text-sm font-bold text-slate-950 truncate">{orgName}</p>
            <p className="text-xs font-mono text-blue-900">UID: {orgUid}</p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Current Subscription Plan
            </p>
            <p className="text-sm font-bold text-slate-950 truncate">
              {planName}
            </p>
            <p className="text-xs text-slate-600 tabular-nums">
              {recovery?.subscription
                ? `Limit: ${recovery.subscription.approvedMaxUsers} users (Admin excluded)`
                : 'Select a plan below to activate'}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Status &amp; Expiry Date
            </p>
            <p className="text-xs font-bold text-red-800">{statusLabel}</p>
            <p className="text-xs text-slate-600 tabular-nums">
              Expiry: {expiryDate}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              {deadlineTitle}
            </p>
            <p className="text-xs font-semibold text-slate-900 leading-snug">
              {deadlineDetail}
            </p>
            <p className="text-[11px] text-slate-500 tabular-nums">
              Pending requests: {pendingCount}
            </p>
          </div>
        </section>

        {/* Recovery Portal Action Bar */}
        <nav
          aria-label="Subscription recovery actions"
          className="flex flex-wrap gap-2 rounded-xl border border-slate-200 bg-white p-2.5"
        >
          <button
            type="button"
            onClick={() => setActiveTab('renew')}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-3.5 text-xs font-semibold cursor-pointer ${
              activeTab === 'renew'
                ? 'bg-blue-900 text-white'
                : 'border border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100'
            }`}
          >
            <CreditCard className="h-4 w-4" />
            {defaultRequestType === 'SUBSCRIBE'
              ? 'Subscribe & Request Form'
              : 'Renew Subscription'}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('change_plan')}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-3.5 text-xs font-semibold cursor-pointer ${
              activeTab === 'change_plan'
                ? 'bg-blue-900 text-white'
                : 'border border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100'
            }`}
          >
            <ArrowLeftRight className="h-4 w-4" />
            Change Plan
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('bank')}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-3.5 text-xs font-semibold cursor-pointer ${
              activeTab === 'bank'
                ? 'bg-blue-900 text-white'
                : 'border border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100'
            }`}
          >
            <Building2 className="h-4 w-4" />
            View Bank Details
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-3.5 text-xs font-semibold cursor-pointer ${
              activeTab === 'chat'
                ? 'bg-blue-900 text-white'
                : 'border border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100'
            }`}
          >
            <MessageSquare className="h-4 w-4" />
            Chat with Super Admin
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('history');
              void loadHistory();
            }}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg px-3.5 text-xs font-semibold cursor-pointer ${
              activeTab === 'history'
                ? 'bg-blue-900 text-white'
                : 'border border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100'
            }`}
          >
            <ClipboardList className="h-4 w-4" />
            Submission Status &amp; Downloads ({requests.length})
          </button>
        </nav>

        {/* Active Panel Content */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
          {activeTab === 'renew' ? (
            <SubscriptionRequestForm
              key="recovery-renew"
              initialRequestType={defaultRequestType}
              onSubmitted={() => {
                void loadHistory();
                onRefresh();
              }}
            />
          ) : activeTab === 'change_plan' ? (
            <SubscriptionRequestForm
              key="recovery-change-plan"
              initialRequestType="CHANGE_PLAN"
              onSubmitted={() => {
                void loadHistory();
                onRefresh();
              }}
            />
          ) : activeTab === 'bank' ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-950">
                    Active Super Admin Bank Payment Details
                  </h2>
                  <p className="text-xs text-slate-600">
                    Read-only payment instructions configured by Super Admin.
                    Make your bank transfer, then open the Subscription Request
                    Form to upload your receipt for manual verification.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('renew')}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-900 px-3.5 text-xs font-semibold text-white hover:bg-blue-950 cursor-pointer"
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  Open Subscription Request Form
                </button>
              </div>

              <PaymentAccountCard
                account={resolvedBank}
                paymentReference={orgUid !== '—' ? `M2-${orgUid}` : undefined}
              />

              {resolvedTiers.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-slate-900">
                    Official Subscription Plans
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {resolvedTiers.map((tier) => (
                      <div
                        key={tier.tierCode}
                        className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5"
                      >
                        <div>
                          <p className="text-sm font-bold text-slate-900">
                            {tier.name}
                          </p>
                          <p className="text-[11px] text-slate-600">
                            {tier.tagline}
                          </p>
                        </div>
                        <div className="space-y-2">
                          {tier.durations.map((slot) => (
                            <div
                              key={slot.durationMonths}
                              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs space-y-0.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-slate-900">
                                  {slot.durationLabel}
                                </span>
                                <span className="font-bold text-blue-900 tabular-nums">
                                  {slot.configured && slot.plan
                                    ? formatBillingMoney(
                                        slot.plan.priceCents,
                                        slot.plan.currency,
                                      )
                                    : 'Contact Support'}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500">
                                Up to {slot.plan?.maxUsers ?? slot.defaultMaxUsers}{' '}
                                users (Team Admin excluded)
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : activeTab === 'chat' ? (
            <RecoverySupportChat
              chatAvailable={recovery?.chatAvailable ?? true}
              supportFallback={
                recovery?.supportFallback ?? {
                  available: false,
                  email: null,
                  phone: null,
                  instructions: null,
                }
              }
              organizationName={orgName}
              organizationUid={orgUid}
            />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-950">
                    Submission Status &amp; Previous Requests
                  </h2>
                  <p className="text-xs text-slate-600">
                    Track Super Admin verification status and download PDF
                    copies or private bank receipts for your organization&apos;s
                    previous requests.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadHistory()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh Requests
                </button>
              </div>

              {historyError ? (
                <ErrorState
                  message={historyError}
                  onRetry={() => void loadHistory()}
                />
              ) : null}

              {historyLoading ? (
                <LoadingState
                  label="Loading previous subscription requests..."
                  rows={3}
                />
              ) : requests.length === 0 ? (
                <EmptyState
                  title="No subscription requests submitted yet"
                  description="Submit a Renewal or Change Plan request with your bank payment receipt to start Super Admin review."
                />
              ) : (
                <div className="space-y-3">
                  {requests.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
                    >
                      <div className="space-y-1 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-slate-950">
                            {item.requestReference}
                          </span>
                          <span
                            className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase ${requestStatusBadge(
                              item.status,
                            )}`}
                          >
                            {item.status.replace(/_/g, ' ')}
                          </span>
                          <span className="rounded-md bg-blue-100 px-2 py-0.5 text-[10px] font-semibold text-blue-900">
                            {item.requestType.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <p className="font-semibold text-slate-900">
                          {item.requestedPlanName} ·{' '}
                          {item.requestedDurationMonths} month
                          {item.requestedDurationMonths === 1 ? '' : 's'} ·{' '}
                          <span className="tabular-nums">
                            {formatBillingMoney(
                              item.amountPaidCents,
                              item.currency,
                            )}
                          </span>
                        </p>
                        <p className="text-[11px] text-slate-600">
                          Ref: {item.bankTransactionReference} · Submitted:{' '}
                          {formatDisplayDate(item.submittedAt ?? item.createdAt)}{' '}
                          · Verification: {item.paymentVerificationStatus}
                        </p>
                        {item.rejectionReason ? (
                          <p className="text-[11px] font-medium text-red-700">
                            Rejection reason: {item.rejectionReason}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={downloadingId === `pdf-${item.id}`}
                          onClick={() => void handleDownloadPdf(item)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3 text-xs font-semibold text-blue-900 hover:bg-blue-50 disabled:opacity-50 cursor-pointer"
                        >
                          <Download className="h-3.5 w-3.5" />
                          {downloadingId === `pdf-${item.id}`
                            ? 'Downloading...'
                            : 'Download PDF'}
                        </button>
                        {item.receiptFileId ? (
                          <button
                            type="button"
                            disabled={downloadingId === `rcpt-${item.id}`}
                            onClick={() => void handleDownloadReceipt(item)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                          >
                            <FileText className="h-3.5 w-3.5" />
                            Receipt
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Footer Support Information */}
        <footer className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
          <span>
            Submitted forms and receipts are reviewed manually by an authorized
            Super Admin and never activate automatically.
          </span>
          <div className="flex flex-wrap items-center gap-3">
            {recovery?.supportFallback?.email ? (
              <span className="inline-flex items-center gap-1 font-medium text-slate-800">
                <Mail className="h-3.5 w-3.5 text-blue-800" />
                {recovery.supportFallback.email}
              </span>
            ) : null}
            {recovery?.supportFallback?.phone ? (
              <span className="inline-flex items-center gap-1 font-medium text-slate-800">
                <Phone className="h-3.5 w-3.5 text-blue-800" />
                {recovery.supportFallback.phone}
              </span>
            ) : null}
            <AppRefreshButton
              label="Refresh App"
              onBeforeReload={onRefresh}
            />
          </div>
        </footer>
      </main>
    </div>
  );
}
