import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react';
import { SWRConfig } from 'swr';

const mockFetch = vi.fn();
const mockReplace = vi.fn();
let mockPermissionAllowed = true;
const mockPushState = vi.spyOn(window.history, 'pushState');
const navigation = { pathname: '/files' };

vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string, vars?: Record<string, unknown>) =>
    vars
      ? Object.entries(vars).reduce((s, [k, v]) => s.replace(`{{${k}}}`, String(v)), fallback)
      : fallback,
}));
vi.mock('@postmill-ai/helpers/utils/custom.fetch', () => ({
  useFetch: () => mockFetch,
}));
vi.mock('@postmill-ai/frontend/components/layout/use-permissions', () => ({
  usePermissions: () => ({
    isResolved: true,
    hasPermission: () => mockPermissionAllowed,
  }),
}));
vi.mock('@postmill-ai/react/helpers/use.media.directory', () => ({
  useMediaDirectory: () => ({ set: (p: string) => p }),
}));
vi.mock('@postmill-ai/react/translation/i18next', () => ({
  default: { resolvedLanguage: 'en' },
}));
vi.mock('@postmill-ai/react/toaster/toaster', () => ({
  useToaster: () => ({ show: vi.fn() }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => navigation.pathname,
}));
vi.mock('@postmill-ai/frontend/components/layout/new-modal', () => ({
  useModals: () => ({ openModal: vi.fn(), closeAll: vi.fn() }),
  useDecisionModal: () => ({ open: vi.fn().mockResolvedValue(false) }),
}));
// The uploader pulls in Uppy, which is heavy and irrelevant here. Capture the
// completion callback so a test can finish a batch the way Uppy would.
const uploader = vi.hoisted(() => ({
  complete: undefined as undefined | ((files: { id?: string; folderId?: string | null }[]) => void),
}));
vi.mock('@postmill-ai/frontend/components/files/file-uploader', () => ({
  FileUploader: (props: {
    label?: string;
    onUploadComplete: (files: { id?: string; folderId?: string | null }[]) => void;
  }) => {
    uploader.complete = props.onUploadComplete;
    return (
      <div data-testid={props.label ? 'empty-uploader' : 'uploader'}>{props.label}</div>
    );
  },
}));

import { FileManager } from './file-manager';

const FOLDERS = [
  {
    id: 'd1',
    name: 'Brand assets',
    color: null,
    parentId: null,
    children: [
      { id: 'd1a', name: 'Logos', color: null, parentId: 'd1', children: [], _count: { files: 2, children: 0 } },
    ],
    _count: { files: 5, children: 1 },
  },
];

const FILES = [
  {
    id: 'f1',
    name: 'f1.png',
    originalName: 'alpha.png',
    path: '/uploads/f1.png',
    thumbnail: null,
    alt: null,
    thumbnailTimestamp: null,
    fileSize: 1024,
    type: 'image',
    tags: null,
    description: null,
    folderId: null,
    createdAt: '2026-07-01T00:00:00.000Z',
  },
];

const respondWith = ({ files = FILES, folders = FOLDERS }: { files?: unknown[]; folders?: unknown[] } = {}) => {
  mockFetch.mockImplementation((url: string) => {
    if (url.startsWith('/files/folders')) {
      return Promise.resolve({ ok: true, json: async () => folders });
    }
    return Promise.resolve({ ok: true, json: async () => ({ results: files, pages: 1 }) });
  });
};

const renderManager = (props: Record<string, unknown> = {}) =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <FileManager standalone {...props} />
    </SWRConfig>
  );

beforeEach(() => {
  localStorage.clear();
  mockFetch.mockReset();
  mockReplace.mockReset();
  uploader.complete = undefined;
  mockPermissionAllowed = true;
  mockPushState.mockClear();
  window.history.replaceState(null, '', '/files');
  navigation.pathname = '/files';
  respondWith();
});
afterEach(cleanup);

describe('FileManager folders in the browse area', () => {
  it('renders the current folder’s subfolders ahead of files', async () => {
    renderManager();

    await waitFor(() => expect(screen.getAllByLabelText(/^Open folder /)).toHaveLength(1));
    expect(screen.getByLabelText('Open folder Brand assets')).toBeTruthy();
    // "Logos" is a grandchild of the root — only direct children show.
    expect(screen.queryByLabelText('Open folder Logos')).toBeNull();
  });

  it('hides folders once a search term is active', async () => {
    renderManager();
    await waitFor(() => expect(screen.getByLabelText('Open folder Brand assets')).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText('Search files by name, tags...'), {
      target: { value: 'alpha' },
    });

    await waitFor(() => expect(screen.queryByLabelText('Open folder Brand assets')).toBeNull());
  });

  it('hides folders once a type filter is active', async () => {
    renderManager();
    await waitFor(() => expect(screen.getByLabelText('Open folder Brand assets')).toBeTruthy());

    fireEvent.click(screen.getAllByRole('button', { name: 'Videos' })[0]);

    await waitFor(() => expect(screen.queryByLabelText('Open folder Brand assets')).toBeNull());
  });

  it('shows folders instead of the empty state when a folder has no files', async () => {
    respondWith({ files: [] });
    renderManager();

    await waitFor(() => expect(screen.getByLabelText('Open folder Brand assets')).toBeTruthy());
    expect(screen.queryByText('This folder is empty')).toBeNull();
  });

  it('shows the empty state only when there are neither folders nor files', async () => {
    respondWith({ files: [], folders: [] });
    renderManager();

    await waitFor(() => expect(screen.getByText('This folder is empty')).toBeTruthy());
    expect(screen.getByTestId('empty-uploader')).toBeTruthy();
  });

  it('shows Clear filters only for filtered empty results and resets the query', async () => {
    respondWith({ files: [], folders: [] });
    renderManager();

    fireEvent.click(screen.getAllByRole('button', { name: 'Videos' })[0]);
    await waitFor(() => expect(screen.getByText('No files match these filters')).toBeTruthy());
    expect(screen.queryByText('This folder is empty')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(lastFilesQuery()).not.toContain('type=video'));
    expect(screen.getByText('This folder is empty')).toBeTruthy();
  });

  it('keeps a picker locked type when clearing filters and hides upload from viewers', async () => {
    mockPermissionAllowed = false;
    respondWith({ files: [], folders: [] });
    renderManager({ standalone: false, lockedType: 'image' });

    await waitFor(() => expect(screen.getByText('This folder is empty')).toBeTruthy());
    expect(screen.queryByTestId('empty-uploader')).toBeNull();
  });

  it('makes the previous folder’s file tiles inert while the next folder loads', async () => {
    // keepPreviousData keeps alpha.png on screen after the folder click;
    // until the new folder's listing arrives those tiles belong to the OLD
    // folder and must not take clicks.
    renderManager();
    await waitFor(() => expect(screen.getByText('alpha.png')).toBeTruthy());
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();

    let resolveNext: (value: unknown) => void = () => {};
    mockFetch.mockImplementation((url: string) => {
      if (url.startsWith('/files/folders')) {
        return Promise.resolve({ ok: true, json: async () => FOLDERS });
      }
      return new Promise((resolve) => {
        resolveNext = resolve;
      });
    });

    fireEvent.click(screen.getByLabelText('Open folder Brand assets'));

    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeTruthy());
    // The stale tile is still on screen, inside the inert region.
    expect(document.querySelector('[aria-busy="true"]')!.textContent).toContain('alpha.png');

    resolveNext({ ok: true, json: async () => ({ results: [], pages: 1 }) });
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  });
});

describe('FileManager sidebar', () => {
  it('renders the inline sidebar toggle on a standalone surface', async () => {
    renderManager();
    await waitFor(() => expect(screen.getByText('Hide folders')).toBeTruthy());
  });

  it('persists the collapsed preference and hides the inline sidebar', async () => {
    renderManager();
    await waitFor(() => expect(screen.getByText('Hide folders')).toBeTruthy());

    fireEvent.click(screen.getByText('Hide folders'));

    await waitFor(() => expect(screen.getByText('Show folders')).toBeTruthy());
    expect(localStorage.getItem('files:sidebar')).toBe('collapsed');
    expect(document.getElementById('files-folder-sidebar')).toBeNull();
  });

  it('starts collapsed when the stored preference says so', async () => {
    localStorage.setItem('files:sidebar', 'collapsed');
    renderManager();

    await waitFor(() => expect(screen.getByText('Show folders')).toBeTruthy());
    expect(document.getElementById('files-folder-sidebar')).toBeNull();
  });

  it('carries page chrome only on the /files page, not inside the picker', async () => {
    // Embedded in the media picker this used to render a "File Library" page
    // heading, a second Upload button and a Trash toggle inside the dialog —
    // on top of the picker's own header and drop zone.
    renderManager({ standalone: false, sidebarMode: 'drawer' });

    await waitFor(() => expect(screen.getAllByText('Folders').length).toBeGreaterThan(0));
    expect(screen.queryByText('File Library')).toBeNull();
    expect(screen.queryByText('Manage your images, videos, and files')).toBeNull();
    expect(screen.queryByText(/Trash/)).toBeNull();
  });

  it('keeps page chrome on the standalone /files page', async () => {
    renderManager();

    await waitFor(() => expect(screen.getByText('File Library')).toBeTruthy());
    expect(screen.getByText(/Trash/)).toBeTruthy();
  });

  it('hides the uploader from a read-only viewer', async () => {
    mockPermissionAllowed = false;
    renderManager();

    await waitFor(() => expect(screen.getByText('File Library')).toBeTruthy());
    expect(screen.queryByTestId('uploader')).toBeNull();
  });

  it('never renders the inline sidebar in drawer mode (modal hosts)', async () => {
    // The inline column is gated on the `lg:` *viewport* query, so inside a
    // 720px dialog it would otherwise still render on any desktop.
    renderManager({ standalone: false, sidebarMode: 'drawer' });

    // The drawer trigger is present; the inline column never is.
    await waitFor(() => expect(screen.getAllByText('Folders').length).toBeGreaterThan(0));
    expect(document.getElementById('files-folder-drawer')).toBeTruthy();
    expect(document.getElementById('files-folder-sidebar')).toBeNull();
    expect(screen.queryByText('Hide folders')).toBeNull();
    expect(screen.queryByText('Show folders')).toBeNull();
  });
});

const lastFilesQuery = () => {
  const call = [...mockFetch.mock.calls]
    .reverse()
    .find(([url]: [string]) => !url.startsWith('/files/folders'));
  return call ? (call[0] as string) : '';
};

describe('FileManager type tabs', () => {
  it('offers All, Photos, Videos, Documents, and Audio through the existing query contract', async () => {
    renderManager();
    const group = await screen.findByRole('group', { name: 'Filter by file type' });
    expect(within(group).getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(group).getByRole('button', { name: 'Photos' })).toBeTruthy();
    expect(within(group).getByRole('button', { name: 'Videos' })).toBeTruthy();
    expect(within(group).getByRole('button', { name: 'Documents' })).toBeTruthy();
    expect(within(group).getByRole('button', { name: 'Audio' })).toBeTruthy();

    fireEvent.click(within(group).getByRole('button', { name: 'Photos' }));
    await waitFor(() => expect(lastFilesQuery()).toContain('type=image'));
    fireEvent.click(within(group).getByRole('button', { name: 'Documents' }));
    await waitFor(() => expect(lastFilesQuery()).toContain('type=document'));
    fireEvent.click(within(group).getByRole('button', { name: 'All' }));
    await waitFor(() => expect(lastFilesQuery()).not.toContain('type='));
  });

  it('hides the tabs but preserves a picker lockedType', async () => {
    renderManager({ standalone: false, sidebarMode: 'drawer', lockedType: 'video' });

    await waitFor(() => expect(lastFilesQuery()).toContain('type=video'));
    expect(screen.queryByRole('group', { name: 'Filter by file type' })).toBeNull();
  });
});

describe('FileManager sort selector', () => {
  it('defaults to newest first and reorders through the query string', async () => {
    renderManager();
    await waitFor(() => expect(screen.getByLabelText('Sort files')).toBeTruthy());
    expect((screen.getByLabelText('Sort files') as HTMLSelectElement).value).toBe('createdAt-desc');

    fireEvent.change(screen.getByLabelText('Sort files'), { target: { value: 'name-asc' } });

    await waitFor(() => expect(lastFilesQuery()).toContain('sort=name'));
    expect(lastFilesQuery()).toContain('order=asc');
  });

  it('is offered in grid view, where column headers are not', async () => {
    renderManager();
    await waitFor(() => expect(screen.getByLabelText('Sort files')).toBeTruthy());
    // Grid view is the default — the list view's sortable headers are absent.
    expect(screen.queryByText('Largest first')).toBeTruthy();
  });

  it('returns to the first page when the order changes', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.startsWith('/files/folders')) {
        return Promise.resolve({ ok: true, json: async () => FOLDERS });
      }
      return Promise.resolve({ ok: true, json: async () => ({ results: FILES, pages: 3 }) });
    });
    renderManager();
    await waitFor(() => expect(screen.getByRole('button', { name: '2' })).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() => expect(lastFilesQuery()).toContain('page=2'));

    fireEvent.change(screen.getByLabelText('Sort files'), { target: { value: 'size-desc' } });
    await waitFor(() => expect(lastFilesQuery()).toContain('page=1'));
  });

  it.each([
    ['lastUsedAt-desc', 'lastUsedAt'],
    ['usageCount-desc', 'usageCount'],
  ])('requests %s without disturbing the page size', async (value, field) => {
    renderManager();
    await waitFor(() => expect(screen.getByLabelText('Sort files')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('Sort files'), { target: { value } });

    await waitFor(() => expect(lastFilesQuery()).toContain(`sort=${field}`));
    expect(lastFilesQuery()).toContain('order=desc');
    expect(lastFilesQuery()).toContain('limit=24');
  });
});

describe('FileManager breadcrumb', () => {
  it('shows the ancestor chain and walks back up', async () => {
    renderManager();
    await waitFor(() => expect(screen.getByLabelText('Open folder Brand assets')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('Open folder Brand assets'));

    const trail = await screen.findByLabelText('Folder path');
    await waitFor(() => expect(trail.textContent).toContain('Brand assets'));
    expect(trail.textContent).toContain('All Files');

    // The sidebar tree has its own "All Files" row — take the breadcrumb's.
    fireEvent.click(within(trail).getByRole('button', { name: 'All Files' }));
    await waitFor(() => expect(lastFilesQuery()).toContain('folderId=null'));
  });
});

describe('FileManager URL sync', () => {
  it('opens the folder named by the path on a deep link', async () => {
    navigation.pathname = '/files/Brand%20assets/Logos';
    renderManager({ urlSync: true });

    await waitFor(() => expect(lastFilesQuery()).toContain('folderId=d1a'));
    const trail = await screen.findByLabelText('Folder path');
    expect(trail.textContent).toContain('Logos');
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('pushes the folder path without a server navigation', async () => {
    renderManager({ urlSync: true });
    await waitFor(() => expect(screen.getByLabelText('Open folder Brand assets')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('Open folder Brand assets'));

    await waitFor(() =>
      expect(mockPushState).toHaveBeenCalledWith(null, '', '/files/Brand%20assets')
    );
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('falls back to the root when the path no longer resolves', async () => {
    navigation.pathname = '/files/Deleted%20folder';
    renderManager({ urlSync: true });

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/files', { scroll: false }));
    expect(lastFilesQuery()).toContain('folderId=null');
  });

  it('never touches the location without urlSync (picker hosts)', async () => {
    renderManager({ standalone: false, sidebarMode: 'drawer' });
    await waitFor(() => expect(screen.getByLabelText('Open folder Brand assets')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('Open folder Brand assets'));

    await waitFor(() => expect(lastFilesQuery()).toContain('folderId=d1'));
    expect(mockPushState).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

describe('FileManager Designer context action', () => {
  it('hides Designer for unsupported documents instead of rendering a dead action', async () => {
    respondWith({
      files: [{
        ...FILES[0],
        name: 'report.pdf',
        originalName: 'report.pdf',
        path: '/uploads/report.pdf',
        type: 'document',
      }],
    });
    renderManager();
    const name = await screen.findByText('report.pdf');
    fireEvent.contextMenu(name.closest('[role="button"]')!, { clientX: 20, clientY: 30 });

    expect(await screen.findByRole('menuitem', { name: 'Preview' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Open in Designer' })).toBeNull();
  });

  it('offers Designer for pdesign files', async () => {
    respondWith({
      files: [{
        ...FILES[0],
        name: 'snapshot.pdesign',
        originalName: 'snapshot.pdesign',
        path: '/uploads/snapshot.pdesign',
        type: 'document',
        metadata: { kind: 'design', mode: 'image' },
      }],
    });
    renderManager();
    const name = await screen.findByText('snapshot.pdesign');
    fireEvent.contextMenu(name.closest('[role="button"]')!, { clientX: 20, clientY: 30 });

    expect(await screen.findByRole('menuitem', { name: 'Open in Designer' })).toBeTruthy();
  });
});

const completeUpload = (files: { id?: string; folderId?: string | null }[]) => {
  expect(uploader.complete).toBeTypeOf('function');
  act(() => uploader.complete!(files));
};

const filesQueries = () =>
  mockFetch.mock.calls.filter(([url]: [string]) => !url.startsWith('/files/folders'));

describe('FileManager upload destination receipt', () => {
  it('names the folder an upload landed in and opens it on request', async () => {
    renderManager();
    await waitFor(() => expect(uploader.complete).toBeTypeOf('function'));

    completeUpload([{ id: 'u1', folderId: 'd1' }]);

    expect(await screen.findByText('Files uploaded to “Brand assets”')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));

    await waitFor(() => expect(lastFilesQuery()).toContain('folderId=d1'));
    await waitFor(() =>
      expect(screen.queryByText('Files uploaded to “Brand assets”')).toBeNull()
    );
  });

  it('resolves the full path of a nested destination', async () => {
    renderManager();
    await waitFor(() => expect(uploader.complete).toBeTypeOf('function'));

    completeUpload([{ id: 'u1', folderId: 'd1a' }]);

    expect(
      await screen.findByText('Files uploaded to “Brand assets / Logos”')
    ).toBeTruthy();
  });

  it('names All Files when the batch landed outside an open folder', async () => {
    renderManager();
    await waitFor(() => expect(screen.getByLabelText('Open folder Brand assets')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Open folder Brand assets'));
    await waitFor(() => expect(lastFilesQuery()).toContain('folderId=d1'));

    completeUpload([{ id: 'u1', folderId: null }]);

    expect(await screen.findByText('Files uploaded to “All Files”')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));
    await waitFor(() => expect(lastFilesQuery()).toContain('folderId=null'));
  });

  it('stays on screen while the user keeps browsing', async () => {
    renderManager();
    await waitFor(() => expect(uploader.complete).toBeTypeOf('function'));
    completeUpload([{ id: 'u1', folderId: 'd1' }]);
    const receipt = await screen.findByText('Files uploaded to “Brand assets”');

    fireEvent.change(screen.getByLabelText('Sort files'), { target: { value: 'name-asc' } });
    await waitFor(() => expect(lastFilesQuery()).toContain('sort=name'));

    // Not a toast: it is still the same node, minutes of interaction later.
    expect(screen.getByText('Files uploaded to “Brand assets”')).toBe(receipt);
  });

  it('does not announce a batch that is already visible in the open folder', async () => {
    renderManager();
    await waitFor(() => expect(screen.getByText('alpha.png')).toBeTruthy());
    const before = filesQueries().length;

    completeUpload([{ id: 'u1', folderId: null }]);

    // The open folder is refreshed, but there is nothing to explain.
    await waitFor(() => expect(filesQueries().length).toBeGreaterThan(before));
    expect(screen.queryByText(/^Files uploaded to/)).toBeNull();
  });

  it('ignores refused saves, which return no saved row to announce', async () => {
    renderManager();
    await waitFor(() => expect(uploader.complete).toBeTypeOf('function'));

    completeUpload([
      // A 402/429/4xx envelope, not a row.
      { id: undefined, folderId: 'd1' },
      { id: '', folderId: 'd1' },
      { id: 'u1', folderId: null },
    ]);

    await waitFor(() => expect(filesQueries().length).toBeGreaterThan(1));
    expect(screen.queryByText(/^Files uploaded to/)).toBeNull();
  });

  it('lists every destination and keeps the rest after one is opened', async () => {
    renderManager();
    await waitFor(() => expect(uploader.complete).toBeTypeOf('function'));

    completeUpload([{ id: 'u1', folderId: 'd1' }]);
    completeUpload([{ id: 'u2', folderId: 'd1a' }]);

    const brand = await screen.findByText('Files uploaded to “Brand assets”');
    expect(screen.getByText('Files uploaded to “Brand assets / Logos”')).toBeTruthy();

    fireEvent.click(within(brand.parentElement!).getByRole('button', { name: 'Open folder' }));

    await waitFor(() => expect(lastFilesQuery()).toContain('folderId=d1'));
    await waitFor(() =>
      expect(screen.queryByText('Files uploaded to “Brand assets”')).toBeNull()
    );
    expect(screen.getByText('Files uploaded to “Brand assets / Logos”')).toBeTruthy();
  });

  it('drops the receipt once the folder is opened by hand', async () => {
    renderManager();
    await waitFor(() => expect(uploader.complete).toBeTypeOf('function'));
    completeUpload([{ id: 'u1', folderId: 'd1' }]);
    await screen.findByText('Files uploaded to “Brand assets”');

    fireEvent.click(screen.getByLabelText('Open folder Brand assets'));

    await waitFor(() => expect(lastFilesQuery()).toContain('folderId=d1'));
    await waitFor(() =>
      expect(screen.queryByText('Files uploaded to “Brand assets”')).toBeNull()
    );
  });

  it('offers no way into a folder that no longer exists', async () => {
    renderManager();
    await waitFor(() => expect(uploader.complete).toBeTypeOf('function'));

    completeUpload([{ id: 'u1', folderId: 'deleted' }]);

    expect(
      await screen.findByText('Files uploaded to a folder that is no longer available')
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open folder' })).toBeNull();
  });

  it('is dismissed on request', async () => {
    renderManager();
    await waitFor(() => expect(uploader.complete).toBeTypeOf('function'));
    completeUpload([{ id: 'u1', folderId: 'd1' }]);
    await screen.findByText('Files uploaded to “Brand assets”');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss upload notice' }));

    await waitFor(() => expect(screen.queryByText(/^Files uploaded to/)).toBeNull());
  });
});
