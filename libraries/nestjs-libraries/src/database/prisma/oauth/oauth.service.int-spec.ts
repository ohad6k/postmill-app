import { inject } from 'vitest';
import crypto from 'crypto';
import {
  PrismaRepository,
  PrismaService,
} from '@postmill-ai/nestjs-libraries/database/prisma/prisma.service';
import { getTestPrisma } from '@postmill-ai/nestjs-libraries/testing/test-db';
import { OAuthRepository } from './oauth.repository';
import { OAuthService } from './oauth.service';

const lookupHash = (value: string) =>
  `sha256:${crypto.createHash('sha256').update(value).digest('hex')}`;

describe('OAuthService.getOrgByOAuthToken (integration)', () => {
  it('fails closed once the granting membership is gone or disabled', async () => {
    const prisma = getTestPrisma(inject('dbUrl'));
    const service = new OAuthService(
      new OAuthRepository(
        new PrismaRepository<'oAuthApp'>(prisma as unknown as PrismaService),
        new PrismaRepository<'oAuthAuthorization'>(
          prisma as unknown as PrismaService
        )
      )
    );
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const userId = `oauth-user-${suffix}`;
    const token = `pos_${suffix}`;
    let organizationId: string | undefined;

    try {
      const org = await prisma.organization.create({
        data: { name: 'OAuth membership test' },
      });
      organizationId = org.id;
      await prisma.user.create({
        data: { id: userId, email: `${userId}@example.com`, providerName: 'LOCAL' },
      });
      const membership = await prisma.userOrganization.create({
        data: { userId, organizationId: org.id },
      });
      const app = await prisma.oAuthApp.create({
        data: {
          organizationId: org.id,
          name: 'OAuth membership test app',
          redirectUrl: 'https://client.example.com/cb',
          clientId: `client-${suffix}`,
          clientSecret: 'secret',
        },
      });
      await prisma.oAuthAuthorization.create({
        data: {
          oauthAppId: app.id,
          userId,
          organizationId: org.id,
          accessToken: lookupHash(token),
          tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          scope: 'mcp:read',
        },
      });

      await expect(service.getOrgByOAuthToken(token)).resolves.toMatchObject({
        organizationId: org.id,
        userId,
      });

      await prisma.userOrganization.delete({ where: { id: membership.id } });
      await expect(service.getOrgByOAuthToken(token)).resolves.toBeNull();

      // A disabled seat is no access either — not a role fallback.
      await prisma.userOrganization.create({
        data: { userId, organizationId: org.id, disabled: true },
      });
      await expect(service.getOrgByOAuthToken(token)).resolves.toBeNull();
    } finally {
      await prisma.oAuthAuthorization.deleteMany({ where: { userId } });
      await prisma.userOrganization.deleteMany({ where: { userId } });
      await prisma.oAuthApp.deleteMany({
        where: { organizationId: organizationId ?? '__none__' },
      });
      await prisma.organization.deleteMany({
        where: { id: organizationId ?? '__none__' },
      });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.$disconnect();
    }
  });
});
