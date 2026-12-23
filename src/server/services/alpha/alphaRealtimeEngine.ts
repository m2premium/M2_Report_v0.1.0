import type http from 'node:http';
import { URL } from 'node:url';
import type { Duplex } from 'node:stream';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import { verifyBearerTokenToPrincipal } from '../../auth/authService.ts';
import type { AlphaRealtimeEventPayload } from '../../../shared/types/alpha.ts';
import type { AuthenticatedPrincipal } from '../../../shared/types/tenant.ts';
import { isUserConversationParticipant } from './alphaAuthzEngine.ts';

interface AuthedWebSocket extends WebSocket {
  principal?: AuthenticatedPrincipal;
  subscribedConversations?: Set<number>;
  isAlive?: boolean;
}

const WS_PATH = '/ws/alpha';
const userSockets = new Map<number, Set<AuthedWebSocket>>();
const pendingPrincipals = new WeakMap<WebSocket, AuthenticatedPrincipal>();
let activeWss: WebSocketServer | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;
const attachedHttpServers = new WeakSet<http.Server>();

function addUserSocket(userId: number, socket: AuthedWebSocket): void {
  let set = userSockets.get(userId);
  if (!set) {
    set = new Set();
    userSockets.set(userId, set);
  }
  set.add(socket);
}

function removeUserSocket(userId: number, socket: AuthedWebSocket): void {
  const set = userSockets.get(userId);
  if (!set) return;
  set.delete(socket);
  if (set.size === 0) {
    userSockets.delete(userId);
  }
}

function safeSend(socket: WebSocket, payload: AlphaRealtimeEventPayload): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  try {
    socket.send(JSON.stringify(payload));
  } catch {
    // Ignore transient closed socket writes
  }
}

export function hasActiveRealtimeConnection(userId: number): boolean {
  const set = userSockets.get(userId);
  if (!set || set.size === 0) return false;
  for (const sock of set) {
    if (sock.readyState === WebSocket.OPEN) {
      return true;
    }
  }
  return false;
}

export function getConnectedAlphaClientCount(): number {
  let total = 0;
  for (const set of userSockets.values()) {
    for (const sock of set) {
      if (sock.readyState === WebSocket.OPEN) {
        total += 1;
      }
    }
  }
  return total;
}

export function broadcastToAlphaUsers(
  userIds: readonly number[],
  payload: AlphaRealtimeEventPayload,
): number {
  let delivered = 0;
  const uniqueIds = new Set(userIds);
  for (const uid of uniqueIds) {
    const sockets = userSockets.get(uid);
    if (!sockets) continue;
    for (const sock of sockets) {
      if (sock.readyState === WebSocket.OPEN) {
        safeSend(sock, payload);
        delivered += 1;
      }
    }
  }
  return delivered;
}

function rejectUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  try {
    socket.write(
      `HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${reason}`,
    );
  } catch {
    // ignore
  }
  socket.destroy();
}

export function attachAlphaRealtimeServer(httpServer: http.Server): WebSocketServer {
  if (attachedHttpServers.has(httpServer) && activeWss) {
    return activeWss;
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  activeWss = wss;
  attachedHttpServers.add(httpServer);

  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => {
      for (const set of userSockets.values()) {
        for (const ws of set) {
          if (ws.isAlive === false) {
            ws.terminate();
            continue;
          }
          ws.isAlive = false;
          try {
            ws.ping();
          } catch {
            // ignore
          }
        }
      }
    }, 30000);
    heartbeatTimer.unref?.();
  }

  wss.on('connection', (rawWs: WebSocket, _req: http.IncomingMessage) => {
    const ws = rawWs as AuthedWebSocket;
    const principal = pendingPrincipals.get(rawWs);
    pendingPrincipals.delete(rawWs);
    if (!principal) {
      ws.close(1008, 'Unauthorized');
      return;
    }

    const userId = Number(principal.userId);
    ws.principal = principal;
    ws.subscribedConversations = new Set();
    ws.isAlive = true;

    addUserSocket(userId, ws);

    safeSend(ws, {
      type: 'connected',
      data: {
        userId: principal.userId,
        platformRole: principal.platformRole,
      },
      timestamp: new Date().toISOString(),
    });

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', async (raw: RawData) => {
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        const msg = JSON.parse(text) as {
          type?: string;
          conversationId?: string | number;
          isTyping?: boolean;
        };

        if (msg.type === 'ping') {
          safeSend(ws, {
            type: 'pong',
            timestamp: new Date().toISOString(),
          });
          return;
        }

        if (msg.type === 'subscribe_conversation' && msg.conversationId) {
          const convId = Number(msg.conversationId);
          if (!Number.isInteger(convId) || convId <= 0) {
            safeSend(ws, {
              type: 'error',
              data: { message: 'Invalid conversation identifier.' },
              timestamp: new Date().toISOString(),
            });
            return;
          }
          const allowed = await isUserConversationParticipant(convId, userId);
          if (!allowed) {
            safeSend(ws, {
              type: 'error',
              conversationId: String(convId),
              data: { message: 'Access denied for requested conversation.' },
              timestamp: new Date().toISOString(),
            });
            return;
          }
          ws.subscribedConversations?.add(convId);
          return;
        }

        if (msg.type === 'typing' && msg.conversationId) {
          const convId = Number(msg.conversationId);
          if (!Number.isInteger(convId) || convId <= 0) return;
          const allowed = await isUserConversationParticipant(convId, userId);
          if (!allowed) return;
          // Broadcast typing ONLY to other connected sockets subscribed/participating in this thread
          for (const [peerUserId, sockets] of userSockets.entries()) {
            if (peerUserId === userId) continue;
            for (const peerSock of sockets) {
              if (peerSock.subscribedConversations?.has(convId)) {
                safeSend(peerSock, {
                  type: 'chat:typing',
                  conversationId: String(convId),
                  data: {
                    userId: principal.userId,
                    displayName: principal.displayName,
                    isTyping: Boolean(msg.isTyping),
                  },
                  timestamp: new Date().toISOString(),
                });
              }
            }
          }
        }
      } catch {
        safeSend(ws, {
          type: 'error',
          data: { message: 'Invalid realtime frame.' },
          timestamp: new Date().toISOString(),
        });
      }
    });

    ws.on('close', () => {
      removeUserSocket(userId, ws);
    });

    ws.on('error', () => {
      removeUserSocket(userId, ws);
    });
  });

  httpServer.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname !== WS_PATH) {
        return;
      }

      const queryToken = url.searchParams.get('token')?.trim() ?? '';
      const authHeader =
        typeof req.headers.authorization === 'string'
          ? req.headers.authorization
          : '';
      const headerToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : '';
      const token = headerToken || queryToken;

      if (!token) {
        rejectUpgrade(socket, 401, 'Unauthorized');
        return;
      }

      const principal = await verifyBearerTokenToPrincipal({ token }).catch(
        () => null,
      );
      if (!principal || principal.mustChangePassword) {
        rejectUpgrade(socket, 401, 'Unauthorized');
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        pendingPrincipals.set(ws, principal);
        wss.emit('connection', ws, req);
      });
    } catch {
      rejectUpgrade(socket, 401, 'Unauthorized');
    }
  });

  return wss;
}
