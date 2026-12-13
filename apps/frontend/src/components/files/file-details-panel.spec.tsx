import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

let mediaBase = '';
const mockFetch = vi.fn();
const mockPush = vi.fn();
const mockToast = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@postmill-ai/react/helpers/use.media.directory', () => ({
  useMediaDirectory: () => ({ set: (p: string) => `${mediaBase}${p}` }),
}));
vi.mock('@postmill-ai/react/translation/i18next', () => ({
  default: { resolvedLanguage: 'en' },
}));
vi.mock('@postmill-ai/helpers/utils/custom.fetch', () => ({
  useFetch: () => mockFetch,
}));
vi.mock('@postmill-ai/react/toaster/toaster', () => ({
  useToaster: () => ({ show: mockToast }),
}));
vi.mock('@postmill-ai/frontend/components/media-tools/audio-player', () => ({
  AudioPlayer: () => null,
}));
vi.mock('@postmill-ai/frontend/components/campaigns/selector/campaign-selector', () => ({
  CampaignSelector: () => null,
}));

import { FileDetailsPanel } from './file-details-panel';
import type { FileItem } from './file-manager';

const file: FileItem = {
  id: 'f1',
  name: 'abc123.png',
  originalName: 'Brand logo.png',
  path: '/uploads/abc123.png',
  thumbnail: null,
  alt: null,
  thumbnailTimestamp: null,
  fileSize: 2048,
  type: 'image',
  tags: null,
  description: null,
  folderId: null,
  createdAt: '2026-07-01T00:00:00.000Z',
};

const renderPanel = () =>
  render(<FileDetailsPanel file={file} onClose={vi.fn()} onRefresh={vi.fn()} />);

describe('FileDetailsPanel — Download vs Open file', () => {
  let clicked: { href: string; download: string }[];
  let openSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clicked = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clicked.push({ href: this.href, download: this.download });
    });
    openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(
      () => 'blob:http://localhost/obj-1'
    );
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    mediaBase = '';
  });

  it('Download saves a same-origin file via an anchor with the download attribute', async () => {
    renderPanel();
    fireEvent.click(screen.getByText('Download'));

    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(clicked[0].href).toBe(`${window.location.origin}/uploads/abc123.png`);
    expect(clicked[0].download).toBe('Brand logo.png');
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('Download fetches a cross-origin file into a blob and saves the object URL', async () => {
    mediaBase = 'https://cdn.example.com';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['png']),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPanel();
    fireEvent.click(screen.getByText('Download'));

    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledWith('https://cdn.example.com/uploads/abc123.png');
    expect(clicked[0].href).toBe('blob:http://localhost/obj-1');
    expect(clicked[0].download).toBe('Brand logo.png');
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('Download falls back to opening the file when the cross-origin fetch fails', async () => {
    mediaBase = 'https://cdn.example.com';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('CORS')));

    renderPanel();
    fireEvent.click(screen.getByText('Download'));

    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith('https://cdn.example.com/uploads/abc123.png', '_blank')
    );
    expect(clicked).toHaveLength(0);
  });

  it('Open file opens the file in a new tab without downloading', () => {
    renderPanel();
    fireEvent.click(screen.getByText('Open file'));

    expect(openSpy).toHaveBeenCalledWith('/uploads/abc123.png', '_blank');
    expect(clicked).toHaveLength(0);
  });
});

describe('FileDetailsPanel — design previews and Designer actions', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockPush.mockReset();
    mockToast.mockReset();
  });

  afterEach(cleanup);

  const design: FileItem = {
    ...file,
    id: 'design-file',
    name: 'snapshot.pdesign',
    originalName: 'Snapshot.pdesign',
    path: '/uploads/snapshot.pdesign',
    thumbnail: '/thumbnails/snapshot.png',
    type: 'document',
    metadata: { kind: 'design', mode: 'video', durationMs: 65_000 },
  };

  it('shows a design thumbnail, identity, duration, and Designer action without a ZIP image', () => {
    const { container } = render(<FileDetailsPanel file={design} onClose={vi.fn()} onRefresh={vi.fn()} />);
    expect(screen.getByRole('img').getAttribute('src')).toBe('/thumbnails/snapshot.png');
    expect(screen.getByText('Video design')).toBeTruthy();
    expect(screen.getByText('1:05')).toBeTruthy();
    expect(screen.getByText('Open in Designer')).toBeTruthy();
    expect(container.querySelector('img[src="/uploads/snapshot.pdesign"]')).toBeNull();
  });

  it('shows an intentional design fallback and imports before opening the new design', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ id: 'imported-id' }) });
    const onClose = vi.fn();
    render(<FileDetailsPanel file={{ ...design, thumbnail: null }} onClose={onClose} onRefresh={vi.fn()} />);
    expect(screen.getByTestId('file-preview-fallback').textContent).toContain('Video design');
    expect(screen.queryByRole('img')).toBeNull();

    fireEvent.click(screen.getByText('Open in Designer'));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/media/designer?designId=imported-id'));
    expect(mockFetch).toHaveBeenCalledWith('/media/designs/import-library', {
      method: 'POST',
      body: JSON.stringify({ fileId: 'design-file' }),
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the drawer open and reports import errors', async () => {
    mockFetch.mockResolvedValue({ ok: false, json: async () => ({ message: 'Unsupported bundle' }) });
    const onClose = vi.fn();
    render(<FileDetailsPanel file={design} onClose={onClose} onRefresh={vi.fn()} drawerMode />);

    fireEvent.click(screen.getByText('Open in Designer'));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('Unsupported bundle', 'warning'));
    expect(onClose).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('does not offer Designer for unsupported documents', () => {
    render(<FileDetailsPanel file={{ ...design, name: 'report.pdf', originalName: 'report.pdf', path: '/report.pdf', thumbnail: null, metadata: null }} onClose={vi.fn()} onRefresh={vi.fn()} />);
    expect(screen.getByText('No preview available')).toBeTruthy();
    expect(screen.queryByText('Open in Designer')).toBeNull();
  });
});

describe('FileDetailsPanel — refused writes', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockPush.mockReset();
    mockToast.mockReset();
  });

  afterEach(cleanup);

  it('does not report a saved description when the server refuses the write', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ message: 'You cannot edit this file' }),
    });
    const onRefresh = vi.fn();
    render(<FileDetailsPanel file={file} onClose={vi.fn()} onRefresh={onRefresh} />);

    const description = screen.getByPlaceholderText('Add a description...');
    fireEvent.change(description, { target: { value: 'New copy' } });
    fireEvent.blur(description);

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith('You cannot edit this file', 'warning')
    );
    expect(mockToast).not.toHaveBeenCalledWith('Description saved', 'success');
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('rolls back an optimistically added tag when the write is refused', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 402,
      json: async () => ({ message: 'Upgrade to add tags' }),
    });
    render(<FileDetailsPanel file={file} onClose={vi.fn()} onRefresh={vi.fn()} />);

    const tagInput = screen.getByPlaceholderText('Add tag...');
    fireEvent.change(tagInput, { target: { value: 'launch' } });
    fireEvent.keyDown(tagInput, { key: 'Enter' });

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith('Upgrade to add tags', 'warning')
    );
    expect(screen.queryByText('launch')).toBeNull();
    expect((tagInput as HTMLInputElement).value).toBe('launch');
  });

  it('does not resurrect a refused tag when concurrent refusals settle out of order', async () => {
    const deferred = () => {
      let resolve!: (value: unknown) => void;
      const promise = new Promise((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    const first = deferred();
    const second = deferred();
    mockFetch
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(<FileDetailsPanel file={file} onClose={vi.fn()} onRefresh={vi.fn()} />);

    const tagInput = screen.getByPlaceholderText('Add tag...');
    fireEvent.change(tagInput, { target: { value: 'first' } });
    fireEvent.keyDown(tagInput, { key: 'Enter' });
    fireEvent.change(tagInput, { target: { value: 'second' } });
    fireEvent.keyDown(tagInput, { key: 'Enter' });

    // The later refusal settles first, then the earlier one.
    second.resolve({ ok: false, status: 403, json: async () => ({ message: 'Second refused' }) });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('Second refused', 'warning'));
    first.resolve({ ok: false, status: 403, json: async () => ({ message: 'First refused' }) });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('First refused', 'warning'));

    expect(screen.queryByText('first')).toBeNull();
    expect(screen.queryByText('second')).toBeNull();
    expect((tagInput as HTMLInputElement).value).toBe('first');
  });

  it('restores a tag that could not be removed', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ message: 'Tag update forbidden' }),
    });
    render(
      <FileDetailsPanel
        file={{ ...file, tags: JSON.stringify(['launch']) }}
        onClose={vi.fn()}
        onRefresh={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('launch').parentElement!.querySelector('button')!);

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith('Tag update forbidden', 'warning')
    );
    expect(screen.getByText('launch')).toBeTruthy();
  });

  it('keeps the panel open and the file visible when the trash call is refused', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ message: 'Your role cannot delete files' }),
    });
    const onClose = vi.fn();
    const onRefresh = vi.fn();
    render(<FileDetailsPanel file={file} onClose={onClose} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByText('Delete'));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith('Your role cannot delete files', 'warning')
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalledWith('File moved to trash', 'success');
  });

  it('reports trashed once the server accepts the trash call', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
    const onClose = vi.fn();
    const onRefresh = vi.fn();
    render(<FileDetailsPanel file={file} onClose={onClose} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByText('Delete'));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith('File moved to trash', 'success')
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
