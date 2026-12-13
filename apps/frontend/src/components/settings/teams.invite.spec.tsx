import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockFetch = vi.fn();
const mockToast = vi.fn();
const mockCopy = vi.fn();

vi.mock('@postmill-ai/helpers/utils/custom.fetch', () => ({
  useFetch: () => mockFetch,
}));
vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@postmill-ai/react/toaster/toaster', () => ({
  useToaster: () => ({ show: mockToast }),
}));
vi.mock('copy-to-clipboard', () => ({ default: (...args: unknown[]) => mockCopy(...args) }));
vi.mock('@postmill-ai/frontend/components/settings/roles/hooks/use-roles', () => ({
  useRoles: () => ({ data: [] }),
}));
vi.mock('@hookform/resolvers/class-validator', () => ({
  classValidatorResolver: () => undefined,
}));
import { InviteMemberForm } from './teams.component';

const submitInvite = () => {
  fireEvent.change(screen.getByPlaceholderText('Enter email'), {
    target: { value: 'new@example.com' },
  });
  fireEvent.click(screen.getByText('Send Invitation Link'));
};

beforeEach(() => {
  mockFetch.mockReset();
  mockToast.mockReset();
  mockCopy.mockReset();
});

describe('InviteMemberForm — refused invitation', () => {
  it('keeps the form open and reports the refusal instead of claiming the link was sent', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 402,
      json: async () => ({ message: 'You have reached your member limit' }),
    });
    const onDone = vi.fn();
    render(<InviteMemberForm onDone={onDone} />);

    submitInvite();

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        'You have reached your member limit',
        'warning'
      )
    );
    expect(mockToast).not.toHaveBeenCalledWith('Invitation link sent', 'success');
    expect(mockCopy).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('reports the invitation only after the server accepts it', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ url: 'https://app.postmill.ai/invite/abc' }),
    });
    const onDone = vi.fn();
    render(<InviteMemberForm onDone={onDone} />);

    submitInvite();

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith('Invitation link sent', 'success')
    );
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
