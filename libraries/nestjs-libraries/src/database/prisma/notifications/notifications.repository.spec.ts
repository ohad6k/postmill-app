import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotificationsRepository } from './notifications.repository';

const notifications = {
  create: vi.fn(),
  count: vi.fn(),
  findMany: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
};
const notificationRead = {
  findMany: vi.fn(),
  createMany: vi.fn(),
  upsert: vi.fn(),
};
const user = { findMany: vi.fn() };

const repo = new NotificationsRepository(
  { model: { notifications } } as never,
  { model: { notificationRead } } as never,
  { model: { user } } as never
);

const visibleTo = (userId: string | null) =>
  userId
    ? { OR: [{ targetUserId: null }, { targetUserId: userId }] }
    : { targetUserId: null };

beforeEach(() => {
  vi.clearAllMocks();
  notifications.count.mockResolvedValue(0);
  notifications.findMany.mockResolvedValue([]);
  notifications.findFirst.mockResolvedValue(null);
  notifications.updateMany.mockResolvedValue({ count: 0 });
});

describe('NotificationsRepository visibility', () => {
  it('counts only org-wide rows plus the caller’s targeted rows', async () => {
    await repo.getUnreadCount('org-1', 'user-1');

    expect(notifications.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        organizationId: 'org-1',
        deletedAt: null,
        ...visibleTo('user-1'),
      }),
    });
  });

  it('hides targeted rows from the organization-wide feed', async () => {
    await repo.getNotificationsPaginated('org-1', null, 0);

    expect(notifications.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          ...visibleTo(null),
        }),
        select: expect.objectContaining({
          reads: expect.objectContaining({ where: { userId: '' } }),
        }),
      })
    );
  });

  it('refuses to mark another member’s targeted row read', async () => {
    await repo.markAsRead('notif-1', 'user-1', 'org-1');

    expect(notifications.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'notif-1',
        organizationId: 'org-1',
        deletedAt: null,
        ...visibleTo('user-1'),
      },
      select: { id: true },
    });
  });

  it('refuses to delete another member’s targeted row', async () => {
    await repo.deleteNotification('notif-1', 'org-1', 'user-1');

    expect(notifications.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'notif-1',
        organizationId: 'org-1',
        ...visibleTo('user-1'),
      },
      data: { deletedAt: expect.any(Date) },
    });
  });

  it('stores a target user on a per-user row', async () => {
    await repo.createNotification({
      organizationId: 'org-1',
      type: 'media',
      content: '3 files uploaded',
      targetUserId: 'user-1',
    });

    expect(notifications.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-1',
        targetUserId: 'user-1',
      }),
    });
  });
});
