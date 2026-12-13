import { inject } from 'vitest';
import { getTestPrisma } from '@postmill-ai/nestjs-libraries/testing/test-db';
import {
  PrismaRepository,
  PrismaService,
} from '@postmill-ai/nestjs-libraries/database/prisma/prisma.service';
import { AiSettingsRepository } from './ai-settings.repository';

describe('AiSettingsRepository media-job pagination (integration)', () => {
  it('does not skip the next matching job when the page-boundary job leaves the status filter', async () => {
    const prisma = getTestPrisma(inject('dbUrl'));
    const repository = new AiSettingsRepository(
      null as any, // AISystemSettings
      null as any, // AISpendLog
      null as any, // AISettingsAudit
      null as any, // AIBrandProfile
      null as any, // AIPromptTemplate
      new PrismaRepository<'aIMediaJob'>(prisma as unknown as PrismaService),
      null as any, // AIPromptLibraryItem
      null as any, // AIContentIndex
      null as any, // AIOrgProviderConfig
      null as any, // Organization
    );
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const organizationId = `media-jobs-pagination-${suffix}`;
    const base = Date.parse('2026-01-01T00:00:00.000Z');
    const jobId = (index: number) => `job-${String(index).padStart(3, '0')}`;

    try {
      await prisma.organization.create({
        data: { id: organizationId, name: 'Media jobs pagination' },
      });
      await prisma.aIMediaJob.createMany({
        data: Array.from({ length: 60 }, (_, index) => {
          const number = index + 1;
          return {
            id: jobId(number),
            organizationId,
            provider: 'runway',
            operation: 'video',
            status: 'pending',
            createdAt: new Date(base + number * 1000),
          };
        }),
      });

      const firstPage = await repository.getMediaJobs(organizationId, 20, {
        status: 'pending',
      });
      expect(firstPage).toHaveLength(20);
      expect(firstPage[0].id).toBe(jobId(60));
      const boundaryId = firstPage[firstPage.length - 1].id;
      expect(boundaryId).toBe(jobId(41));

      // A background worker moves the page-boundary job out of the filter before
      // the next page is requested.
      await prisma.aIMediaJob.update({
        where: { id: boundaryId, organizationId },
        data: { status: 'processing' },
      });

      const secondPage = await repository.getMediaJobs(organizationId, 20, {
        status: 'pending',
        cursor: boundaryId,
      });

      // The boundary row itself is excluded, but no *matching* row may be skipped.
      expect(secondPage).toHaveLength(20);
      expect(secondPage[0].id).toBe(jobId(40));
      expect(secondPage[secondPage.length - 1].id).toBe(jobId(21));
    } finally {
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.$disconnect();
    }
  });

  it('breaks createdAt ties with the id so no row is skipped or repeated', async () => {
    const prisma = getTestPrisma(inject('dbUrl'));
    const repository = new AiSettingsRepository(
      null as any,
      null as any,
      null as any,
      null as any,
      null as any,
      new PrismaRepository<'aIMediaJob'>(prisma as unknown as PrismaService),
      null as any,
      null as any,
      null as any,
      null as any,
    );
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const organizationId = `media-jobs-ties-${suffix}`;
    const createdAt = new Date('2026-02-01T00:00:00.000Z');

    try {
      await prisma.organization.create({
        data: { id: organizationId, name: 'Media jobs ties' },
      });
      await prisma.aIMediaJob.createMany({
        data: ['job-d', 'job-c', 'job-b', 'job-a'].map((id) => ({
          id,
          organizationId,
          provider: 'runway',
          operation: 'video',
          status: 'pending',
          createdAt,
        })),
      });

      const firstPage = await repository.getMediaJobs(organizationId, 2, {
        status: 'pending',
      });
      expect(firstPage.map((job) => job.id)).toEqual(['job-d', 'job-c']);

      const secondPage = await repository.getMediaJobs(organizationId, 2, {
        status: 'pending',
        cursor: 'job-c',
      });
      expect(secondPage.map((job) => job.id)).toEqual(['job-b', 'job-a']);
    } finally {
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.$disconnect();
    }
  });
});
