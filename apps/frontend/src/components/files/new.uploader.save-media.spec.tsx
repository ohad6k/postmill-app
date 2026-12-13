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

    iteratePlugins() {}

    use() {}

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

// Resolve through the real i18next instance and the shipped English catalog so
// the assertions cover i18next's interpolation escaping, not a stand-in.
vi.mock(
  '@postmill-ai/react/translation/get.transation.service.client',
  async () => {
    const i18next = (await import('i18next')).default;
    const en = (
      await import('@postmill-ai/react/translation/locales/en/translation.json')
    ).default;
    const instance = i18next.createInstance();
    await instance.init({
      lng: 'en',
      fallbackLng: 'en',
      defaultNS: 'translation',
      resources: { en: { translation: en } },
    });
    return { useT: () => instance.t.bind(instance) };
  }
);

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
  const onStart = vi.fn();
  const onEnd = vi.fn();
  renderHook(() =>
    useUppyUploader({
      onUploadSuccess,
      onStart,
      onEnd,
      allowedFileTypes: 'image/*',
    })
  );
  return { onUploadSuccess, onStart, onEnd };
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

describe('useUppyUploader save-media refusals', () => {
  it('still confirms a successful transloadit batch', async () => {
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete('file-1', 'a.png'));
    });

    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-1' }),
    ]);
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('settles a 402 batch, keeps the saved rows and warns about the refused one', async () => {
    h.fetch = saveByName((name) =>
      name === 'b.png'
        ? saveMediaResponse(402, {
            message: 'Your plan has reached its storage limit.',
            error: 'Payment Required',
            statusCode: 402,
          })
        : saveMediaResponse(200, savedMedia(`media-${name}`, name))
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

    // The rows that persisted still reach the host; the 402 envelope never does.
    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
      expect.objectContaining({ id: 'media-c.png' }),
    ]);
    // The composer is unlocked even though one save was refused.
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 2 of 3 files. Could not save: b.png',
      'warning'
    );
  });

  it('names refused files literally in the partial-save warning', async () => {
    h.fetch = saveByName((name) =>
      name === 'saved.png'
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
          { id: 'file-1', name: 'saved.png', order: 0 },
          { id: 'file-2', name: "Bob's.png", order: 1 },
          { id: 'file-3', name: 'Q&A.png', order: 2 },
        ])
      );
    });

    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-saved.png' }),
    ]);
    expect(h.toast).toHaveBeenCalledWith(
      "Saved 1 of 3 files. Could not save: Bob's.png, Q&A.png",
      'warning'
    );
  });

  it('settles a single 402 batch and surfaces the server reason', async () => {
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
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete('file-1', 'a.png'));
    });

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Your plan has reached its limit.',
      'warning'
    );
  });

  it('settles a 406 finish-trial refusal and unlocks the composer', async () => {
    h.fetch = vi.fn(async (url: string) => {
      if (url === '/files/limits') {
        return { json: async () => limits };
      }
      return saveMediaResponse(406, {
        message: 'Finish the trial to use this feature.',
      });
    });
    const { onUploadSuccess, onEnd } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete('file-1', 'a.png'));
    });

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Finish the trial to use this feature.',
      'warning'
    );
    expect(onEnd).toHaveBeenCalled();
  });

  it('settles a 403 no-workspace refusal and unlocks the composer', async () => {
    h.fetch = vi.fn(async (url: string) => {
      if (url === '/files/limits') {
        return { json: async () => limits };
      }
      return saveMediaResponse(403, { error: 'NO_WORKSPACE' });
    });
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete('file-1', 'a.png'));
    });

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    // No server message, so the localized fallback explains the refusal.
    expect(h.toast).toHaveBeenCalledWith(
      'Could not save the uploaded media.',
      'warning'
    );
  });

  it('settles a batch whose save call rejects', async () => {
    h.fetch = vi.fn(async (url: string) => {
      if (url === '/files/limits') {
        return { json: async () => limits };
      }
      throw new TypeError('Failed to fetch');
    });
    const { onUploadSuccess, onEnd } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete('file-1', 'a.png'));
    });

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(onEnd).toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith(
      'Could not save the uploaded media.',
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
        ])
      );
    });

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 0 of 2 files. Could not save: a.png, b.png',
      'warning'
    );
  });
});
