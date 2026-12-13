import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from './editor';

vi.hoisted(() => {
  // Node 26 exposes localStorage only behind a flag and jsdom's storage is not
  // wired to the global in this suite; the composer store reads it at import time.
  if (typeof globalThis.localStorage === 'undefined') {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
        clear: () => values.clear(),
      },
    });
  }
});

const mocks = vi.hoisted(() => ({
  addFile: vi.fn(),
  clear: vi.fn(),
  show: vi.fn(),
  uploaderOptions: { current: null as any },
  dropzoneOptions: { current: null as any },
  editorOptions: { current: null as any },
}));

vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (key: string, fallback?: string) => fallback || key,
}));

vi.mock('@postmill-ai/react/toaster/toaster', () => ({
  useToaster: () => ({ show: mocks.show }),
}));

vi.mock('@postmill-ai/helpers/utils/custom.fetch', () => ({
  useFetch: () => vi.fn(),
}));

vi.mock('@postmill-ai/frontend/components/layout/use-ai-active', () => ({
  useAiActive: () => false,
}));

vi.mock(
  '@postmill-ai/frontend/components/launches/helpers/use.existing.data',
  () => ({ useExistingData: () => ({}) })
);

vi.mock('@postmill-ai/frontend/components/files/new.uploader', () => ({
  useUppyUploader: (options: any) => {
    mocks.uploaderOptions.current = options;
    return { addFile: mocks.addFile, clear: mocks.clear };
  },
}));

vi.mock('@uppy/react', () => ({ Dashboard: () => null }));

vi.mock('react-dropzone', () => ({
  useDropzone: (options: any) => {
    mocks.dropzoneOptions.current = options;
    return { getRootProps: () => ({}), isDragActive: false };
  },
}));

// Keep the real extension primitives but capture the editor config so tests can
// drive TipTap's paste handler without mounting a real editor.
vi.mock('@tiptap/react', async (importActual) => {
  const actual = await importActual<typeof import('@tiptap/react')>();
  return {
    ...actual,
    useEditor: (options: any) => {
      mocks.editorOptions.current = options;
      return null;
    },
    EditorContent: () => null,
  };
});

vi.mock(
  '@postmill-ai/frontend/components/composer/ghost-completion/use-ghost-completion',
  () => ({ useGhostCompletion: () => undefined })
);

vi.mock('@postmill-ai/frontend/components/files/file.component', () => ({
  MultiFileComponent: () => null,
}));

vi.mock('@postmill-ai/frontend/components/launches/up.down.arrow', () => ({
  UpDownArrow: () => null,
}));

vi.mock('@postmill-ai/frontend/components/composer/add.post.button', () => ({
  AddPostButton: () => null,
}));

vi.mock('@postmill-ai/frontend/components/composer/toolbar-dropdown', () => ({
  ToolbarDropdown: () => null,
  MenuItem: () => null,
  FormatIcon: () => null,
}));

vi.mock('@postmill-ai/frontend/components/signature', () => ({
  SignatureBox: () => null,
}));

const file = { name: 'photo.png', size: 12, type: 'image/png' } as File;
const unavailableWarning =
  'This field only supports text. Add media to your post instead.';
const savedOnlyWarning =
  'The media was saved to Files but could not be attached here. Add it to your post instead.';

const renderEditor = (props: React.ComponentProps<typeof Editor>) =>
  render(
    <Editor
      comments={true}
      chars={{}}
      selectedIntegration={[]}
      onChange={() => {}}
      value=""
      totalPosts={1}
      dummy={true}
      {...props}
    />
  );

const clipboardEventWith = (files: File[]) =>
  ({
    clipboardData: {
      items: files.map((f) => ({ kind: 'file', getAsFile: () => f })),
    },
  }) as unknown as ClipboardEvent;

describe('Editor media uploads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.uploaderOptions.current = null;
    mocks.dropzoneOptions.current = null;
    mocks.editorOptions.current = null;
  });

  afterEach(() => {
    cleanup();
  });

  it('does not upload a dropped file when the field cannot store media', () => {
    renderEditor({ disableMedia: true });

    act(() => mocks.dropzoneOptions.current.onDrop([file]));

    expect(mocks.addFile).not.toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(unavailableWarning, 'warning');
  });

  it('does not upload a pasted file when the field cannot store media', async () => {
    renderEditor({ disableMedia: true });

    await act(async () => {
      await mocks.editorOptions.current.onPaste(clipboardEventWith([file]));
    });

    expect(mocks.addFile).not.toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(unavailableWarning, 'warning');
  });

  it('treats a missing append handler as a field that cannot store media', () => {
    renderEditor({});

    act(() => mocks.dropzoneOptions.current.onDrop([file]));

    expect(mocks.addFile).not.toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(unavailableWarning, 'warning');
  });

  it('never throws when a completed upload has no append handler', () => {
    renderEditor({});

    expect(() =>
      mocks.uploaderOptions.current.onUploadSuccess([{ id: 'saved' }])
    ).not.toThrow();
    expect(mocks.clear).toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(savedOnlyWarning, 'warning');
  });

  it('always clears the uploader even if the append handler throws', () => {
    renderEditor({
      appendImages: () => {
        throw new Error('append failed');
      },
    });

    expect(() =>
      mocks.uploaderOptions.current.onUploadSuccess([{ id: 'saved' }])
    ).toThrow('append failed');
    expect(mocks.clear).toHaveBeenCalled();
  });

  it('uploads and appends media when the field supports it', () => {
    const appendImages = vi.fn();
    renderEditor({ appendImages });

    act(() => mocks.dropzoneOptions.current.onDrop([file]));
    expect(mocks.addFile).toHaveBeenCalledWith(file);
    expect(mocks.show).not.toHaveBeenCalled();

    mocks.uploaderOptions.current.onUploadSuccess([{ id: 'saved' }]);
    expect(appendImages).toHaveBeenCalledWith([{ id: 'saved' }]);
    expect(mocks.clear).toHaveBeenCalled();
  });
});
