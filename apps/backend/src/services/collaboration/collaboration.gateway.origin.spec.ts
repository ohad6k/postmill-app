import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as http from 'http';
import { AddressInfo } from 'net';
import WebSocket from 'ws';
import { CollaborationGateway } from './collaboration.gateway';

const FRONTEND_ORIGIN = 'https://app.example.com';
const MAIN_ORIGIN = 'https://main.example.com';

type CloseInfo = { code: number; reason: string };
type Outcome =
  | { kind: 'closed'; close: CloseInfo }
  | { kind: 'joined' }
  | { kind: 'timeout' };

describe('CollaborationGateway origin validation', () => {
  let gateway: CollaborationGateway;
  let server: http.Server;
  let port: number;
  let auth: ReturnType<
    typeof vi.fn<(token: string) => Promise<{ userId: string; orgId: string } | null>>
  >;

  const stop = async () => {
    await gateway.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // The last client's close schedules the room's five-minute cleanup timer.
    for (const room of (gateway as any).rooms.values()) {
      if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    }
    (gateway as any).rooms.clear();
  };

  const start = async (env: {
    frontendUrl?: string;
    mainUrl?: string;
  } = {}) => {
    vi.stubEnv('FRONTEND_URL', env.frontendUrl ?? FRONTEND_ORIGIN);
    vi.stubEnv('MAIN_URL', env.mainUrl ?? '');
    auth = vi.fn(async (token: string) =>
      token === 'valid-token' ? { userId: 'user-1', orgId: 'org-1' } : null
    );

    gateway = new CollaborationGateway();
    server = http.createServer();
    gateway.initialize(server, auth);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve())
    );
    port = (server.address() as AddressInfo).port;
  };

  beforeEach(async () => {
    await start();
  });

  afterEach(async () => {
    await stop();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const connect = (opts: {
    origin?: string;
    cookie?: string;
    token?: string;
  }): { socket: WebSocket; outcome: Promise<Outcome> } => {
    const params = opts.token
      ? `?room=design&token=${opts.token}`
      : '?room=design';
    const headers: Record<string, string> = {};
    // `ws` omits Origin when it is not supplied, which is exactly the
    // non-browser / missing-Origin case we need to cover.
    if (opts.origin !== undefined) headers.origin = opts.origin;
    if (opts.cookie) headers.cookie = opts.cookie;

    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/collaboration${params}`,
      { headers }
    );
    socket.on('error', (): void => {});

    const outcome = new Promise<Outcome>((resolve) => {
      let settled = false;
      const finish = (value: Outcome) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      socket.once('message', () => finish({ kind: 'joined' }));
      socket.once('close', (code, reason) =>
        finish({ kind: 'closed', close: { code, reason: reason.toString() } })
      );
      setTimeout(() => finish({ kind: 'timeout' }), 2_000);
    });

    return { socket, outcome };
  };

  it('closes a foreign-origin handshake carrying a valid auth cookie', async () => {
    const { socket, outcome } = connect({
      origin: 'https://evil.example',
      cookie: 'auth=valid-token; showorg=org-b',
    });

    await expect(outcome).resolves.toEqual({
      kind: 'closed',
      close: { code: 4003, reason: 'Invalid origin' },
    });
    expect(auth).not.toHaveBeenCalled();
    expect(gateway.getConnectedCount('org-1:design')).toBe(0);
    expect(gateway.getConnectedCount('org-b:design')).toBe(0);
    socket.terminate();
  });

  it('closes a handshake with no Origin header and a valid auth cookie', async () => {
    const { socket, outcome } = connect({ cookie: 'auth=valid-token' });

    await expect(outcome).resolves.toEqual({
      kind: 'closed',
      close: { code: 4003, reason: 'Invalid origin' },
    });
    expect(auth).not.toHaveBeenCalled();
    expect(gateway.getConnectedCount('org-1:design')).toBe(0);
    socket.terminate();
  });

  it('still connects the configured frontend origin', async () => {
    const { socket, outcome } = connect({
      origin: FRONTEND_ORIGIN,
      cookie: 'auth=valid-token',
    });

    await expect(outcome).resolves.toEqual({ kind: 'joined' });
    expect(auth).toHaveBeenCalledWith('valid-token');
    expect(gateway.getConnectedCount('org-1:design')).toBe(1);
    socket.close();
  });

  it('accepts the optional MAIN_URL origin as well', async () => {
    await stop();
    await start({ mainUrl: MAIN_ORIGIN });
    const { socket, outcome } = connect({
      origin: MAIN_ORIGIN,
      cookie: 'auth=valid-token',
    });

    await expect(outcome).resolves.toEqual({ kind: 'joined' });
    expect(gateway.getConnectedCount('org-1:design')).toBe(1);
    socket.close();
  });

  it('accepts a configured origin written with a trailing slash', async () => {
    await stop();
    await start({ frontendUrl: `${FRONTEND_ORIGIN}/` });
    const { socket, outcome } = connect({
      origin: FRONTEND_ORIGIN,
      cookie: 'auth=valid-token',
    });

    await expect(outcome).resolves.toEqual({ kind: 'joined' });
    expect(gateway.getConnectedCount('org-1:design')).toBe(1);
    socket.close();
  });

  it('keeps rejecting unauthenticated sockets from the frontend origin', async () => {
    const { socket, outcome } = connect({ origin: FRONTEND_ORIGIN });

    await expect(outcome).resolves.toEqual({
      kind: 'closed',
      close: { code: 4001, reason: 'Authentication required' },
    });
    expect(auth).not.toHaveBeenCalled();
    expect(gateway.getConnectedCount('org-1:design')).toBe(0);
    socket.terminate();
  });
});
