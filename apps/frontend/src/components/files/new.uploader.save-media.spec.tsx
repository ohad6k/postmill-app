import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  instances: [] as any[],
  fetch: null as null | ((url: string, init?: RequestInit) => Promise<any>),
  setLocked: vi.fn(),
  toast: vi.fn(),
  info: vi.fn(),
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

    iteratePlugins() {}

    on(event: string, callback: (...args: any[]) => any) {
      (this.handlers[event] ||= []).push(callback);
    }

    once(event: string, callback: (...args: any[]) => any) {
      this.on(event, callback);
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

    info(...args: any[]) {
      h.info(...args);
    }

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

vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (key: string, fallback: string, vars?: Record<string, any>) => {
    if (!vars) return fallback;
    return Object.entries(vars).reduce(
      (text, [name, value]) =>
        name === 'interpolation'
          ? text
          : text.replace(`{{${name}}}`, String(value)),
      fallback
    );
  },
}));

import { useUppyUploader } from './new.uploader';

const limits = {
  maxBytes: 1024 * 1024 * 1024,
  image: { maxBytes: 50 * 1024 * 1024 },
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
  folderId: null,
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

const saveByName =
  (handler: (name: string) => Promise<any> | any) =>
  (url: string, init?: RequestInit) => {
    if (url === '/files/limits') {
      return Promise.resolve({ json: async () => limits });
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

const emitBatch = async (batch: ReturnType<typeof transloaditBatch>) => {
  const uppy = h.instances[0];
  await act(async () => {
    await uppy.emit('complete', batch);
  });
};

beforeEach(() => {
  h.instances = [];
  h.setLocked.mockReset();
  h.toast.mockReset();
  h.info.mockReset();
  h.fetch = saveByName((name) => okResponse(savedMedia(`media-${name}`, name)));
});

afterEach(() => {
  cleanup();
});

describe('useUppyUploader settled save-media batches', () => {
  it('confirms the saved rows and warns when a 402 is declined with Move to billing', async () => {
    // The payment dialog has returned false, so the wrapper settles with the
    // refusal response instead of leaving the batch pending forever.
    h.fetch = saveByName((name) =>
      name === 'b.png'
        ? refusedResponse(402, {
            message: 'Your plan has reached its storage limit.',
            error: 'Payment Required',
            statusCode: 402,
          })
        : okResponse(savedMedia(`media-${name}`, name))
    );
    const { onUploadSuccess, onFileUploadSuccess } = renderUploader();
    await act(async () => {});

    await emitBatch(
      transloaditBatch([
        { id: 'file-1', name: 'a.png', order: 0 },
        { id: 'file-2', name: 'b.png', order: 1 },
        { id: 'file-3', name: 'c.png', order: 2 },
      ])
    );

    expect(onUploadSuccess).toHaveBeenCalledTimes(1);
    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
      expect.objectContaining({ id: 'media-c.png' }),
    ]);
    expect(
      onFileUploadSuccess.mock.calls.map(([savedFile]) => savedFile.id)
    ).toEqual(['media-a.png', 'media-c.png']);
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 2 of 3 files. Could not save: b.png',
      'warning'
    );
  });

  it('settles a single 406 save after the trial dialog without reporting a saved file', async () => {
    h.fetch = saveByName(() =>
      refusedResponse(406, { message: 'Finish the trial to continue' })
    );
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});

    await emitBatch(
      transloaditBatch([{ id: 'file-1', name: 'a.png', order: 0 }])
    );

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Finish the trial to continue',
      'warning'
    );
  });

  it('hides the internal NO_WORKSPACE code when the layout redirected the user', async () => {
    h.fetch = saveByName(() =>
      refusedResponse(403, { error: 'NO_WORKSPACE' })
    );
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});

    await emitBatch(
      transloaditBatch([{ id: 'file-1', name: 'a.png', order: 0 }])
    );

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Could not save the uploaded media.',
      'warning'
    );
  });

  it('reports every file and never confirms an empty batch when the whole batch is refused', async () => {
    h.fetch = saveByName(() =>
      refusedResponse(402, { message: 'Payment required' })
    );
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});

    await emitBatch(
      transloaditBatch([
        { id: 'file-1', name: 'a.png', order: 0 },
        { id: 'file-2', name: 'b.png', order: 1 },
      ])
    );

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 0 of 2 files. Could not save: a.png, b.png',
      'warning'
    );
  });

  it('settles the batch when one save-media call rejects outright', async () => {
    h.fetch = saveByName((name) => {
      if (name === 'b.png') return Promise.reject(new Error('network down'));
      return okResponse(savedMedia(`media-${name}`, name));
    });
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});

    await emitBatch(
      transloaditBatch([
        { id: 'file-1', name: 'a.png', order: 0 },
        { id: 'file-2', name: 'b.png', order: 1 },
      ])
    );

    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
    ]);
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'Saved 1 of 2 files. Could not save: b.png',
      'warning'
    );
  });

  it('keeps the all-saved path quiet and ordered', async () => {
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});

    await emitBatch(
      transloaditBatch([
        { id: 'file-2', name: 'b.png', order: 1 },
        { id: 'file-1', name: 'a.png', order: 0 },
      ])
    );

    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'media-a.png' }),
      expect.objectContaining({ id: 'media-b.png' }),
    ]);
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('unlocks and warns when the completion payload is malformed', async () => {
    const { onUploadSuccess } = renderUploader();
    await act(async () => {});

    await emitBatch({
      successful: [],
      failed: [],
      // Missing transloadit results used to throw after the lock was raised.
      transloadit: [],
    } as any);

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(h.setLocked).toHaveBeenLastCalledWith(false);
    expect(h.toast).toHaveBeenCalledWith(
      'The upload finished, but the files could not be added. Check the Files page before trying again.',
      'warning'
    );
  });
});
