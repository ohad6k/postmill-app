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

    on(event: string, callback: (...args: any[]) => any) {
      (this.handlers[event] ||= []).push(callback);
    }

    once() {}

    iteratePlugins() {}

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
      return { files: this.files, info: [] };
    }

    setState() {}

    info() {}

    log() {}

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
  useT: () => (
    _key: string,
    fallback: string,
    params?: Record<string, any>
  ) => {
    if (!params) {
      return fallback;
    }
    // Mirror i18next: values are HTML-escaped unless the call opts out.
    const escape = params.interpolation?.escapeValue !== false;
    const values = Object.entries(params).filter(
      ([name]) => name !== 'interpolation'
    );
    return values.reduce((text, [name, value]) => {
      const raw = String(value);
      const rendered = escape
        ? raw
            .replaceAll('&', '&amp;')
            .replaceAll("'", '&#39;')
            .replaceAll('/', '&#x2F;')
        : raw;
      return text.replaceAll(`{{${name}}}`, rendered);
    }, fallback);
  },
}));

import { useUppyUploader } from './new.uploader';

const limits = {
  maxBytes: 1024 * 1024 * 1024,
  image: { maxBytes: 10 * 1024 * 1024 },
  video: { maxBytes: 1024 * 1024 * 1024 },
  audio: { maxBytes: 50 * 1024 * 1024 },
  document: { maxBytes: 50 * 1024 * 1024 },
};

const saveMediaResponse = (status: number, body: Record<string, unknown>) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const transloaditBatch = (
  files: { id: string; name: string; order: number }[]
) => ({
  successful: files.map(({ id, order }) => ({
    id,
    meta: { addedOrder: String(order) },
    response: { body: {} },
  })),
  failed: [],
  transloadit: [
    {
      results: {
        ':original': files.map(({ name, order }) => ({
          url: `https://cdn.test/${name}`,
          name,
          user_meta: { addedOrder: String(order) },
        })),
      },
    },
  ],
});

const transloaditComplete = (id: string, name: string, order = 0) =>
  transloaditBatch([{ id, name, order }]);

const saveByName = (
  handler: (name: string) => ReturnType<typeof saveMediaResponse>
) =>
  vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/files/limits') {
      return { json: async () => limits };
    }
    const { name } = JSON.parse(String(init?.body));
    return handler(name);
  });

const savedMedia = (id: string, name: string) => ({
  id,
  name,
  originalName: name,
  path: `/uploads/${name}`,
  thumbnail: null,
  type: 'image',
});

const renderUploader = () => {
  const onUploadSuccess = vi.fn();
  const onFileUploadSuccess = vi.fn();
  const onStart = vi.fn();
  const onEnd = vi.fn();
  renderHook(() =>
    useUppyUploader({
      onUploadSuccess,
      onFileUploadSuccess,
      onStart,
      onEnd,
      allowedFileTypes: 'image/*',
    })
  );
  return { onUploadSuccess, onFileUploadSuccess, onStart, onEnd };
};

beforeEach(() => {
  h.instances = [];
  h.transloadit = ['transloadit-key'];
  h.setLocked.mockReset();
  h.toast.mockReset();
  h.fetch = vi.fn(async (url: string) => {
    if (url === '/files/limits') {
      return { json: async () => limits };
    }
    return saveMediaResponse(200, savedMedia('media-1', 'a.png'));
  });
});

afterEach(() => {
  cleanup();
});

describe('useUppyUploader Transloadit save-media handling', () => {
  it('still confirms a successful transloadit batch', async () => {
    const { onUploadSuccess, onFileUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete('file-1', 'a.png'));
    });

    expect(onFileUploadSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'media-1' })
    );
    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-1' }),
    ]);
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('confirms the files saved before a later file fails', async () => {
    h.fetch = saveByName((name) =>
      name === 'b.png'
        ? saveMediaResponse(500, { message: 'Storage unavailable' })
        : saveMediaResponse(200, savedMedia(`media-${name}`, name))
    );
    const { onUploadSuccess, onFileUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit(
        'complete',
        transloaditBatch([
          { id: 'file-1', name: 'a.png', order: 0 },
          { id: 'file-2', name: 'b.png', order: 1 },
          { id: 'file-3', name: 'c.png', order: 2 },
        ])
      );
    });

    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
      expect.objectContaining({ id: 'media-c.png' }),
    ]);
    expect(onFileUploadSuccess).toHaveBeenCalledTimes(2);
    expect(onFileUploadSuccess).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: 'media-a.png' })
    );
    expect(onFileUploadSuccess).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 'media-c.png' })
    );
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 2 of 3 files. Could not save: b.png',
      'warning'
    );
  });

  it('names failed files literally when the name contains HTML characters', async () => {
    h.fetch = saveByName((name) =>
      name === 'ok.png'
        ? saveMediaResponse(200, savedMedia(`media-${name}`, name))
        : saveMediaResponse(500, { message: 'Storage unavailable' })
    );
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit(
        'complete',
        transloaditBatch([
          { id: 'file-1', name: 'ok.png', order: 0 },
          { id: 'file-2', name: "John's photo.png", order: 1 },
          { id: 'file-3', name: 'R&D.png', order: 2 },
        ])
      );
    });

    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-ok.png' }),
    ]);
    expect(h.toast).toHaveBeenCalledWith(
      "Saved 1 of 3 files. Could not save: John's photo.png, R&D.png",
      'warning'
    );
  });

  it('reports every file when no file in the batch could be saved', async () => {
    h.fetch = saveByName(() =>
      saveMediaResponse(500, { message: 'Storage unavailable' })
    );
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit(
        'complete',
        transloaditBatch([
          { id: 'file-1', name: 'a.png', order: 0 },
          { id: 'file-2', name: 'b.png', order: 1 },
          { id: 'file-3', name: 'c.png', order: 2 },
        ])
      );
    });

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 0 of 3 files. Could not save: a.png, b.png, c.png',
      'warning'
    );
  });

  it('does not pass a 402 error envelope to onUploadSuccess', async () => {
    h.fetch = vi.fn(async (url: string) => {
      if (url === '/files/limits') {
        return { json: async () => limits };
      }
      return saveMediaResponse(402, {
        message: 'Your plan has reached its limit.',
        error: 'Payment Required',
        statusCode: 402,
      });
    });
    const { onUploadSuccess, onFileUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete('file-1', 'a.png'));
    });

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(onFileUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Your plan has reached its limit.',
      'warning'
    );
  });

  it('reports a non-payment save failure instead of treating it as a file', async () => {
    h.fetch = vi.fn(async (url: string) => {
      if (url === '/files/limits') {
        return { json: async () => limits };
      }
      return saveMediaResponse(500, { message: 'Storage unavailable' });
    });
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete('file-1', 'a.png'));
    });

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith('Storage unavailable', 'warning');
  });
});
