import {
  ArrowLeft,
  Check,
  CheckCheck,
  Clock,
  Download,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  Mic,
  Paperclip,
  Plus,
  Search,
  Send,
  Shield,
  Square,
  Users,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews.tsx';
import { SubscriptionRequestForm } from '../components/SubscriptionRequestForm.tsx';
import type { SubscriptionRequestType } from '../../shared/types/subscriptionRequest.ts';
import { usePlatform } from '../context/PlatformContext.tsx';
import {
  enqueueOfflineChatMessage,
  listQueuedChatMessages,
  removeQueuedChatMessage,
  type QueuedAlphaChatMessage,
} from '../lib/alphaOfflineQueue.ts';
import { alphaRealtimeClient } from '../lib/alphaRealtimeClient.ts';
import { useBackHandler } from '../lib/backNavigation.ts';
import type {
  AlphaAttachmentMeta,
  AlphaContactOption,
  AlphaConversationRecord,
  AlphaConversationType,
  AlphaMessageRecord,
} from '../../shared/types/alpha.ts';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(seconds?: number | null): string {
  if (!seconds || seconds <= 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatShortTime(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function conversationTypeLabel(type: AlphaConversationType): string {
  if (type === 'org_broadcast') return 'Organization Channel';
  if (type === 'org_support') return 'Organization Admin Support';
  if (type === 'platform_support') return 'Platform Support';
  return 'Direct Message';
}

function normalizeDownloadEndpoint(downloadUrl: string): string {
  return downloadUrl.replace(/^\/api\/v1/, '');
}

function AttachmentViewer({
  attachment,
  isOwn,
  onDownload,
}: {
  attachment: AlphaAttachmentMeta;
  isOwn: boolean;
  onDownload: (att: AlphaAttachmentMeta) => void;
}) {
  const { apiClient } = usePlatform();
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loadingMedia, setLoadingMedia] = useState(false);

  const shouldAutoLoadMedia =
    attachment.previewKind === 'image' || attachment.previewKind === 'voice';

  useEffect(() => {
    if (!shouldAutoLoadMedia) return;
    let active = true;
    let createdUrl: string | null = null;
    setLoadingMedia(true);
    setPreviewError(null);

    const endpoint = `${normalizeDownloadEndpoint(attachment.downloadUrl)}?inline=1`;
    apiClient
      .downloadBlob(endpoint)
      .then(({ blob }) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setPreviewUrl(createdUrl);
      })
      .catch((err) => {
        if (!active) return;
        setPreviewError(
          err instanceof Error ? err.message : 'Unable to load attachment preview.',
        );
      })
      .finally(() => {
        if (active) setLoadingMedia(false);
      });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [apiClient, attachment.downloadUrl, shouldAutoLoadMedia]);

  if (attachment.previewKind === 'image') {
    return (
      <div className="space-y-1.5">
        {loadingMedia ? (
          <div className="w-56 h-36 rounded-lg bg-slate-200/60 animate-pulse flex items-center justify-center text-xs text-slate-600">
            Loading image...
          </div>
        ) : previewUrl ? (
          <img
            src={previewUrl}
            alt={attachment.fileName}
            referrerPolicy="no-referrer"
            className="max-w-xs max-h-60 rounded-lg object-cover border border-black/10"
          />
        ) : (
          <div className="px-3 py-2 rounded-lg border border-black/15 text-xs flex items-center gap-2">
            <ImageIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{previewError || attachment.fileName}</span>
          </div>
        )}
        <div className="flex items-center justify-between gap-2 text-[11px] opacity-90">
          <span className="truncate max-w-[180px]">{attachment.fileName}</span>
          <button
            type="button"
            data-role-plain="true"
            onClick={() => onDownload(attachment)}
            className={`inline-flex items-center gap-1 underline font-semibold cursor-pointer ${
              isOwn ? 'text-white' : 'text-[var(--m2-text-accent)]'
            }`}
          >
            <Download className="w-3 h-3" aria-hidden="true" />
            Save
          </button>
        </div>
      </div>
    );
  }

  if (attachment.previewKind === 'voice') {
    return (
      <div className="space-y-1.5 min-w-[220px]">
        <div className="flex items-center justify-between gap-2 text-xs font-medium">
          <span className="inline-flex items-center gap-1.5">
            <Mic className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Voice Message
          </span>
          <span className="font-mono tabular-nums text-[11px] opacity-85">
            {formatDuration(attachment.durationSeconds)} · {formatBytes(attachment.sizeBytes)}
          </span>
        </div>
        {loadingMedia ? (
          <div className="h-9 rounded bg-black/10 animate-pulse flex items-center px-3 text-[11px]">
            Loading audio...
          </div>
        ) : previewUrl ? (
          <audio controls preload="metadata" src={previewUrl} className="w-full h-9 max-w-[260px]" />
        ) : (
          <button
            type="button"
            data-role-plain="true"
            onClick={() => onDownload(attachment)}
            className="text-xs underline font-semibold cursor-pointer"
          >
            {previewError ? 'Download audio file' : 'Open audio'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className={`rounded-lg border px-3 py-2 flex items-center justify-between gap-3 ${
        isOwn
          ? 'bg-white/15 border-white/25 text-white'
          : 'bg-slate-50 border-slate-200 text-slate-900'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <FileText className="w-4 h-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-xs font-semibold truncate">{attachment.fileName}</p>
          <p className="text-[11px] opacity-80 font-mono tabular-nums">
            {attachment.extension.toUpperCase()} · {formatBytes(attachment.sizeBytes)}
          </p>
        </div>
      </div>
      <button
        type="button"
        data-role-plain="true"
        onClick={() => onDownload(attachment)}
        aria-label={`Download ${attachment.fileName}`}
        className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer ${
          isOwn
            ? 'bg-white text-slate-900 hover:bg-slate-100'
            : 'bg-white border border-slate-300 text-slate-800 hover:bg-slate-100'
        }`}
      >
        <Download className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Download</span>
      </button>
    </div>
  );
}

export default function ChatView() {
  const { apiClient, principal, activeOrganizationId, effectiveRole, isOnline } =
    usePlatform();

  const canUseSubscriptionRequests = effectiveRole === 'org_admin';
  const [chatTab, setChatTab] = useState<'normal' | 'subscription_request'>('normal');
  const [pendingRequestType, setPendingRequestType] =
    useState<SubscriptionRequestType>('RENEWAL');

  useEffect(() => {
    if (!canUseSubscriptionRequests) {
      setChatTab('normal');
      return;
    }
    const consumeIntent = () => {
      try {
        const stored = window.sessionStorage.getItem('m2_pending_sub_request_type');
        if (
          stored === 'SUBSCRIBE' ||
          stored === 'RENEWAL' ||
          stored === 'CHANGE_PLAN'
        ) {
          window.sessionStorage.removeItem('m2_pending_sub_request_type');
          setPendingRequestType(stored);
          setChatTab('subscription_request');
        }
      } catch {
        // ignore storage errors
      }
    };
    consumeIntent();
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ requestType?: SubscriptionRequestType }>)
        .detail;
      if (
        detail?.requestType === 'SUBSCRIBE' ||
        detail?.requestType === 'RENEWAL' ||
        detail?.requestType === 'CHANGE_PLAN'
      ) {
        setPendingRequestType(detail.requestType);
      }
      setChatTab('subscription_request');
    };
    window.addEventListener('m2-open-subscription-request', handler);
    return () => window.removeEventListener('m2-open-subscription-request', handler);
  }, [canUseSubscriptionRequests]);

  const [conversations, setConversations] = useState<AlphaConversationRecord[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(
    null,
  );
  const [isCompactChatViewport, setIsCompactChatViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false,
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const onChange = () => setIsCompactChatViewport(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  useBackHandler(
    isCompactChatViewport && Boolean(selectedConversationId),
    () => setSelectedConversationId(null),
  );
  const [messages, setMessages] = useState<AlphaMessageRecord[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingThread, setLoadingThread] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [threadNotice, setThreadNotice] = useState<string | null>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [composerText, setComposerText] = useState('');

  // New Chat Modal State
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [contacts, setContacts] = useState<AlphaContactOption[]>([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactSearch, setContactSearch] = useState('');

  // Typing & Realtime State
  const [typingByConv, setTypingByConv] = useState<Record<string, string>>({});
  const typingTimeoutsRef = useRef<Map<string, number>>(new Map());
  const localTypingStopRef = useRef<number | null>(null);

  // Voice Recording State
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);
  const recordIntervalRef = useRef<number | null>(null);
  const recordCancelFlagRef = useRef(false);
  const recordingStartRef = useRef(0);

  // Offline queue snapshot for current user
  const [queuedItems, setQueuedItems] = useState<QueuedAlphaChatMessage[]>([]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const flushingQueueRef = useRef(false);

  const userId = principal?.userId ?? '';

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === selectedConversationId) ?? null,
    [conversations, selectedConversationId],
  );

  const refreshQueueSnapshot = useCallback(() => {
    if (!userId) {
      setQueuedItems([]);
      return;
    }
    setQueuedItems(listQueuedChatMessages(userId));
  }, [userId]);

  const notifyUnreadChanged = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('m2-alpha-chat-updated'));
      window.dispatchEvent(new CustomEvent('m2-notifications-updated'));
    }
  }, []);

  const loadConversations = useCallback(async () => {
    setError(null);
    try {
      const res = await apiClient.get<{
        items: AlphaConversationRecord[];
        totalUnread: number;
      }>('/alpha/chat/conversations');
      setConversations(res.data.items);
      setSelectedConversationId((prev) => {
        if (prev && res.data.items.some((c) => c.id === prev)) {
          return prev;
        }
        return null;
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load your conversations.',
      );
    } finally {
      setLoadingList(false);
    }
  }, [apiClient]);

  const loadThread = useCallback(
    async (convId: string, opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoadingThread(true);
      setThreadNotice(null);
      try {
        const res = await apiClient.get<{
          conversation: AlphaConversationRecord;
          messages: AlphaMessageRecord[];
          hasMore: boolean;
        }>(`/alpha/chat/conversations/${encodeURIComponent(convId)}/messages?limit=50`);
        setMessages(res.data.messages);
        setHasMoreMessages(res.data.hasMore);
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId ? { ...res.data.conversation, unreadCount: 0 } : c,
          ),
        );

        const lastMsg = res.data.messages[res.data.messages.length - 1];
        await apiClient
          .post(`/alpha/chat/conversations/${encodeURIComponent(convId)}/read`, {
            upToMessageId: lastMsg ? Number(lastMsg.id) : null,
          })
          .catch(() => undefined);
        notifyUnreadChanged();
      } catch (err) {
        setThreadNotice(
          err instanceof Error ? err.message : 'Unable to open this conversation.',
        );
      } finally {
        if (!opts?.silent) setLoadingThread(false);
      }
    },
    [apiClient, notifyUnreadChanged],
  );

  const loadOlderMessages = async () => {
    if (!selectedConversationId || messages.length === 0 || loadingOlder) return;
    const oldest = messages[0];
    setLoadingOlder(true);
    try {
      const res = await apiClient.get<{
        conversation: AlphaConversationRecord;
        messages: AlphaMessageRecord[];
        hasMore: boolean;
      }>(
        `/alpha/chat/conversations/${encodeURIComponent(
          selectedConversationId,
        )}/messages?beforeId=${encodeURIComponent(oldest.id)}&limit=50`,
      );
      setMessages((prev) => [...res.data.messages, ...prev]);
      setHasMoreMessages(res.data.hasMore);
    } catch (err) {
      setThreadNotice(
        err instanceof Error ? err.message : 'Unable to load earlier messages.',
      );
    } finally {
      setLoadingOlder(false);
    }
  };

  // Initial conversation list load & reload when org context changes
  useEffect(() => {
    setLoadingList(true);
    void loadConversations();
    refreshQueueSnapshot();
  }, [loadConversations, refreshQueueSnapshot, activeOrganizationId]);

  // Select thread & subscribe via realtime client
  useEffect(() => {
    alphaRealtimeClient.subscribeConversation(selectedConversationId);
    if (!selectedConversationId) {
      setMessages([]);
      setHasMoreMessages(false);
      return;
    }
    void loadThread(selectedConversationId);
  }, [selectedConversationId, loadThread]);

  // Auto-scroll to bottom when messages arrive in selected conversation
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, selectedConversationId]);

  // Flush queued offline chat messages when online returns
  const flushOfflineQueue = useCallback(async () => {
    if (!userId || !isOnline || flushingQueueRef.current) return;
    const pending = listQueuedChatMessages(userId);
    if (pending.length === 0) return;

    flushingQueueRef.current = true;
    try {
      for (const item of pending) {
        try {
          const res = await apiClient.post<{
            message: AlphaMessageRecord;
            deduplicated: boolean;
          }>(
            `/alpha/chat/conversations/${encodeURIComponent(item.conversationId)}/messages`,
            {
              clientMessageId: item.clientMessageId,
              messageType: 'text',
              body: item.body,
            },
          );
          removeQueuedChatMessage(userId, item.clientMessageId);
          if (selectedConversationId === item.conversationId) {
            setMessages((prev) => {
              if (prev.some((m) => m.id === res.data.message.id)) return prev;
              return [...prev, res.data.message];
            });
          }
        } catch {
          // Stop flushing further items on transient error; keep remainder queued
          break;
        }
      }
      refreshQueueSnapshot();
      void loadConversations();
    } finally {
      flushingQueueRef.current = false;
    }
  }, [apiClient, isOnline, loadConversations, refreshQueueSnapshot, selectedConversationId, userId]);

  useEffect(() => {
    if (isOnline) {
      void flushOfflineQueue();
    }
  }, [isOnline, flushOfflineQueue]);

  // Realtime WS listener
  useEffect(() => {
    const unsub = alphaRealtimeClient.subscribeEvents((evt) => {
      if (evt.type === 'chat:message' && evt.conversationId) {
        const incoming = evt.data as AlphaMessageRecord | undefined;
        if (!incoming) return;
        const normalized: AlphaMessageRecord = {
          ...incoming,
          isOwn: incoming.senderUserId === userId,
        };

        if (evt.conversationId === selectedConversationId) {
          setMessages((prev) => {
            if (prev.some((m) => m.id === normalized.id)) return prev;
            return [...prev, normalized];
          });
          if (!normalized.isOwn) {
            void apiClient
              .post(
                `/alpha/chat/conversations/${encodeURIComponent(
                  evt.conversationId,
                )}/read`,
                { upToMessageId: Number(normalized.id) },
              )
              .then(() => notifyUnreadChanged())
              .catch(() => undefined);
          }
        } else {
          notifyUnreadChanged();
        }
        void loadConversations();
      } else if (evt.type === 'chat:receipt' && evt.conversationId) {
        const receipt = evt.data as
          | { status?: 'DELIVERED' | 'READ'; messageIds?: string[] }
          | undefined;
        if (evt.conversationId === selectedConversationId && receipt?.messageIds?.length) {
          const idSet = new Set(receipt.messageIds);
          const nextStatus = receipt.status ?? 'READ';
          setMessages((prev) =>
            prev.map((m) =>
              idSet.has(m.id)
                ? {
                    ...m,
                    deliveryStatus:
                      nextStatus === 'READ'
                        ? 'READ'
                        : m.deliveryStatus === 'READ'
                          ? 'READ'
                          : 'DELIVERED',
                  }
                : m,
            ),
          );
        }
      } else if (evt.type === 'chat:typing' && evt.conversationId) {
        const payload = evt.data as
          | { userId?: string; displayName?: string; isTyping?: boolean }
          | undefined;
        if (!payload || payload.userId === userId) return;
        const convId = evt.conversationId;
        const existingTimer = typingTimeoutsRef.current.get(convId);
        if (existingTimer) {
          window.clearTimeout(existingTimer);
        }
        if (payload.isTyping) {
          setTypingByConv((prev) => ({
            ...prev,
            [convId]: `${payload.displayName || 'Someone'} is typing...`,
          }));
          const timer = window.setTimeout(() => {
            setTypingByConv((prev) => {
              const next = { ...prev };
              delete next[convId];
              return next;
            });
          }, 3000);
          typingTimeoutsRef.current.set(convId, timer);
        } else {
          setTypingByConv((prev) => {
            const next = { ...prev };
            delete next[convId];
            return next;
          });
        }
      } else if (evt.type === 'chat:notification') {
        notifyUnreadChanged();
        void loadConversations();
      }
    });
    return () => {
      unsub();
    };
  }, [apiClient, loadConversations, notifyUnreadChanged, selectedConversationId, userId]);

  // Clean up media recorder on unmount
  useEffect(() => {
    const typingMap = typingTimeoutsRef.current;
    return () => {
      if (recordIntervalRef.current) {
        window.clearInterval(recordIntervalRef.current);
      }
      if (localTypingStopRef.current) {
        window.clearTimeout(localTypingStopRef.current);
      }
      for (const timer of typingMap.values()) {
        window.clearTimeout(timer);
      }
      typingMap.clear();
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const openNewChatModal = async () => {
    setNewChatOpen(true);
    setContactSearch('');
    setContactsLoading(true);
    try {
      const res = await apiClient.get<{ items: AlphaContactOption[] }>(
        '/alpha/chat/contacts',
      );
      setContacts(res.data.items);
    } catch (err) {
      setThreadNotice(
        err instanceof Error ? err.message : 'Unable to load authorized contacts.',
      );
    } finally {
      setContactsLoading(false);
    }
  };

  const handleStartConversation = async (params: {
    conversationType: AlphaConversationType;
    targetUserId?: number | null;
    title?: string | null;
  }) => {
    setThreadNotice(null);
    try {
      const res = await apiClient.post<{ conversation: AlphaConversationRecord }>(
        '/alpha/chat/conversations',
        params,
      );
      const conv = res.data.conversation;
      setConversations((prev) => {
        const filtered = prev.filter((c) => c.id !== conv.id);
        return [conv, ...filtered];
      });
      setSelectedConversationId(conv.id);
      setNewChatOpen(false);
    } catch (err) {
      setThreadNotice(
        err instanceof Error ? err.message : 'Unable to start conversation.',
      );
    }
  };

  const handleSendText = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedConversationId || sending) return;
    const text = composerText.trim();
    if (!text) return;

    const clientMessageId = `cmsg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setComposerText('');
    alphaRealtimeClient.sendTyping(selectedConversationId, false);

    if (!isOnline) {
      if (userId) {
        enqueueOfflineChatMessage(userId, {
          clientMessageId,
          conversationId: selectedConversationId,
          body: text,
          createdAt: new Date().toISOString(),
        });
        refreshQueueSnapshot();
      }
      return;
    }

    setSending(true);
    setThreadNotice(null);
    try {
      const res = await apiClient.post<{
        message: AlphaMessageRecord;
        deduplicated: boolean;
      }>(
        `/alpha/chat/conversations/${encodeURIComponent(selectedConversationId)}/messages`,
        {
          clientMessageId,
          messageType: 'text',
          body: text,
        },
      );
      setMessages((prev) => {
        if (prev.some((m) => m.id === res.data.message.id)) return prev;
        return [...prev, res.data.message];
      });
      void loadConversations();
    } catch (err) {
      // Queue offline if network error occurred
      if (userId && !navigator.onLine) {
        enqueueOfflineChatMessage(userId, {
          clientMessageId,
          conversationId: selectedConversationId,
          body: text,
          createdAt: new Date().toISOString(),
        });
        refreshQueueSnapshot();
      } else {
        setComposerText(text);
        setThreadNotice(
          err instanceof Error ? err.message : 'Unable to send message.',
        );
      }
    } finally {
      setSending(false);
    }
  };

  const handleComposerChange = (val: string) => {
    setComposerText(val);
    if (!selectedConversationId) return;
    alphaRealtimeClient.sendTyping(selectedConversationId, Boolean(val.trim()));
    if (localTypingStopRef.current) {
      window.clearTimeout(localTypingStopRef.current);
    }
    localTypingStopRef.current = window.setTimeout(() => {
      if (selectedConversationId) {
        alphaRealtimeClient.sendTyping(selectedConversationId, false);
      }
    }, 2000);
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSendText();
    }
  };

  const handleFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedConversationId) return;
    if (!isOnline) {
      setThreadNotice('Attachments require an active connection.');
      return;
    }

    setUploading(true);
    setThreadNotice(null);
    try {
      const mime = file.type || 'application/octet-stream';
      const uploadRes = await apiClient.uploadBinary<{
        attachment: AlphaAttachmentMeta;
      }>(
        `/alpha/chat/conversations/${encodeURIComponent(
          selectedConversationId,
        )}/attachments`,
        file,
        {
          'Content-Type': mime,
          'X-File-Name': encodeURIComponent(file.name),
          'X-Mime-Type': mime,
        },
      );
      const att = uploadRes.data.attachment;
      const messageType =
        att.previewKind === 'image'
          ? 'image'
          : att.previewKind === 'voice'
            ? 'voice'
            : 'document';

      const msgRes = await apiClient.post<{
        message: AlphaMessageRecord;
      }>(
        `/alpha/chat/conversations/${encodeURIComponent(
          selectedConversationId,
        )}/messages`,
        {
          clientMessageId: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          messageType,
          body: composerText.trim(),
          alphaAttachmentId: Number(att.alphaAttachmentId),
        },
      );
      setComposerText('');
      setMessages((prev) => {
        if (prev.some((m) => m.id === msgRes.data.message.id)) return prev;
        return [...prev, msgRes.data.message];
      });
      void loadConversations();
    } catch (err) {
      setThreadNotice(
        err instanceof Error ? err.message : 'Unable to upload attachment.',
      );
    } finally {
      setUploading(false);
    }
  };

  const startVoiceRecording = async () => {
    if (!selectedConversationId || isRecording) return;
    if (!isOnline) {
      setThreadNotice('Voice messages require an active connection.');
      return;
    }
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setThreadNotice('Voice recording is not supported in this browser.');
      return;
    }

    setThreadNotice(null);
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
      recordCancelFlagRef.current = false;
      recordingStartRef.current = Date.now();
      setRecordingSeconds(0);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        if (recordIntervalRef.current) {
          window.clearInterval(recordIntervalRef.current);
          recordIntervalRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;
        setIsRecording(false);

        if (recordCancelFlagRef.current || audioChunksRef.current.length === 0) {
          return;
        }

        const resolvedMime = recorder.mimeType || mimeType || 'audio/webm';
        const ext = resolvedMime.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(audioChunksRef.current, { type: resolvedMime });
        const durationSec = Math.max(
          1,
          Math.round((Date.now() - recordingStartRef.current) / 1000),
        );
        const fileName = `voice_${Date.now()}.${ext}`;

        setUploading(true);
        try {
          const uploadRes = await apiClient.uploadBinary<{
            attachment: AlphaAttachmentMeta;
          }>(
            `/alpha/chat/conversations/${encodeURIComponent(
              selectedConversationId,
            )}/attachments`,
            blob,
            {
              'Content-Type': resolvedMime,
              'X-File-Name': encodeURIComponent(fileName),
              'X-Mime-Type': resolvedMime,
              'X-Duration-Seconds': String(durationSec),
            },
          );
          const att = uploadRes.data.attachment;
          const msgRes = await apiClient.post<{
            message: AlphaMessageRecord;
          }>(
            `/alpha/chat/conversations/${encodeURIComponent(
              selectedConversationId,
            )}/messages`,
            {
              clientMessageId: `voice_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              messageType: 'voice',
              body: '',
              alphaAttachmentId: Number(att.alphaAttachmentId),
            },
          );
          setMessages((prev) => {
            if (prev.some((m) => m.id === msgRes.data.message.id)) return prev;
            return [...prev, msgRes.data.message];
          });
          void loadConversations();
        } catch (err) {
          setThreadNotice(
            err instanceof Error ? err.message : 'Unable to send voice message.',
          );
        } finally {
          setUploading(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setIsRecording(true);
      recordIntervalRef.current = window.setInterval(() => {
        setRecordingSeconds(
          Math.floor((Date.now() - recordingStartRef.current) / 1000),
        );
      }, 500);
    } catch (err) {
      setThreadNotice(
        err instanceof Error
          ? err.message
          : 'Microphone access was denied or unavailable.',
      );
    }
  };

  const stopVoiceRecording = (cancel: boolean) => {
    recordCancelFlagRef.current = cancel;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      setIsRecording(false);
    }
  };

  const handleDownloadAttachment = async (att: AlphaAttachmentMeta) => {
    try {
      const endpoint = normalizeDownloadEndpoint(att.downloadUrl);
      const { blob, fileName } = await apiClient.downloadBlob(endpoint);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = att.fileName || fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setThreadNotice(
        err instanceof Error ? err.message : 'Unable to download attachment.',
      );
    }
  };

  const filteredConversations = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        (c.lastMessagePreview ?? '').toLowerCase().includes(q) ||
        c.participants.some(
          (p) =>
            p.displayName.toLowerCase().includes(q) ||
            (p.assignedUid ?? '').toLowerCase().includes(q),
        ),
    );
  }, [conversations, searchTerm]);

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.displayName.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        (c.assignedUid ?? '').toLowerCase().includes(q),
    );
  }, [contacts, contactSearch]);

  const activeQueuedForThread = useMemo(
    () =>
      queuedItems.filter((item) => item.conversationId === selectedConversationId),
    [queuedItems, selectedConversationId],
  );

  return (
    <div className="space-y-4">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">CHAT</h1>
          <p className="mt-1 text-xs sm:text-sm opacity-90">
            {chatTab === 'subscription_request' && canUseSubscriptionRequests
              ? 'Submit manual bank-payment renewal or plan-change requests directly to Super Admin.'
              : 'Private, organization, and support messaging with voice notes and files.'}
          </p>
        </div>
        {chatTab === 'normal' ? (
          <button
            type="button"
            onClick={() => void openNewChatModal()}
            className="m2-tactile-btn min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>New Conversation</span>
          </button>
        ) : null}
      </header>

      {canUseSubscriptionRequests ? (
        <div
          role="tablist"
          aria-label="Chat sections"
          className="inline-flex flex-wrap items-center gap-2 p-1.5 bg-white border-[1.5px] border-[var(--m2-border-subtle)] rounded-xl"
        >
          <button
            type="button"
            role="tab"
            aria-selected={chatTab === 'normal'}
            onClick={() => setChatTab('normal')}
            className={`min-h-[40px] px-4 py-2 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
              chatTab === 'normal'
                ? 'bg-[var(--m2-accent-solid)] text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            NORMAL CHAT
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={chatTab === 'subscription_request'}
            onClick={() => setChatTab('subscription_request')}
            className={`min-h-[40px] px-4 py-2 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
              chatTab === 'subscription_request'
                ? 'bg-[var(--m2-accent-solid)] text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            SUBSCRIPTION REQUEST
          </button>
        </div>
      ) : null}

      {chatTab === 'subscription_request' && canUseSubscriptionRequests ? (
        <SubscriptionRequestForm initialRequestType={pendingRequestType} />
      ) : (
        <>
          {error ? (
            <ErrorState
              title="Unable to load messages"
              message={error}
              onRetry={() => void loadConversations()}
            />
          ) : null}

          <div className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-[340px_1fr] h-[calc(100dvh-250px)] min-h-[520px]">
        {/* Left Conversation List */}
        <aside
          className={`border-b lg:border-b-0 lg:border-r border-[var(--m2-border-subtle)] flex flex-col min-h-0 ${
            selectedConversationId ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="p-3.5 border-b border-[var(--m2-border-subtle)] space-y-2.5 shrink-0">
            <div className="relative">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search conversations..."
                aria-label="Search conversations"
                className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-xs sm:text-sm bg-[var(--m2-bg-input)] border border-[var(--m2-border-subtle)] rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--m2-border-focus)]"
              />
            </div>

            {effectiveRole === 'org_user' ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void handleStartConversation({
                      conversationType: 'org_support',
                      title: 'Organization Support',
                    })
                  }
                  className="flex-1 min-h-[36px] px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-[var(--m2-border-subtle)] bg-slate-50 hover:bg-blue-50 text-slate-800 whitespace-nowrap truncate cursor-pointer"
                >
                  Message Org Admin
                </button>
              </div>
            ) : effectiveRole === 'org_admin' ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void handleStartConversation({
                      conversationType: 'org_broadcast',
                      title: 'Organization Channel',
                    })
                  }
                  className="flex-1 min-h-[36px] px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-[var(--m2-border-subtle)] bg-slate-50 hover:bg-blue-50 text-slate-800 whitespace-nowrap truncate cursor-pointer"
                >
                  Org Channel
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleStartConversation({
                      conversationType: 'platform_support',
                      title: 'Super Admin Support',
                    })
                  }
                  className="flex-1 min-h-[36px] px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-[var(--m2-border-subtle)] bg-slate-50 hover:bg-blue-50 text-slate-800 whitespace-nowrap truncate cursor-pointer"
                >
                  Super Admin Support
                </button>
              </div>
            ) : null}
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {loadingList ? (
              <div className="p-4">
                <LoadingState label="Loading threads..." rows={4} />
              </div>
            ) : filteredConversations.length === 0 ? (
              <div className="p-6 text-center space-y-3">
                <MessageSquare
                  className="w-8 h-8 text-slate-400 mx-auto"
                  aria-hidden="true"
                />
                <p className="text-sm font-semibold text-slate-900">
                  No conversations yet
                </p>
                <p className="text-xs text-slate-600">
                  Start a direct message, organization conversation, or support thread.
                </p>
                <button
                  type="button"
                  onClick={() => void openNewChatModal()}
                  className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg m2-tactile-btn cursor-pointer"
                >
                  Start Conversation
                </button>
              </div>
            ) : (
              filteredConversations.map((conv) => {
                const selected = conv.id === selectedConversationId;
                const peerTyping = typingByConv[conv.id];
                return (
                  <button
                    key={conv.id}
                    type="button"
                    data-role-plain="true"
                    onClick={() => setSelectedConversationId(conv.id)}
                    className={`w-full text-left px-4 py-3.5 transition-colors flex items-start justify-between gap-2.5 cursor-pointer ${
                      selected
                        ? 'bg-[var(--m2-accent-soft)]'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-slate-900 truncate">
                          {conv.title}
                        </p>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                          {formatShortTime(conv.lastMessageAt || conv.updatedAt)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 truncate">
                        {conversationTypeLabel(conv.conversationType)}
                        {conv.organizationName ? ` · ${conv.organizationName}` : ''}
                      </p>
                      <p className="text-xs text-slate-600 truncate">
                        {peerTyping
                          ? peerTyping
                          : conv.lastMessagePreview || 'No messages yet'}
                      </p>
                    </div>
                    {conv.unreadCount > 0 ? (
                      <span
                        data-badge="true"
                        className="min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-mono tabular-nums font-bold flex items-center justify-center shrink-0 mt-0.5"
                      >
                        {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
                      </span>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Thread Panel */}
        <section
          className={`flex flex-col min-h-0 bg-slate-50/40 ${
            selectedConversationId ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {!activeConversation ? (
            <div className="flex-1 flex items-center justify-center p-6">
              <EmptyState
                title="Select a conversation"
                description="Choose an existing thread or start a new conversation with your team or support."
                action={
                  <button
                    type="button"
                    onClick={() => void openNewChatModal()}
                    className="m2-tactile-btn min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span>New Conversation</span>
                  </button>
                }
              />
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <div className="m2-gradient-section-header px-4 py-3 border-b border-[var(--m2-border-subtle)] flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <button
                    type="button"
                    data-role-plain="true"
                    onClick={() => setSelectedConversationId(null)}
                    aria-label="Back to conversations"
                    className="lg:hidden min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-black/5 cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <div className="min-w-0">
                    <h2 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                      {activeConversation.title}
                    </h2>
                    <p className="text-xs text-slate-600 truncate">
                      {conversationTypeLabel(activeConversation.conversationType)}
                      {' · '}
                      <span className="tabular-nums">
                        {activeConversation.participants.length} participant
                        {activeConversation.participants.length === 1 ? '' : 's'}
                      </span>
                      {typingByConv[activeConversation.id]
                        ? ` · ${typingByConv[activeConversation.id]}`
                        : ''}
                    </p>
                  </div>
                </div>
              </div>

              {threadNotice ? (
                <div
                  role="alert"
                  className="px-4 py-2 bg-red-50 border-b border-red-200 text-xs text-red-800 flex items-center justify-between gap-2 shrink-0"
                >
                  <span>{threadNotice}</span>
                  <button
                    type="button"
                    data-role-plain="true"
                    onClick={() => setThreadNotice(null)}
                    className="p-1 text-red-700 hover:text-red-900 cursor-pointer"
                    aria-label="Dismiss notice"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : null}

              {/* Message Timeline */}
              <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
                {hasMoreMessages ? (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      data-role-plain="true"
                      onClick={() => void loadOlderMessages()}
                      disabled={loadingOlder}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      {loadingOlder ? 'Loading...' : 'Load earlier messages'}
                    </button>
                  </div>
                ) : null}

                {loadingThread ? (
                  <LoadingState label="Loading messages..." rows={4} />
                ) : messages.length === 0 && activeQueuedForThread.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-center py-12">
                    <p className="text-sm text-slate-500">
                      No messages in this conversation yet. Send the first message below.
                    </p>
                  </div>
                ) : (
                  <>
                    {messages.map((msg) => (
                      <div
                        key={msg.id}
                        className={`flex ${msg.isOwn ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[82%] sm:max-w-[70%] rounded-2xl px-4 py-2.5 space-y-1.5 shadow-xs ${
                            msg.isOwn
                              ? 'bg-[var(--m2-accent-solid)] text-white'
                              : 'bg-white border border-slate-200 text-slate-900'
                          }`}
                        >
                          {!msg.isOwn ? (
                            <p className="text-[11px] font-semibold opacity-75">
                              {msg.senderName}
                              {msg.senderUid ? ` · ${msg.senderUid}` : ''}
                            </p>
                          ) : null}

                          {msg.attachment ? (
                            <AttachmentViewer
                              attachment={msg.attachment}
                              isOwn={msg.isOwn}
                              onDownload={(att) => void handleDownloadAttachment(att)}
                            />
                          ) : null}

                          {msg.body ? (
                            <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                              {msg.body}
                            </p>
                          ) : null}

                          <div
                            className={`flex items-center justify-end gap-1.5 text-[10px] font-mono tabular-nums ${
                              msg.isOwn ? 'text-white/85' : 'text-slate-500'
                            }`}
                          >
                            <span>{formatShortTime(msg.createdAt)}</span>
                            {msg.isOwn ? (
                              msg.deliveryStatus === 'READ' ? (
                                <span
                                  className="inline-flex items-center gap-0.5"
                                  title="Read"
                                >
                                  <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Read</span>
                                </span>
                              ) : msg.deliveryStatus === 'DELIVERED' ? (
                                <span
                                  className="inline-flex items-center gap-0.5"
                                  title="Delivered"
                                >
                                  <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Delivered</span>
                                </span>
                              ) : (
                                <span
                                  className="inline-flex items-center gap-0.5"
                                  title="Sent"
                                >
                                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Sent</span>
                                </span>
                              )
                            ) : null}
                          </div>
                        </div>
                      </div>
                    ))}

                    {activeQueuedForThread.map((queued) => (
                      <div key={queued.clientMessageId} className="flex justify-end">
                        <div className="max-w-[82%] sm:max-w-[70%] rounded-2xl px-4 py-2.5 space-y-1 bg-slate-700 text-white opacity-90">
                          <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                            {queued.body}
                          </p>
                          <div className="flex items-center justify-end gap-1 text-[10px] font-mono tabular-nums text-white/85">
                            <Clock className="w-3 h-3" aria-hidden="true" />
                            <span>Queued offline</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Composer Bar */}
              <form
                onSubmit={(e) => void handleSendText(e)}
                className="p-3 sm:p-4 bg-white border-t border-[var(--m2-border-subtle)] space-y-2 shrink-0"
              >
                {isRecording ? (
                  <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-red-50 border border-red-200">
                    <div className="flex items-center gap-2 text-xs font-semibold text-red-900">
                      <Mic className="w-4 h-4 text-red-600" aria-hidden="true" />
                      <span>Recording voice message</span>
                      <span className="font-mono tabular-nums">
                        {formatDuration(recordingSeconds)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        data-role-plain="true"
                        onClick={() => stopVoiceRecording(true)}
                        className="min-h-[36px] px-3 py-1 text-xs font-semibold rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => stopVoiceRecording(false)}
                        className="min-h-[36px] px-3 py-1 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Square className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Send Voice</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-end gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="hidden"
                      accept=".png,.jpg,.jpeg,.webp,.pdf,.xlsx,.csv,.docx,.txt,.json,.webm,.ogg,.wav,.mp3,.m4a"
                      onChange={(e) => void handleFileSelected(e)}
                    />
                    <button
                      type="button"
                      data-role-plain="true"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploading || sending}
                      title="Attach image or document"
                      aria-label="Attach image or document"
                      className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Paperclip className="w-4 h-4" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      data-role-plain="true"
                      onClick={() => void startVoiceRecording()}
                      disabled={uploading || sending}
                      title="Record voice message"
                      aria-label="Record voice message"
                      className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Mic className="w-4 h-4" aria-hidden="true" />
                    </button>

                    <textarea
                      rows={1}
                      value={composerText}
                      onChange={(e) => handleComposerChange(e.target.value)}
                      onKeyDown={handleComposerKeyDown}
                      placeholder={
                        uploading
                          ? 'Uploading attachment...'
                          : isOnline
                            ? 'Write a message...'
                            : 'Offline mode — text messages will queue automatically...'
                      }
                      aria-label="Message input"
                      disabled={uploading}
                      className="flex-1 min-h-[42px] max-h-28 px-3.5 py-2.5 text-sm bg-[var(--m2-bg-input)] border border-[var(--m2-border-subtle)] rounded-xl resize-none focus:outline-none focus:ring-2 focus:ring-[var(--m2-border-focus)]"
                    />

                    <button
                      type="submit"
                      disabled={sending || uploading || !composerText.trim()}
                      className="m2-tactile-btn min-h-[42px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Send className="w-4 h-4" aria-hidden="true" />
                      <span>{sending ? 'Sending...' : 'Send'}</span>
                    </button>
                  </div>
                )}
              </form>
            </>
          )}
        </section>
      </div>
        </>
      )}

      {/* New Conversation Dialog */}
      {newChatOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-label="Start new conversation"
        >
          <div className="m2-blue-card bg-white border-[1.5px] rounded-2xl w-full max-w-lg max-h-[85dvh] flex flex-col overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900">
                Start New Conversation
              </h2>
              <button
                type="button"
                data-role-plain="true"
                onClick={() => setNewChatOpen(false)}
                aria-label="Close modal"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-black/5 cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-4 space-y-4 overflow-y-auto">
              {/* Role-Appropriate Quick Support / Group Channels */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-600">
                  Authorized Channels
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {activeOrganizationId ? (
                    <button
                      type="button"
                      data-role-plain="true"
                      onClick={() =>
                        void handleStartConversation({
                          conversationType: 'org_support',
                          title: 'Organization Support',
                        })
                      }
                      className="p-3 text-left rounded-xl border border-slate-200 hover:border-[var(--m2-border-strong)] hover:bg-blue-50/40 flex items-center gap-2.5 cursor-pointer"
                    >
                      <Shield
                        className="w-4 h-4 text-[var(--m2-text-accent)] shrink-0"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900">
                          Organization Support
                        </p>
                        <p className="text-[11px] text-slate-600 truncate">
                          Message your Team Admin
                        </p>
                      </div>
                    </button>
                  ) : null}

                  {effectiveRole === 'org_admin' && activeOrganizationId ? (
                    <button
                      type="button"
                      data-role-plain="true"
                      onClick={() =>
                        void handleStartConversation({
                          conversationType: 'org_broadcast',
                          title: 'Organization Channel',
                        })
                      }
                      className="p-3 text-left rounded-xl border border-slate-200 hover:border-[var(--m2-border-strong)] hover:bg-blue-50/40 flex items-center gap-2.5 cursor-pointer"
                    >
                      <Users
                        className="w-4 h-4 text-[var(--m2-text-accent)] shrink-0"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900">
                          Organization Channel
                        </p>
                        <p className="text-[11px] text-slate-600 truncate">
                          Message organization staff
                        </p>
                      </div>
                    </button>
                  ) : null}

                  {effectiveRole === 'org_admin' || !activeOrganizationId ? (
                    <button
                      type="button"
                      data-role-plain="true"
                      onClick={() =>
                        void handleStartConversation({
                          conversationType: 'platform_support',
                          title: 'Platform Support',
                        })
                      }
                      className="p-3 text-left rounded-xl border border-slate-200 hover:border-[var(--m2-border-strong)] hover:bg-blue-50/40 flex items-center gap-2.5 cursor-pointer"
                    >
                      <Shield
                        className="w-4 h-4 text-[var(--m2-text-accent)] shrink-0"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900">
                          Platform Support
                        </p>
                        <p className="text-[11px] text-slate-600 truncate">
                          Reach Super Admin support
                        </p>
                      </div>
                    </button>
                  ) : null}
                </div>
              </div>

              {/* Direct Contacts */}
              <div className="space-y-2.5">
                <p className="text-xs font-semibold text-slate-600">
                  Authorized People
                </p>
                <div className="relative">
                  <Search
                    className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={contactSearch}
                    onChange={(e) => setContactSearch(e.target.value)}
                    placeholder="Filter by name, email, or UID..."
                    className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-sm bg-[var(--m2-bg-input)] border border-[var(--m2-border-subtle)] rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--m2-border-focus)]"
                  />
                </div>

                {contactsLoading ? (
                  <LoadingState label="Loading contacts..." rows={3} />
                ) : filteredContacts.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">
                    No matching authorized contacts found.
                  </p>
                ) : (
                  <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                    {filteredContacts.map((contact) => (
                      <button
                        key={`${contact.userId}-${contact.organizationId ?? 'platform'}`}
                        type="button"
                        data-role-plain="true"
                        onClick={() =>
                          void handleStartConversation({
                            conversationType: 'private_direct',
                            targetUserId: Number(contact.userId),
                          })
                        }
                        className="w-full text-left px-3.5 py-2.5 hover:bg-blue-50/50 flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">
                            {contact.displayName}
                          </p>
                          <p className="text-xs text-slate-600 truncate">
                            {contact.platformRole === 'super_admin'
                              ? 'Super Admin'
                              : contact.membershipRole === 'org_admin'
                                ? 'Team Admin'
                                : 'User'}
                            {contact.assignedUid ? ` · ${contact.assignedUid}` : ''}
                            {contact.organizationName
                              ? ` · ${contact.organizationName}`
                              : ''}
                          </p>
                        </div>
                        <span className="text-xs font-semibold text-[var(--m2-text-accent)] shrink-0">
                          Message
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
