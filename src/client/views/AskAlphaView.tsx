import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileText,
  Globe,
  HeartPulse,
  History,
  Mic,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Volume2,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { ErrorState, LoadingState } from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';
import { alphaRealtimeClient } from '../lib/alphaRealtimeClient.ts';
import type {
  AlphaActionProposalRecord,
  AlphaAiMessageRecord,
  AlphaAiSessionRecord,
  AlphaCitation,
  AlphaLanguage,
  AlphaMaintenanceActionId,
  AlphaMaintenanceExecutionResult,
  AlphaModuleHealthEntry,
  AlphaModuleHealthReport,
  AlphaModuleHealthStatus,
} from '../../shared/types/alpha.ts';

interface StarterPrompt {
  readonly language: AlphaLanguage;
  readonly label: string;
  readonly text: string;
}

const STARTER_PROMPTS: readonly StarterPrompt[] = [
  {
    language: 'en',
    label: 'Summarize organization progress',
    text: 'Summarize recent validation, collect submissions, and attendance activity for my workspace.',
  },
  {
    language: 'en',
    label: 'Workflow guidance',
    text: 'How do I complete daily attendance, submit a field form, and export a report?',
  },
  {
    language: 'ha',
    label: 'Taƙaitaccen bayani (Hausa)',
    text: 'Taƙaita min ayyukan ƙungiyarmu na baya-bayan nan da halartar ma’aikata.',
  },
  {
    language: 'ha',
    label: 'Jagorar aiki (Hausa)',
    text: 'Ta yaya zan yi rajistar ma’aikaci, in cika fom na aiki, kuma in fitar da rahoto?',
  },
  {
    language: 'en',
    label: 'System & Module Health Check',
    text: 'Check the health status of all M2 modules and flag any stuck jobs or issues.',
  },
  {
    language: 'ha',
    label: 'Kula da lafiyar tsari (Hausa)',
    text: 'Duba lafiyar dukkanin modules na M2 ka gyara duk wata matsala ko aiki da ya makale.',
  },
];

function healthStatusStyles(status: AlphaModuleHealthStatus): {
  badgeClass: string;
  barClass: string;
  label: string;
} {
  if (status === 'FAILED') {
    return {
      badgeClass: 'bg-red-100 text-red-900 border-red-300',
      barClass: 'bg-red-600',
      label: 'Failed',
    };
  }
  if (status === 'DEGRADED') {
    return {
      badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
      barClass: 'bg-amber-500',
      label: 'Degraded',
    };
  }
  if (status === 'WARNING') {
    return {
      badgeClass: 'bg-yellow-100 text-yellow-900 border-yellow-300',
      barClass: 'bg-yellow-500',
      label: 'Warning',
    };
  }
  if (status === 'MAINTENANCE') {
    return {
      badgeClass: 'bg-blue-100 text-blue-900 border-blue-300',
      barClass: 'bg-blue-600',
      label: 'Maintenance',
    };
  }
  return {
    badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300',
    barClass: 'bg-emerald-600',
    label: 'Operational',
  };
}

function formatUptime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function formatShortTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusText(status: AlphaActionProposalRecord['status']): string {
  if (status === 'PENDING_APPROVAL') return 'Awaiting your approval';
  if (status === 'APPROVED_EXECUTED') return 'Approved and completed';
  if (status === 'REJECTED') return 'Declined by you';
  if (status === 'EXPIRED') return 'Approval window expired';
  return 'Could not complete';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode audio recording.'));
    reader.readAsDataURL(blob);
  });
}

function CitationsDrawer({ citations }: { citations: readonly AlphaCitation[] }) {
  const [open, setOpen] = useState(false);
  if (citations.length === 0) return null;

  return (
    <div className="pt-2 border-t border-slate-200/80">
      <button
        type="button"
        data-role-plain="true"
        onClick={() => setOpen((prev) => !prev)}
        className="text-xs font-semibold text-[var(--m2-text-accent)] inline-flex items-center gap-1.5 cursor-pointer"
      >
        <FileText className="w-3.5 h-3.5" aria-hidden="true" />
        <span className="tabular-nums">
          Verified Sources ({citations.length})
        </span>
        {open ? (
          <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
        )}
      </button>

      {open ? (
        <div className="mt-2 space-y-2">
          {citations.map((c, idx) => (
            <div
              key={`${c.sourceType}-${c.sourceId}-${idx}`}
              className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs space-y-0.5"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold text-slate-900 truncate">{c.title}</p>
                <span className="text-[11px] text-slate-500 capitalize shrink-0">
                  {c.sourceType.replace(/_/g, ' ')}
                </span>
              </div>
              <p className="text-slate-600 line-clamp-2">{c.snippet}</p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ActionApprovalCard({
  proposal,
  busy,
  onApprove,
  onReject,
  onDownloadExport,
}: {
  proposal: AlphaActionProposalRecord;
  busy: boolean;
  onApprove: (proposal: AlphaActionProposalRecord) => void;
  onReject: (proposal: AlphaActionProposalRecord) => void;
  onDownloadExport: (downloadUrl: string, fileName: string) => void;
}) {
  const result = proposal.executionResultJson;
  const exportJob =
    result && typeof result.exportJob === 'object' && result.exportJob !== null
      ? (result.exportJob as {
          fileName?: string;
          format?: string;
          downloadUrl?: string;
        })
      : null;

  return (
    <div className="mt-3 rounded-xl border-[1.5px] border-[var(--m2-border-strong)] bg-blue-50/40 p-4 space-y-3 text-slate-900">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <ShieldCheck
            className="w-5 h-5 text-[var(--m2-text-accent)] shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900">{proposal.title}</h3>
            <p className="text-xs text-slate-600 mt-0.5">
              {statusText(proposal.status)} · Expires {formatShortTimestamp(proposal.expiresAt)}
            </p>
          </div>
        </div>
      </div>

      <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">
        {proposal.explanation}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs bg-white border border-slate-200 rounded-lg p-3">
        <div>
          <span className="font-semibold text-slate-600 block">Target</span>
          <span className="text-slate-900">{proposal.targetDescription}</span>
        </div>
        <div>
          <span className="font-semibold text-slate-600 block">Expected Result</span>
          <span className="text-slate-900">{proposal.expectedResult}</span>
        </div>
      </div>

      {proposal.status === 'PENDING_APPROVAL' ? (
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => onApprove(proposal)}
            className="m2-tactile-btn min-h-[40px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
            <span>{busy ? 'Executing...' : 'Approve & Execute'}</span>
          </button>
          <button
            type="button"
            data-role-plain="true"
            disabled={busy}
            onClick={() => onReject(proposal)}
            className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <XCircle className="w-4 h-4" aria-hidden="true" />
            <span>Decline</span>
          </button>
        </div>
      ) : null}

      {proposal.status === 'APPROVED_EXECUTED' && result ? (
        <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-950 space-y-2">
          <p className="font-semibold">Action completed successfully.</p>
          {typeof result.summary === 'string' ? <p>{result.summary}</p> : null}
          {typeof result.rowCount === 'number' ? (
            <p className="font-mono tabular-nums">Records matched: {result.rowCount}</p>
          ) : null}
          {typeof result.matchCount === 'number' ? (
            <p className="font-mono tabular-nums">Results found: {result.matchCount}</p>
          ) : null}
          {typeof result.conversationTitle === 'string' ? (
            <p>Sent message to: {result.conversationTitle}</p>
          ) : null}
          {exportJob?.downloadUrl ? (
            <button
              type="button"
              data-role-plain="true"
              onClick={() =>
                onDownloadExport(
                  exportJob.downloadUrl!,
                  exportJob.fileName || 'report-export',
                )
              }
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-900 font-semibold inline-flex items-center gap-1.5 hover:bg-emerald-100 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Download {exportJob.fileName || 'Export'}</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      {proposal.status === 'FAILED' && result && typeof result.error === 'string' ? (
        <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-red-900">
          {result.error}
        </div>
      ) : null}
    </div>
  );
}

export default function AskAlphaView() {
  const { apiClient, activeOrganizationId, effectiveRole, isOnline } = usePlatform();
  const canRunMaintenance = effectiveRole === 'super_admin';

  const [viewMode, setViewMode] = useState<'assistant' | 'monitor'>('assistant');

  const [sessions, setSessions] = useState<AlphaAiSessionRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AlphaAiMessageRecord[]>([]);

  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [proposalBusyId, setProposalBusyId] = useState<string | null>(null);

  // Alpha Module Watchdog & Maintenance state
  const [healthReport, setHealthReport] = useState<AlphaModuleHealthReport | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [maintenanceBusyKey, setMaintenanceBusyKey] = useState<string | null>(null);
  const [monitorBanner, setMonitorBanner] = useState<{
    kind: 'success' | 'alert';
    text: string;
  } | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [languageHint, setLanguageHint] = useState<'auto' | 'en' | 'ha'>('auto');
  const [autoSpeak, setAutoSpeak] = useState(false);

  // Voice capture state
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceMode, setVoiceMode] = useState<'speech' | 'recorder' | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);

  const timelineEndRef = useRef<HTMLDivElement | null>(null);

  const speechSynthSupported =
    typeof window !== 'undefined' && 'speechSynthesis' in window;

  const speakText = useCallback(
    (text: string, lang: AlphaLanguage) => {
      if (!speechSynthSupported || !text.trim()) return;
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text.slice(0, 1500));
        utterance.lang = lang === 'ha' ? 'ha-NG' : 'en-US';
        window.speechSynthesis.speak(utterance);
      } catch {
        // Ignore speech synthesis errors on unsupported locales
      }
    },
    [speechSynthSupported],
  );

  const loadSessions = useCallback(async () => {
    setError(null);
    try {
      const res = await apiClient.get<{ items: AlphaAiSessionRecord[] }>(
        '/alpha/ai/sessions',
      );
      setSessions(res.data.items);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load conversation history.',
      );
    } finally {
      setLoadingSessions(false);
    }
  }, [apiClient]);

  const loadSessionDetail = useCallback(
    async (sessionId: string) => {
      setLoadingDetail(true);
      setError(null);
      try {
        const res = await apiClient.get<{
          session: AlphaAiSessionRecord;
          messages: AlphaAiMessageRecord[];
        }>(`/alpha/ai/sessions/${encodeURIComponent(sessionId)}`);
        setMessages(res.data.messages);
        setLanguageHint(res.data.session.languageHint);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unable to load selected conversation.',
        );
      } finally {
        setLoadingDetail(false);
      }
    },
    [apiClient],
  );

  const loadHealthReport = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoadingHealth(true);
      }
      try {
        const res = await apiClient.get<AlphaModuleHealthReport>('/alpha/monitor/health');
        setHealthReport(res.data);
      } catch (err) {
        if (!silent) {
          setError(
            err instanceof Error
              ? err.message
              : 'Unable to load module health monitoring status.',
          );
        }
      } finally {
        if (!silent) {
          setLoadingHealth(false);
        }
      }
    },
    [apiClient],
  );

  useEffect(() => {
    setLoadingSessions(true);
    setSelectedSessionId(null);
    setMessages([]);
    void loadSessions();
    void loadHealthReport();
  }, [loadSessions, loadHealthReport, activeOrganizationId]);

  useEffect(() => {
    if (selectedSessionId) {
      void loadSessionDetail(selectedSessionId);
    } else {
      setMessages([]);
    }
  }, [selectedSessionId, loadSessionDetail]);

  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, submitting]);

  // Update proposals and watchdog module monitor live if events arrive in realtime
  useEffect(() => {
    const unsub = alphaRealtimeClient.subscribeEvents((evt) => {
      if (evt.type === 'alpha:action_executed' && evt.data) {
        const updated = evt.data as AlphaActionProposalRecord;
        setMessages((prev) =>
          prev.map((m) =>
            m.proposal && m.proposal.id === updated.id
              ? { ...m, proposal: updated }
              : m,
          ),
        );
      } else if (evt.type === 'alpha:health_alert') {
        void loadHealthReport(true);
        const payload =
          evt.data && typeof evt.data === 'object'
            ? (evt.data as { overallScore?: number; message?: string })
            : null;
        setMonitorBanner({
          kind: 'alert',
          text:
            payload?.message ??
            `Alpha Watchdog detected a module health change${typeof payload?.overallScore === 'number' ? ` (System score: ${payload.overallScore}/100)` : ''}.`,
        });
      } else if (evt.type === 'alpha:maintenance_executed') {
        void loadHealthReport(true);
      }
    });
    return () => {
      unsub();
      if (speechSynthSupported) {
        window.speechSynthesis.cancel();
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, [speechSynthSupported, loadHealthReport]);

  const submitQuestion = async (opts?: {
    overrideQuestion?: string;
    audioBase64?: string;
    audioMimeType?: string;
  }) => {
    if (submitting) return;
    if (!isOnline) {
      setError('ASK ALPHA requires an active internet connection.');
      return;
    }

    const q = (opts?.overrideQuestion ?? question).trim();
    if (!q && !opts?.audioBase64) return;

    setSubmitting(true);
    setError(null);
    if (!opts?.overrideQuestion) {
      setQuestion('');
    }

    try {
      const res = await apiClient.post<{
        session: AlphaAiSessionRecord;
        userMessage: AlphaAiMessageRecord;
        assistantMessage: AlphaAiMessageRecord;
        authorizedDomains: string[];
      }>('/alpha/ai/ask', {
        sessionId: selectedSessionId ? Number(selectedSessionId) : null,
        question: q,
        languageHint,
        ...(opts?.audioBase64
          ? {
              audioBase64: opts.audioBase64,
              audioMimeType: opts.audioMimeType ?? 'audio/webm',
            }
          : {}),
      });

      const { session, userMessage, assistantMessage } = res.data;
      setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
      if (selectedSessionId !== session.id) {
        setSelectedSessionId(session.id);
      }
      setMessages((prev) => [...prev, userMessage, assistantMessage]);

      if (autoSpeak) {
        speakText(assistantMessage.content, assistantMessage.language);
      }
    } catch (err) {
      if (!opts?.overrideQuestion && q) {
        setQuestion(q);
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to get an answer from Alpha right now.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitQuestion();
    }
  };

  const handleApproveProposal = async (proposal: AlphaActionProposalRecord) => {
    setProposalBusyId(proposal.id);
    setError(null);
    try {
      const res = await apiClient.post<{ proposal: AlphaActionProposalRecord }>(
        `/alpha/ai/proposals/${encodeURIComponent(proposal.id)}/approve`,
        { actionHash: proposal.actionHash },
      );
      setMessages((prev) =>
        prev.map((m) =>
          m.proposal && m.proposal.id === proposal.id
            ? { ...m, proposal: res.data.proposal }
            : m,
        ),
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to execute approved action.',
      );
    } finally {
      setProposalBusyId(null);
    }
  };

  const handleRejectProposal = async (proposal: AlphaActionProposalRecord) => {
    setProposalBusyId(proposal.id);
    setError(null);
    try {
      const res = await apiClient.post<{ proposal: AlphaActionProposalRecord }>(
        `/alpha/ai/proposals/${encodeURIComponent(proposal.id)}/reject`,
        {},
      );
      setMessages((prev) =>
        prev.map((m) =>
          m.proposal && m.proposal.id === proposal.id
            ? { ...m, proposal: res.data.proposal }
            : m,
        ),
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to decline action proposal.',
      );
    } finally {
      setProposalBusyId(null);
    }
  };

  const handleDownloadExport = async (downloadUrl: string, fileName: string) => {
    try {
      const endpoint = downloadUrl.replace(/^\/api\/v1/, '');
      const { blob, fileName: serverName } = await apiClient.downloadBlob(endpoint);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName || serverName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download file.');
    }
  };

  const handleRunMaintenance = async (
    action: AlphaMaintenanceActionId,
    targetModuleId?: string | null,
  ) => {
    if (!canRunMaintenance || maintenanceBusyKey) return;
    const busyKey = `${action}:${targetModuleId ?? 'all'}`;
    setMaintenanceBusyKey(busyKey);
    setError(null);
    setMonitorBanner(null);
    try {
      const res = await apiClient.post<AlphaMaintenanceExecutionResult>(
        '/alpha/monitor/maintenance',
        {
          action,
          targetModuleId: targetModuleId ?? null,
        },
      );
      setHealthReport(res.data.updatedReport);
      setMonitorBanner({
        kind: 'success',
        text: res.data.summary,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to execute Alpha module maintenance.',
      );
    } finally {
      setMaintenanceBusyKey(null);
    }
  };

  const handleAskAboutModule = (mod: AlphaModuleHealthEntry) => {
    setViewMode('assistant');
    const prompt =
      languageHint === 'ha'
        ? `Duba halin da module din ${mod.displayName} (${mod.moduleId}) yake ciki a yanzu (maki ${mod.score}/100, yanayi ${mod.healthStatus}) kuma ka ba ni shawarar gyara.`
        : `Inspect module ${mod.displayName} (${mod.moduleId}) health right now (score ${mod.score}/100, status ${mod.healthStatus}) and tell me what maintenance steps are needed.`;
    void submitQuestion({ overrideQuestion: prompt });
  };

  const toggleVoiceInput = async () => {
    if (voiceActive) {
      if (voiceMode === 'speech' && recognitionRef.current) {
        recognitionRef.current.stop();
      } else if (
        voiceMode === 'recorder' &&
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== 'inactive'
      ) {
        mediaRecorderRef.current.stop();
      }
      setVoiceActive(false);
      setVoiceMode(null);
      return;
    }

    setError(null);
    const SpeechRecCtor =
      typeof window !== 'undefined'
        ? (
            window as unknown as {
              SpeechRecognition?: new () => {
                lang: string;
                interimResults: boolean;
                onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
                onerror: (() => void) | null;
                onend: (() => void) | null;
                start: () => void;
                stop: () => void;
              };
              webkitSpeechRecognition?: new () => {
                lang: string;
                interimResults: boolean;
                onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
                onerror: (() => void) | null;
                onend: (() => void) | null;
                start: () => void;
                stop: () => void;
              };
            }
          ).SpeechRecognition ??
          (
            window as unknown as {
              webkitSpeechRecognition?: new () => {
                lang: string;
                interimResults: boolean;
                onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
                onerror: (() => void) | null;
                onend: (() => void) | null;
                start: () => void;
                stop: () => void;
              };
            }
          ).webkitSpeechRecognition
        : undefined;

    if (SpeechRecCtor) {
      try {
        const rec = new SpeechRecCtor();
        rec.lang = languageHint === 'ha' ? 'ha-NG' : 'en-US';
        rec.interimResults = false;
        rec.onresult = (event) => {
          const transcript = event.results?.[0]?.[0]?.transcript?.trim() ?? '';
          if (transcript) {
            setQuestion((prev) => (prev ? `${prev} ${transcript}` : transcript));
          }
        };
        rec.onerror = () => {
          setVoiceActive(false);
          setVoiceMode(null);
        };
        rec.onend = () => {
          setVoiceActive(false);
          setVoiceMode(null);
        };
        recognitionRef.current = rec;
        rec.start();
        setVoiceActive(true);
        setVoiceMode('speech');
        return;
      } catch {
        // Fallback to audio recorder below
      }
    }

    if (
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== 'undefined'
    ) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        const mimeType = MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : MediaRecorder.isTypeSupported('audio/ogg')
            ? 'audio/ogg'
            : '';
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
        audioChunksRef.current = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            audioChunksRef.current.push(ev.data);
          }
        };
        recorder.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          mediaStreamRef.current = null;
          mediaRecorderRef.current = null;
          setVoiceActive(false);
          setVoiceMode(null);
          if (audioChunksRef.current.length === 0) return;
          const resolvedMime = recorder.mimeType || mimeType || 'audio/webm';
          const blob = new Blob(audioChunksRef.current, { type: resolvedMime });
          if (blob.size > 1_400_000) {
            setError('Recorded voice question is too long. Please keep it concise.');
            return;
          }
          const audioBase64 = await blobToBase64(blob);
          await submitQuestion({ audioBase64, audioMimeType: resolvedMime });
        };
        mediaRecorderRef.current = recorder;
        recorder.start(250);
        setVoiceActive(true);
        setVoiceMode('recorder');
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Microphone access was denied or unavailable.',
        );
      }
    } else {
      setError('Voice input is not supported in this browser.');
    }
  };

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId],
  );

  return (
    <div className="space-y-4">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight flex items-center gap-2">
            <Sparkles className="w-5 h-5" aria-hidden="true" />
            <span>ASK ALPHA</span>
          </h1>
          <p className="mt-1 text-xs sm:text-sm opacity-90">
            Ask questions in English or Hausa and monitor live health &amp; maintenance across all M2 modules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-xl bg-white/95 border border-slate-200 p-1">
            <button
              type="button"
              data-role-plain="true"
              onClick={() => setViewMode('assistant')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                viewMode === 'assistant'
                  ? 'bg-[var(--m2-accent-solid)] text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Assistant</span>
            </button>
            <button
              type="button"
              data-role-plain="true"
              onClick={() => {
                setViewMode('monitor');
                void loadHealthReport();
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                viewMode === 'monitor'
                  ? 'bg-[var(--m2-accent-solid)] text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <HeartPulse className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Module Health</span>
              {healthReport ? (
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums ${
                    healthReport.summaryCounts.totalIssues > 0
                      ? 'bg-amber-100 text-amber-900'
                      : viewMode === 'monitor'
                        ? 'bg-white/20 text-white'
                        : 'bg-emerald-100 text-emerald-900'
                  }`}
                >
                  {healthReport.overallScore}%
                </span>
              ) : null}
            </button>
          </div>

          {viewMode === 'assistant' ? (
            <>
              <div className="inline-flex items-center gap-1.5 bg-white/90 text-slate-900 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs">
                <Globe className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                <select
                  aria-label="Response language"
                  value={languageHint}
                  onChange={(e) =>
                    setLanguageHint(e.target.value as 'auto' | 'en' | 'ha')
                  }
                  className="bg-transparent font-semibold focus:outline-none cursor-pointer"
                >
                  <option value="auto">Auto (EN / HA)</option>
                  <option value="en">English</option>
                  <option value="ha">Hausa</option>
                </select>
              </div>

              {speechSynthSupported ? (
                <button
                  type="button"
                  data-role-plain="true"
                  onClick={() => {
                    const next = !autoSpeak;
                    setAutoSpeak(next);
                    if (!next) {
                      window.speechSynthesis.cancel();
                    }
                  }}
                  className={`min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg border inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                    autoSpeak
                      ? 'bg-[var(--m2-accent-solid)] text-white border-[var(--m2-accent-solid)]'
                      : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{autoSpeak ? 'Voice On' : 'Voice Off'}</span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={() => {
                  setSelectedSessionId(null);
                  setMessages([]);
                  setError(null);
                }}
                className="m2-tactile-btn min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>New Question</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void loadHealthReport()}
              disabled={loadingHealth}
              className="m2-tactile-btn min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              <RefreshCw
                className={`w-4 h-4 ${loadingHealth ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{loadingHealth ? 'Scanning...' : 'Scan All Modules'}</span>
            </button>
          )}
        </div>
      </header>

      {error ? (
        <ErrorState
          title="Ask Alpha could not complete the request"
          message={error}
        />
      ) : null}

      {monitorBanner ? (
        <div
          className={`rounded-xl border px-4 py-3 text-xs sm:text-sm flex items-center justify-between gap-3 ${
            monitorBanner.kind === 'alert'
              ? 'bg-amber-50 border-amber-300 text-amber-950'
              : 'bg-emerald-50 border-emerald-300 text-emerald-950'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {monitorBanner.kind === 'alert' ? (
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span className="font-medium">{monitorBanner.text}</span>
          </div>
          <button
            type="button"
            data-role-plain="true"
            onClick={() => setMonitorBanner(null)}
            className="text-xs font-semibold underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {viewMode === 'monitor' ? (
        <div className="space-y-4">
          {loadingHealth && !healthReport ? (
            <div className="m2-blue-card bg-white border-[1.5px] rounded-2xl p-6">
              <LoadingState label="Scanning all 12 M2 modules..." rows={4} />
            </div>
          ) : healthReport ? (
            <>
              <div className="m2-blue-card bg-white border-[1.5px] rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="text-sm font-bold text-slate-900 inline-flex items-center gap-1.5">
                        <Activity className="w-4 h-4 text-[var(--m2-text-accent)]" aria-hidden="true" />
                        Alpha Continuous Module Watchdog
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                          healthStatusStyles(healthReport.overallStatus).badgeClass
                        }`}
                      >
                        {healthStatusStyles(healthReport.overallStatus).label}
                      </span>
                      {healthReport.watchdogActive ? (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-900 border border-blue-200">
                          Watchdog Active
                        </span>
                      ) : null}
                    </div>
                    <p className="text-xs text-slate-600">
                      Scope: <span className="font-semibold capitalize">{healthReport.scope}</span>
                      {' · '}Last scan: {formatShortTimestamp(healthReport.checkedAt)}
                      {' · '}Uptime: {formatUptime(healthReport.uptimeSeconds)}
                    </p>
                  </div>

                  <div className="text-right">
                    <p className="text-2xl font-extrabold text-slate-900 tabular-nums">
                      {healthReport.overallScore}
                      <span className="text-sm font-semibold text-slate-500">/100</span>
                    </p>
                    <p className="text-[11px] text-slate-500 font-medium">
                      System Health Index
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                    <p className="text-[11px] font-semibold text-slate-500">Modules Monitored</p>
                    <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                      {healthReport.summaryCounts.totalModules}
                    </p>
                  </div>
                  <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3">
                    <p className="text-[11px] font-semibold text-emerald-800">Operational</p>
                    <p className="text-xl font-bold text-emerald-900 tabular-nums mt-0.5">
                      {healthReport.summaryCounts.operational}
                    </p>
                  </div>
                  <div className="rounded-xl bg-amber-50/70 border border-amber-200 p-3">
                    <p className="text-[11px] font-semibold text-amber-800">Warnings</p>
                    <p className="text-xl font-bold text-amber-900 tabular-nums mt-0.5">
                      {healthReport.summaryCounts.warning}
                    </p>
                  </div>
                  <div className="rounded-xl bg-red-50/70 border border-red-200 p-3">
                    <p className="text-[11px] font-semibold text-red-800">Degraded / Failed</p>
                    <p className="text-xl font-bold text-red-900 tabular-nums mt-0.5">
                      {healthReport.summaryCounts.degraded + healthReport.summaryCounts.failed}
                    </p>
                  </div>
                </div>

                {healthReport.availableMaintenanceActions.length > 0 ? (
                  <div className="pt-2 border-t border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-xs font-bold text-slate-800 uppercase tracking-wide inline-flex items-center gap-1.5">
                        <Wrench className="w-3.5 h-3.5 text-[var(--m2-text-accent)]" aria-hidden="true" />
                        Maintenance &amp; Self-Healing Tools
                      </h2>
                      {!canRunMaintenance ? (
                        <span className="text-[11px] text-slate-500">
                          Read-only view (Super Admin only)
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {healthReport.availableMaintenanceActions.map((act) => {
                        const busyKey = `${act.id}:${act.targetModuleId ?? 'all'}`;
                        const isBusy = maintenanceBusyKey === busyKey;
                        return (
                          <button
                            key={act.id}
                            type="button"
                            disabled={!canRunMaintenance || Boolean(maintenanceBusyKey)}
                            title={act.description}
                            onClick={() =>
                              void handleRunMaintenance(act.id, act.targetModuleId)
                            }
                            className="m2-tactile-btn min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{isBusy ? 'Running...' : act.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {healthReport.modules.map((mod) => {
                  const style = healthStatusStyles(mod.healthStatus);
                  const recAction = mod.recommendedAction
                    ? healthReport.availableMaintenanceActions.find(
                        (a) => a.id === mod.recommendedAction,
                      )
                    : null;
                  const metricEntries = Object.entries(mod.metrics).slice(0, 4);

                  return (
                    <article
                      key={mod.moduleId}
                      className="m2-blue-card bg-white border-[1.5px] rounded-2xl p-4 flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="text-sm font-bold text-slate-900 truncate">
                              {mod.displayName}
                            </h3>
                            <p className="text-[11px] font-mono text-slate-500">
                              {mod.moduleId} · v{mod.version}
                            </p>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-bold border shrink-0 ${style.badgeClass}`}
                          >
                            {style.label}
                          </span>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
                            <span>Health Score: {mod.score}/100</span>
                            <span>
                              {mod.latencyMs !== null ? `${mod.latencyMs}ms` : 'Active'}
                              {mod.issueCount > 0 ? ` · ${mod.issueCount} issue(s)` : ''}
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all ${style.barClass}`}
                              style={{ width: `${Math.max(4, Math.min(100, mod.score))}%` }}
                            />
                          </div>
                        </div>

                        <p className="text-xs text-slate-700 leading-relaxed">
                          {mod.summary}
                        </p>

                        {mod.findings.length > 0 ? (
                          <ul className="space-y-1 rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-950">
                            {mod.findings.map((finding, idx) => (
                              <li key={idx} className="flex items-start gap-1.5">
                                <AlertTriangle
                                  className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5"
                                  aria-hidden="true"
                                />
                                <span>{finding}</span>
                              </li>
                            ))}
                          </ul>
                        ) : null}

                        {metricEntries.length > 0 ? (
                          <div className="grid grid-cols-2 gap-1.5 pt-1">
                            {metricEntries.map(([key, val]) => (
                              <div
                                key={key}
                                className="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5 text-[11px]"
                              >
                                <span className="text-slate-500 block truncate">
                                  {key.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ')}
                                </span>
                                <span className="font-semibold text-slate-900 tabular-nums">
                                  {typeof val === 'boolean' ? (val ? 'Yes' : 'No') : String(val)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>

                      <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          data-role-plain="true"
                          onClick={() => handleAskAboutModule(mod)}
                          className="text-xs font-semibold text-[var(--m2-text-accent)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Ask Alpha</span>
                        </button>

                        {mod.recommendedAction && recAction && canRunMaintenance ? (
                          <button
                            type="button"
                            disabled={Boolean(maintenanceBusyKey)}
                            onClick={() =>
                              void handleRunMaintenance(mod.recommendedAction!, mod.moduleId)
                            }
                            className="m2-tactile-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Wrench className="w-3 h-3" aria-hidden="true" />
                            <span>{recAction.label}</span>
                          </button>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>

              {healthReport.recentMaintenanceLogs.length > 0 ? (
                <section className="m2-blue-card bg-white border-[1.5px] rounded-2xl p-4 space-y-3">
                  <h2 className="text-xs font-bold text-slate-800 uppercase tracking-wide flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5 text-[var(--m2-text-accent)]" aria-hidden="true" />
                    Recent Watchdog &amp; Maintenance Activity
                  </h2>
                  <div className="divide-y divide-slate-100">
                    {healthReport.recentMaintenanceLogs.map((log) => (
                      <div
                        key={log.id}
                        className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900">
                            {log.summary}
                          </span>
                          {log.targetModuleId ? (
                            <span className="ml-2 text-[11px] font-mono text-slate-500">
                              [{log.targetModuleId}]
                            </span>
                          ) : null}
                        </div>
                        <span className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0">
                          {formatShortTimestamp(log.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          ) : null}
        </div>
      ) : (
        <div className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-[290px_1fr] h-[calc(100dvh-250px)] min-h-[520px]">
        {/* Left Session History */}
        <aside className="hidden lg:flex flex-col border-r border-[var(--m2-border-subtle)] min-h-0">
          <div className="px-4 py-3 border-b border-[var(--m2-border-subtle)] flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-bold text-slate-700 inline-flex items-center gap-1.5">
              <History className="w-3.5 h-3.5" aria-hidden="true" />
              Recent Questions
            </span>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {loadingSessions ? (
              <div className="p-4">
                <LoadingState label="Loading history..." rows={3} />
              </div>
            ) : sessions.length === 0 ? (
              <p className="p-5 text-xs text-slate-500 text-center">
                Your saved conversations will appear here.
              </p>
            ) : (
              sessions.map((s) => {
                const selected = s.id === selectedSessionId;
                return (
                  <button
                    key={s.id}
                    type="button"
                    data-role-plain="true"
                    onClick={() => setSelectedSessionId(s.id)}
                    className={`w-full text-left px-4 py-3 transition-colors space-y-1 cursor-pointer ${
                      selected
                        ? 'bg-[var(--m2-accent-soft)]'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <p className="text-xs font-semibold text-slate-900 line-clamp-2">
                      {s.title}
                    </p>
                    <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                      {formatShortTimestamp(s.lastMessageAt)}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Main Assistant Thread */}
        <section className="flex flex-col min-h-0 bg-slate-50/40">
          {activeSession ? (
            <div className="m2-gradient-section-header px-4 py-2.5 border-b border-[var(--m2-border-subtle)] flex items-center justify-between gap-2 shrink-0">
              <h2 className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                {activeSession.title}
              </h2>
              <span className="text-[11px] text-slate-600 font-mono tabular-nums shrink-0">
                {activeSession.languageHint === 'ha'
                  ? 'Hausa'
                  : activeSession.languageHint === 'en'
                    ? 'English'
                    : 'Bilingual'}
              </span>
            </div>
          ) : null}

          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-4">
            {loadingDetail ? (
              <LoadingState label="Loading conversation..." rows={3} />
            ) : messages.length === 0 ? (
              <div className="max-w-2xl mx-auto py-8 space-y-6">
                <div className="text-center space-y-2">
                  <div className="w-11 h-11 rounded-2xl bg-[var(--m2-accent-soft)] border border-[var(--m2-border-strong)] text-[var(--m2-text-accent)] flex items-center justify-center mx-auto">
                    <Sparkles className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <h2 className="text-lg font-bold text-slate-900">
                    How can Alpha help you today?
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600">
                    Ask in English or Hausa. Alpha searches only the records your account is authorized to access and requests your approval before taking any action.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {STARTER_PROMPTS.map((starter) => (
                    <button
                      key={starter.label}
                      type="button"
                      data-role-plain="true"
                      onClick={() =>
                        void submitQuestion({ overrideQuestion: starter.text })
                      }
                      className="text-left p-4 rounded-xl bg-white border border-slate-200 hover:border-[var(--m2-border-strong)] hover:bg-blue-50/40 transition-colors space-y-1 cursor-pointer"
                    >
                      <p className="text-xs font-bold text-[var(--m2-text-accent)]">
                        {starter.label}
                      </p>
                      <p className="text-xs text-slate-700 leading-relaxed">
                        {starter.text}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[90%] sm:max-w-[78%] rounded-2xl px-4 py-3 space-y-2 ${
                      msg.role === 'user'
                        ? 'bg-[var(--m2-accent-solid)] text-white shadow-xs'
                        : 'bg-white border border-slate-200 text-slate-900 shadow-xs'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span
                        className={`text-[11px] font-semibold ${
                          msg.role === 'user' ? 'text-white/85' : 'text-slate-500'
                        }`}
                      >
                        {msg.role === 'user' ? 'You' : 'Alpha'}
                        {' · '}
                        {msg.language === 'ha' ? 'Hausa' : 'English'}
                      </span>

                      {msg.role === 'assistant' && speechSynthSupported ? (
                        <button
                          type="button"
                          data-role-plain="true"
                          onClick={() => speakText(msg.content, msg.language)}
                          title="Read aloud"
                          aria-label="Read answer aloud"
                          className="text-slate-500 hover:text-[var(--m2-text-accent)] p-1 rounded cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>

                    <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                      {msg.content}
                    </p>

                    {msg.role === 'assistant' && msg.citations.length > 0 ? (
                      <CitationsDrawer citations={msg.citations} />
                    ) : null}

                    {msg.role === 'assistant' && msg.proposal ? (
                      <ActionApprovalCard
                        proposal={msg.proposal}
                        busy={proposalBusyId === msg.proposal.id}
                        onApprove={(p) => void handleApproveProposal(p)}
                        onReject={(p) => void handleRejectProposal(p)}
                        onDownloadExport={(url, name) =>
                          void handleDownloadExport(url, name)
                        }
                      />
                    ) : null}
                  </div>
                </div>
              ))
            )}

            {submitting ? (
              <div className="flex justify-start">
                <div className="rounded-2xl bg-white border border-slate-200 px-4 py-3 text-xs font-medium text-slate-600">
                  Alpha is reviewing authorized workspace records...
                </div>
              </div>
            ) : null}

            <div ref={timelineEndRef} />
          </div>

          <form
            onSubmit={handleFormSubmit}
            className="p-3 sm:p-4 bg-white border-t border-[var(--m2-border-subtle)] shrink-0"
          >
            <div className="flex items-end gap-2">
              <button
                type="button"
                data-role-plain="true"
                onClick={() => void toggleVoiceInput()}
                disabled={submitting}
                title={voiceActive ? 'Stop voice input' : 'Ask with voice'}
                aria-label={voiceActive ? 'Stop voice input' : 'Ask with voice'}
                className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl border shrink-0 cursor-pointer ${
                  voiceActive
                    ? 'bg-red-600 text-white border-red-600'
                    : 'bg-slate-50 border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {voiceActive ? (
                  <Square className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Mic className="w-4 h-4" aria-hidden="true" />
                )}
              </button>

              <textarea
                rows={1}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={
                  voiceActive
                    ? 'Listening... click stop when finished.'
                    : 'Ask Alpha anything in English or Hausa...'
                }
                aria-label="Ask Alpha input"
                disabled={submitting}
                className="flex-1 min-h-[42px] max-h-32 px-3.5 py-2.5 text-sm bg-[var(--m2-bg-input)] border border-[var(--m2-border-subtle)] rounded-xl resize-none focus:outline-none focus:ring-2 focus:ring-[var(--m2-border-focus)]"
              />

              <button
                type="submit"
                disabled={submitting || !question.trim()}
                className="m2-tactile-btn min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Send className="w-4 h-4" aria-hidden="true" />
                <span>{submitting ? 'Asking...' : 'Ask'}</span>
              </button>
            </div>
          </form>
        </section>
      </div>
      )}
    </div>
  );
}
