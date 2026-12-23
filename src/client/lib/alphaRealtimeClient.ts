import type { AlphaRealtimeEventPayload } from '../../shared/types/alpha.ts';

type EventListener = (event: AlphaRealtimeEventPayload) => void;
type StatusListener = (connected: boolean) => void;

class AlphaRealtimeClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<EventListener>();
  private statusListeners = new Set<StatusListener>();
  private tokenGetter: (() => Promise<string | null>) | null = null;
  private active = false;
  private connected = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private subscribedConversationId: string | null = null;

  public isConnected(): boolean {
    return this.connected;
  }

  public start(getToken: () => Promise<string | null>): () => void {
    this.tokenGetter = getToken;
    this.active = true;
    void this.connect();

    return () => {
      // Only close if no listeners remain
      if (this.listeners.size === 0 && this.statusListeners.size === 0) {
        this.stop();
      }
    };
  }

  public stop(): void {
    this.active = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.setConnected(false);
  }

  public subscribeEvents(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.connected);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  public subscribeConversation(conversationId: string | null): void {
    this.subscribedConversationId = conversationId;
    if (conversationId && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'subscribe_conversation',
          conversationId,
        }),
      );
    }
  }

  public sendTyping(conversationId: string, isTyping: boolean): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'typing',
          conversationId,
          isTyping,
        }),
      );
    }
  }

  private setConnected(val: boolean): void {
    if (this.connected !== val) {
      this.connected = val;
      for (const l of this.statusListeners) {
        l(val);
      }
    }
  }

  private async connect(): Promise<void> {
    if (!this.active || typeof window === 'undefined') return;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const token = this.tokenGetter ? await this.tokenGetter().catch(() => null) : null;
    if (!token || !this.active) return;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws/alpha?token=${encodeURIComponent(token)}`;

    try {
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.onopen = () => {
        this.reconnectAttempts = 0;
        this.setConnected(true);
        if (this.subscribedConversationId) {
          this.subscribeConversation(this.subscribedConversationId);
        }
      };

      socket.onmessage = (evt) => {
        try {
          const payload = JSON.parse(String(evt.data)) as AlphaRealtimeEventPayload;
          for (const listener of this.listeners) {
            listener(payload);
          }
        } catch {
          // ignore malformed frame
        }
      };

      socket.onclose = () => {
        this.setConnected(false);
        this.ws = null;
        this.scheduleReconnect();
      };

      socket.onerror = () => {
        // onclose will trigger reconnect
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (!this.active || typeof window === 'undefined') return;
    if (this.reconnectTimer !== null) return;
    const delayMs = Math.min(15000, 1200 * Math.pow(1.6, this.reconnectAttempts));
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delayMs);
  }
}

export const alphaRealtimeClient = new AlphaRealtimeClient();
