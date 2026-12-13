import { afterEach, describe, expect, it } from 'vitest';
import * as crypto from 'crypto';
import * as http from 'http';
import * as net from 'net';
import { WebSocket } from 'ws';
import { CollaborationGateway } from './collaboration.gateway';

interface Harness {
  gateway: CollaborationGateway;
  port: number;
  close(): Promise<void>;
}

interface RawClient {
  socket: net.Socket;
  statusLine: string;
}

const UNMASKED_TEXT_FRAME = Buffer.from([0x81, 0x02, 0x68, 0x69]); // FIN + text, length 2, "hi"

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await wait(25);
  }
  throw new Error('condition was not met before the timeout');
}

async function createHarness(
  auth?: (token: string) => Promise<{ userId: string; orgId: string } | null>
): Promise<Harness> {
  const gateway = new CollaborationGateway();
  const server = http.createServer();
  gateway.initialize(server, auth);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  return {
    gateway,
    port: (server.address() as net.AddressInfo).port,
    async close() {
      await gateway.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function rawUpgrade(port: number, path: string): Promise<RawClient> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      const key = crypto.randomBytes(16).toString('base64');
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Key: ${key}\r\n` +
          'Sec-WebSocket-Version: 13\r\n' +
          '\r\n'
      );
    });

    let response = '';
    const onData = (chunk: Buffer) => {
      response += chunk.toString('latin1');
      if (!response.includes('\r\n\r\n')) return;
      socket.off('data', onData);
      const statusLine = response.split('\r\n')[0];
      if (statusLine.startsWith('HTTP/1.1 101')) {
        resolve({ socket, statusLine });
      } else {
        reject(new Error(`upgrade failed: ${statusLine}`));
      }
    };

    socket.on('data', onData);
    socket.on('error', reject);
  });
}

function captureUncaught(): { errors: Error[]; dispose(): void } {
  const errors: Error[] = [];
  const handler = (err: Error) => errors.push(err);
  process.on('uncaughtException', handler);
  return {
    errors,
    dispose: () => process.off('uncaughtException', handler),
  };
}

async function openClient(port: number, token: string): Promise<WebSocket> {
  const client = new WebSocket(`ws://127.0.0.1:${port}/collaboration?token=${token}`);
  await new Promise<void>((resolve, reject) => {
    client.once('open', () => resolve());
    client.once('error', reject);
  });
  return client;
}

describe('CollaborationGateway protocol errors on rejection paths', () => {
  let harness: Harness | null = null;
  let uncaught: ReturnType<typeof captureUncaught> | null = null;
  const sockets: net.Socket[] = [];
  const clients: WebSocket[] = [];

  afterEach(async () => {
    uncaught?.dispose();
    uncaught = null;
    for (const socket of sockets) socket.destroy();
    sockets.length = 0;
    for (const client of clients) client.terminate();
    clients.length = 0;
    await harness?.close();
    harness = null;
  });

  it('handles an unmasked frame after the 4001 unauthenticated rejection without an uncaught error', async () => {
    harness = await createHarness(async (token) =>
      token === 'good' ? { userId: 'user-1', orgId: 'org-1' } : null
    );
    uncaught = captureUncaught();

    const raw = await rawUpgrade(harness.port, '/collaboration');
    sockets.push(raw.socket);
    raw.socket.write(UNMASKED_TEXT_FRAME);
    await wait(300);

    expect(uncaught.errors).toEqual([]);

    // The backend must still be serving: a valid handshake joins and gets room state.
    const client = await openClient(harness.port, 'good');
    clients.push(client);
    await waitFor(() => harness!.gateway.getConnectedCount('org-1:default') === 1);
  });

  it('handles an unmasked frame after the 4002 invalid-token rejection without an uncaught error', async () => {
    harness = await createHarness(async () => null);
    uncaught = captureUncaught();

    const raw = await rawUpgrade(harness.port, '/collaboration?token=bad');
    sockets.push(raw.socket);
    raw.socket.write(UNMASKED_TEXT_FRAME);
    await wait(300);

    expect(uncaught.errors).toEqual([]);
  });

  it('handles an unmasked frame when token authentication rejects without an uncaught error', async () => {
    harness = await createHarness(async () => {
      throw new Error('lookup failed');
    });
    uncaught = captureUncaught();

    const raw = await rawUpgrade(harness.port, '/collaboration?token=bad');
    sockets.push(raw.socket);
    raw.socket.write(UNMASKED_TEXT_FRAME);
    await wait(300);

    expect(uncaught.errors).toEqual([]);
  });
});
