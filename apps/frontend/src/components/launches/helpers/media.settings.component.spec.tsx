import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';

const mockFetch = vi.fn();

vi.mock('@postmill-ai/helpers/utils/custom.fetch', () => ({
  useFetch: () => mockFetch,
}));

vi.mock('@postmill-ai/frontend/components/composer/store', () => ({
  useLaunchStore: (selector: any) =>
    selector({ setActivateExitButton: vi.fn() }),
}));

vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (key: string, fallback?: string) => fallback ?? key,
}));

import { MediaComponentInner } from './media.settings.component';

const media = {
  id: 'media-1',
  name: 'photo.jpg',
  path: 'https://cdn.example.com/photo.jpg',
  thumbnail: '',
  alt: '',
};

const respond = (
  status: number,
  body: Record<string, unknown> | string,
  jsonParses = true
) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  clone() {
    return this;
  },
  text: () =>
    Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  json: () =>
    jsonParses
      ? Promise.resolve(body)
      : Promise.reject(new SyntaxError('Unexpected token < in JSON')),
});

const renderPanel = () =>
  render(
    <MediaComponentInner
      onClose={vi.fn()}
      onSelect={vi.fn()}
      media={media}
    />
  );

describe('media settings — Generate Alt Text error copy', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it('shows the budget-cap message for a 429 BudgetExceeded, not the reason code', async () => {
    mockFetch.mockResolvedValue(
      respond(429, { statusCode: 429, error: 'BudgetExceeded', message: 'org_budget_exceeded' })
    );
    renderPanel();

    fireEvent.click(screen.getByText('Generate Alt Text'));

    expect(
      await screen.findByText(
        "Your organization's AI budget cap has been reached. Adjust it in Settings → AI → LLM Providers."
      )
    ).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('AI budget cap');
    expect(screen.queryByText('org_budget_exceeded')).toBeNull();
  });

  it('shows the budget-cap message for the legacy 500 that only carries the reason code', async () => {
    mockFetch.mockResolvedValue(respond(500, { message: 'org_budget_exceeded' }));
    renderPanel();

    fireEvent.click(screen.getByText('Generate Alt Text'));

    expect(
      await screen.findByText(
        "Your organization's AI budget cap has been reached. Adjust it in Settings → AI → LLM Providers."
      )
    ).toBeTruthy();
    expect(screen.queryByText('org_budget_exceeded')).toBeNull();
  });

  it('keeps an unrecognised server message as-is', async () => {
    mockFetch.mockResolvedValue(
      respond(502, { message: 'Alt text provider is unavailable' })
    );
    renderPanel();

    fireEvent.click(screen.getByText('Generate Alt Text'));

    expect(await screen.findByText('Alt text provider is unavailable')).toBeTruthy();
  });

  it('falls back to the localised message when the failure is not JSON', async () => {
    mockFetch.mockResolvedValue(respond(502, '<html>Bad Gateway</html>', false));
    renderPanel();

    fireEvent.click(screen.getByText('Generate Alt Text'));

    expect(await screen.findByText('Failed to generate alt text')).toBeTruthy();
  });

  it('still fills the field on success', async () => {
    mockFetch.mockResolvedValue(respond(200, { altText: 'A cat on a sofa' }));
    renderPanel();

    fireEvent.click(screen.getByText('Generate Alt Text'));

    expect(await screen.findByDisplayValue('A cat on a sofa')).toBeTruthy();
  });
});
