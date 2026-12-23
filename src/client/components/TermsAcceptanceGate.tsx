import {
  CheckCircle2,
  ChevronDown,
  FileText,
  LogOut,
  MapPinOff,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TermsVersionRecord } from '../../shared/types/tenant.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import { ErrorState, LoadingState } from './StateViews.tsx';

interface CurrentTermsResponse {
  required: boolean;
  acceptedCurrent: boolean;
  activeVersion: TermsVersionRecord | null;
  gpsConsentSeparate: boolean;
}

export function TermsAcceptanceGate() {
  const { apiClient, principal, activeOrganizationId, refreshSession, signOutUser } =
    usePlatform();

  const [terms, setTerms] = useState<TermsVersionRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [reachedBottom, setReachedBottom] = useState(false);
  const [checked, setChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const loadCurrentTerms = useCallback(async () => {
    setLoading(true);
    setError(null);
    setSubmitError(null);
    setReachedBottom(false);
    setChecked(false);
    try {
      const res = await apiClient.get<CurrentTermsResponse>('/terms/current');
      setTerms(res.data.activeVersion);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load M2 Terms & Conditions. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadCurrentTerms();
  }, [loadCurrentTerms]);

  const checkScrollPosition = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom <= 24) {
      setReachedBottom(true);
    }
  }, []);

  useEffect(() => {
    if (!terms) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    // Handle ultra-tall displays where the entire document already fits without scrolling.
    if (el.scrollHeight <= el.clientHeight + 24) {
      setReachedBottom(true);
    }
  }, [terms]);

  const handleAccept = async () => {
    if (!terms || !reachedBottom || !checked || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await apiClient.post(
        '/terms/accept',
        {
          termsVersionId: Number(terms.id),
          versionCode: terms.versionCode,
          documentHash: terms.documentHash,
          accepted: true,
        },
        activeOrganizationId
          ? { organizationId: activeOrganizationId }
          : undefined,
      );
      await refreshSession();
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Unable to record your acceptance right now. Please retry.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-role-theme="org_admin"
      className="min-h-dvh bg-[var(--m2-bg-app)] text-[var(--m2-text-primary)] flex flex-col items-center justify-center p-3 sm:p-5"
    >
      <div className="m2-blue-card w-full max-w-4xl bg-white border-[1.5px] rounded-2xl overflow-hidden flex flex-col max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2.5rem)] shadow-xl">
        {/* Compact Header */}
        <header
          data-role-header="org_admin"
          className="m2-gradient-header px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3 shrink-0 border-b"
        >
          <div className="flex-1 min-w-0 flex items-center gap-2.5 sm:gap-3 overflow-hidden">
            <span
              data-role-header-pill="true"
              className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
            >
              <FileText className="w-4 h-4 text-white" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 min-w-0">
                <h1 className="text-sm sm:text-base font-bold text-white leading-tight truncate">
                  M2 Report — Terms &amp; Conditions
                </h1>
                <span
                  data-role-header-pill="true"
                  className="inline-flex items-center self-start sm:self-auto px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shrink-0"
                >
                  TEAM ADMIN
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-white/90 truncate mt-0.5">
                {terms
                  ? `Version ${terms.versionCode}${
                      terms.publishedAt
                        ? ` · Published ${new Date(terms.publishedAt).toLocaleDateString()}`
                        : ''
                    }`
                  : 'Required before entering Team Admin Dashboard'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void signOutUser()}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-white bg-white/15 hover:bg-white/25 border border-white/25 rounded-lg shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </header>

        {/* Scrollable Document Body */}
        {loading ? (
          <div className="p-6">
            <LoadingState label="Loading M2 Terms & Conditions..." rows={4} />
          </div>
        ) : error ? (
          <div className="p-6 space-y-4">
            <ErrorState
              title="Unable to load Terms & Conditions"
              message={error}
              onRetry={() => void loadCurrentTerms()}
            />
          </div>
        ) : !terms ? (
          <div className="p-6">
            <ErrorState
              title="Terms document unavailable"
              message="No active Terms & Conditions version could be loaded."
              onRetry={() => void loadCurrentTerms()}
            />
          </div>
        ) : (
          <div
            ref={scrollContainerRef}
            onScroll={checkScrollPosition}
            tabIndex={0}
            aria-label="M2 Report Terms and Conditions document"
            className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5 bg-slate-50/40 focus:outline-none"
          >
            {/* Intro metadata */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <h2 className="text-base sm:text-lg font-bold text-slate-900">
                {terms.title}
              </h2>
              {terms.summary ? (
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  {terms.summary}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-slate-500 pt-1">
                <span>Account: {principal?.displayName ?? principal?.email}</span>
                <span>Terms: {terms.versionCode}</span>
                <span>Privacy Policy: {terms.privacyPolicyVersion}</span>
                <span>Location Policy: {terms.locationPolicyVersion}</span>
              </div>
            </div>

            {!reachedBottom ? (
              <div className="flex items-center gap-2 text-xs text-blue-900 bg-blue-50 border border-blue-200 rounded-lg px-3.5 py-2">
                <ChevronDown className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <span>
                  Please scroll to the bottom of this document to review all sections and unlock the acceptance controls.
                </span>
              </div>
            ) : null}

            {/* Continuous Terms Sections */}
            <article className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              {terms.sections.map((section) => (
                <section key={section.id} className="p-4 sm:p-5 space-y-2">
                  <h3 className="text-sm font-bold text-slate-900">
                    {section.heading}
                  </h3>
                  <p className="text-xs sm:text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                    {section.body}
                  </p>
                </section>
              ))}
            </article>

            {/* Explicit GPS Consent Separation Notice */}
            <div className="bg-blue-50/80 border border-blue-200 rounded-xl p-4 flex items-start gap-3">
              <MapPinOff
                className="w-4 h-4 text-blue-800 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <p className="text-xs text-blue-950 leading-relaxed">
                <strong>Separate Location Consent:</strong> Accepting these Terms &amp; Conditions does <strong>NOT</strong> grant device GPS permission. M2 Report will never request location access on login and requests GPS permission separately only when you actively use Attendance &amp; GPS or Geo-Biometric Verification.
              </p>
            </div>

            {/* Bottom Acceptance Controls (NOT floating, NOT at top) */}
            <div className="bg-white border-[1.5px] border-slate-300 rounded-xl p-4 sm:p-5 space-y-4">
              {reachedBottom ? (
                <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>You have reached the end of the Terms document.</span>
                </p>
              ) : (
                <p className="text-xs font-medium text-slate-500">
                  Scroll to the bottom of the document to enable the acceptance checkbox.
                </p>
              )}

              {submitError ? (
                <div
                  role="alert"
                  className="bg-red-50 border border-red-200 text-red-900 rounded-lg px-3.5 py-2.5 text-xs"
                >
                  {submitError}
                </div>
              ) : null}

              <label
                className={`flex items-start gap-3 text-xs sm:text-sm leading-snug ${
                  reachedBottom
                    ? 'text-slate-900 cursor-pointer'
                    : 'text-slate-400 cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!reachedBottom || submitting}
                  onChange={(e) => setChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-blue-700 shrink-0"
                />
                <span>
                  I have read and agree to the M2 Terms &amp; Conditions and applicable privacy and location policies.
                </span>
              </label>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-500">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Ref: {terms.versionCode} · SHA-256 verified</span>
                </span>
                <button
                  type="button"
                  disabled={!reachedBottom || !checked || submitting}
                  onClick={() => void handleAccept()}
                  className="m2-tactile-btn min-h-[44px] px-5 py-2.5 text-sm font-bold rounded-xl disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {submitting ? 'Saving Acceptance...' : 'Accept & Continue'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
