import { describe, it, expect, vi } from 'vitest';

import { ReplicateStudioController } from './replicate-studio.controller';

const ORG = { id: 'org-1' } as any;
const USER = { id: 'user-1' } as any;

function build() {
  const runner = {
    runAsync: vi.fn().mockResolvedValue({ jobId: 'job-1' }),
  };
  const controller = new ReplicateStudioController(
    runner as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return { controller, runner };
}

describe('ReplicateStudioController runAsync', () => {
  // KAN-1622: a caller-supplied versionId is a dispatch version, not a model
  // selector — forwarding it let any allowlisted modelId run a different
  // (billable) Replicate model while the estimate/spend row kept the cheap one.
  it.each(['video', 'audio'] as const)(
    'does not forward a client-supplied versionId to the runner (%s)',
    async (operation) => {
      const { controller, runner } = build();

      await controller.runAsync(
        {
          modelId: 'meta/musicgen',
          versionId: 'foreign-expensive-model-hash',
          input: { prompt: 'lofi' },
          folderId: null,
          operation,
        } as any,
        ORG,
        USER,
      );

      const params = runner.runAsync.mock.calls[0][2];
      expect(params).toEqual({
        modelId: 'meta/musicgen',
        input: { prompt: 'lofi' },
        folderId: null,
        operation,
      });
      expect(params).not.toHaveProperty('versionId');
    },
  );
});
