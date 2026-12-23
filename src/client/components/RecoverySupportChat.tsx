import {
  AlertTriangle,
  Download,
  FileText,
  Mail,
  MessageSquare,
  Paperclip,
  Phone,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import type {
  AlphaAttachmentMeta,
  AlphaConversationRecord,
  AlphaMessageRecord,
} from '../../shared/types/alpha.ts';
import type { SubscriptionSupportFallback } from '../../shared/types/subscriptionRequest.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import { ErrorState, LoadingState } from './StateViews.tsx';

function formatMessageTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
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

export function RecoverySupportChat({
  chatAvailable,
  supportFallback,
  organizationName,
  organizationUid,
}: {
  chatAvailable: boolean;
  supportFallback: SubscriptionSupportFallback;
  organizationName: string;
  organizationUid: string;
}) {
  const { apiClient, principal } = usePlatform();

  const [conversations, setConversations] = useState<AlphaConversationRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AlphaMessageRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [composerText, setComposerText] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const loadConversations = useCallback(async () => {
    setError(null);
    try {
      const res = await apiClient.get<{
        conversations: AlphaConversationRecord[];
      }>('/alpha/chat/conversations');
      // Only show Super Admin / platform support conversations inside Recovery Portal
      const supportThreads = (res.data.conversations ?? []).filter(
        (c) =>
          c.conversationType === 'platform_support' ||
          (c.organizationId === null &&
            c.participants.some((p) => p.platformRole === 'super_admin')),
      );
      setConversations(supportThreads);
      setSelectedId((prev) => {
        if (prev && supportThreads.some((t) => t.id === prev)) return prev;
        return supportThreads[0]?.id ?? null;
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load support conversations right now.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  const loadMessages = useCallback(
    async (convId: string) => {
      try {
        const res = await apiClient.get<{ messages: AlphaMessageRecord[] }>(
          `/alpha/chat/conversations/${encodeURIComponent(convId)}/messages`,
        );
        setMessages(res.data.messages ?? []);
        void apiClient
          .post(
            `/alpha/chat/conversations/${encodeURIComponent(convId)}/read`,
            {},
          )
          .catch(() => undefined);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load messages for this conversation.',
        );
      }
    },
    [apiClient],
  );

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      return;
    }
    void loadMessages(selectedId);
    const timer = window.setInterval(() => {
      void loadMessages(selectedId);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [selectedId, loadMessages]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleOpenSupportChat = async () => {
    setOpening(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<{
        conversation: AlphaConversationRecord;
      }>('/alpha/chat/conversations', {
        conversationType: 'platform_support',
        title: `${organizationName} (${organizationUid}) · Subscription Support`,
      });
      const conv = res.data.conversation;
      setConversations((prev) =>
        prev.some((c) => c.id === conv.id) ? prev : [conv, ...prev],
      );
      setSelectedId(conv.id);
      setNotice('Connected to M2 Super Admin Support.');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Support chat is currently unavailable. Please use the fallback contact details below.',
      );
    } finally {
      setOpening(false);
    }
  };

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    const body = composerText.trim();
    if (!body || !selectedId) return;
    setSending(true);
    setError(null);
    try {
      const res = await apiClient.post<{ message: AlphaMessageRecord }>(
        `/alpha/chat/conversations/${encodeURIComponent(selectedId)}/messages`,
        {
          clientMessageId: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          messageType: 'text',
          body,
        },
      );
      setComposerText('');
      setMessages((prev) =>
        prev.some((m) => m.id === res.data.message.id)
          ? prev
          : [...prev, res.data.message],
      );
      void loadConversations();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to send message.',
      );
    } finally {
      setSending(false);
    }
  };

  const handleAttachmentSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedId) return;
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!['pdf', 'png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
      setError(
        'Upload payment evidence as PDF, PNG, JPG, JPEG, or WEBP.',
      );
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('Attachment exceeds the 15 MB limit.');
      return;
    }

    setUploading(true);
    setError(null);
    try {
      const mime = file.type || 'application/octet-stream';
      const uploadRes = await apiClient.uploadBinary<{
        attachment: AlphaAttachmentMeta;
      }>(
        `/alpha/chat/conversations/${encodeURIComponent(selectedId)}/attachments`,
        file,
        {
          'Content-Type': mime,
          'X-File-Name': encodeURIComponent(file.name),
          'X-Mime-Type': mime,
        },
      );
      const att = uploadRes.data.attachment;
      const msgRes = await apiClient.post<{ message: AlphaMessageRecord }>(
        `/alpha/chat/conversations/${encodeURIComponent(selectedId)}/messages`,
        {
          clientMessageId: `rec_att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          messageType: att.previewKind === 'image' ? 'image' : 'document',
          body: composerText.trim() || `Attached payment evidence: ${att.fileName}`,
          alphaAttachmentId: Number(att.alphaAttachmentId),
        },
      );
      setComposerText('');
      setMessages((prev) =>
        prev.some((m) => m.id === msgRes.data.message.id)
          ? prev
          : [...prev, msgRes.data.message],
      );
      setNotice('Payment evidence attached privately in this support chat.');
      void loadConversations();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to upload attachment.',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleDownloadAttachment = async (att: AlphaAttachmentMeta) => {
    try {
      const endpoint = att.downloadUrl.replace(/^\/api\/v1/, '');
      const { blob, fileName } = await apiClient.downloadBlob(endpoint);
      triggerBlobDownload(blob, fileName || att.fileName);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to download attachment.',
      );
    }
  };

  if (loading) {
    return <LoadingState label="Loading Super Admin support chat..." rows={3} />;
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="h-5 w-5 text-blue-800 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-700 space-y-0.5">
            <p className="font-bold text-slate-900">
              Restricted Recovery Support Chat (M2 Alpha Chat)
            </p>
            <p>
              This channel connects you directly with authorized Super Admin
              support for subscription payment verification and renewal. Never
              share your password in chat.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadConversations()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3 text-xs font-semibold text-blue-900 hover:bg-blue-100 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          {chatAvailable && (
            <button
              type="button"
              disabled={opening}
              onClick={() => void handleOpenSupportChat()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-800 px-3.5 text-xs font-semibold text-white hover:bg-blue-900 disabled:opacity-50 cursor-pointer"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              {opening
                ? 'Connecting...'
                : conversations.length > 0
                  ? 'Open Support Thread'
                  : 'Start Support Chat'}
            </button>
          )}
        </div>
      </div>

      {!chatAvailable ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-5 space-y-3 text-amber-950">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <p className="text-sm font-bold">
                Live Support Chat Temporarily Unavailable
              </p>
              <p className="leading-relaxed">
                {supportFallback.instructions ||
                  'Please submit your subscription request form and contact platform support using the fallback contact details below.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-3 text-xs">
            {supportFallback.email ? (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-2 font-medium">
                <Mail className="h-3.5 w-3.5 text-amber-700" />
                <span>{supportFallback.email}</span>
              </div>
            ) : null}
            {supportFallback.phone ? (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-2 font-medium">
                <Phone className="h-3.5 w-3.5 text-amber-700" />
                <span>{supportFallback.phone}</span>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? (
        <ErrorState message={error} onRetry={() => void loadConversations()} />
      ) : null}
      {notice ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
          {notice}
        </div>
      ) : null}

      {chatAvailable && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500 px-1">
              Support Conversations ({conversations.length})
            </h4>
            {conversations.length === 0 ? (
              <p className="text-xs text-slate-600 px-1 py-4 leading-relaxed">
                No previous support conversations yet. Click{' '}
                <span className="font-semibold">Start Support Chat</span> above
                to message Super Admin about your subscription.
              </p>
            ) : (
              <div className="space-y-1.5">
                {conversations.map((conv) => (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => setSelectedId(conv.id)}
                    className={`w-full text-left rounded-lg border px-3 py-2.5 transition-colors cursor-pointer ${
                      selectedId === conv.id
                        ? 'border-blue-500 bg-blue-50'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-bold text-slate-900 truncate">
                        {conv.title || 'Super Admin Support'}
                      </p>
                      {conv.unreadCount > 0 ? (
                        <span className="rounded-full bg-blue-700 px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                          {conv.unreadCount}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-600 truncate">
                      {conv.lastMessagePreview || 'No messages yet'}
                    </p>
                    {conv.lastMessageAt ? (
                      <p className="mt-0.5 text-[10px] text-slate-400">
                        {formatMessageTime(conv.lastMessageAt)}
                      </p>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white flex flex-col min-h-[380px] max-h-[520px]">
            {!selectedId ? (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
                <MessageSquare className="h-8 w-8 text-blue-700/60" />
                <div className="space-y-1">
                  <p className="text-sm font-bold text-slate-900">
                    Connect with Super Admin Support
                  </p>
                  <p className="text-xs text-slate-600 max-w-sm">
                    Ask questions about bank payment verification, attach your
                    transfer receipt, or track your subscription reactivation.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={opening}
                  onClick={() => void handleOpenSupportChat()}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-800 px-4 text-xs font-semibold text-white hover:bg-blue-900 disabled:opacity-50 cursor-pointer"
                >
                  <MessageSquare className="h-4 w-4" />
                  {opening ? 'Opening...' : 'Start Support Chat'}
                </button>
              </div>
            ) : (
              <>
                <div className="border-b border-slate-200 px-4 py-2.5 flex items-center justify-between gap-2 bg-slate-50 rounded-t-xl">
                  <p className="text-xs font-bold text-slate-900">
                    Super Admin Support Thread
                  </p>
                  <span className="text-[11px] text-slate-500 font-mono">
                    {organizationUid}
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                  {messages.length === 0 ? (
                    <p className="text-center text-xs text-slate-500 py-8">
                      Send a message below to reach Super Admin support.
                    </p>
                  ) : (
                    messages.map((msg) => {
                      const isOwn = msg.senderUserId === principal?.userId;
                      return (
                        <div
                          key={msg.id}
                          className={`flex ${isOwn ? 'justify-end' : 'justify-start'}`}
                        >
                          <div
                            className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-xs space-y-1.5 ${
                              isOwn
                                ? 'bg-blue-800 text-white'
                                : 'bg-slate-100 text-slate-900 border border-slate-200'
                            }`}
                          >
                            <p
                              className={`text-[10px] font-semibold ${
                                isOwn ? 'text-blue-100' : 'text-slate-500'
                              }`}
                            >
                              {isOwn
                                ? 'You'
                                : msg.senderName || 'Super Admin Support'}{' '}
                              · {formatMessageTime(msg.createdAt)}
                            </p>
                            {msg.body ? (
                              <p className="whitespace-pre-wrap leading-relaxed">
                                {msg.body}
                              </p>
                            ) : null}
                            {msg.attachment ? (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleDownloadAttachment(msg.attachment!)
                                }
                                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                                  isOwn
                                    ? 'bg-blue-700 text-white hover:bg-blue-600'
                                    : 'bg-white text-blue-800 border border-slate-300 hover:bg-blue-50'
                                }`}
                              >
                                <FileText className="h-3.5 w-3.5" />
                                <span className="truncate max-w-[180px]">
                                  {msg.attachment.fileName}
                                </span>
                                <Download className="h-3.5 w-3.5 shrink-0" />
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={messagesEndRef} />
                </div>

                <form
                  onSubmit={(e) => void handleSend(e)}
                  className="border-t border-slate-200 p-3 flex items-center gap-2"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg,.webp"
                    onChange={(e) => void handleAttachmentSelected(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    title="Attach payment evidence"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 shrink-0 cursor-pointer"
                  >
                    <Paperclip className="h-4 w-4" />
                  </button>
                  <input
                    type="text"
                    value={composerText}
                    onChange={(e) => setComposerText(e.target.value)}
                    placeholder="Write a message to Super Admin support..."
                    className="flex-1 min-h-[40px] rounded-lg border border-slate-300 px-3 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={sending || !composerText.trim()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-blue-800 px-3.5 text-xs font-semibold text-white hover:bg-blue-900 disabled:opacity-50 shrink-0 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Send
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      )}

      {supportFallback.available && chatAvailable ? (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[11px] text-slate-600 flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-semibold text-slate-700">Fallback Contact:</span>
          {supportFallback.email ? (
            <span className="inline-flex items-center gap-1">
              <Mail className="h-3 w-3" /> {supportFallback.email}
            </span>
          ) : null}
          {supportFallback.phone ? (
            <span className="inline-flex items-center gap-1">
              <Phone className="h-3 w-3" /> {supportFallback.phone}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
