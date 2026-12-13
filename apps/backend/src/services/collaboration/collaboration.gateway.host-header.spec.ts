import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { CollaborationGateway } from './collaboration.gateway';

const UPGRADE_REQUEST =
  'Upgrade: websocket\r\n' +
  'Connection: Upgrade\r\n' +
  'Sec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==\r\n' +
  'Sec-WebSocket-Version: 13\r\n\r\n';

/**
 * Sends a raw WebSocket upgrade with a caller-controlled Host header. The Host
 * value is client input: it may be malformed or absent, and must never be able
 * to take the process down while the gateway parses the handshake URL.
 */
function rawUpgrade(port: number, hostLine: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let response = '';
    socket.setEncoding('latin1');
    socket.on('data', (chunk: string) => {
      response += chunk;
      if (response.includes('\r\n\r\n')) {
        socket.removeAllListeners('data');
        resolve(socket);
      }
    });
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write(`GET /collaboration?room=raw HTTP/1.1\r\n${hostLine}${UPGRADE_REQUEST}`);
    });
  });
}

function connectClient(port: number, room: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const client = new WebSocket(`ws://127.0.0.1:${port}/collaboration?room=${room}`);
    client.once('message', () => resolve(client));
    client.once('error', reject);
  });
}

describe('CollaborationGateway Host header handling', () => {
  let server: http.Server;
  let gateway: CollaborationGateway;
  let port: number;

  beforeEach(async () => {
    server = http.createServer();
    gateway = new CollaborationGateway();
    gateway.initialize(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await gateway.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it.each([
    ['an invalid Host value', 'Host: a b\r\n'],
    ['an empty Host value', 'Host: \r\n'],
    ['a missing Host header', ''],
  ])('survives %s and keeps accepting collaboration connections', async (_label, hostLine) => {
    const raw = await rawUpgrade(port, hostLine);
    raw.destroy();

    // The invalid handshake must not throw after the 101 upgrade. A valid
    // collaboration client still has to be able to join a room afterwards.
    const client = await connectClient(port, 'valid');
    expect(gateway.getConnectedCount('valid')).toBe(1);
    client.terminate();
  });
});
