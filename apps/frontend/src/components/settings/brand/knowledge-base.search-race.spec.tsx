import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { KnowledgeBase } from './knowledge-base';

const fetchMock = vi.fn();
const toasterShow = vi.fn();
const pendingSearches = new Map<string, (text: string) => void>();

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a>,
}));
vi.mock('@postmill-ai/helpers/utils/custom.fetch', () => ({
  useFetch: () => fetchMock,
}));
vi.mock('@postmill-ai/react/toaster/toaster', () => ({
  useToaster: () => ({ show: toasterShow }),
}));
vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@postmill-ai/react/helpers/utc.date.render', () => ({
  UtcToLocalDateRender: ({ date }: { date: string }) => <span>{date}</span>,
}));
vi.mock('@postmill-ai/frontend/components/layout/use-permissions', () => ({
  usePermissions: () => ({
    isResolved: true,
    hasPermission: () => true,
  }),
}));
vi.mock('@postmill-ai/frontend/components/layout/user.context', () => ({
  useUser: () => ({ orgId: 'org-1', isSuperAdmin: false }),
}));
vi.mock('@postmill-ai/frontend/components/settings/brand/use-brands', () => ({
  useBrands: () => ({ data: [{ id: 'brand-1', name: 'Brand One', enabled: true }], isLoading: false }),
}));

const response = (body: unknown, ok = true) => ({
  ok,
  json: async () => body,
});

describe('KnowledgeBase search ordering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pendingSearches.clear();
    fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
      const method = options?.method || 'GET';
      if (url.startsWith('/rag/status')) {
        return response({
          enabled: true,
          globalEnabled: true,
          organizationEnabled: true,
          indexedItems: 0,
          lastIndexed: null,
          embeddingModel: 'openai/text-embedding-3-small',
          vectorStore: 'pgvector',
        });
      }
      if (url.startsWith('/rag/items?')) return response({ items: [], total: 0, offset: 0, limit: 20 });
      if (url === '/rag/search' && method === 'POST') {
        const query = (JSON.parse(String(options?.body)) as { query: string }).query;
        return new Promise((resolve) => {
          pendingSearches.set(query, (text) => resolve(response({
            results: [{ text, sourceType: 'text', sourceId: query, score: 1 }],
          })));
        });
      }
      return response({});
    });
  });

  it('ignores an older search response that finishes after a newer one', async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <KnowledgeBase brandId="brand-1" />
      </SWRConfig>,
    );

    const input = await screen.findByPlaceholderText('Search what the AI knows…');
    const search = screen.getByRole('button', { name: 'Search' });

    fireEvent.change(input, { target: { value: 'first' } });
    fireEvent.click(search);
    fireEvent.change(input, { target: { value: 'second' } });
    fireEvent.click(search);

    await waitFor(() => expect(pendingSearches.size).toBe(2));
    await act(async () => {
      pendingSearches.get('second')?.('Second result');
    });
    expect(await screen.findByText('Second result')).toBeTruthy();

    await act(async () => {
      pendingSearches.get('first')?.('First result');
    });
    await waitFor(() => {
      expect(screen.queryByText('First result')).toBeNull();
      expect(screen.getByText('Second result')).toBeTruthy();
    });
  });
});
