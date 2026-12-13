import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from './editor';

const mocks = vi.hoisted(() => ({
  addFile: vi.fn(),
  clear: vi.fn(),
  show: vi.fn(),
  uploaderOptions: { current: null as any },
  dropzoneOptions: { current: null as any },
  tiptapOptions: { current: null as any },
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

vi.mock('@uppy/react', () => ({
  Dashboard: () => (
    <div>
      <button type="button">browse files</button>
      <input type="file" aria-label="browse files" className="hidden" />
    </div>
  ),
}));

vi.mock('react-dropzone', () => ({
  useDropzone: (options: any) => {
    mocks.dropzoneOptions.current = options;
    return { getRootProps: () => ({}), isDragActive: false };
  },
}));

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

// The real editor pulls in a full ProseMirror instance; only the paste hook is
// relevant here, and useEditor exposes it through its options object.
vi.mock('@tiptap/react', () => ({
  useEditor: (options: any) => {
    mocks.tiptapOptions.current = options;
    return null;
  },
  EditorContent: () => null,
  Extension: { create: (options: any) => options },
  mergeAttributes: () => ({}),
}));

const file = { name: 'photo.png', size: 12, type: 'image/png' } as File;
const warning =
  "Media can't be added to this field. Add it to your post instead.";
const savedNotice =
  "Media was saved to Files but can't be attached to this field. Reuse it from Files instead of uploading again.";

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

describe('Editor media uploads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.uploaderOptions.current = null;
    mocks.dropzoneOptions.current = null;
    mocks.tiptapOptions.current = null;
  });

  afterEach(() => {
    cleanup();
  });

  it('exposes no local file picker when the field cannot store media', () => {
    const { container, queryByRole } = renderEditor({ disableMedia: true });

    expect(queryByRole('button', { name: /browse files/i })).toBeNull();
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  it('exposes the local file picker when the field accepts media', () => {
    const { container, queryByRole } = renderEditor({
      appendImages: vi.fn(),
    });

    expect(
      queryByRole('button', { name: /browse files/i })
    ).not.toBeNull();
    expect(container.querySelector('input[type="file"]')).not.toBeNull();
  });

  it('does not upload a dropped file when the field cannot store media', () => {
    renderEditor({ disableMedia: true });

    act(() => mocks.dropzoneOptions.current.onDrop([file]));

    expect(mocks.addFile).not.toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(warning, 'warning');
  });

  it('does not upload a pasted file when the field cannot store media', async () => {
    renderEditor({ disableMedia: true });

    await act(async () =>
      mocks.tiptapOptions.current.onPaste({
        clipboardData: {
          items: [{ kind: 'file', getAsFile: () => file }],
        },
      })
    );

    expect(mocks.addFile).not.toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(warning, 'warning');
  });

  it('treats a missing append handler as a field that cannot store media', () => {
    renderEditor({});

    act(() => mocks.dropzoneOptions.current.onDrop([file]));

    expect(mocks.addFile).not.toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(warning, 'warning');
  });

  it('never throws when a completed upload has no append handler', () => {
    renderEditor({});

    expect(() =>
      mocks.uploaderOptions.current.onUploadSuccess([{ id: 'saved' }])
    ).not.toThrow();
    expect(mocks.clear).toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(savedNotice, 'warning');
  });

  it('says a completed upload was saved to Files when it cannot be attached', () => {
    const appendImages = vi.fn();
    renderEditor({ disableMedia: true, appendImages });

    mocks.uploaderOptions.current.onUploadSuccess([{ id: 'saved' }]);

    expect(appendImages).not.toHaveBeenCalled();
    expect(mocks.clear).toHaveBeenCalled();
    expect(mocks.show).toHaveBeenCalledWith(savedNotice, 'warning');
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
