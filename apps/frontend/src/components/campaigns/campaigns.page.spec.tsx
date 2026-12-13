import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockFetch = vi.fn();
const mockToast = vi.fn();
const mockMutate = vi.fn();
const mockDeleteDialog = vi.fn();
const mockOpenModal = vi.fn();
const mockReplace = vi.fn();
const mockCampaignCard = vi.fn();
let searchParams = new URLSearchParams();
let campaigns: any[] = [];
let permissions: Record<string, boolean> = {};

const campaign = {
  id: 'campaign-1',
  name: 'Launch',
  color: null,
  description: null,
  startDate: null,
  endDate: null,
  archived: false,
  utmEnabled: false,
  tags: [],
  _count: { posts: 0 },
  createdAt: '2026-01-01T00:00:00.000Z',
};

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => '/campaigns',
  useSearchParams: () => searchParams,
}));
vi.mock('swr', () => ({
  default: () => ({ data: campaigns, error: null, isLoading: false }),
  mutate: (...args: unknown[]) => mockMutate(...args),
}));
vi.mock('@postmill-ai/helpers/utils/custom.fetch', () => ({
  useFetch: () => mockFetch,
}));
vi.mock('@postmill-ai/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));
vi.mock('@postmill-ai/react/toaster/toaster', () => ({
  useToaster: () => ({ show: mockToast }),
}));
vi.mock('@postmill-ai/react/helpers/delete.dialog', () => ({
  deleteDialog: (...args: unknown[]) => mockDeleteDialog(...args),
}));
vi.mock('@postmill-ai/frontend/components/layout/new-modal', () => ({
  useModals: () => ({ openModal: mockOpenModal, closeAll: vi.fn() }),
}));
vi.mock('@postmill-ai/frontend/components/layout/use-permissions', () => ({
  usePermissions: () => ({
    isResolved: true,
    hasPermission: (resource: string, action: string) => permissions[`${resource}:${action}`] === true,
  }),
}));
vi.mock('@postmill-ai/frontend/components/campaigns/index/create-edit-campaign.modal', () => ({
  CreateEditCampaignModal: () => null,
}));
vi.mock('@postmill-ai/frontend/components/campaigns/index/copy-campaign.modal', () => ({
  CopyCampaignModal: () => null,
}));
vi.mock('@postmill-ai/frontend/components/campaigns/index/campaign-card', () => ({
  CampaignCard: (props: any) => {
    mockCampaignCard(props);
    return (
      <div>
        <button onClick={props.onArchive}>Archive {props.campaign.name}</button>
        <button onClick={props.onDelete}>Delete {props.campaign.name}</button>
      </div>
    );
  },
}));

import { CampaignsPage } from './campaigns.page';

beforeEach(() => {
  vi.clearAllMocks();
  mockFetch.mockReset();
  mockDeleteDialog.mockReset();
  mockDeleteDialog.mockResolvedValue(true);
  searchParams = new URLSearchParams();
  campaigns = [];
  permissions = {
    'posts:create': true,
    'posts:update': true,
    'posts:delete': true,
  };
});

describe('CampaignsPage RBAC', () => {
  it('hides New and does not open creation from ?new=1 for a viewer', async () => {
    permissions = {};
    searchParams = new URLSearchParams('new=1');
    render(<CampaignsPage />);

    expect(screen.queryByRole('button', { name: 'New' })).toBeNull();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/campaigns'));
    expect(mockOpenModal).not.toHaveBeenCalled();
  });

  it('opens the existing create modal when posts:create is allowed', () => {
    render(<CampaignsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    expect(mockOpenModal).toHaveBeenCalledTimes(1);
  });

  it('allows copy with create-only permission but hides update and delete actions', () => {
    permissions = { 'posts:create': true };
    campaigns = [campaign];
    render(<CampaignsPage />);

    expect(mockCampaignCard).toHaveBeenCalledWith(expect.objectContaining({
      canCopy: true,
      canEdit: false,
      canArchive: false,
      canDelete: false,
    }));
  });

  it('passes no mutation actions to a viewer campaign card', () => {
    permissions = {};
    campaigns = [campaign];
    render(<CampaignsPage />);

    expect(mockCampaignCard).toHaveBeenCalledWith(expect.objectContaining({
      canCopy: false,
      canEdit: false,
      canArchive: false,
      canDelete: false,
    }));
  });
});

describe('CampaignsPage new query', () => {
  it('opens once across rerenders and opens once again after the query is cleared', async () => {
    searchParams = new URLSearchParams('new=1');
    const view = render(<CampaignsPage />);

    await waitFor(() => expect(mockOpenModal).toHaveBeenCalledOnce());
    view.rerender(<CampaignsPage />);
    view.rerender(<CampaignsPage />);
    expect(mockOpenModal).toHaveBeenCalledOnce();
    expect(mockReplace).toHaveBeenCalledWith('/campaigns');

    searchParams = new URLSearchParams('');
    view.rerender(<CampaignsPage />);
    searchParams = new URLSearchParams('new=1');
    view.rerender(<CampaignsPage />);

    await waitFor(() => expect(mockOpenModal).toHaveBeenCalledTimes(2));
  });
});

describe('CampaignsPage — refused delete', () => {
  it('keeps the campaign and shows the server refusal instead of claiming success', async () => {
    campaigns = [campaign];
    mockFetch.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ message: 'Your role cannot delete campaigns' }),
    });
    render(<CampaignsPage />);

    fireEvent.click(screen.getByText('Delete Launch'));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        'Your role cannot delete campaigns',
        'warning'
      )
    );
    expect(mockToast).not.toHaveBeenCalledWith('Campaign deleted', 'success');
    expect(mockMutate).not.toHaveBeenCalledWith('/campaigns');
  });

  it('reports deleted and refreshes only after the server accepts the delete', async () => {
    campaigns = [campaign];
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
    render(<CampaignsPage />);

    fireEvent.click(screen.getByText('Delete Launch'));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith('Campaign deleted', 'success')
    );
    expect(mockMutate).toHaveBeenCalledWith('/campaigns');
  });
});

describe('CampaignsPage — refused archive', () => {
  it('keeps the campaign list as-is and shows the refusal when archiving is rejected', async () => {
    campaigns = [campaign];
    mockFetch.mockResolvedValue({
      ok: false,
      status: 402,
      json: async () => ({ message: 'Your plan does not include archiving' }),
    });
    render(<CampaignsPage />);

    fireEvent.click(screen.getByText('Archive Launch'));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        'Your plan does not include archiving',
        'warning'
      )
    );
    expect(mockToast).not.toHaveBeenCalledWith('Campaign archived', 'success');
    expect(mockMutate).not.toHaveBeenCalledWith('/campaigns');
  });

  it('reports archived and refreshes only after the server accepts the update', async () => {
    campaigns = [campaign];
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
    render(<CampaignsPage />);

    fireEvent.click(screen.getByText('Archive Launch'));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith('Campaign archived', 'success')
    );
    expect(mockMutate).toHaveBeenCalledWith('/campaigns');
  });
});
