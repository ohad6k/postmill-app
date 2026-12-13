function getCsrfToken(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/);
  return match ? match[1] : null;
}

function hasAuthHeader(options: RequestInit): boolean {
  if (!options.headers) return false;
  if (options.headers instanceof Headers) {
    return options.headers.has('auth');
  }
  if (Array.isArray(options.headers)) {
    return options.headers.some(([key]) => key.toLowerCase() === 'auth');
  }
  return 'auth' in (options.headers as Record<string, string>);
}

export interface FetchRequestInit extends RequestInit {
  suppressPaymentDialog?: boolean;
  suppressRateLimitToast?: boolean;
}

export interface Params {
  baseUrl: string;
  beforeRequest?: (
    url: string,
    options: FetchRequestInit
  ) => Promise<FetchRequestInit>;
  /**
   * Session/billing chokepoint, run after the response arrives.
   *
   * For failure responses this receives a clone, so a handler may read the
   * body (the payment dialog renders the server's message) without consuming
   * it for the caller. Successful responses are passed as-is; cloning a
   * streamed download would buffer it.
   *
   * The boolean result is legacy. The wrapper always settles with the
   * response: returning `false` used to withhold it behind a never-resolving
   * promise, which stranded callers that awaited the request (for example a
   * save-media batch after the user chose "Move to billing"), leaving their
   * upload lock raised. Callers must check `res.ok` and reset their UI.
   */
  afterRequest?: (
    url: string,
    options: FetchRequestInit,
    response: Response
  ) => Promise<boolean>;
}
export const customFetch = (
  params: Params,
  auth?: string,
  showorg?: string,
  secured: boolean = true
) => {
  return async function newFetch(url: string, options: FetchRequestInit = {}) {
    const loggedAuth =
      typeof window === 'undefined'
        ? undefined
        : new URL(window.location.href).searchParams.get('loggedAuth');
    const newRequestObject = await params?.beforeRequest?.(url, options);

    const method = (options.method || 'GET').toUpperCase();
    const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
    const hasExplicitAuth = !!(auth || loggedAuth || hasAuthHeader(options));
    const csrfToken = isMutating && !hasExplicitAuth ? getCsrfToken() : null;

    const fetchRequest = await fetch(params.baseUrl + url, {
      ...(secured ? { credentials: 'include' } : {}),
      ...(newRequestObject || options),
      headers: {
        ...(showorg ? { showorg } : {}),
        ...(options.body instanceof FormData
          ? {}
          : { 'Content-Type': 'application/json' }),
        Accept: 'application/json',
        ...(loggedAuth ? { auth: loggedAuth } : {}),
        ...options?.headers,
        ...(auth ? { auth } : {}),
        ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
      },
      // @ts-ignore
      ...(!options.next && options.cache !== 'force-cache'
        ? { cache: options.cache || 'no-store' }
        : {}),
    });

    if (params?.afterRequest) {
      // Hand the handler a copy of a failure: it may read the body (the
      // billing dialog shows the server's message) and the caller must still
      // be able to read the same body to explain the refusal. Success
      // responses are left alone — cloning a streamed download (exports go
      // through this wrapper) would buffer it.
      const observed = fetchRequest.ok ? fetchRequest : fetchRequest.clone();
      await params.afterRequest(url, options, observed);
    }

    // Always settle with the response. A handled refusal (billing/trial
    // dialog, redirect) must not withhold it: the old never-resolving promise
    // left an upload batch waiting forever, so it never confirmed the rows
    // that did persist and its composer lock stayed raised until reload.
    return fetchRequest;
  };
};

export const fetchBackend = customFetch({
  get baseUrl() {
    return process.env.BACKEND_URL!;
  },
});
