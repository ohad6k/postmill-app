import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  instances: [] as any[],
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

    clear() {}

    log() {}

    info() {}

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
    transloadit: ['transloadit-key'],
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

const messages: Record<string, string> = {
  upload_save_partial:
    'Saved {{saved}} of {{total}} files. Could not save: {{files}}',
  upload_save_failed_files: 'Could not save {{files}}.',
  upload_failed: 'Upload failed',
};

vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (key: string, fallback: string, vars?: Record<string, unknown>) => {
    let text = messages[key] ?? fallback;
    for (const [name, value] of Object.entries(vars ?? {})) {
      text = text.split(`{{${name}}}`).join(String(value));
    }
    return text;
  },
}));

vi.mock('@postmill-ai/frontend/components/files/uppy.a11y', () => ({
  useUppyDashboardA11y: () => undefined,
}));

import { useUppyUploader } from './new.uploader';

const limits = {
  maxBytes: 1024 * 1024 * 1024,
  image: { maxBytes: 50 * 1024 * 1024 },
  video: { maxBytes: 1024 * 1024 * 1024 },
  audio: { maxBytes: 50 * 1024 * 1024 },
  document: { maxBytes: 50 * 1024 * 1024 },
};

const savedMedia = (name: string) => ({
  id: `media-${name}`,
  name,
  originalName: name,
  path: `https://cdn.test/${name}`,
  thumbnail: null,
  type: 'image',
});

const okResponse = (body: unknown) => ({
  ok: true,
  status: 200,
  json: async () => body,
});

const refusedResponse = (status: number, body: unknown) => ({
  ok: false,
  status,
  json: async () => body,
});

const transloaditComplete = (names: string[]) => ({
  successful: names.map((name, order) => ({
    id: `file-${order}`,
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

type SaveResult = { ok: boolean; status: number; json: () => Promise<any> };

const saveMediaHandler =
  (handler: (name: string) => SaveResult | Promise<SaveResult>) =>
  (url: string, init?: RequestInit) => {
    if (url === '/files/limits') {
      return Promise.resolve(okResponse(limits));
    }
    const { name } = JSON.parse(String(init?.body));
    return Promise.resolve(handler(name));
  };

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

const saveMediaRequests = () =>
  (h.fetch as any).mock.calls
    .filter(([url]: [string]) => url === '/files/save-media')
    .map(([, init]: [string, RequestInit]) => JSON.parse(String(init.body)));

beforeEach(() => {
  h.instances = [];
  h.setLocked.mockReset();
  h.toast.mockReset();
  h.fetch = vi.fn(
    saveMediaHandler((name) => okResponse(savedMedia(name)))
  ) as any;
});

afterEach(() => {
  cleanup();
});

describe('useUppyUploader Transloadit save-media settlement', () => {
  it('reports a failed save and still delivers the rows that saved', async () => {
    h.fetch = vi.fn(
      saveMediaHandler((name) => {
        if (name === 'b.png') {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return okResponse(savedMedia(name));
      })
    );

    const { onUploadSuccess, onFileUploadSuccess, onEnd } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit(
        'complete',
        transloaditComplete(['a.png', 'b.png', 'c.png'])
      );
    });

    expect(saveMediaRequests().map((request: any) => request.name)).toEqual([
      'a.png',
      'b.png',
      'c.png',
    ]);
    expect(onFileUploadSuccess.mock.calls.map(([file]: any[]) => file.id)).toEqual([
      'media-a.png',
      'media-c.png',
    ]);
    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
      expect.objectContaining({ id: 'media-c.png' }),
    ]);
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 2 of 3 files. Could not save: b.png',
      'warning'
    );
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(onEnd).toHaveBeenCalled();
  });

  it('does not treat a refused error envelope as a saved file', async () => {
    h.fetch = vi.fn(
      saveMediaHandler((name) =>
        name === 'b.png'
          ? refusedResponse(500, {
              statusCode: 500,
              message: 'Could not store the file',
              error: 'Internal Server Error',
            })
          : okResponse(savedMedia(name))
      )
    );

    const { onUploadSuccess, onFileUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete(['a.png', 'b.png']));
    });

    expect(onFileUploadSuccess.mock.calls.map(([file]: any[]) => file.id)).toEqual([
      'media-a.png',
    ]);
    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
    ]);
    expect(onUploadSuccess.mock.calls[0][0]).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ statusCode: 500 })])
    );
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 1 of 2 files. Could not save: b.png',
      'warning'
    );
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
  });

  it('releases the lock and names every file when no save succeeded', async () => {
    h.fetch = vi.fn(
      saveMediaHandler(() => Promise.reject(new TypeError('Failed to fetch')))
    );

    const { onUploadSuccess, onFileUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete(['a.png', 'b.png']));
    });

    expect(saveMediaRequests()).toHaveLength(2);
    expect(onFileUploadSuccess).not.toHaveBeenCalled();
    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith(
      'Could not save a.png, b.png.',
      'warning'
    );
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
  });

  it('reports a single refused save by name without confirming an empty batch', async () => {
    h.fetch = vi.fn(
      saveMediaHandler(() =>
        refusedResponse(429, { message: 'Too many requests' })
      )
    );

    const { onUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit('complete', transloaditComplete(['a.png']));
    });

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith('Could not save a.png.', 'warning');
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
  });

  it('keeps ordering and stays quiet when every save succeeds', async () => {
    const { onUploadSuccess, onFileUploadSuccess } = renderUploader();
    await act(async () => {});
    const uppy = h.instances[0];

    await act(async () => {
      await uppy.emit(
        'complete',
        transloaditComplete(['a.png', 'b.png', 'c.png'])
      );
    });

    expect(onFileUploadSuccess).toHaveBeenCalledTimes(3);
    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
      expect.objectContaining({ id: 'media-b.png' }),
      expect.objectContaining({ id: 'media-c.png' }),
    ]);
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
  });
});
