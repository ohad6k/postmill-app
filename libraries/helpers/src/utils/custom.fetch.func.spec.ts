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
      message: 'Hosted storage limit reached. Buy a storage add-on or upgrade your plan.',
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const fetchWithBilling = customFetch({
      baseUrl: 'https://api.postmill.test',
      // LayoutContext opens /billing in a new tab and returns false.
      afterRequest: async () => false,
    });

    const settled = await settleWithin(
      fetchWithBilling('/media/studio/google/generate', { method: 'POST' })
    );

    // The Designer panel awaits this response to leave its generating state.
    expect(settled).toBe(response);
    expect(settled.status).toBe(402);
  });

  it('keeps the error body readable when the handler read it for the dialog', async () => {
    const message =
      'Hosted storage limit reached. Buy a storage add-on or upgrade your plan.';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(402, { message }))
    );

    let dialogMessage: string | undefined;
    const fetchWithBilling = customFetch({
      baseUrl: 'https://api.postmill.test',
      afterRequest: async (_url, _options, current) => {
        dialogMessage = (await current.json()).message;
        return false;
      },
    });

    const settled = await settleWithin(
      fetchWithBilling('/media/studio/google/generate', { method: 'POST' })
    );

    expect(dialogMessage).toBe(message);
    // The caller (useStudioGenerate → readApiError) still gets the storage reason
    // to show inline once the billing dialog is dismissed.
    await expect(settled.json()).resolves.toEqual({ message });
  });

  it('returns a redirect-handled response instead of hanging', async () => {
    const response = jsonResponse(403, { error: 'NO_WORKSPACE' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const fetchWithRedirect = customFetch({
      baseUrl: 'https://api.postmill.test',
      afterRequest: async () => false,
    });

    await expect(
      settleWithin(fetchWithRedirect('/user/self'))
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

    const settled = await settleWithin(fetchWithObserver('/media/designs/1/download'));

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
