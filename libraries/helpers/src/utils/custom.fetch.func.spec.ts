import { afterEach, describe, expect, it, vi } from 'vitest';
import { customFetch } from './custom.fetch.func';

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// The old wrapper returned `new Promise(() => {})` when `afterRequest` returned
// false, so a broken build would hang this suite instead of failing it. Racing
// a timer keeps the regression legible.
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
      message: 'Your plan has reached its video export limit.',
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
      fetchWithBilling('/media/designs/render-video', { method: 'POST' })
    );

    expect(moveToBilling).toHaveBeenCalledWith(
      'Your plan has reached its video export limit.'
    );
    expect(settled).toBe(response);
    // The export loop still needs the body to explain why the batch stopped.
    await expect(settled.json()).resolves.toEqual({
      message: 'Your plan has reached its video export limit.',
    });
  });

  it('settles with the response for a handled trial or no-workspace refusal', async () => {
    const response = jsonResponse(406, { message: 'Finish the trial first' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const fetchWithTrialDialog = customFetch({
      baseUrl: 'https://api.postmill.test',
      afterRequest: async () => false,
    });

    await expect(
      settleWithin(fetchWithTrialDialog('/brands', { method: 'POST' }))
    ).resolves.toBe(response);
  });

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
});
