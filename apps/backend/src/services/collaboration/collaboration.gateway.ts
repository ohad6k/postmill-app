import { Injectable, Logger } from '@nestjs/common';
import * as http from 'http';
import * as ws from 'ws';
import * as Y from 'yjs';

interface RoomClients {
  clients: Set<ws.WebSocket>;
  ydoc: Y.Doc;
  cleanupTimer?: ReturnType<typeof setTimeout>;
}

@Injectable()
export class CollaborationGateway {
  private readonly logger = new Logger(CollaborationGateway.name);
  private wss: ws.Server | null = null;
  private rooms = new Map<string, RoomClients>();
  private clientRoom = new WeakMap<ws.WebSocket, string>();

  initialize(server: http.Server, auth?: (token: string) => Promise<{userId: string; orgId: string} | null>) {
    this.wss = new ws.WebSocketServer({ server, path: '/collaboration' });

    this.wss.on('connection', (socket, req) => {
      const url = new URL(req.url || '/', `http://${req.headers.host}`);
      const token = url.searchParams.get('token') || this._extractTokenFromCookie(req);

      if (auth) {
        if (!token) {
          this._closeSocket(socket, 4001, 'Authentication required');
          return;
        }
        auth(token).then((user) => {
          // The client can navigate away, close the tab, or drop the connection while
          // authentication is in flight. A join after that close would add the dead
          // socket to the room's client set, send on a closed socket, and attach the
          // `close` listener after the close event already fired — so the cleanup
          // timer is never armed and the room stays retained forever. Discard the
          // resolved authentication state instead of joining.
          if (socket.readyState !== ws.WebSocket.OPEN) {
            this.logger.debug(
              'Collaboration: discarding a connection that closed during authentication'
            );
            return;
          }
          if (!user) {
            this._closeSocket(socket, 4002, 'Invalid token');
            return;
          }
          this._handleConnection(socket, req, url, user.orgId);
        }).catch(() => {
          this._closeSocket(socket, 4002, 'Invalid token');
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

  private _handleConnection(socket: ws.WebSocket, req: http.IncomingMessage, url: URL, orgId?: string) {
      // Defensive: a socket that is already closing/closed must not create or join a
      // room. Callers also check before invoking this, but keeping the guard here
      // makes the join path safe for any future caller.
      if (socket.readyState !== ws.WebSocket.OPEN) return;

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
            if (client !== socket && client.readyState === ws.WebSocket.OPEN) {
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

      socket.on('error', (err) => this.logger.warn(`Socket error: ${err.message}`));
  }

  getConnectedCount(roomName: string): number {
    const room = this.rooms.get(roomName);
    if (!room) return 0;
    return Array.from(room.clients).filter(
      (c) => c.readyState === ws.WebSocket.OPEN
    ).length;
  }

  private _closeSocket(socket: ws.WebSocket, code: number, reason: string) {
    // `ws#close` on an already-closed socket is a no-op, but skipping it keeps the
    // server from attempting another close handshake on a dead connection.
    if (
      socket.readyState === ws.WebSocket.OPEN ||
      socket.readyState === ws.WebSocket.CONNECTING
    ) {
      socket.close(code, reason);
    }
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
