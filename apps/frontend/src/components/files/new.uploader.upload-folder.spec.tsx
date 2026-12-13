import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  instances: [] as any[],
  transloadit: [] as string[],
  fetch: null as null | ((url: string, init?: RequestInit) => Promise<any>),
  setLocked: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@uppy/core', () => {
  class BasePlugin {}

  class Uppy {
    files: Record<string, any> = {};
    handlers: Record<string, ((...args: any[]) => any)[]> = {};

    constructor() {
      h.instances.push(this);
    }

    addPreProcessor() {}

    use() {}

    iteratePlugins(_callback: (plugin: any) => void) {}

    once() {}

    on(event: string, callback: (...args: any[]) => any) {
      (this.handlers[event] ||= []).push(callback);
    }

    removeFile(id: string) {
      delete this.files[id];
    }

    setFileMeta() {}

    setFileState() {}

    setOptions() {}

    getFiles() {
      return Object.values(this.files);
    }

    getState() {
      return { files: this.files };
    }

    clear() {}

    emit(event: string, ...args: any[]) {
      return Promise.all(
        (this.handlers[event] || []).map((callback) => callback(...args))
      );
    }
  }

  return { default: Uppy, Uppy, BasePlugin };
});

vi.mock('@uppy/compressor', () => ({
  default: class Compressor {},
}));

vi.mock('@uppy/react', () => ({
  Dashboard: () => null,
}));

vi.mock('@postmill-ai/react/helpers/uppy.upload', () => ({
  getUppyUploadPlugin: () => ({ plugin: class Plugin {}, options: {} }),
}));

vi.mock('@postmill-ai/react/helpers/variable.context', () => ({
  useVariables: () => ({
    backendUrl: 'http://backend.test',
    disableImageCompression: true,
    transloadit: h.transloadit,
  }),
}));

vi.mock('@postmill-ai/helpers/utils/custom.fetch', () => ({
  useFetch: () => h.fetch,
}));

vi.mock('@postmill-ai/react/toaster/toaster', () => ({
  useToaster: () => ({ show: h.toast }),
}));

vi.mock('@postmill-ai/frontend/components/composer/store', () => ({
  useLaunchStore: (selector: (state: any) => any) =>
    selector({ setLocked: h.setLocked }),
}));

vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));

import { useUppyUploader } from './new.uploader';

const limits = {
  maxBytes: 1024 * 1024 * 1024,
  image: { maxBytes: 10 * 1024 * 1024 },
  video: { maxBytes: 1024 * 1024 * 1024 },
  audio: { maxBytes: 50 * 1024 * 1024 },
  document: { maxBytes: 50 * 1024 * 1024 },
};

const savedMedia = (id: string, name: string) => ({
  id,
  name,
  originalName: name,
  path: `/uploads/${name}`,
  thumbnail: null,
  type: 'image',
});

const result = (
  name: string,
  options: { order?: number; folderId?: unknown } = {}
) => ({
  url: `https://cdn.test/${name}`,
  name,
  user_meta: {
    addedOrder: String(options.order ?? 0),
    ...(options.folderId === undefined
      ? {}
      : { folderId: options.folderId }),
  },
});

const transloaditComplete = (items: ReturnType<typeof result>[]) => ({
  successful: items.map((item) => ({
    id: item.name,
    meta: { addedOrder: String(item.user_meta.addedOrder) },
    response: { body: {} },
  })),
  failed: [],
  transloadit: [{ results: { ':original': items } }],
});

const renderUploader = (folderId?: string | null) => {
  const onUploadSuccess = vi.fn();
  const onStart = vi.fn();
  const onEnd = vi.fn();
  renderHook(() =>
    useUppyUploader({
      onUploadSuccess,
      onStart,
      onEnd,
      allowedFileTypes: 'image/*',
      folderId,
    })
  );
  return { onUploadSuccess, onStart, onEnd };
};

const saveMediaBodies = () =>
  (h.fetch as any).mock.calls
    .filter(([url]: [string]) => url === '/files/save-media')
    .map(([, init]: [string, RequestInit]) => JSON.parse(String(init.body)));

beforeEach(() => {
  h.instances = [];
  h.transloadit = ['transloadit-key'];
  h.setLocked.mockReset();
  h.toast.mockReset();
  h.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/files/limits') {
      return { json: async () => limits };
    }
    const name = JSON.parse(String(init?.body)).name;
    return { json: async () => savedMedia(`media-${name}`, name) };
  });
});

afterEach(() => {
  cleanup();
});

const complete = async (payload: ReturnType<typeof transloaditComplete>) => {
  await act(async () => {});
  const uppy = h.instances[0];
  await act(async () => {
    await uppy.emit('complete', payload);
  });
};

describe('useUppyUploader Transloadit save-media destination', () => {
  it('files a result in the folder it was added from', async () => {
    const { onUploadSuccess } = renderUploader('folder-1');
    await complete(
      transloaditComplete([result('a.png', { folderId: 'folder-1' })])
    );

    expect(saveMediaBodies()).toEqual([
      {
        name: 'a.png',
        originalName: 'a.png',
        path: 'https://cdn.test/a.png',
        folderId: 'folder-1',
      },
    ]);
    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
    ]);
  });

  it("prefers each result's own folder over the uploader folder", async () => {
    renderUploader('folder-later');
    await complete(
      transloaditComplete([result('a.png', { folderId: 'folder-added' })])
    );

    expect(saveMediaBodies()).toEqual([
      {
        name: 'a.png',
        originalName: 'a.png',
        path: 'https://cdn.test/a.png',
        folderId: 'folder-added',
      },
    ]);
  });

  it('falls back to the uploader folder when a result omits its metadata', async () => {
    renderUploader('folder-1');
    await complete(transloaditComplete([result('a.png')]));

    expect(saveMediaBodies()).toEqual([
      {
        name: 'a.png',
        originalName: 'a.png',
        path: 'https://cdn.test/a.png',
        folderId: 'folder-1',
      },
    ]);
  });

  it('falls back when a result sends a non-string folder id', async () => {
    renderUploader('folder-1');
    await complete(transloaditComplete([result('a.png', { folderId: null })]));

    expect(saveMediaBodies()).toEqual([
      {
        name: 'a.png',
        originalName: 'a.png',
        path: 'https://cdn.test/a.png',
        folderId: 'folder-1',
      },
    ]);
  });

  it('keeps a root upload at the library root', async () => {
    renderUploader(null);
    await complete(transloaditComplete([result('a.png', { folderId: '' })]));

    expect(saveMediaBodies()).toEqual([
      {
        name: 'a.png',
        originalName: 'a.png',
        path: 'https://cdn.test/a.png',
      },
    ]);
  });

  it('saves a mixed batch with the right destination per row', async () => {
    renderUploader('folder-current');
    await complete(
      transloaditComplete([
        result('a.png', { order: 0, folderId: 'folder-a' }),
        result('b.png', { order: 1 }),
        result('c.png', { order: 2, folderId: '' }),
      ])
    );

    expect(saveMediaBodies()).toEqual([
      {
        name: 'a.png',
        originalName: 'a.png',
        path: 'https://cdn.test/a.png',
        folderId: 'folder-a',
      },
      {
        name: 'b.png',
        originalName: 'b.png',
        path: 'https://cdn.test/b.png',
        folderId: 'folder-current',
      },
      {
        name: 'c.png',
        originalName: 'c.png',
        path: 'https://cdn.test/c.png',
      },
    ]);
  });
});
