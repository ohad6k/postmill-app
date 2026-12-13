import { inject } from 'vitest';
import { getTestPrisma } from '@postmill-ai/nestjs-libraries/testing/test-db';
import { PrismaService } from '@postmill-ai/nestjs-libraries/database/prisma/prisma.service';
import { AnalyticsRepository } from '@postmill-ai/nestjs-libraries/database/prisma/analytics/analytics.repository';
import { BackfillService } from '@postmill-ai/nestjs-libraries/database/seeds/backfill.service';
import { IntegrationRepository } from './integration.repository';

// KAN-1905: the normal channel-delete route soft-deletes the integration, so the
// schema's `onDelete: Cascade` on AnalyticsAlertRule.integrationId never fires.
// Without an explicit delete, a channel-scoped rule survives its channel, the
// daily sweep keeps evaluating it against the retained snapshots, and the rule
// keeps firing for a channel the user removed.
describe('channel deletion vs channel-scoped alert rules (integration)', () => {
  const prismaForRepository = (prisma: any) => ({ model: prisma }) as any;

  const makeIntegrationRepository = (prisma: any) =>
    new IntegrationRepository(
      prismaForRepository(prisma),
      prismaForRepository(prisma),
      prismaForRepository(prisma),
      prismaForRepository(prisma),
      prisma as unknown as PrismaService
    );

  const makeAnalyticsRepository = (prisma: any) =>
    new AnalyticsRepository(
      prismaForRepository(prisma),
      prismaForRepository(prisma),
      prismaForRepository(prisma),
      prismaForRepository(prisma),
      prismaForRepository(prisma),
      prisma as unknown as PrismaService
    );

  it('deletes the channel-scoped rule with the channel and leaves every other rule alone', async () => {
    const prisma = getTestPrisma(inject('dbUrl'));
    const orgIds: string[] = [];
    try {
      const org = await prisma.organization.create({ data: { name: 'KAN-1905 A' } });
      const otherOrg = await prisma.organization.create({ data: { name: 'KAN-1905 B' } });
      orgIds.push(org.id, otherOrg.id);

      const channel = await prisma.integration.create({
        data: {
          organizationId: org.id,
          internalId: 'kan-1905-channel',
          name: 'Channel to delete',
          providerIdentifier: 'facebook',
          type: 'social',
          token: 'token',
        },
      });
      const sibling = await prisma.integration.create({
        data: {
          organizationId: org.id,
          internalId: 'kan-1905-sibling',
          name: 'Sibling channel',
          providerIdentifier: 'facebook',
          type: 'social',
          token: 'token',
        },
      });
      const foreign = await prisma.integration.create({
        data: {
          organizationId: otherOrg.id,
          internalId: 'kan-1905-foreign',
          name: 'Foreign channel',
          providerIdentifier: 'facebook',
          type: 'social',
          token: 'token',
        },
      });

      const scopedRule = await prisma.analyticsAlertRule.create({
        data: {
          organizationId: org.id,
          integrationId: channel.id,
          metric: 'followers',
          comparator: 'gte',
          threshold: 1000,
        },
      });
      const siblingRule = await prisma.analyticsAlertRule.create({
        data: {
          organizationId: org.id,
          integrationId: sibling.id,
          metric: 'followers',
          comparator: 'gte',
          threshold: 1000,
        },
      });
      const orgWideRule = await prisma.analyticsAlertRule.create({
        data: {
          organizationId: org.id,
          integrationId: null,
          metric: 'followers',
          comparator: 'gte',
          threshold: 1000,
        },
      });
      const foreignRule = await prisma.analyticsAlertRule.create({
        data: {
          organizationId: otherOrg.id,
          integrationId: foreign.id,
          metric: 'followers',
          comparator: 'gte',
          threshold: 1000,
        },
      });

      await makeIntegrationRepository(prisma).deleteChannel(org.id, channel.id);

      // The channel is soft-deleted (posts/history retained)…
      const deletedChannel = await prisma.integration.findUnique({
        where: { id: channel.id },
      });
      expect(deletedChannel?.deletedAt).not.toBeNull();
      // …and its scoped rule is gone, matching the schema's documented cascade.
      expect(
        await prisma.analyticsAlertRule.findUnique({ where: { id: scopedRule.id } })
      ).toBeNull();
      // No cross-channel, org-wide, or cross-org rule is affected.
      expect(
        await prisma.analyticsAlertRule.findUnique({ where: { id: siblingRule.id } })
      ).not.toBeNull();
      expect(
        await prisma.analyticsAlertRule.findUnique({ where: { id: orgWideRule.id } })
      ).not.toBeNull();
      expect(
        await prisma.analyticsAlertRule.findUnique({ where: { id: foreignRule.id } })
      ).not.toBeNull();
    } finally {
      await prisma.analyticsAlertRule.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.integration.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
      await prisma.$disconnect();
    }
  });

  it('never returns a rule scoped to a soft-deleted channel to the sweep', async () => {
    const prisma = getTestPrisma(inject('dbUrl'));
    const orgIds: string[] = [];
    try {
      const org = await prisma.organization.create({ data: { name: 'KAN-1905 C' } });
      orgIds.push(org.id);

      const live = await prisma.integration.create({
        data: {
          organizationId: org.id,
          internalId: 'kan-1905-live',
          name: 'Live channel',
          providerIdentifier: 'facebook',
          type: 'social',
          token: 'token',
        },
      });
      const removed = await prisma.integration.create({
        data: {
          organizationId: org.id,
          internalId: 'kan-1905-removed',
          name: 'Removed channel',
          providerIdentifier: 'facebook',
          type: 'social',
          token: 'token',
          deletedAt: new Date(),
        },
      });

      const liveRule = await prisma.analyticsAlertRule.create({
        data: {
          organizationId: org.id,
          integrationId: live.id,
          metric: 'followers',
          comparator: 'gte',
          threshold: 10,
        },
      });
      // A pre-existing dangling rule (created before the delete route cleaned up)
      // must stop evaluating even though its retained snapshots still load.
      const danglingRule = await prisma.analyticsAlertRule.create({
        data: {
          organizationId: org.id,
          integrationId: removed.id,
          metric: 'followers',
          comparator: 'gte',
          threshold: 10,
        },
      });
      const anyChannelRule = await prisma.analyticsAlertRule.create({
        data: {
          organizationId: org.id,
          integrationId: null,
          metric: 'followers',
          comparator: 'gte',
          threshold: 10,
        },
      });

      const rules = await makeAnalyticsRepository(prisma).getEnabledAlertRules(org.id);
      const ids = rules.map((rule) => rule.id);

      expect(ids).toContain(liveRule.id);
      expect(ids).toContain(anyChannelRule.id);
      expect(ids).not.toContain(danglingRule.id);
    } finally {
      await prisma.analyticsAlertRule.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.integration.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
      await prisma.$disconnect();
    }
  });

  it('backfills away rules left behind by channels deleted before the route fix', async () => {
    const prisma = getTestPrisma(inject('dbUrl'));
    const orgIds: string[] = [];
    try {
      const org = await prisma.organization.create({ data: { name: 'KAN-1905 D' } });
      orgIds.push(org.id);

      const live = await prisma.integration.create({
        data: {
          organizationId: org.id,
          internalId: 'kan-1905-backfill-live',
          name: 'Live channel',
          providerIdentifier: 'facebook',
          type: 'social',
          token: 'token',
        },
      });
      const removed = await prisma.integration.create({
        data: {
          organizationId: org.id,
          internalId: 'kan-1905-backfill-removed',
          name: 'Removed channel',
          providerIdentifier: 'facebook',
          type: 'social',
          token: 'token',
          deletedAt: new Date(),
        },
      });

      const liveRule = await prisma.analyticsAlertRule.create({
        data: {
          organizationId: org.id,
          integrationId: live.id,
          metric: 'followers',
          comparator: 'gte',
          threshold: 10,
        },
      });
      const orphanRule = await prisma.analyticsAlertRule.create({
        data: {
          organizationId: org.id,
          integrationId: removed.id,
          metric: 'followers',
          comparator: 'gte',
          threshold: 10,
        },
      });
      const anyChannelRule = await prisma.analyticsAlertRule.create({
        data: {
          organizationId: org.id,
          integrationId: null,
          metric: 'followers',
          comparator: 'gte',
          threshold: 10,
        },
      });

      const service = new BackfillService(prisma as unknown as PrismaService);
      await (service as any).deleteAlertRulesForDeletedChannels(prisma);

      expect(
        await prisma.analyticsAlertRule.findUnique({ where: { id: orphanRule.id } })
      ).toBeNull();
      expect(
        await prisma.analyticsAlertRule.findUnique({ where: { id: liveRule.id } })
      ).not.toBeNull();
      expect(
        await prisma.analyticsAlertRule.findUnique({ where: { id: anyChannelRule.id } })
      ).not.toBeNull();
    } finally {
      await prisma.analyticsAlertRule.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.integration.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
      await prisma.$disconnect();
    }
  });
});
