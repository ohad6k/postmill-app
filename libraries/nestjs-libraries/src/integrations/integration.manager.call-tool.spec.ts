import { describe, it, expect, vi } from 'vitest';
import { IntegrationManager } from './integration.manager';
import { getVpnDispatcher } from '@postmill-ai/nestjs-libraries/vpn/vpn.context';

// POST /integrations/:id/function (and mention autocomplete, which dispatches
// through the same callTool chokepoint) invokes a provider outside publish. It
// must enter the channel's VPN dispatcher or the request egresses from the
// server IP.
describe('IntegrationManager.callTool VPN egress', () => {
  const integration = {
    id: 'int-1',
    organizationId: 'org-1',
    providerIdentifier: 'x',
    providerConfigId: 'cfg-1',
    internalId: 'internal-1',
    token: 'token',
  };

  const build = (dispatcher: unknown) => {
    const repository = {
      getIntegrationById: vi.fn().mockResolvedValue(integration),
    };
    const vpnConfigService = {
      resolveDispatcherForIntegration: vi.fn().mockResolvedValue(dispatcher),
    };
    const manager = new IntegrationManager(
      {} as any,
      { listManifests: vi.fn().mockReturnValue([]) } as any,
      {} as any,
      repository as any,
      {} as any,
      vpnConfigService as any,
    );
    return { manager, repository, vpnConfigService };
  };

  it('runs a dynamic tool call through the channel dispatcher', async () => {
    const dispatcher = { tag: 'vpn' } as any;
    let seen: unknown;
    const provider = {
      mention: vi.fn(async () => {
        seen = getVpnDispatcher();
        return [];
      }),
    };
    const { manager, vpnConfigService } = build(dispatcher);
    (manager as any).getSocialIntegration = vi
      .fn()
      .mockResolvedValue(provider);
    (manager as any).getAllTools = vi
      .fn()
      .mockReturnValue({ x: [{ methodName: 'mention' }] });

    const result = await manager.callTool('org-1', 'int-1', 'mention', {
      query: 'postmill',
    });

    expect(result).toEqual([]);
    expect(seen).toBe(dispatcher);
    expect(
      vpnConfigService.resolveDispatcherForIntegration,
    ).toHaveBeenCalledWith('org-1', 'cfg-1', 'x');
  });

  it('falls back to direct egress when the channel has no VPN selection', async () => {
    let seen: unknown = 'unset';
    const provider = {
      mention: vi.fn(async () => {
        seen = getVpnDispatcher();
        return [];
      }),
    };
    const { manager } = build(undefined);
    (manager as any).getSocialIntegration = vi
      .fn()
      .mockResolvedValue(provider);
    (manager as any).getAllTools = vi
      .fn()
      .mockReturnValue({ x: [{ methodName: 'mention' }] });

    await manager.callTool('org-1', 'int-1', 'mention', { query: 'a' });

    expect(seen).toBeUndefined();
  });
});
