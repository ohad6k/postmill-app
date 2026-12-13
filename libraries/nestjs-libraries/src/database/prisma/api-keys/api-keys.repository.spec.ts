import { describe, expect, it, vi } from 'vitest';
import { ApiKeysRepository } from './api-keys.repository';

const makeKey = (organizations: unknown[]) => ({
  id: 'key-1',
  organizationId: 'org-1',
  user: {
    id: 'user-1',
    organizations,
  },
});

const makeRepository = (key: unknown) => {
  const findFirst = vi.fn().mockResolvedValue(key);
  const prisma = { apiKey: { findFirst } } as never;
  return { repository: new ApiKeysRepository(prisma), findFirst };
};

describe('ApiKeysRepository.findActiveByHash membership checks', () => {
  it('returns the key when the granting user has an enabled membership in the key org', async () => {
    const key = makeKey([
      {
        organizationId: 'org-1',
        disabled: false,
        roleRef: { key: 'admin' },
      },
    ]);
    const { repository } = makeRepository(key);

    await expect(repository.findActiveByHash('hash')).resolves.toBe(key);
  });

  it('keeps the revocation and expiry filters in the lookup', async () => {
    const { repository, findFirst } = makeRepository(null);

    await repository.findActiveByHash('hash');

    const where = findFirst.mock.calls[0][0].where;
    expect(where.hashedKey).toBe('hash');
    expect(where.revokedAt).toBeNull();
    expect(where.AND).toEqual([
      { OR: [{ expiresAt: null }, { expiresAt: { gte: expect.any(Date) } }] },
    ]);
  });

  it.each([
    [
      'disabled membership',
      [{ organizationId: 'org-1', disabled: true }],
    ],
    ['removed membership', []],
    [
      'enabled membership in another org only',
      [{ organizationId: 'org-2', disabled: false }],
    ],
  ])('fails closed for a %s', async (_name, organizations) => {
    const { repository } = makeRepository(makeKey(organizations));

    await expect(repository.findActiveByHash('hash')).resolves.toBeNull();
  });
});
