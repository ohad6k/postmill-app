import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HttpException } from '@nestjs/common';

const safeFetchMock = vi.fn();
vi.mock('@postmill-ai/nestjs-libraries/dtos/webhooks/safe.fetch', () => ({
  safeFetch: (...args: any[]) => safeFetchMock(...args),
}));

import { GenerateImageTool } from './generate.image.tool';
import { executeTool, makeOrganization, makeUser } from './__tests__/tool-test.harness';

describe('GenerateImageTool', () => {
  const org = makeOrganization();
  const user = makeUser();
  let aiDefaults: { textToImage: ReturnType<typeof vi.fn> };
  let fileService: { saveFile: ReturnType<typeof vi.fn> };
  let writeBuffer: ReturnType<typeof vi.fn>;
  let removeFile: ReturnType<typeof vi.fn>;
  let storageService: {
    getLocalAdapterForOrg: ReturnType<typeof vi.fn>;
    assertWithinQuota: ReturnType<typeof vi.fn>;
  };
  let notificationService: { notify: ReturnType<typeof vi.fn> };
  let tool: GenerateImageTool;

  beforeEach(() => {
    safeFetchMock.mockReset();
    aiDefaults = { textToImage: vi.fn().mockResolvedValue('https://cdn/img.png') };
    fileService = { saveFile: vi.fn().mockResolvedValue({ id: 'file-1', path: '/uploads/x.png' }) };
    writeBuffer = vi.fn().mockResolvedValue('/uploads/x.png');
    removeFile = vi.fn().mockResolvedValue(undefined);
    storageService = {
      assertWithinQuota: vi.fn().mockResolvedValue(undefined),
      getLocalAdapterForOrg: vi.fn().mockResolvedValue({ writeBuffer, removeFile }),
    };
    notificationService = { notify: vi.fn().mockResolvedValue(undefined) };
    tool = new GenerateImageTool(
      aiDefaults as any,
      fileService as any,
      storageService as any,
      notificationService as any,
    );
  });

  const run = () =>
    executeTool(tool, {
      inputData: { prompt: 'a cat' },
      organization: org,
      user,
      access: { mode: 'user' },
    });

  const okResponse = () => ({
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k === 'content-type' ? 'image/png' : null) },
    arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
  });

  it('generates and saves an image in user mode', async () => {
    safeFetchMock.mockResolvedValue(okResponse());
    const res = await run();
    expect(aiDefaults.textToImage).toHaveBeenCalledWith(org.id, 'a cat');
    expect(res).toEqual({ id: 'file-1', path: '/uploads/x.png' });
    expect(storageService.assertWithinQuota).toHaveBeenCalledWith(org.id, 3);
    expect(writeBuffer).toHaveBeenCalled();
    expect(fileService.saveFile.mock.calls[0][5]).toBe(3);
    expect(notificationService.notify).not.toHaveBeenCalled();
  });

  it('checks storage admission before writing and records the real byte count', async () => {
    safeFetchMock.mockResolvedValue(okResponse());
    const events: string[] = [];
    storageService.assertWithinQuota.mockImplementation(async () => {
      events.push('quota');
    });
    writeBuffer.mockImplementation(async () => {
      events.push('write');
      return '/uploads/x.png';
    });
    fileService.saveFile.mockImplementation(async () => {
      events.push('save');
      return { id: 'file-1', path: '/uploads/x.png' };
    });

    await run();

    expect(events).toEqual(['quota', 'write', 'save']);
  });

  it('refuses an over-quota image before writing and leaves a requester record', async () => {
    safeFetchMock.mockResolvedValue(okResponse());
    storageService.assertWithinQuota.mockRejectedValue(
      new HttpException('Hosted storage limit reached', 402),
    );

    await expect(run()).rejects.toThrow('Hosted storage limit reached');

    expect(writeBuffer).not.toHaveBeenCalled();
    expect(fileService.saveFile).not.toHaveBeenCalled();
    expect(removeFile).not.toHaveBeenCalled();
    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: org.id,
        category: 'media',
        link: '/billing',
        targetUserIds: [user.id],
        metadata: expect.objectContaining({
          reason: 'storage-quota',
          requestedBy: user.id,
          source: 'chat-generate-image',
        }),
        channels: { email: false, push: false, inApp: true, comms: false },
      }),
    );
  });

  it('removes the written object and leaves a requester record when the row save fails', async () => {
    safeFetchMock.mockResolvedValue(okResponse());
    const saveError = new Error('db down');
    fileService.saveFile.mockRejectedValue(saveError);

    await expect(run()).rejects.toBe(saveError);

    expect(removeFile).toHaveBeenCalledWith('/uploads/x.png');
    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        link: '/files',
        metadata: expect.objectContaining({
          reason: 'save-failed',
          requestedBy: user.id,
        }),
      }),
    );
  });

  it('still surfaces the save error when cleanup and the loss notice fail', async () => {
    safeFetchMock.mockResolvedValue(okResponse());
    const saveError = new Error('db down');
    fileService.saveFile.mockRejectedValue(saveError);
    removeFile.mockRejectedValue(new Error('storage down'));
    notificationService.notify.mockRejectedValue(new Error('notifications down'));

    await expect(run()).rejects.toBe(saveError);
  });

  it('leaves a requester record when the paid download fails before any write', async () => {
    safeFetchMock.mockResolvedValue({ ok: false, status: 502, headers: { get: () => null } });

    await expect(run()).rejects.toThrow('Image download failed (502)');

    expect(writeBuffer).not.toHaveBeenCalled();
    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        link: '/files',
        metadata: expect.objectContaining({ reason: 'save-failed' }),
      }),
    );
  });

  it('does not leave a loss record when the provider never billed', async () => {
    aiDefaults.textToImage.mockRejectedValue(new Error('provider refused'));

    await expect(run()).rejects.toThrow('provider refused');

    expect(notificationService.notify).not.toHaveBeenCalled();
  });

  it('denies write in headless mode before any spend', async () => {
    await expect(
      executeTool(tool, {
        inputData: { prompt: 'a cat' },
        organization: org,
        user,
        access: { mode: 'headless' },
      })
    ).rejects.toThrow('headless runs are read-only');
    expect(aiDefaults.textToImage).not.toHaveBeenCalled();
  });

  it('denies an mcp:read token', async () => {
    await expect(
      executeTool(tool, {
        inputData: { prompt: 'a cat' },
        organization: org,
        user,
        access: { mode: 'mcp', scopes: ['mcp:read'] },
      })
    ).rejects.toThrow('mcp:posts:write scope required');
    expect(aiDefaults.textToImage).not.toHaveBeenCalled();
  });

  it('rejects an oversized declared content-length before buffering', async () => {
    safeFetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: (k: string) =>
          k === 'content-length' ? String(600 * 1024 * 1024) : k === 'content-type' ? 'image/png' : null,
      },
      arrayBuffer: async () => {
        throw new Error('should not buffer');
      },
    });
    await expect(
      executeTool(tool, {
        inputData: { prompt: 'a cat' },
        organization: org,
        user,
        access: { mode: 'user' },
      })
    ).rejects.toThrow('exceeds the 512 MB limit');
  });
});
