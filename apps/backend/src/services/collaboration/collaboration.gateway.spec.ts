import { createServer, type Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CollaborationGateway } from './collaboration.gateway';

// Exercises the real HTTP + ws transport: the bug only appears when a client
// disconnects while the asynchronous authentication callback is still pending,
// so the regression test must close a genuine socket mid-authentication.

interface AuthUser {
  userId: string;
  orgId: string;
}

const gateways: CollaborationGateway[] = [];
const servers: Server[] = [];
const sockets: WebSocket[] = [];

async function startGateway(
  auth?: (token: string) => Promise<AuthUser | null>
): Promise<{ gateway: CollaborationGateway; url: string }> {
  const gateway = new CollaborationGateway();
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  gateway.initialize(server, auth);
  gateways.push(gateway);
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { gateway, url: `ws://127.0.0.1:${port}/collaboration` };
}

async function connect(
  url: string,
  query: Record<string, string>
): Promise<{
  socket: WebSocket;
  closed: Promise<{ code: number; reason: string }>;
}> {
  const socket = new WebSocket(`${url}?${new URLSearchParams(query)}`);
  sockets.push(socket);
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.once('close', (code, reason) =>
      resolve({ code, reason: reason.toString() })
    );
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  return { socket, closed };
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 2000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const serverSockets = (gateway: CollaborationGateway): WebSocket[] =>
  Array.from((gateway as any).wss.clients as Set<WebSocket>);

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.terminate();
  }
  for (const gateway of gateways.splice(0)) {
    await gateway.close();
  }
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('CollaborationGateway socket lifetime', () => {
  it('discards a connection that closes while authentication is pending', async () => {
    let resolveAuth!: (user: AuthUser | null) => void;
    const authResult = new Promise<AuthUser | null>((resolve) => {
      resolveAuth = resolve;
    });
    const auth = vi.fn(() => authResult);
    const { gateway, url } = await startGateway(auth);

    const { socket: client } = await connect(url, {
      token: 'valid-token',
      room: 'design',
    });
    await waitUntil(() => serverSockets(gateway).length === 1);
    expect(auth).toHaveBeenCalledWith('valid-token');

    const [serverSocket] = serverSockets(gateway);
    const serverClosed = new Promise<void>((resolve) =>
      serverSocket.once('close', resolve)
    );
    client.close();
    await serverClosed;
    expect(serverSocket.readyState).toBe(WebSocket.CLOSED);

    // Authentication resolves after the socket is already gone. The dead socket
    // must not be joined, its room must not be created, and no cleanup state may
    // be left behind that would retain a Y.Doc.
    resolveAuth({ userId: 'user-1', orgId: 'org-1' });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect((gateway as any).rooms.size).toBe(0);
    expect(gateway.getConnectedCount('org-1:design')).toBe(0);
  });

  it('keeps the room usable for later joins after an early disconnect', async () => {
    let resolveAbandoned!: (user: AuthUser | null) => void;
    const abandonedAuth = new Promise<AuthUser | null>((resolve) => {
      resolveAbandoned = resolve;
    });
    let call = 0;
    const { gateway, url } = await startGateway(() => {
      call += 1;
      return call === 1
        ? abandonedAuth
        : Promise.resolve({ userId: 'user-2', orgId: 'org-1' });
    });

    const abandoned = await connect(url, { token: 'abandoned', room: 'design' });
    await waitUntil(() => serverSockets(gateway).length === 1);
    const [abandonedServerSocket] = serverSockets(gateway);
    const abandonedClosed = new Promise<void>((resolve) =>
      abandonedServerSocket.once('close', resolve)
    );
    abandoned.socket.close();
    await abandonedClosed;
    resolveAbandoned({ userId: 'user-1', orgId: 'org-1' });

    const { socket: active } = await connect(url, {
      token: 'active',
      room: 'design',
    });
    const room = (gateway as any).rooms.get('org-1:design');
    expect(room).toBeDefined();
    expect(room.clients.size).toBe(1);
    expect(gateway.getConnectedCount('org-1:design')).toBe(1);

    // When the legitimate peer leaves, the room is empty (the dead socket is not
    // lingering in the client set) and the cleanup timer is armed.
    const [activeServerSocket] = Array.from(room.clients) as WebSocket[];
    const roomClosed = new Promise<void>((resolve) =>
      activeServerSocket.once('close', resolve)
    );
    active.close();
    await roomClosed;
    await waitUntil(() => room.clients.size === 0);
    expect(room.cleanupTimer).toBeDefined();
  });

  it('still rejects an open socket when authentication returns null', async () => {
    let resolveAuth!: (user: AuthUser | null) => void;
    const authResult = new Promise<AuthUser | null>((resolve) => {
      resolveAuth = resolve;
    });
    const { gateway, url } = await startGateway(() => authResult);

    const { closed } = await connect(url, { token: 'invalid', room: 'design' });
    await waitUntil(() => serverSockets(gateway).length === 1);
    resolveAuth(null);

    await expect(closed).resolves.toMatchObject({ code: 4002 });
    expect((gateway as any).rooms.size).toBe(0);
  });

  it('does not create a room when handed an already-closed socket', () => {
    const gateway = new CollaborationGateway();
    gateways.push(gateway);
    const closedSocket = {
      readyState: WebSocket.CLOSED,
      send: vi.fn(),
      on: vi.fn(),
    } as unknown as WebSocket;

    (gateway as any)._handleConnection(
      closedSocket,
      {} as any,
      new URL('http://localhost/collaboration?room=design'),
      'org-1'
    );

    expect((gateway as any).rooms.size).toBe(0);
    expect(closedSocket.send).not.toHaveBeenCalled();
    expect(closedSocket.on).not.toHaveBeenCalled();
  });
});
