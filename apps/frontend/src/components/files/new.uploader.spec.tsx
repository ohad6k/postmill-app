import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPLOAD_ALLOWED_MIME_TYPES } from '@postmill-ai/helpers/upload-limits.client';

const mockToast = vi.fn();
const mockSetLocked = vi.fn();
vi.mock('@postmill-ai/react/toaster/toaster', () => ({
  useToaster: () => ({ show: mockToast }),
}));

const mockFetch = vi.fn();
vi.mock('@postmill-ai/helpers/utils/custom.fetch', () => ({
  useFetch: () => mockFetch,
}));

const mockVariables = vi.hoisted(() => ({
  transloadit: [] as string[],
  disableImageCompression: true,
}));

vi.mock('@postmill-ai/react/helpers/variable.context', () => ({
  useVariables: () => ({
    backendUrl: '',
    disableImageCompression: mockVariables.disableImageCompression,
    transloadit: mockVariables.transloadit,
  }),
}));

vi.mock('@postmill-ai/frontend/components/composer/store', () => ({
  useLaunchStore: (selector: (state: { setLocked: (locked: boolean) => void }) => unknown) =>
    selector({ setLocked: mockSetLocked }),
}));

vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string, vars?: Record<string, unknown>) =>
    vars
      ? Object.entries(vars).reduce(
          (text, [key, value]) => text.replace(`{{${key}}}`, String(value)),
          fallback
        )
      : fallback,
}));

import { useUppyUploader } from './new.uploader';

class FakeXMLHttpRequest {
  static requests: FakeXMLHttpRequest[] = [];

  method = '';
  url = '';
  body: FormData | null = null;
  status = 0;
  statusText = '';
  responseText = '';
  responseType = '';
  withCredentials = false;
  aborted = false;
  headers: Record<string, string> = {};
  upload: { onprogress: ((event: ProgressEvent) => void) | null } = {
    onprogress: null,
  };
  onload: () => Promise<void> = async () => {};
  onerror: () => void = () => {};

  constructor() {
    FakeXMLHttpRequest.requests.push(this);
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(key: string, value: string) {
    this.headers[key] = value;
  }

  send(body: FormData) {
    this.body = body;
  }

  abort() {
    this.aborted = true;
  }

  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total } as ProgressEvent);
  }

  async succeed(body: Record<string, unknown>) {
    this.status = 200;
    this.responseText = JSON.stringify(body);
    await this.onload();
  }

  async fail(status: number, body: Record<string, unknown>) {
    this.status = status;
    this.statusText = status === 400 ? 'Bad Request' : 'Internal Server Error';
    this.responseText = JSON.stringify(body);
    await this.onload();
  }

  networkFail() {
    this.status = 0;
    this.statusText = '';
    this.responseText = '';
    this.onerror();
  }
}

const limits = {
  maxBytes: 1024 ** 3,
  image: { maxBytes: 10 * 1024 ** 2 },
  video: { maxBytes: 1024 ** 3 },
  audio: { maxBytes: 50 * 1024 ** 2 },
  document: { maxBytes: 50 * 1024 ** 2 },
};

const makeFile = (name: string, type: string, size = 1000) => {
  const file = new File(['content'], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
};

const savedFile = (id: string, name: string, type = 'image') => ({
  id,
  name,
  originalName: name,
  path: `/uploads/${name}`,
  thumbnail: null,
  type,
});

const requestNamed = (name: string, occurrence = 0) =>
  FakeXMLHttpRequest.requests.filter(
    (request) => (request.body?.get('file') as File | null)?.name === name
  )[occurrence];

const setup = (props: Record<string, unknown> = {}) => {
  const onUploadSuccess = vi.fn();
  const onUploadFinished = vi.fn();
  const onFileUploadSuccess = vi.fn();
  const onFileUploadError = vi.fn();
  const onStart = vi.fn();
  const onEnd = vi.fn();
  const view = renderHook(
    (current: Record<string, unknown>) =>
      useUppyUploader({
        allowedFileTypes: Array.from(UPLOAD_ALLOWED_MIME_TYPES).join(','),
        onUploadSuccess,
        onUploadFinished,
        onFileUploadSuccess,
        onFileUploadError,
        onStart,
        onEnd,
        ...current,
      }),
    { initialProps: { folderId: null, ...props } }
  );
  return {
    uppy: view.result.current,
    rerender: view.rerender,
    onUploadSuccess,
    onUploadFinished,
    onFileUploadSuccess,
    onFileUploadError,
    onStart,
    onEnd,
  };
};

beforeEach(() => {
  FakeXMLHttpRequest.requests = [];
  mockToast.mockClear();
  mockSetLocked.mockClear();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue({ ok: true, json: async () => limits });
  mockVariables.transloadit = [];
  mockVariables.disableImageCompression = true;
  vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useUppyUploader', () => {
  it('rejects oversized and unsupported videos before creating a request', async () => {
    const { uppy } = setup({ validateBeforeAdd: true });
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/files/limits'));

    expect(() =>
      uppy.addFile(makeFile('huge.mp4', 'video/mp4', 1.5 * 1024 ** 3))
    ).toThrow();
    expect(mockToast).toHaveBeenCalledWith(
      'huge.mp4 is 1.5 GB; the video limit is 1 GB.',
      'warning'
    );

    expect(() => uppy.addFile(makeFile('legacy.avi', 'video/x-msvideo'))).toThrow();
    expect(mockToast).toHaveBeenCalledWith(
      'legacy.avi: Only MP4, WebM and MOV videos are supported.',
      'warning'
    );
    expect(FakeXMLHttpRequest.requests).toHaveLength(0);
  });

  it('uses the composer allowlist instead of claiming MOV and WebM are supported', async () => {
    const { uppy } = setup({
      validateBeforeAdd: true,
      allowedFileTypes: 'image/*,video/mp4',
    });
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/files/limits'));

    for (const [name, type] of [
      ['clip.mov', 'video/quicktime'],
      ['clip.webm', 'video/webm'],
    ] as const) {
      expect(() => uppy.addFile(makeFile(name, type))).toThrow();
      expect(mockToast).toHaveBeenCalledWith(
        `File type "${type}" is not allowed for file "${name}". Allowed types: image/*,video/mp4`,
        'warning'
      );
    }
    expect(mockToast).not.toHaveBeenCalledWith(
      expect.stringContaining('Only MP4, WebM and MOV'),
      'warning'
    );
    expect(FakeXMLHttpRequest.requests).toHaveLength(0);
  });

  it('reports globally unsupported types as type errors, not size errors', async () => {
    const { uppy } = setup({
      validateBeforeAdd: true,
      allowedFileTypes: 'image/*',
    });
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/files/limits'));

    expect(() => uppy.addFile(makeFile('legacy.jpg', 'image/jpg'))).toThrow();
    expect(mockToast).toHaveBeenCalledWith(
      'File type "image/jpg" is not allowed for file "legacy.jpg". Allowed types: image/*',
      'warning'
    );
    expect(mockToast).not.toHaveBeenCalledWith(
      expect.stringContaining('limit is'),
      'warning'
    );
    expect(FakeXMLHttpRequest.requests).toHaveLength(0);
  });

  it('reports real XHR progress and aborts only the cancelled file', async () => {
    const { uppy, onFileUploadSuccess } = setup({
      validateBeforeAdd: true,
      preserveFilesOnError: true,
    });
    const id = uppy.addFile(makeFile('large.mp4', 'video/mp4', 200 * 1024 ** 2));
    expect(mockSetLocked).toHaveBeenLastCalledWith(true);
    await waitFor(() => expect(FakeXMLHttpRequest.requests).toHaveLength(1));

    act(() => FakeXMLHttpRequest.requests[0].progress(50 * 1024 ** 2, 200 * 1024 ** 2));
    expect(uppy.getFile(id).progress.percentage).toBe(25);

    act(() => uppy.removeFile(id));
    expect(uppy.getState().files[id]).toBeUndefined();
    expect(FakeXMLHttpRequest.requests[0].aborted).toBe(true);
    expect(onFileUploadSuccess).not.toHaveBeenCalled();
    await waitFor(() => expect(mockSetLocked).toHaveBeenLastCalledWith(false));
  });

  it('keeps a readable failed file for retry while other files finish independently', async () => {
    const {
      uppy,
      onUploadSuccess,
      onFileUploadSuccess,
      onFileUploadError,
    } = setup({ validateBeforeAdd: true, preserveFilesOnError: true, folderId: 'folder-1' });

    uppy.addFile(makeFile('first.png', 'image/png'));
    const failedId = uppy.addFile(makeFile('middle.mp4', 'video/mp4'));
    uppy.addFile(makeFile('third.png', 'image/png'));
    await waitFor(() => {
      expect(requestNamed('first.png')).toBeDefined();
      expect(requestNamed('middle.mp4')).toBeDefined();
      expect(requestNamed('third.png')).toBeDefined();
    });
    expect(requestNamed('first.png').body?.get('folderId')).toBe('folder-1');

    await act(async () => {
      await requestNamed('middle.mp4').fail(400, { message: 'Storage is full' });
      await requestNamed('first.png').succeed(savedFile('saved-1', 'first.png'));
      await requestNamed('third.png').succeed(savedFile('saved-3', 'third.png'));
    });
    await waitFor(() => expect(onFileUploadError).toHaveBeenCalled());
    await waitFor(() => expect(onUploadSuccess).toHaveBeenCalled());
    await waitFor(() => expect(onFileUploadSuccess).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mockSetLocked).toHaveBeenLastCalledWith(false));
    expect(uppy.getFile(failedId).error).toBe('Storage is full');
    expect(onFileUploadError.mock.calls[0][1]).toBe('Storage is full');
    expect(JSON.stringify(uppy.getState().info)).not.toContain('{"message"');
    expect(uppy.getState().files[failedId]).toBeDefined();

    let retryPromise: Promise<unknown> | undefined;
    act(() => {
      retryPromise = uppy.retryUpload(failedId);
    });
    await waitFor(() => expect(requestNamed('middle.mp4', 1)).toBeDefined());
    await act(async () => {
      await requestNamed('middle.mp4', 1).succeed(savedFile('saved-2', 'middle.mp4', 'video'));
      await retryPromise;
    });
    expect(onFileUploadSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'saved-2' }),
      expect.objectContaining({ id: failedId })
    );
    await waitFor(() => expect(uppy.getState().files[failedId]).toBeUndefined());
  });

  it('keeps successful files available to thumbnail generation until the batch completes', async () => {
    const { uppy, onFileUploadSuccess } = setup({
      validateBeforeAdd: true,
      preserveFilesOnError: true,
    });
    const id = uppy.addFile(makeFile('first.png', 'image/png'));
    const onUploadSuccessEvent = vi.fn(() => {
      expect(uppy.getFile(id)).toBeDefined();
    });
    uppy.on('upload-success', onUploadSuccessEvent);
    await waitFor(() => expect(FakeXMLHttpRequest.requests).toHaveLength(1));

    await act(async () => {
      await FakeXMLHttpRequest.requests[0].succeed(savedFile('saved-1', 'first.png'));
    });
    expect(onUploadSuccessEvent).toHaveBeenCalled();
    expect(onFileUploadSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'saved-1' }),
      expect.objectContaining({ id })
    );
    expect(uppy.getState().files[id]).toBeUndefined();
  });

  it('does not automatically retry a 4xx and unlocks after failure and removal', async () => {
    const { uppy, onFileUploadError } = setup({
      validateBeforeAdd: true,
      preserveFilesOnError: true,
    });
    const id = uppy.addFile(makeFile('rejected.png', 'image/png'));
    await waitFor(() => expect(FakeXMLHttpRequest.requests).toHaveLength(1));

    await act(async () => {
      await FakeXMLHttpRequest.requests[0].fail(400, { message: 'Upload rejected' });
    });
    await waitFor(() => expect(onFileUploadError).toHaveBeenCalled());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(FakeXMLHttpRequest.requests).toHaveLength(1);
    expect(uppy.getFile(id).error).toBe('Upload rejected');
    await waitFor(() => expect(mockSetLocked).toHaveBeenLastCalledWith(false));

    act(() => uppy.removeFile(id));
    expect(uppy.getState().files[id]).toBeUndefined();
    expect(mockSetLocked).toHaveBeenLastCalledWith(false);
  });

  it.each(['network', 500] as const)('retries a transient %s failure', async (failure) => {
    const { uppy } = setup({ validateBeforeAdd: true, preserveFilesOnError: true });
    uppy.addFile(makeFile('transient.png', 'image/png'));
    await waitFor(() => expect(FakeXMLHttpRequest.requests).toHaveLength(1));

    await act(async () => {
      if (failure === 'network') {
        FakeXMLHttpRequest.requests[0].networkFail();
      } else {
        await FakeXMLHttpRequest.requests[0].fail(failure, { message: 'Temporary failure' });
      }
    });
    await waitFor(() => expect(FakeXMLHttpRequest.requests).toHaveLength(2));
  });

  it('retains the existing clear-on-error behavior by default', async () => {
    const { uppy } = setup({ validateBeforeAdd: true });
    uppy.addFile(makeFile('first.png', 'image/png'));
    await waitFor(() => expect(FakeXMLHttpRequest.requests).toHaveLength(1));

    await act(async () => {
      await FakeXMLHttpRequest.requests[0].fail(400, { message: 'Upload rejected' });
    });
    await waitFor(() => expect(uppy.getFiles()).toHaveLength(0));
    await waitFor(() => expect(mockSetLocked).toHaveBeenLastCalledWith(false));
  });

  const completeTransloadit = (
    uppy: ReturnType<typeof setup>['uppy'],
    items: { name: string; order: number }[]
  ) =>
    act(() => {
      uppy.emit('complete', {
        successful: [],
        failed: [],
        transloadit: [
          {
            results: {
              encoded: items.map(({ name, order }) => ({
                url: `https://cdn.example.com/${name}`,
                name,
                user_meta: { addedOrder: order },
              })),
            },
          },
        ],
      });
    });

  it('does not announce a refused Transloadit save as a completed upload', async () => {
    mockVariables.transloadit = ['key', 'template'];
    const { uppy, onUploadSuccess, onUploadFinished, onFileUploadSuccess } = setup();
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/files/limits'));
    mockFetch.mockImplementation((url: string) =>
      url === '/files/save-media'
        ? Promise.resolve({
            ok: false,
            status: 402,
            json: async () => ({ statusCode: 402, message: 'Payment required' }),
          })
        : Promise.resolve({ ok: true, json: async () => limits })
    );

    completeTransloadit(uppy, [{ name: 'refused.png', order: 0 }]);

    await waitFor(() =>
      expect(onUploadFinished).toHaveBeenCalledWith(
        [],
        [{ name: 'refused.png', message: 'Payment required' }]
      )
    );
    expect(mockToast).not.toHaveBeenCalled();
    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(onFileUploadSuccess).not.toHaveBeenCalled();
  });

  it('only completes the Transloadit files that were actually saved', async () => {
    mockVariables.transloadit = ['key', 'template'];
    const { uppy, onUploadSuccess, onUploadFinished, onFileUploadSuccess } = setup();
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/files/limits'));
    mockFetch.mockImplementation((url: string, options?: { body?: string }) => {
      if (url !== '/files/save-media') {
        return Promise.resolve({ ok: true, json: async () => limits });
      }
      const { name } = JSON.parse(options?.body ?? '{}');
      return name === 'refused.png'
        ? Promise.resolve({
            ok: false,
            status: 500,
            json: async () => ({ message: 'Storage unavailable' }),
          })
        : Promise.resolve({
            ok: true,
            json: async () => savedFile('saved-1', name),
          });
    });

    completeTransloadit(uppy, [
      { name: 'refused.png', order: 0 },
      { name: 'kept.png', order: 1 },
    ]);

    await waitFor(() => expect(onUploadFinished).toHaveBeenCalledTimes(1));
    expect(onUploadFinished).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'saved-1', name: 'kept.png' })],
      [{ name: 'refused.png', message: 'Storage unavailable' }]
    );
    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(onFileUploadSuccess).toHaveBeenCalledTimes(1);
    expect(onFileUploadSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'saved-1', name: 'kept.png' })
    );
    // The host owns failure messaging when it takes the combined completion.
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('falls back to a warning toast when no combined completion handler is supplied', async () => {
    mockVariables.transloadit = ['key', 'template'];
    const { uppy, onUploadSuccess, onUploadFinished } = setup({
      onUploadFinished: undefined,
    });
    await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/files/limits'));
    mockFetch.mockImplementation((url: string) =>
      url === '/files/save-media'
        ? Promise.resolve({
            ok: false,
            status: 402,
            json: async () => ({ statusCode: 402, message: 'Payment required' }),
          })
        : Promise.resolve({ ok: true, json: async () => limits })
    );

    completeTransloadit(uppy, [{ name: 'refused.png', order: 0 }]);

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('Payment required', 'warning'));
    expect(onUploadFinished).not.toHaveBeenCalled();
    expect(onUploadSuccess).not.toHaveBeenCalled();
  });
});
