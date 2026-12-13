import type { Response } from 'express';
import type {
  M2GlobalThemeState,
  M2ThemeSyncEvent,
} from '../../shared/types/m2Skin.ts';

interface StreamSubscriber {
  readonly id: string;
  readonly res: Response;
}

export class M2ThemeSynchronizationService {
  private readonly subscribers = new Map<string, StreamSubscriber>();
  private nextClientCounter = 0;

  public subscribeClient(
    res: Response,
    initialState: M2GlobalThemeState,
  ): () => void {
    const id = `m2-skin-sse-${++this.nextClientCounter}`;
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    this.subscribers.set(id, { id, res });

    const initialEvent: M2ThemeSyncEvent = {
      type: 'theme:sync',
      state: initialState,
      timestamp: new Date().toISOString(),
    };
    this.writeSseFrame(res, 'theme:sync', initialEvent);

    const heartbeat = setInterval(() => {
      try {
        if (!res.writableEnded) {
          res.write(': keepalive\n\n');
        }
      } catch {
        this.subscribers.delete(id);
        clearInterval(heartbeat);
      }
    }, 25_000);
    heartbeat.unref();

    return () => {
      clearInterval(heartbeat);
      this.subscribers.delete(id);
    };
  }

  public broadcastThemeChange(state: M2GlobalThemeState): number {
    const event: M2ThemeSyncEvent = {
      type: 'theme:updated',
      state,
      timestamp: new Date().toISOString(),
    };
    let delivered = 0;
    for (const [id, subscriber] of this.subscribers.entries()) {
      try {
        if (!subscriber.res.writableEnded) {
          this.writeSseFrame(subscriber.res, 'theme:updated', event);
          delivered += 1;
        } else {
          this.subscribers.delete(id);
        }
      } catch {
        this.subscribers.delete(id);
      }
    }
    return delivered;
  }

  public getSubscriberCount(): number {
    return this.subscribers.size;
  }

  private writeSseFrame(
    res: Response,
    eventName: string,
    payload: M2ThemeSyncEvent,
  ): void {
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  }
}

export const m2ThemeSynchronizationService =
  new M2ThemeSynchronizationService();
