import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@postmill-ai/nestjs-libraries/database/prisma/prisma.service', () => ({
  PrismaRepository: vi.fn(function () {
    return { model: {} };
  }),
}));

import { PrismaRepository } from '@postmill-ai/nestjs-libraries/database/prisma/prisma.service';
import { NotificationsRepository } from './notifications.repository';

type Row = {
  id: string;
  organizationId: string;
  type: string;
  title?: string | null;
  content: string;
  link?: string | null;
  metadata?: unknown;
  audienceUserIds: string[];
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  reads: { userId: string; readAt: Date }[];
};

/**
 * Minimal in-memory implementation of the `where` shapes this repository uses.
 * The point is to prove the audience predicate changes the actual rows a second
 * organization member can list/count, not merely to assert a mock was called.
 */
function matches(row: Row, where: any): boolean {
  if (!where) return true;

  for (const [key, value] of Object.entries(where)) {
    if (key === 'OR') {
      if (!(value as any[]).some((clause) => matches(row, clause))) return false;
      continue;
    }
    if (key === 'reads') {
      const none = (value as any)?.none;
      if (none && row.reads.some((read) => read.userId === none.userId)) {
        return false;
      }
      continue;
    }
    if (key === 'audienceUserIds') {
      const filter = value as { isEmpty?: boolean; has?: string };
      if (filter.isEmpty === true && row.audienceUserIds.length > 0) {
        return false;
      }
      if (filter.isEmpty === false && row.audienceUserIds.length === 0) {
        return false;
      }
      if (filter.has !== undefined && !row.audienceUserIds.includes(filter.has)) {
        return false;
      }
      continue;
    }
    if (row[key as keyof Row] !== value) return false;
  }

  return true;
}

function makeRepository() {
  const rows: Row[] = [];
  let sequence = 0;

  const notifications = {
    create: vi.fn(async ({ data }: any) => {
      const row: Row = {
        id: `n-${++sequence}`,
        organizationId: data.organizationId,
        type: data.type,
        title: data.title ?? null,
        content: data.content,
        link: data.link ?? null,
        metadata: data.metadata ?? null,
        audienceUserIds: data.audienceUserIds ?? [],
        createdAt: new Date(2026, 0, 0, 0, 0, ++sequence),
        updatedAt: new Date(2026, 0, 0, 0, 0, sequence),
        deletedAt: null,
        reads: [],
      };
      rows.push(row);
      return row;
    }),
    findMany: vi.fn(async ({ where }: any) =>
      rows
        .filter((row) => matches(row, where))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    ),
    count: vi.fn(async ({ where }: any) => rows.filter((row) => matches(row, where)).length),
    findFirst: vi.fn(async ({ where }: any) => rows.find((row) => matches(row, where)) ?? null),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const matched = rows.filter((row) => matches(row, where));
      matched.forEach((row) => Object.assign(row, data));
      return { count: matched.length };
    }),
  };

  const notificationRead = {
    findMany: vi.fn().mockResolvedValue([]),
    createMany: vi.fn().mockResolvedValue({ count: 0 }),
    upsert: vi.fn().mockResolvedValue({}),
  };
  const user = { findMany: vi.fn().mockResolvedValue([]) };

  const notificationsRepo = new (PrismaRepository as any)();
  notificationsRepo.model = { notifications };
  const readRepo = new (PrismaRepository as any)();
  readRepo.model = { notificationRead };
  const userRepo = new (PrismaRepository as any)();
  userRepo.model = { user };

  return {
    repository: new NotificationsRepository(
      notificationsRepo,
      readRepo,
      userRepo
    ),
    rows,
    notifications,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('NotificationsRepository audience visibility', () => {
  it('hides another user’s targeted row from list and unread count', async () => {
    const { repository, rows } = makeRepository();
    rows.push(
      {
        id: 'n-targeted',
        organizationId: 'org-1',
        type: 'media',
        title: 'Upload saved to Files',
        content: 'asset.png finished uploading after you left the composer',
        link: '/files',
        audienceUserIds: ['user-a'],
        createdAt: new Date('2026-01-02T00:00:00Z'),
        updatedAt: new Date('2026-01-02T00:00:00Z'),
        deletedAt: null,
        reads: [],
      },
      {
        id: 'n-org',
        organizationId: 'org-1',
        type: 'announcements',
        title: 'Org notice',
        content: 'Everyone sees this',
        audienceUserIds: [],
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
        deletedAt: null,
        reads: [],
      }
    );

    const otherMember = await repository.getNotificationsPaginated(
      'org-1',
      'user-b',
      0
    );
    expect(otherMember.notifications.map((n) => n.id)).toEqual(['n-org']);
    expect(otherMember.total).toBe(1);
    expect(await repository.getUnreadCount('org-1', 'user-b')).toBe(1);

    const uploader = await repository.getNotificationsPaginated(
      'org-1',
      'user-a',
      0
    );
    expect(uploader.notifications.map((n) => n.id)).toEqual([
      'n-targeted',
      'n-org',
    ]);
    expect(await repository.getUnreadCount('org-1', 'user-a')).toBe(2);
  });

  it('persists the audience supplied by the notification service', async () => {
    const { repository, notifications } = makeRepository();

    await repository.createNotification({
      organizationId: 'org-1',
      type: 'media',
      title: 'Upload saved to Files',
      content: 'asset.png finished uploading',
      audienceUserIds: ['user-a'],
    });

    expect(notifications.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-1',
        audienceUserIds: ['user-a'],
      }),
    });
  });

  it('does not let another member delete a targeted row', async () => {
    const { repository, rows } = makeRepository();
    rows.push({
      id: 'n-targeted',
      organizationId: 'org-1',
      type: 'media',
      title: 'Upload saved to Files',
      content: 'asset.png finished uploading',
      audienceUserIds: ['user-a'],
      createdAt: new Date('2026-01-02T00:00:00Z'),
      updatedAt: new Date('2026-01-02T00:00:00Z'),
      deletedAt: null,
      reads: [],
    });

    await repository.deleteNotification('n-targeted', 'org-1', 'user-b');
    expect(rows[0].deletedAt).toBeNull();

    await repository.deleteNotification('n-targeted', 'org-1', 'user-a');
    expect(rows[0].deletedAt).toBeInstanceOf(Date);
  });
});
