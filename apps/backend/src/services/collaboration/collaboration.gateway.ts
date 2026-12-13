import { Injectable, Logger } from '@nestjs/common';
import * as http from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import * as Y from 'yjs';

interface RoomClients {
  clients: Set<WebSocket>;
  ydoc: Y.Doc;
  cleanupTimer?: ReturnType<typeof setTimeout>;
}

@Injectable()
export class CollaborationGateway {
  private readonly logger = new Logger(CollaborationGateway.name);
  private wss: WebSocketServer | null = null;
  private rooms = new Map<string, RoomClients>();
  private clientRoom = new WeakMap<WebSocket, string>();

  initialize(server: http.Server, auth?: (token: string) => Promise<{userId: string; orgId: string} | null>) {
    this.wss = new WebSocketServer({ server, path: '/collaboration' });

    this.wss.on('connection', (socket, req) => {
      // Attach the error listener before any branch below can close the socket.
      // `ws` re-emits receiver errors (such as WS_ERR_EXPECTED_MASK from an
      // unmasked client frame) on the WebSocket, and an EventEmitter 'error'
      // with no listener is rethrown as an uncaught exception. A rejected
      // socket can still receive a frame while its close handshake is in
      // flight, so this must cover the 4001/4002 rejection paths too.
      socket.on('error', (err) => this.logger.warn(`Socket error: ${err.message}`));

      const url = new URL(req.url || '/', `http://${req.headers.host}`);
      const token = url.searchParams.get('token') || this._extractTokenFromCookie(req);

      if (auth) {
        if (!token) {
          socket.close(4001, 'Authentication required');
          return;
        }
        auth(token).then((user) => {
          if (!user) {
            socket.close(4002, 'Invalid token');
            return;
          }
          this._handleConnection(socket, req, url, user.orgId);
        }).catch(() => {
          socket.close(4002, 'Invalid token');
        });
      } else {
        this._handleConnection(socket, req, url, undefined);
      }
    });
  }

  async close() {
    const wss = this.wss;
    if (!wss) return;
    this.wss = null;
    for (const client of wss.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }

  private _handleConnection(socket: WebSocket, req: http.IncomingMessage, url: URL, orgId?: string) {
      const rawRoom = url.searchParams.get('room') || 'default';
      const roomName = orgId ? `${orgId}:${rawRoom}` : rawRoom;

      this.logger.log(`Collaboration: client joined room=${roomName}`);

      let room = this.rooms.get(roomName);
      if (!room) {
        room = { clients: new Set(), ydoc: new Y.Doc() };
        this.rooms.set(roomName, room);
      }

      if (room.cleanupTimer) {
        clearTimeout(room.cleanupTimer);
        room.cleanupTimer = undefined;
      }

      room.clients.add(socket);
      this.clientRoom.set(socket, roomName);

      const initialState = Y.encodeStateAsUpdate(room.ydoc);
      socket.send(initialState);

      socket.on('message', (data) => {
        try {
          const update = new Uint8Array(data as ArrayBuffer);
          const currentRoom = this.clientRoom.get(socket);
          if (!currentRoom) return;
          const r = this.rooms.get(currentRoom);
          if (!r) return;
          Y.applyUpdate(r.ydoc, update);

          r.clients.forEach((client) => {
            if (client !== socket && client.readyState === WebSocket.OPEN) {
              client.send(data);
            }
          });
        } catch (err) {
          this.logger.warn(`Failed to apply Yjs update: ${(err as Error).message}`);
        }
      });

      socket.on('close', () => {
        const currentRoom = this.clientRoom.get(socket);
        if (!currentRoom) return;
        const r = this.rooms.get(currentRoom);
        if (!r) return;
        r.clients.delete(socket);
        this.clientRoom.delete(socket);

        if (r.clients.size <= 0) {
          r.cleanupTimer = setTimeout(() => {
            const room = this.rooms.get(currentRoom);
            if (room && room.clients.size <= 0) {
              room.ydoc.destroy();
              this.rooms.delete(currentRoom);
              this.logger.log(`Collaboration: cleaned up room=${currentRoom}`);
            }
          }, 300000);
        }
      });
  }

  getConnectedCount(roomName: string): number {
    const room = this.rooms.get(roomName);
    if (!room) return 0;
    return Array.from(room.clients).filter(
      (c) => c.readyState === WebSocket.OPEN
    ).length;
  }

  private _extractTokenFromCookie(req: http.IncomingMessage): string | null {
    const cookieHeader = req.headers.cookie;
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(';')) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq);
      if (key === 'auth') return trimmed.slice(eq + 1);
    }
    return null;
  }
}
