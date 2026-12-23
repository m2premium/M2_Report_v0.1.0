export interface QueuedAlphaChatMessage {
  readonly clientMessageId: string;
  readonly conversationId: string;
  readonly body: string;
  readonly createdAt: string;
}

const PREFIX = 'm2_alpha_chat_queue_v1_';

function storageKey(userId: string): string {
  return `${PREFIX}${userId}`;
}

export function listQueuedChatMessages(
  userId: string,
  conversationId?: string,
): QueuedAlphaChatMessage[] {
  if (typeof window === 'undefined' || !userId) return [];
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as QueuedAlphaChatMessage[];
    if (!Array.isArray(parsed)) return [];
    return conversationId
      ? parsed.filter((m) => m.conversationId === conversationId)
      : parsed;
  } catch {
    return [];
  }
}

export function enqueueOfflineChatMessage(
  userId: string,
  item: QueuedAlphaChatMessage,
): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    const existing = listQueuedChatMessages(userId);
    if (existing.some((m) => m.clientMessageId === item.clientMessageId)) {
      return;
    }
    const next = [...existing, item].slice(-50);
    window.localStorage.setItem(storageKey(userId), JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
}

export function removeQueuedChatMessage(
  userId: string,
  clientMessageId: string,
): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    const existing = listQueuedChatMessages(userId);
    const next = existing.filter((m) => m.clientMessageId !== clientMessageId);
    window.localStorage.setItem(storageKey(userId), JSON.stringify(next));
  } catch {
    // ignore
  }
}
