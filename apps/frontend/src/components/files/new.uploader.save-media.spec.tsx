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
        (this.handlers.get(event) || []).map((handler) => handler(...args))
      );
    }

    addPreProcessor() {}
    use() {}
    setOptions() {}
    setFileMeta() {}
    setFileState() {}
    log() {}
    info() {}
    iteratePlugins() {}
    once() {}

    getFiles() {
      return Object.values(this.files);
    }

    getState() {
      return { files: this.files };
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
vi.mock(
  '@postmill-ai/react/translation/get.transation.service.client',
  () => ({
    // Mirror i18next: interpolated values are HTML-escaped unless the caller
    // opts out with `interpolation: { escapeValue: false }`.
    useT: () => (
      _key: string,
      fallback?: string,
      params?: Record<string, unknown>
    ) => {
      const values: Record<string, unknown> = { ...(params || {}) };
      const escapeValue =
        (values.interpolation as { escapeValue?: boolean } | undefined)
          ?.escapeValue !== false;
      delete values.interpolation;
      return String(fallback || _key).replace(/{{(\w+)}}/g, (match, name) => {
        if (!(name in values)) return match;
        const value = String(values[name]);
        return escapeValue
          ? value
              .replaceAll('&', '&amp;')
              .replaceAll('<', '&lt;')
              .replaceAll('>', '&gt;')
              .replaceAll('"', '&quot;')
              .replaceAll("'", '&#39;')
              .replaceAll('/', '&#x2F;')
          : value;
      });
    },
  })
);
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
  const onEnd = vi.fn();
  renderHook(() =>
    useUppyUploader({
      onUploadSuccess,
      onStart: vi.fn(),
      onEnd,
      allowedFileTypes: 'image/*',
    })
  );
  return { uppy: h.instances[0], onUploadSuccess, onEnd };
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
  json: async () => options.body,
});

beforeEach(() => {
  h.instances = [];
  h.transloadit = ['transloadit-key'];
  h.locked = false;
  h.toast.mockReset();
  h.fetch = vi.fn((url: string) => {
    if (url === '/files/limits') {
      return Promise.resolve({ json: async () => ({}) });
    }
    return Promise.resolve({ json: async () => ({}) });
  });
});

afterEach(() => {
  cleanup();
});

describe('useUppyUploader save-media responses', () => {
  it('treats a non-OK JSON error envelope as a failed save', async () => {
    h.fetch = vi.fn((url: string) => {
      if (url === '/files/limits') {
        return Promise.resolve({ json: async () => ({}) });
      }
      if (url === '/files/save-media') {
        return Promise.resolve(
          saveResponse({
            ok: false,
            status: 404,
            body: { message: 'Storage object not found' },
          })
        );
      }
      return Promise.resolve({ json: async () => ({}) });
    });

    const { uppy, onUploadSuccess } = renderUploader();
    await act(async () => {});

    addFiles(uppy, ['a.png']);
    await runBatch(uppy, ['a.png']);

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith(
      'Could not save the uploaded media.',
      'warning'
    );
    expect(uppy.getState().files['file-a.png']).toBeUndefined();
    expect(h.locked).toBe(false);
  });

  it('delivers the rows that saved and names the refused file', async () => {
    h.fetch = vi.fn((url: string, init?: any) => {
      if (url === '/files/limits') {
        return Promise.resolve({ json: async () => ({}) });
      }
      if (url === '/files/save-media') {
        const { name } = JSON.parse(String(init?.body));
        if (name === 'b.png') {
          return Promise.resolve(
            saveResponse({
              ok: false,
              status: 429,
              body: { statusCode: 429, message: 'Quota exceeded' },
            })
          );
        }
        return Promise.resolve(
          saveResponse({ ok: true, status: 200, body: savedMedia(name) })
        );
      }
      return Promise.resolve({ json: async () => ({}) });
    });

    const { uppy, onUploadSuccess } = renderUploader();
    await act(async () => {});

    addFiles(uppy, ['a.png', 'b.png']);
    await runBatch(uppy, ['a.png', 'b.png']);

    expect(onUploadSuccess).toHaveBeenCalledTimes(1);
    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
    ]);
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 1 of 2 files. Could not save: b.png',
      'warning'
    );
    expect(h.locked).toBe(false);
  });

  it('names a refused file literally instead of HTML-escaping it', async () => {
    const refused = "a&b <take 2>'s.mp4";
    h.fetch = vi.fn((url: string, init?: any) => {
      if (url === '/files/limits') {
        return Promise.resolve({ json: async () => ({}) });
      }
      if (url === '/files/save-media') {
        const { name } = JSON.parse(String(init?.body));
        if (name === refused) {
          return Promise.resolve(
            saveResponse({
              ok: false,
              status: 403,
              body: { statusCode: 403, message: 'Forbidden' },
            })
          );
        }
        return Promise.resolve(
          saveResponse({ ok: true, status: 200, body: savedMedia(name) })
        );
      }
      return Promise.resolve({ json: async () => ({}) });
    });

    const { uppy, onUploadSuccess } = renderUploader();
    await act(async () => {});

    addFiles(uppy, ['ok.png', refused]);
    await runBatch(uppy, ['ok.png', refused]);

    expect(onUploadSuccess).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledWith(
      `Saved 1 of 2 files. Could not save: ${refused}`,
      'warning'
    );
    expect(h.locked).toBe(false);
  });

  it('still confirms a successful save without a warning', async () => {
    h.fetch = vi.fn((url: string, init?: any) => {
      if (url === '/files/limits') {
        return Promise.resolve({ json: async () => ({}) });
      }
      if (url === '/files/save-media') {
        const { name } = JSON.parse(String(init?.body));
        return Promise.resolve(
          saveResponse({ ok: true, status: 200, body: savedMedia(name) })
        );
      }
      return Promise.resolve({ json: async () => ({}) });
    });

    const { uppy, onUploadSuccess } = renderUploader();
    await act(async () => {});

    addFiles(uppy, ['a.png']);
    await runBatch(uppy, ['a.png']);

    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
    ]);
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.locked).toBe(false);
  });
});
