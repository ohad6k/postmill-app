import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AuthContextResolver } from '@postmill-ai/nestjs-libraries/auth/auth-context.resolver';
import { AuthService } from '@postmill-ai/helpers/auth/auth.service';
import { resolveCollaborationAuth } from './collaboration.auth';

const makeUser = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'user-1',
    email: 'user@example.com',
    activated: true,
    isSuperAdmin: false,
    password: 'hashed',
    ...overrides,
  }) as any;

const makeOrg = (id: string, membership: Record<string, unknown> = {}) =>
  ({
    id,
    name: `Org ${id}`,
    createdAt: new Date(),
    users: [
      {
        userId: 'user-1',
        disabled: false,
        roleId: 'role-1',
        roleRef: { key: 'member' },
        ...membership,
      },
    ],
  }) as any;

const makeResolver = () => {
  const users = { getUserById: vi.fn() } as any;
  const orgs = {
    getUserOrg: vi.fn(),
    getOrgsByUserId: vi.fn(),
  } as any;
  return { resolver: new AuthContextResolver(users, orgs), users, orgs };
};

describe('resolveCollaborationAuth', () => {
  beforeEach(() => {
    vi.spyOn(AuthService, 'verifyJWT').mockImplementation((token: string) => {
      if (token === 'valid-token') {
        return { id: 'user-1', exp: 1_000_000_000 } as any;
      }
      throw new Error('invalid jwt');
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects a pending or deactivated account before it can join a room', async () => {
    const { resolver, users, orgs } = makeResolver();
    users.getUserById.mockResolvedValue(makeUser({ activated: false }));

    await expect(resolveCollaborationAuth(resolver, 'valid-token')).resolves.toBeNull();
    // No org lookup and therefore no org-prefixed room can be selected.
    expect(orgs.getOrgsByUserId).not.toHaveBeenCalled();
  });

  it('rejects a token that fails signature or expiry verification', async () => {
    const { resolver } = makeResolver();

    await expect(resolveCollaborationAuth(resolver, 'bad-token')).resolves.toBeNull();
  });

  it('rejects a missing token', async () => {
    const { resolver } = makeResolver();

    await expect(resolveCollaborationAuth(resolver, '')).resolves.toBeNull();
  });

  it('rejects an active user with no active org membership', async () => {
    const { resolver, users, orgs } = makeResolver();
    users.getUserById.mockResolvedValue(makeUser());
    orgs.getOrgsByUserId.mockResolvedValue([makeOrg('org-disabled', { disabled: true })]);

    await expect(resolveCollaborationAuth(resolver, 'valid-token')).resolves.toBeNull();
  });

  it('returns the user and selected org for an active member', async () => {
    const { resolver, users, orgs } = makeResolver();
    users.getUserById.mockResolvedValue(makeUser());
    orgs.getOrgsByUserId.mockResolvedValue([makeOrg('org-1')]);

    await expect(resolveCollaborationAuth(resolver, 'valid-token')).resolves.toEqual({
      userId: 'user-1',
      orgId: 'org-1',
    });
  });
});
