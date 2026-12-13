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

const mockVariables = vi.hoisted(() => ({ transloadit: [] as string[] }));
vi.mock('@postmill-ai/react/helpers/variable.context', () => ({
  useVariables: () => ({
    backendUrl: '',
    disableImageCompression: true,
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
  const onFileUploadSuccess = vi.fn();
  const onFileUploadError = vi.fn();
  const onStart = vi.fn();
  const onEnd = vi.fn();
  const view = renderHook(
    (current: Record<string, unknown>) =>
      useUppyUploader({
        allowedFileTypes: Array.from(UPLOAD_ALLOWED_MIME_TYPES).join(','),
        onUploadSuccess,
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
});

const transloaditComplete = (names: string[]) => ({
  successful: [],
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

const emitTransloaditComplete = async (uppy: unknown, names: string[]) => {
  await act(async () => {
    (uppy as { emit: (event: string, payload: unknown) => void }).emit(
      'complete',
      transloaditComplete(names)
    );
    // Let the completion handler's save-media promises settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const serveSaveMedia = (
  handler: (name: string) => Promise<Record<string, unknown>>
) => {
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/files/limits') {
      return { ok: true, json: async () => limits };
    }
    const { name } = JSON.parse(String(init?.body ?? '{}'));
    return handler(name);
  });
};

const okSave = async (name: string) => ({
  ok: true,
  status: 200,
  json: async () => savedFile(`saved-${name}`, name),
});

const refusedSave = (status: number, message: unknown) => ({
  ok: false,
  status,
  json: async () => ({
    statusCode: status,
    message,
  }),
});

describe('useUppyUploader refused Transloadit saves', () => {
  beforeEach(() => {
    mockVariables.transloadit = ['transloadit-key', 'transloadit-template'];
  });

  it.each([400, 402, 403, 404, 429, 500])(
    'reports a %i save-media refusal and does not confirm it as a saved file',
    async (status) => {
      serveSaveMedia(async () => refusedSave(status, 'Storage quota exceeded'));

      const { uppy, onUploadSuccess, onFileUploadSuccess } = setup();
      await emitTransloaditComplete(uppy, ['a.png']);

      expect(onUploadSuccess).not.toHaveBeenCalled();
      expect(onFileUploadSuccess).not.toHaveBeenCalled();
      expect(mockToast).toHaveBeenCalledWith(
        'Could not save "a.png" to Files: Storage quota exceeded',
        'warning'
      );
      expect(mockSetLocked).toHaveBeenLastCalledWith(false);
    }
  );

  it('confirms only the exports that saved and names the refused file', async () => {
    serveSaveMedia(async (name) =>
      name === 'b.png'
        ? refusedSave(400, 'Invalid path')
        : okSave(name)
    );

    const { uppy, onUploadSuccess, onFileUploadSuccess } = setup();
    await emitTransloaditComplete(uppy, ['a.png', 'b.png', 'c.png']);

    expect(onUploadSuccess).toHaveBeenCalledTimes(1);
    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'saved-a.png' }),
      expect.objectContaining({ id: 'saved-c.png' }),
    ]);
    expect(onFileUploadSuccess).toHaveBeenCalledTimes(2);
    expect(onFileUploadSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'saved-a.png' })
    );
    expect(onFileUploadSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'saved-c.png' })
    );
    expect(mockToast).toHaveBeenCalledWith(
      'Could not save "b.png" to Files: Invalid path',
      'warning'
    );
    expect(mockSetLocked).toHaveBeenLastCalledWith(false);
  });

  it('keeps the saved rows in their original add order', async () => {
    serveSaveMedia(async (name) => {
      // Resolve in reverse order to prove the sort uses addedOrder.
      await new Promise((resolve) =>
        setTimeout(resolve, name === 'a.png' ? 10 : 0)
      );
      return okSave(name);
    });

    const { uppy, onUploadSuccess } = setup();
    await emitTransloaditComplete(uppy, ['a.png', 'b.png']);

    await waitFor(() =>
      expect(onUploadSuccess).toHaveBeenCalledWith([
        expect.objectContaining({ id: 'saved-a.png' }),
        expect.objectContaining({ id: 'saved-b.png' }),
      ])
    );
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('summarises several refusals with the first reason', async () => {
    serveSaveMedia(async (name) =>
      refusedSave(404, name === 'a.png' ? 'Object missing' : 'Folder unavailable')
    );

    const { uppy, onUploadSuccess } = setup();
    await emitTransloaditComplete(uppy, ['a.png', 'b.png']);

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(
      '2 files could not be saved to Files: Object missing',
      'warning'
    );
  });

  it('reports a refusal whose body has no readable JSON message', async () => {
    serveSaveMedia(async () => ({
      ok: false,
      status: 500,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    }));

    const { uppy, onUploadSuccess } = setup();
    await emitTransloaditComplete(uppy, ['a.png']);

    expect(onUploadSuccess).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(
      'Could not save "a.png" to Files: The server refused to save the file',
      'warning'
    );
  });

  it('keeps saving the batch when one save request rejects', async () => {
    serveSaveMedia(async (name) => {
      if (name === 'b.png') {
        throw new TypeError('Failed to fetch');
      }
      return okSave(name);
    });

    const { uppy, onUploadSuccess } = setup();
    await emitTransloaditComplete(uppy, ['a.png', 'b.png']);

    expect(onUploadSuccess).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'saved-a.png' }),
    ]);
    expect(mockToast).toHaveBeenCalledWith(
      'Could not save "b.png" to Files: The server refused to save the file',
      'warning'
    );
  });
});
