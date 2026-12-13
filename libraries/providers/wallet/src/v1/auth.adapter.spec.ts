import { describe, it, expect, vi, beforeEach } from 'vitest';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { walletAuthModule } from './auth.adapter';

const challenge = 'wallet-challenge-123';
const keyPair = nacl.sign.keyPair();
const publicKey = bs58.encode(keyPair.publicKey);
const signature = Buffer.from(
  nacl.sign.detached(new TextEncoder().encode(challenge), keyPair.secretKey)
).toString('hex');

const encoded = (payload: unknown) =>
  Buffer.from(JSON.stringify(payload)).toString('base64');

const validPayload = { publicKey, challenge, signature };

function makeCapability() {
  const redis = {
    set: vi.fn().mockResolvedValue('OK'),
    get: vi.fn().mockImplementation(async () => challenge),
  };
  return {
    redis,
    capability: walletAuthModule.create({ extras: { redis } } as never),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('walletAuthModule (Wallet)', () => {
  it('exposes the auth manifest shape', () => {
    expect(walletAuthModule.manifest).toMatchObject({
      domain: 'auth',
      providerId: 'wallet',
      version: 'v1',
      status: 'active',
      authType: 'none',
    });
  });

  describe('getToken', () => {
    it('returns the payload for a valid signature and matching challenge', async () => {
      const { capability } = makeCapability();
      const code = encoded(validPayload);

      await expect(capability.getToken(code)).resolves.toBe(code);
    });

    it('fails closed for a challenge that was not issued for the wallet', async () => {
      const { capability, redis } = makeCapability();
      redis.get.mockResolvedValue('another-challenge');

      await expect(capability.getToken(encoded(validPayload))).resolves.toBe(
        ''
      );
    });

    it('fails closed for an invalid signature instead of throwing', async () => {
      const { capability } = makeCapability();
      const otherKeyPair = nacl.sign.keyPair();
      const badSignature = Buffer.from(
        nacl.sign.detached(
          new TextEncoder().encode('other message'),
          otherKeyPair.secretKey
        )
      ).toString('hex');

      await expect(
        capability.getToken(
          encoded({ ...validPayload, signature: badSignature })
        )
      ).resolves.toBe('');
    });

    // A callback code is attacker-controlled: non-base64/non-JSON input, JSON
    // null/primitives and objects missing the callback fields must fail closed
    // as '' (a recoverable 400 in checkExists), never escape as a
    // SyntaxError/TypeError/500 to Sentry (KAN-1629).
    it.each([
      ['non-base64 garbage', '%%%'],
      ['empty code', ''],
      ['base64 that is not JSON', Buffer.from('not json').toString('base64')],
      ['JSON null', Buffer.from('null').toString('base64')],
      ['JSON array', encoded([publicKey, challenge, signature])],
      ['JSON string', encoded('wallet')],
      ['JSON number', encoded(123)],
    ])('fails closed for %s', async (_label, code) => {
      const { capability, redis } = makeCapability();

      await expect(capability.getToken(code)).resolves.toBe('');
      expect(redis.get).not.toHaveBeenCalled();
    });

    it.each([
      ['missing publicKey', { challenge, signature }],
      ['missing challenge', { publicKey, signature }],
      ['missing signature', { publicKey, challenge }],
      ['blank publicKey', { publicKey: '   ', challenge, signature }],
      ['non-string fields', { publicKey: 1, challenge: 2, signature: 3 }],
    ])('fails closed for a payload with %s', async (_label, payload) => {
      const { capability, redis } = makeCapability();

      await expect(
        capability.getToken(encoded(payload))
      ).resolves.toBe('');
      expect(redis.get).not.toHaveBeenCalled();
    });

    it('fails closed for an undecodable public key instead of throwing', async () => {
      const { capability } = makeCapability();

      await expect(
        capability.getToken(
          encoded({ ...validPayload, publicKey: 'not-a-base58-key!' })
        )
      ).resolves.toBe('');
    });

    it.each([
      ['odd-length hex', 'abc'],
      ['non-hex characters', 'zz'.repeat(32)],
      ['wrong signature length', 'ab'.repeat(10)],
    ])('fails closed for a signature with %s', async (_label, badSignature) => {
      const { capability } = makeCapability();

      await expect(
        capability.getToken(encoded({ ...validPayload, signature: badSignature }))
      ).resolves.toBe('');
    });
  });

  describe('getUser', () => {
    it('returns the wallet identity for a valid payload', async () => {
      const { capability } = makeCapability();

      await expect(capability.getUser(encoded(validPayload))).resolves.toEqual({
        id: `wallet_${publicKey}`,
        email: `wallet_${publicKey}`,
      });
    });

    // A truthy { id: '', email: '' } made loginOrRegisterProvider treat an
    // unverifiable callback as a real user and mint an account/JWT for the
    // shared empty provider id (KAN-1629 review). getUser must fail closed.
    it.each([
      ['non-base64 garbage', '%%%'],
      ['empty code', ''],
      ['base64 that is not JSON', Buffer.from('not json').toString('base64')],
      ['JSON null', Buffer.from('null').toString('base64')],
      ['missing signature', encoded({ publicKey, challenge })],
    ])('fails closed for %s', async (_label, code) => {
      const { capability } = makeCapability();

      await expect(capability.getUser(code)).resolves.toBe(false);
    });

    it('fails closed when the challenge was never issued for the wallet', async () => {
      const { capability, redis } = makeCapability();
      redis.get.mockResolvedValue(null);

      await expect(capability.getUser(encoded(validPayload))).resolves.toBe(
        false
      );
    });
  });
});
