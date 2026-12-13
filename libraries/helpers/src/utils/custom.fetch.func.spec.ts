import { afterEach, describe, expect, it, vi } from 'vitest';
import { customFetch } from './custom.fetch.func';

const makeResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// Before the fix, `afterRequest` returning false (the accepted payment prompt)
// returned `new Promise(() => {})`, so this assertion itself never ran and the
// suite hung. Racing a timer keeps the regression legible.
const settleWithin = async <T>(promise: Promise<T>, ms = 100): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('fetch never settled')),
          ms
        );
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

  it('settles with the response after the user accepts the payment prompt', async () => {
    const response = makeResponse(402, {
      message: 'Hosted storage limit reached.',
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const moveToBilling = vi.fn((_message: string) => false);
    const fetchWithBilling = customFetch({
      baseUrl: 'https://api.postmill.test',
      afterRequest: async (_url, _options, current) => {
        if (current.status !== 402) return true;
        // LayoutContext clones the body for the dialog message, opens /billing
        // in a new tab, then returns false.
        const { message } = await current.clone().json();
        return moveToBilling(message);
      },
    });

    const settled = await settleWithin(
      fetchWithBilling('/files/save-media', { method: 'POST' })
    );

    expect(moveToBilling).toHaveBeenCalledWith('Hosted storage limit reached.');
    expect(settled).toBe(response);
    expect(settled.ok).toBe(false);
    await expect(settled.json()).resolves.toEqual({
      message: 'Hosted storage limit reached.',
    });
  });

  it('returns the response when afterRequest keeps the caller in the flow', async () => {
    const response = makeResponse(402, { message: 'Limit reached' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const fetchWithDismiss = customFetch({
      baseUrl: 'https://api.postmill.test',
      afterRequest: async () => true,
    });

    await expect(
      settleWithin(fetchWithDismiss('/files/save-media', { method: 'POST' }))
    ).resolves.toBe(response);
  });
});
