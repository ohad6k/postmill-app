import { afterEach, describe, expect, it, vi } from 'vitest';
import { customFetch } from './custom.fetch.func';

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// The old wrapper returned `new Promise(() => {})` when `afterRequest` returned
// false, so a regression would hang this suite instead of failing it. Racing a
// timer keeps the failure legible.
const settleWithin = async <T>(promise: Promise<T>, ms = 200): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('fetch never settled')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

describe('customFetch afterRequest', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('settles with the 402 response after the user chooses "Move to billing"', async () => {
    const response = jsonResponse(402, {
      message: 'Your plan has reached its storage limit.',
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const moveToBilling = vi.fn((_message: string) => false);
    const fetchWithBilling = customFetch({
      baseUrl: 'https://api.postmill.test',
      afterRequest: async (_url, _options, current) => {
        if (current.status !== 402) return true;
        // LayoutContext reads the message for the dialog, opens /billing in a
        // new tab, then returns false.
        const { message } = await current.json();
        return moveToBilling(message);
      },
    });

    const settled = await settleWithin(
      fetchWithBilling('/files/save-media', { method: 'POST' })
    );

    expect(moveToBilling).toHaveBeenCalledWith(
      'Your plan has reached its storage limit.'
    );
    expect(settled).toBe(response);
    // The handler read the dialog message from a clone; the caller can still
    // read the same body to explain why the save was refused.
    await expect(settled.json()).resolves.toEqual({
      message: 'Your plan has reached its storage limit.',
    });
  });

  it.each([
    [406, 'Finish the trial first'],
    [403, 'No workspace'],
  ])(
    'settles with the %i refusal after the handler redirects or opens a dialog',
    async (status, message) => {
      const response = jsonResponse(status, { message });
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

      const fetchWithHandler = customFetch({
        baseUrl: 'https://api.postmill.test',
        // 406 (finish trial) and 403 NO_WORKSPACE both used to return false
        // after showing their dialog/screen.
        afterRequest: async (_url, _options, current) => {
          await current.json();
          return false;
        },
      });

      const settled = await settleWithin(
        fetchWithHandler('/files/save-media', { method: 'POST' })
      );

      expect(settled).toBe(response);
      await expect(settled.json()).resolves.toEqual({ message });
    }
  );

  it('does not clone successful responses (streamed downloads stay untouched)', async () => {
    const response = jsonResponse(200, { ok: true });
    const clone = vi.spyOn(response, 'clone');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const fetchWithObserver = customFetch({
      baseUrl: 'https://api.postmill.test',
      afterRequest: async () => true,
    });

    const settled = await settleWithin(
      fetchWithObserver('/media/designs/1/download')
    );

    expect(settled).toBe(response);
    expect(clone).not.toHaveBeenCalled();
    await expect(settled.json()).resolves.toEqual({ ok: true });
  });

  it('returns the response when no afterRequest is configured', async () => {
    const response = jsonResponse(200, { ok: true });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const plainFetch = customFetch({ baseUrl: 'https://api.postmill.test' });

    await expect(settleWithin(plainFetch('/user/self'))).resolves.toBe(response);
  });

  it('settles every save in a batch when one 402 is handled', async () => {
    const saved = jsonResponse(200, { id: 'media-1', name: 'a.png' });
    const declined = jsonResponse(402, {
      message: 'Your plan has reached its storage limit.',
    });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(saved)
        .mockResolvedValueOnce(declined)
    );

    const fetchWithBilling = customFetch({
      baseUrl: 'https://api.postmill.test',
      afterRequest: async (_url, _options, current) => {
        if (current.status !== 402) return true;
        await current.json();
        return false;
      },
    });

    // What the Transloadit save-media batch does: one independent call per file.
    const settled = await settleWithin(
      Promise.allSettled([
        fetchWithBilling('/files/save-media', { method: 'POST' }),
        fetchWithBilling('/files/save-media', { method: 'POST' }),
      ])
    );

    expect(settled.map((result) => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
    ]);
    const [first, second] = settled as PromiseFulfilledResult<Response>[];
    expect(first.value.ok).toBe(true);
    expect(second.value.ok).toBe(false);
    expect(second.value.status).toBe(402);
    // The wrapper handed the handler a clone; the batch can still read the
    // specific refusal reason for the row that was not saved.
    await expect(second.value.json()).resolves.toEqual({
      message: 'Your plan has reached its storage limit.',
    });
  });
});
