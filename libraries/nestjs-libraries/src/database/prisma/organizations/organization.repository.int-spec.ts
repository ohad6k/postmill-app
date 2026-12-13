import { inject } from 'vitest';
import {
  PrismaRepository,
  PrismaService,
  PrismaTransaction,
} from '@postmill-ai/nestjs-libraries/database/prisma/prisma.service';
import { getTestPrisma } from '@postmill-ai/nestjs-libraries/testing/test-db';
import { OrganizationRepository } from './organization.repository';

function makeRepository(prisma: ReturnType<typeof getTestPrisma>) {
  return new OrganizationRepository(
    new PrismaRepository<'organization'>(prisma as unknown as PrismaService),
    new PrismaRepository<'userOrganization'>(prisma as unknown as PrismaService),
    new PrismaRepository<'user'>(prisma as unknown as PrismaService),
    new PrismaRepository<'storageProviderConfig'>(prisma as unknown as PrismaService),
    new PrismaRepository<'appRole'>(prisma as unknown as PrismaService),
    new PrismaTransaction(prisma as unknown as PrismaService),
  );
}

describe('OrganizationRepository invite acceptance (integration)', () => {
  it('allows concurrent retries by one user without duplicating membership', async () => {
    const prisma = getTestPrisma(inject('dbUrl'));
    const repository = makeRepository(prisma);
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const organizationId = `invite-org-${suffix}`;
    const userId = `invite-user-${suffix}`;
    const roleId = `invite-role-${suffix}`;
    const inviteId = `invite-${suffix}`;

    try {
      await prisma.organization.create({ data: { id: organizationId, name: 'Invite test org' } });
      await prisma.user.create({
        data: { id: userId, email: `${userId}@example.com`, providerName: 'LOCAL' },
      });
      await prisma.appRole.create({
        data: { id: roleId, key: 'member', name: 'Member', isSystem: true },
      });

      const attempts = await Promise.allSettled([
        repository.addUserToOrg(userId, inviteId, organizationId, 'USER'),
        repository.addUserToOrg(userId, inviteId, organizationId, 'USER'),
      ]);

      expect(attempts.map((attempt) => attempt.status)).toEqual(['fulfilled', 'fulfilled']);
      expect(await prisma.userOrganization.count({ where: { userId, organizationId } })).toBe(1);
      await expect(
        repository.addUserToOrg(userId, inviteId, organizationId, 'USER'),
      ).resolves.toMatchObject({ userId, organizationId });
      expect(await prisma.userOrganization.count({ where: { userId, organizationId } })).toBe(1);

      await prisma.userOrganization.delete({
        where: { userId_organizationId: { userId, organizationId } },
      });
      await expect(
        repository.addUserToOrg(userId, inviteId, organizationId, 'USER'),
      ).resolves.toBe(false);
      expect(await prisma.userOrganization.count({ where: { userId, organizationId } })).toBe(0);
    } finally {
      await prisma.organization.delete({ where: { id: organizationId } }).catch(() => undefined);
      await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
      await prisma.appRole.delete({ where: { id: roleId } }).catch(() => undefined);
      await prisma.$disconnect();
    }
  });

  it('removing a member revokes OAuth and federation credentials for that org only', async () => {
    const prisma = getTestPrisma(inject('dbUrl'));
    const repository = makeRepository(prisma);
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const userId = `remove-user-${suffix}`;
    let orgIds: string[] = [];

    try {
      const organizationA = await prisma.organization.create({
        data: { id: `remove-org-a-${suffix}`, name: 'Removal org A' },
      });
      const organizationB = await prisma.organization.create({
        data: { id: `remove-org-b-${suffix}`, name: 'Removal org B' },
      });
      orgIds = [organizationA.id, organizationB.id];

      await prisma.user.create({
        data: { id: userId, email: `${userId}@example.com`, providerName: 'LOCAL' },
      });
      await prisma.userOrganization.createMany({
        data: [
          { userId, organizationId: organizationA.id },
          { userId, organizationId: organizationB.id },
        ],
      });

      for (const organizationId of orgIds) {
        const app = await prisma.oAuthApp.create({
          data: {
            organizationId,
            name: 'Removal test app',
            redirectUrl: 'https://client.example.com/cb',
            clientId: `client-${organizationId}`,
            clientSecret: `secret-${organizationId}`,
          },
        });
        await prisma.oAuthAuthorization.create({
          data: {
            oauthAppId: app.id,
            userId,
            organizationId,
            accessToken: `token-${organizationId}`,
          },
        });
        await prisma.federationGrant.create({
          data: {
            userId,
            organizationId,
            redirectUri: 'https://store.example.com/cb',
            accessToken: `federation-${organizationId}`,
          },
        });
      }

      await repository.deleteTeamMember(organizationA.id, userId);

      expect(
        await prisma.userOrganization.count({
          where: { userId, organizationId: organizationA.id },
        })
      ).toBe(0);
      expect(
        await prisma.oAuthAuthorization.count({
          where: { userId, organizationId: organizationA.id },
        })
      ).toBe(0);
      expect(
        await prisma.federationGrant.count({
          where: { userId, organizationId: organizationA.id },
        })
      ).toBe(0);
      // The member still belongs to org B: its credentials must survive.
      expect(
        await prisma.userOrganization.count({
          where: { userId, organizationId: organizationB.id },
        })
      ).toBe(1);
      expect(
        await prisma.oAuthAuthorization.count({
          where: { userId, organizationId: organizationB.id },
        })
      ).toBe(1);
      expect(
        await prisma.federationGrant.count({
          where: { userId, organizationId: organizationB.id },
        })
      ).toBe(1);
    } finally {
      await prisma.federationGrant.deleteMany({ where: { userId } });
      await prisma.oAuthAuthorization.deleteMany({ where: { userId } });
      await prisma.userOrganization.deleteMany({ where: { userId } });
      await prisma.oAuthApp.deleteMany({ where: { organizationId: { in: orgIds } } });
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.$disconnect();
    }
  });
});
