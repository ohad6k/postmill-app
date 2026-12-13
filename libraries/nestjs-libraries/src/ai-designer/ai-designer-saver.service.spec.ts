import { HttpException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiDesignerSaverService } from './ai-designer-saver.service';

const makeDoc = () =>
  ({
    mode: 'image',
    outputs: [
      {
        id: 'o1',
        formatId: 'ig-post',
        name: 'IG',
        width: 1080,
        height: 1080,
        background: '#ffffff',
        children: [],
      },
    ],
  } as any);

describe('AiDesignerSaverService file naming', () => {
  let renderService: {
    renderAllPages: ReturnType<typeof vi.fn>;
    renderContactSheet: ReturnType<typeof vi.fn>;
    auditTextContrast: ReturnType<typeof vi.fn>;
    auditTextCollisions: ReturnType<typeof vi.fn>;
    auditImageryVisibility: ReturnType<typeof vi.fn>;
    docHasTextOverImagery: ReturnType<typeof vi.fn>;
  };
  let adapter: {
    writeBuffer: ReturnType<typeof vi.fn>;
    removeFile: ReturnType<typeof vi.fn>;
  };
  let storageService: {
    getLocalAdapterForOrg: ReturnType<typeof vi.fn>;
    assertWithinQuota: ReturnType<typeof vi.fn>;
  };
  let fileService: { saveGeneratedMedia: ReturnType<typeof vi.fn> };
  let designService: {
    createDesign: ReturnType<typeof vi.fn>;
    updateDesign: ReturnType<typeof vi.fn>;
  };
  let service: AiDesignerSaverService;

  const savedNames = () =>
    fileService.saveGeneratedMedia.mock.calls.map(([, data]) => data.name);

  beforeEach(() => {
    renderService = {
      renderAllPages: vi.fn(async () => [Buffer.from('page')]),
      renderContactSheet: vi.fn(async () => Buffer.from('sheet')),
      auditTextContrast: vi.fn(async () => []),
      auditTextCollisions: vi.fn(async () => []),
      auditImageryVisibility: vi.fn(async () => []),
      docHasTextOverImagery: vi.fn(() => false),
    };
    adapter = {
      writeBuffer: vi.fn(async () => '/uploads/render.png'),
      removeFile: vi.fn(async () => undefined),
    };
    storageService = {
      getLocalAdapterForOrg: vi.fn(async () => adapter),
      assertWithinQuota: vi.fn(async () => undefined),
    };
    fileService = {
      saveGeneratedMedia: vi.fn(async (_org: string, data: { path: string }) => ({
        id: 'file-1',
        path: data.path,
      })),
    };
    designService = {
      createDesign: vi.fn(async () => ({ id: 'design-1' })),
      updateDesign: vi.fn(async () => undefined),
    };
    service = new AiDesignerSaverService(
      renderService as any,
      storageService as any,
      fileService as any,
      designService as any
    );
  });

  it('uses the caller-supplied name as the full base (variantId is not re-appended)', async () => {
    // The initial-pipeline shape: the name already embeds the variantId.
    await service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
      name: 'announcement-v1',
    });

    // Old behavior doubled the id: `announcement-v1-v1-ig-post.png`.
    expect(savedNames()).toEqual(['announcement-v1-ig-post.png']);
  });

  it('keeps critic auto-fix re-renders on a single clean `-revised` base', async () => {
    // The conductor re-renders the SAME design with `<base>-revised` — the
    // saver must not append the `…-revised` variantId a second time.
    await service.updateDesign('org1', 'design-1', 'v1-revised', makeDoc(), {
      name: 'announcement-v1-revised',
    });

    // Old behavior compounded: `announcement-v1-revised-v1-revised-ig-post.png`.
    expect(savedNames()).toEqual(['announcement-v1-revised-ig-post.png']);
    for (const name of savedNames()) {
      expect(name).not.toMatch(/revised.*revised/);
    }
  });

  it('gives a chat revision one clean `ai-design-revised-<ts>` base (no revised-revised)', async () => {
    await service.saveDesign('org1', 'user1', 'revised-1785423665631', makeDoc(), {
      name: 'ai-design-revised-1785423665631',
    });

    // Old behavior nested the marker: `ai-design-revised-revised-<ts>-…`.
    expect(savedNames()).toEqual([
      'ai-design-revised-1785423665631-ig-post.png',
    ]);
    for (const name of savedNames()) {
      expect(name).not.toContain('revised-revised');
    }
  });

  it('falls back to the `ai-design` base when no name is supplied', async () => {
    await service.saveDesign('org1', 'user1', 'v1', makeDoc());

    expect(savedNames()).toEqual(['ai-design-ig-post.png']);
  });

  it('keeps the contact sheet in memory — a data URI for the critic, never storage and never a File row', async () => {
    const result = await service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
      name: 'announcement-v1',
    });

    // The critic still gets an image it can inline…
    expect(result.contactSheetUrl).toMatch(/^data:image\/png;base64,/);
    // …but the sheet is not written to storage at all (the only writeBuffer
    // call is the one page) and no File row names it.
    expect(adapter.writeBuffer).toHaveBeenCalledTimes(1);
    expect(fileService.saveGeneratedMedia).toHaveBeenCalledTimes(1);
    expect(savedNames().some((name) => name.includes('contact-sheet'))).toBe(
      false
    );
    expect(result).not.toHaveProperty('contactSheetFileId');
  });

  it('skips the backdrop render when no text can sit over imagery', async () => {
    await service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
      name: 'announcement-v1',
    });

    // One composite render only — the hideText pass would be a second call.
    expect(renderService.renderAllPages).toHaveBeenCalledTimes(1);
    expect(renderService.auditTextContrast).not.toHaveBeenCalled();
  });

  it('renders the backdrop when text CAN sit over imagery', async () => {
    renderService.docHasTextOverImagery.mockReturnValue(true);
    await service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
      name: 'announcement-v1',
    });

    expect(renderService.renderAllPages).toHaveBeenCalledTimes(2);
    expect(renderService.renderAllPages.mock.calls[1][1]).toEqual(
      expect.objectContaining({ hideText: true })
    );
    expect(renderService.auditTextContrast).toHaveBeenCalledTimes(1);
  });

  it('merges violations from all three audits into contrastViolations', async () => {
    renderService.docHasTextOverImagery.mockReturnValue(true);
    const contrast = {
      outputIndex: 0,
      elementId: 't1',
      fill: '#FFFFFF',
      ratio: 1.4,
      backdropLuma: 0.9,
      reason: 'contrast',
    };
    const overlap = {
      outputIndex: 0,
      elementId: 't2',
      otherElementId: 't3',
      fill: '',
      ratio: 0,
      backdropLuma: 0,
      reason: 'overlap',
      message: 'painted ink of "t2" overlaps "t3"',
    };
    const washedOut = {
      outputIndex: 0,
      elementId: 'bg',
      fill: '',
      ratio: 0,
      backdropLuma: 0.97,
      reason: 'washed-out',
      message: 'declared imagery ("background image") is nearly invisible',
    };
    renderService.auditTextContrast.mockResolvedValue([contrast]);
    renderService.auditTextCollisions.mockResolvedValue([overlap]);
    renderService.auditImageryVisibility.mockResolvedValue([washedOut]);

    const result = await service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
      name: 'announcement-v1',
    });

    expect(result.contrastViolations).toEqual([contrast, overlap, washedOut]);
    // The imagery audit reuses the saver's already-rendered composites.
    expect(renderService.auditImageryVisibility.mock.calls[0][1]).toEqual([
      Buffer.from('page'),
    ]);
  });

  it('one audit blowing up neither blocks the save nor discards the others', async () => {
    renderService.docHasTextOverImagery.mockReturnValue(true);
    renderService.auditTextContrast.mockRejectedValue(new Error('boom'));
    const overlap = {
      outputIndex: 0,
      elementId: 't2',
      fill: '',
      ratio: 0,
      backdropLuma: 0,
      reason: 'overlap',
    };
    renderService.auditTextCollisions.mockResolvedValue([overlap]);

    const result = await service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
      name: 'announcement-v1',
    });

    expect(result.designId).toBe('design-1');
    expect(result.contrastViolations).toEqual([overlap]);
  });

  it('omits contrastViolations entirely when every audit is clean', async () => {
    const result = await service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
      name: 'announcement-v1',
    });

    expect(result).not.toHaveProperty('contrastViolations');
  });

  it('renders a VIDEO doc through the t=0 poster projection (video outputs become image outputs)', async () => {
    const videoDoc = {
      version: 8,
      mode: 'video',
      outputs: [
        {
          id: 'out-v1',
          formatId: 'reels',
          name: 'Reels',
          width: 1080,
          height: 1920,
          fps: 30,
          durationMs: 10000,
          tracks: [
            {
              id: 'trk-text',
              type: 'text',
              clips: [
                {
                  id: 'clip-1',
                  startMs: 0,
                  endMs: 10000,
                  text: 'Headline',
                  x: 40,
                  y: 200,
                  width: 1000,
                  height: 200,
                  fontSize: 96,
                },
              ],
            },
          ],
        },
      ],
    } as any;

    const result = await service.saveDesign('org1', 'user1', 'v1', videoDoc, {
      name: 'announcement-v1',
    });

    // renderPage rejects video outputs — the saver must have projected the
    // doc, so the renderer only ever sees image outputs…
    const renderedDoc = renderService.renderAllPages.mock.calls[0][0] as any;
    expect('children' in renderedDoc.outputs[0]).toBe(true);
    expect(renderedDoc.outputs[0].children[0]).toMatchObject({
      id: 'clip-1',
      type: 'text',
      text: 'Headline',
    });
    // …while the PERSISTED doc stays the video doc.
    expect(designService.createDesign.mock.calls[0][2].doc.mode).toBe('video');
    // The preview is still named after the video output's format.
    expect(result.outputPreviews[0].formatId).toBe('reels');
    const sheetDoc = renderService.renderContactSheet.mock.calls[0][0] as any;
    expect('children' in sheetDoc.outputs[0]).toBe(true);
  });
});

describe('AiDesignerSaverService deferred preview registration', () => {
  let renderService: any;
  let adapter: {
    writeBuffer: ReturnType<typeof vi.fn>;
    removeFile: ReturnType<typeof vi.fn>;
    readFile: ReturnType<typeof vi.fn>;
  };
  let storageService: {
    getLocalAdapterForOrg: ReturnType<typeof vi.fn>;
    assertWithinQuota: ReturnType<typeof vi.fn>;
  };
  let fileService: { saveGeneratedMedia: ReturnType<typeof vi.fn> };
  let designService: {
    createDesign: ReturnType<typeof vi.fn>;
    updateDesign: ReturnType<typeof vi.fn>;
  };
  let service: AiDesignerSaverService;

  beforeEach(() => {
    renderService = {
      renderAllPages: vi.fn(async () => [Buffer.from('page')]),
      renderContactSheet: vi.fn(async () => Buffer.from('sheet')),
      auditTextContrast: vi.fn(async () => []),
      auditTextCollisions: vi.fn(async () => []),
      auditImageryVisibility: vi.fn(async () => []),
      docHasTextOverImagery: vi.fn(() => false),
    };
    adapter = {
      writeBuffer: vi
        .fn()
        .mockResolvedValueOnce('/uploads/pass-1.png')
        .mockResolvedValueOnce('/uploads/pass-2.png')
        .mockResolvedValue('/uploads/pass-n.png'),
      removeFile: vi.fn(async () => undefined),
      // Safety-net read when a delivered preview was not written by this
      // saver instance (see `_deliveredPreviewSize`).
      readFile: vi.fn(async () => Buffer.alloc(64, 3)),
    };
    storageService = {
      getLocalAdapterForOrg: vi.fn(async () => adapter),
      assertWithinQuota: vi.fn(async () => undefined),
    };
    fileService = {
      saveGeneratedMedia: vi.fn(async (_org: string, data: { path: string }) => ({
        id: `file-for-${data.path}`,
        path: data.path,
      })),
    };
    designService = {
      createDesign: vi.fn(async () => ({ id: 'design-1' })),
      updateDesign: vi.fn(async () => undefined),
    };
    service = new AiDesignerSaverService(
      renderService as any,
      storageService as any,
      fileService as any,
      designService as any
    );
  });

  const makeTwoPageDoc = () =>
    ({
      mode: 'image',
      outputs: [
        {
          id: 'o1',
          formatId: 'ig-post',
          name: 'IG',
          width: 1080,
          height: 1080,
          background: '#ffffff',
          children: [],
        },
        {
          id: 'o2',
          formatId: 'ig-story',
          name: 'Story',
          width: 1080,
          height: 1920,
          background: '#ffffff',
          children: [],
        },
      ],
    } as any);

  it('registers no File rows on intermediate QC saves, then mints them once at delivery', async () => {
    // The QC loop: save + fix pass, both unregistered.
    const saved = await service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
      name: 'announcement-v1',
      registerPreviews: false,
    });
    const revised = await service.updateDesign(
      'org1',
      saved.designId,
      'v1-revised',
      makeDoc(),
      { name: 'announcement-v1', registerPreviews: false }
    );

    expect(fileService.saveGeneratedMedia).not.toHaveBeenCalled();
    // Previews stay reachable (critic + progressive preview) with no fileId.
    expect(revised.outputPreviews[0].url).toBe('/uploads/pass-2.png');
    expect(revised.outputPreviews[0].fileId).toBe('');
    // The design row never points at a non-existent File mid-loop.
    expect(designService.updateDesign).not.toHaveBeenCalledWith(
      'org1',
      'design-1',
      expect.objectContaining({ previewFileId: expect.anything() })
    );

    // Delivery: the rows are minted from the buffers the last pass wrote —
    // no re-render — and the design preview lands on the first page.
    const registered = await service.registerPreviews(
      'org1',
      saved.designId,
      revised,
      { name: 'announcement-v1' }
    );
    expect(renderService.renderAllPages).toHaveBeenCalledTimes(2); // the two saves
    expect(fileService.saveGeneratedMedia).toHaveBeenCalledTimes(1);
    expect(registered[0].fileId).toBe('file-for-/uploads/pass-2.png');
    expect(registered[0].url).toBe('/uploads/pass-2.png');
    expect(designService.updateDesign).toHaveBeenCalledWith('org1', 'design-1', {
      previewFileId: 'file-for-/uploads/pass-2.png',
    });
  });

  it('deletes the superseded buffer set on each intermediate save, but never the delivered one', async () => {
    const saved = await service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
      registerPreviews: false,
    });
    expect(adapter.removeFile).not.toHaveBeenCalled();

    const revised = await service.updateDesign(
      'org1',
      saved.designId,
      'v1-revised',
      makeDoc(),
      { registerPreviews: false }
    );
    // The first pass's buffer is trash once the second is written.
    expect(adapter.removeFile).toHaveBeenCalledTimes(1);
    expect(adapter.removeFile).toHaveBeenCalledWith('/uploads/pass-1.png');

    await service.registerPreviews('org1', saved.designId, revised, {});
    // Registration hands the final set to the File library — a later
    // intermediate save (a revise cycle reusing the row) must not delete it.
    adapter.removeFile.mockClear();
    await service.updateDesign('org1', saved.designId, 'v1-r2', makeDoc(), {
      registerPreviews: false,
    });
    expect(adapter.removeFile).not.toHaveBeenCalledWith('/uploads/pass-2.png');
  });

  it('records each delivered page’s own byte size on its File row', async () => {
    // Two pages of different sizes. Delivery used to register rows from the
    // already-written objects with no size, so every row stored 0 and escaped
    // the org's usage/quota meter (KAN-1678).
    const pages = [Buffer.alloc(4096, 1), Buffer.alloc(512, 2)];
    renderService.renderAllPages.mockResolvedValue(pages);
    adapter.writeBuffer.mockReset();
    adapter.writeBuffer
      .mockResolvedValueOnce('/uploads/page-0.png')
      .mockResolvedValueOnce('/uploads/page-1.png');

    const saved = await service.saveDesign(
      'org1',
      'user1',
      'v1',
      makeTwoPageDoc(),
      { name: 'announcement-v1', registerPreviews: false }
    );
    expect(fileService.saveGeneratedMedia).not.toHaveBeenCalled();

    await service.registerPreviews('org1', saved.designId, saved, {
      name: 'announcement-v1',
    });

    expect(
      fileService.saveGeneratedMedia.mock.calls.map(([, data]) => data.fileSize)
    ).toEqual([4096, 512]);
  });

  it('checks the hosted quota with the page bytes before each storage write', async () => {
    const bytes = Buffer.alloc(2048, 9);
    renderService.renderAllPages.mockResolvedValue([bytes]);

    await service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
      name: 'announcement-v1',
      registerPreviews: false,
    });

    expect(storageService.assertWithinQuota).toHaveBeenCalledWith(
      'org1',
      bytes.length
    );
    expect(
      storageService.assertWithinQuota.mock.invocationCallOrder[0]
    ).toBeLessThan(adapter.writeBuffer.mock.invocationCallOrder[0]);
  });

  it('refuses an over-quota page before writing it', async () => {
    storageService.assertWithinQuota.mockRejectedValue(
      new HttpException('Hosted storage limit reached.', 402)
    );

    await expect(
      service.saveDesign('org1', 'user1', 'v1', makeDoc(), {
        name: 'announcement-v1',
        registerPreviews: false,
      })
    ).rejects.toMatchObject({ status: 402 });
    expect(adapter.writeBuffer).not.toHaveBeenCalled();
    expect(fileService.saveGeneratedMedia).not.toHaveBeenCalled();
  });

  it('falls back to the stored object size when the write is not tracked', async () => {
    // A preview set this instance did not write (e.g. registration after a
    // restart) still must not land as a 0-byte row.
    const untracked = {
      designId: 'design-other',
      variantId: 'v1',
      outputPreviews: [
        { formatId: 'ig-post', fileId: '', url: '/uploads/untracked.png' },
      ],
    };

    await service.registerPreviews('org1', 'design-other', untracked as any, {
      name: 'announcement-v1',
    });

    expect(adapter.readFile).toHaveBeenCalledWith('/uploads/untracked.png');
    expect(fileService.saveGeneratedMedia).toHaveBeenCalledWith(
      'org1',
      expect.objectContaining({ fileSize: 64 })
    );
  });
});
