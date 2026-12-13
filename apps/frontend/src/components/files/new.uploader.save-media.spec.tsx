import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  instances: [] as any[],
  transloadit: [] as string[],
  fetch: null as null | ((url: string, init?: any) => Promise<any>),
  locked: false,
  toast: vi.fn(),
}));

vi.mock('@uppy/core', () => {
  class FakeUppy {
    handlers = new Map<string, ((...args: any[]) => any)[]>();
    files: Record<string, any> = {};
    counter = 0;

    constructor() {
      h.instances.push(this);
    }

    on(event: string, handler: (...args: any[]) => any) {
      const list = this.handlers.get(event) || [];
      list.push(handler);
      this.handlers.set(event, list);
      return this;
    }

    emit(event: string, ...args: any[]) {
      return Promise.all(
        (this.handlers.get(event) || []).map((handler) => handler(...args)),
      );
    }

    addPreProcessor() {}
    use() {}
    setOptions() {}
    setFileMeta() {}
    setFileState() {}
    setState() {}
    iteratePlugins() {}
    once() {}
    log() {}
    info() {}

    getFiles() {
      return Object.values(this.files);
    }

    getState() {
      return { files: this.files, info: [] };
    }

    addFile(file: any) {
      const id = file.id || `file-${++this.counter}`;
      const stored = { ...file, id };
      this.files[id] = stored;
      this.emit('file-added', stored);
      return id;
    }

    removeFile(id: string) {
      const file = this.files[id];
      if (!file) return;
      delete this.files[id];
      this.emit('file-removed', file);
    }

    clear() {
      this.files = {};
    }
  }

  return { default: FakeUppy, BasePlugin: class {} };
});

vi.mock('@uppy/compressor', () => ({
  default: class Compressor {
    prepareUpload() {}
  },
}));
vi.mock('@uppy/react', () => ({ Dashboard: () => null }));
vi.mock('@postmill-ai/react/helpers/uppy.upload', () => ({
  getUppyUploadPlugin: () => ({
    plugin: class {},
    options: {},
  }),
}));
vi.mock('@postmill-ai/react/helpers/variable.context', () => ({
  useVariables: () => ({
    backendUrl: 'http://backend.test',
    disableImageCompression: true,
    transloadit: h.transloadit,
  }),
}));
vi.mock('@postmill-ai/react/toaster/toaster', () => ({
  useToaster: () => ({ show: h.toast }),
}));
vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  // Mirror i18next's default interpolation escaping so the spec can prove
  // user-supplied result names are rendered literally.
  useT:
    () =>
    (_key: string, fallback?: string, params?: Record<string, unknown>) => {
      const escape =
        (params?.interpolation as { escapeValue?: boolean } | undefined)
          ?.escapeValue !== false;
      return String(fallback || _key).replace(/{{(\w+)}}/g, (match, name) => {
        if (!params || !(name in params)) return match;
        const value = String(params[name]);
        return escape
          ? value
              .replaceAll('&', '&amp;')
              .replaceAll('<', '&lt;')
              .replaceAll('>', '&gt;')
              .replaceAll("'", '&#39;')
              .replaceAll('/', '&#x2F;')
          : value;
      });
    },
}));
vi.mock('@postmill-ai/helpers/utils/custom.fetch', () => ({
  useFetch: () => h.fetch,
}));
vi.mock('@postmill-ai/frontend/components/composer/store', () => ({
  useLaunchStore: (selector: (state: any) => any) =>
    selector({
      setLocked: (locked: boolean) => {
        h.locked = locked;
      },
    }),
}));

import { useUppyUploader } from './new.uploader';

const file = (name: string) => ({
  name,
  size: 10,
  type: 'image/png',
});

const savedMedia = (name: string) => ({
  id: `media-${name}`,
  name,
  originalName: name,
  path: `/uploads/${name}`,
  thumbnail: null,
  type: 'image',
});

// Transloadit's `complete` result: one entry per exported result under
// transloadit[0].results, carrying the export URL and the original add order.
const completeBatch = (names: string[]) => ({
  successful: names.map((name, order) => ({
    id: `file-${name}`,
    meta: { addedOrder: String(order) },
    response: { body: {} },
  })),
  failed: [],
  transloadit: [
    {
      results: {
        ':original': names.map((name, order) => ({
          url: `https://cdn.test/${name}`,
          name,
          user_meta: { addedOrder: String(order) },
        })),
      },
    },
  ],
});

const renderUploader = () => {
  const onUploadSuccess = vi.fn();
  const onFileUploadSuccess = vi.fn();
  const onEnd = vi.fn();
  renderHook(() =>
    useUppyUploader({
      onUploadSuccess,
      onFileUploadSuccess,
      onStart: vi.fn(),
      onEnd,
      allowedFileTypes: 'image/*',
    }),
  );
  return { uppy: h.instances[0], onUploadSuccess, onFileUploadSuccess, onEnd };
};

const addFiles = (uppy: any, names: string[]) => {
  const ids: string[] = [];
  act(() => {
    for (const name of names) {
      ids.push(uppy.addFile({ ...file(name), id: `file-${name}` }));
    }
  });
  return ids;
};

const runBatch = async (uppy: any, names: string[]) => {
  await act(async () => {
    await uppy.emit('complete', completeBatch(names));
  });
};

const saveResponse = (options: {
  ok: boolean;
  status: number;
  body: unknown;
}) => ({
  ok: options.ok,
  status: options.status,
  json: vi.fn(async () => options.body),
});

const limitsResponse = () =>
  Promise.resolve({ ok: true, json: async () => ({}) });

beforeEach(() => {
  h.instances = [];
  h.transloadit = ['transloadit-key'];
  h.locked = false;
  h.toast.mockReset();
  h.fetch = vi.fn((url: string) => {
    if (url === '/files/limits') return limitsResponse();
    return Promise.resolve({ ok: true, json: async () => ({}) });
  });
});

afterEach(() => {
  cleanup();
});

describe('useUppyUploader save-media refusals (KAN-1827)', () => {
  it.each([402, 404, 413, 502])(
    'treats a %i JSON error envelope as a failed save and names the unsaved result',
    async (status) => {
      const envelope = { statusCode: status, message: 'save refused' };
      const refused = saveResponse({ ok: false, status, body: envelope });
      h.fetch = vi.fn((url: string) => {
        if (url === '/files/limits') return limitsResponse();
        if (url === '/files/save-media') return Promise.resolve(refused);
        return Promise.resolve({ ok: true, json: async () => ({}) });
      });

      const { uppy, onUploadSuccess, onFileUploadSuccess } = renderUploader();
      await act(async () => {});

      addFiles(uppy, ['a.png']);
      await runBatch(uppy, ['a.png']);

      // The error envelope must never be read as a media row or handed to the
      // host as proof that the paid export was saved.
      expect(refused.json).not.toHaveBeenCalled();
      expect(onUploadSuccess).not.toHaveBeenCalled();
      expect(onFileUploadSuccess).not.toHaveBeenCalled();
      expect(h.toast).toHaveBeenCalledWith(
        'Could not save the uploaded media "a.png".',
        'warning',
      );
      expect(uppy.getState().files['file-a.png']).toBeUndefined();
      expect(h.locked).toBe(false);
    },
  );

  it('delivers the rows that saved and names the refused result literally', async () => {
    const refusedName = "a&b'<c>.mp4";
    h.fetch = vi.fn((url: string, init?: any) => {
      if (url === '/files/limits') return limitsResponse();
      if (url === '/files/save-media') {
        const { name } = JSON.parse(String(init?.body));
        if (name === refusedName) {
          return Promise.resolve(
            saveResponse({
              ok: false,
              status: 502,
              body: { statusCode: 502, message: 'copy failed' },
            }),
          );
        }
        return Promise.resolve(
          saveResponse({ ok: true, status: 200, body: savedMedia(name) }),
        );
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    const { uppy, onUploadSuccess, onFileUploadSuccess } = renderUploader();
    await act(async () => {});

    addFiles(uppy, ['ok.png', refusedName]);
    await runBatch(uppy, ['ok.png', refusedName]);

    expect(onFileUploadSuccess).toHaveBeenCalledTimes(1);
    expect(onFileUploadSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'media-ok.png' }),
    );
    expect(onUploadSuccess).toHaveBeenCalledTimes(1);
    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-ok.png' }),
    ]);
    expect(h.toast).toHaveBeenCalledWith(
      `Saved 1 of 2 files. Could not save: ${refusedName}`,
      'warning',
    );
    expect(h.locked).toBe(false);
  });

  it('treats a rejected save request as a failed save without dropping the rest of the batch', async () => {
    h.fetch = vi.fn((url: string, init?: any) => {
      if (url === '/files/limits') return limitsResponse();
      if (url === '/files/save-media') {
        const { name } = JSON.parse(String(init?.body));
        if (name === 'b.png') {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return Promise.resolve(
          saveResponse({ ok: true, status: 200, body: savedMedia(name) }),
        );
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    const { uppy, onUploadSuccess } = renderUploader();
    await act(async () => {});

    addFiles(uppy, ['a.png', 'b.png']);
    await runBatch(uppy, ['a.png', 'b.png']);

    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
    ]);
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 1 of 2 files. Could not save: b.png',
      'warning',
    );
    expect(h.locked).toBe(false);
  });

  it('warns before invoking a host callback that throws', async () => {
    h.fetch = vi.fn((url: string, init?: any) => {
      if (url === '/files/limits') return limitsResponse();
      if (url === '/files/save-media') {
        const { name } = JSON.parse(String(init?.body));
        if (name === 'b.png') {
          return Promise.resolve(
            saveResponse({
              ok: false,
              status: 500,
              body: { statusCode: 500, message: 'boom' },
            }),
          );
        }
        return Promise.resolve(
          saveResponse({ ok: true, status: 200, body: savedMedia(name) }),
        );
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    const { uppy, onUploadSuccess } = renderUploader();
    onUploadSuccess.mockImplementation(() => {
      throw new Error('host callback failed');
    });
    await act(async () => {});

    addFiles(uppy, ['a.png', 'b.png']);
    await act(async () => {
      await uppy
        .emit('complete', completeBatch(['a.png', 'b.png']))
        .catch(() => {});
    });

    expect(h.toast).toHaveBeenCalledWith(
      'Saved 1 of 2 files. Could not save: b.png',
      'warning',
    );
    expect(h.toast.mock.invocationCallOrder[0]).toBeLessThan(
      onUploadSuccess.mock.invocationCallOrder[0],
    );
    expect(h.locked).toBe(false);
  });

  it('still confirms a fully successful batch without a warning', async () => {
    h.fetch = vi.fn((url: string, init?: any) => {
      if (url === '/files/limits') return limitsResponse();
      if (url === '/files/save-media') {
        const { name } = JSON.parse(String(init?.body));
        return Promise.resolve(
          saveResponse({ ok: true, status: 200, body: savedMedia(name) }),
        );
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    const { uppy, onUploadSuccess } = renderUploader();
    await act(async () => {});

    addFiles(uppy, ['a.png', 'b.png']);
    await runBatch(uppy, ['a.png', 'b.png']);

    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
      expect.objectContaining({ id: 'media-b.png' }),
    ]);
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.locked).toBe(false);
  });
});
