import type { AuthContextResolver } from '@postmill-ai/nestjs-libraries/auth/auth-context.resolver';

export interface CollaborationSocketAuth {
  userId: string;
  orgId: string;
}

/**
 * Resolve a `/collaboration` handshake token through the same auth context as
 * HTTP. A missing, invalid or expired JWT, a missing or deactivated account,
 * and an account with no active org membership all return `null` so the socket
 * is refused before it can join a room and relay Yjs updates.
 */
export async function resolveCollaborationAuth(
  resolver: AuthContextResolver,
  token: string
): Promise<CollaborationSocketAuth | null> {
  const result = await resolver.resolve({ jwt: token });
  if (!result.ok) {
    return null;
  }
  return { userId: result.context.user.id, orgId: result.context.org.id };
}
