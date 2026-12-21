export type CompanionCredentials = {
  sessionId: string;
  authToken: string;
  port?: number;
  serverId?: string;
};

type CredentialEnvironment = Record<string, string | undefined>;

/**
 * The managed session's credentials for the standalone Quest CLI, from the
 * environment Takode gives every session process. Outside a session there are
 * none: identity is never inferred from saved files or the working folder, so a
 * process cannot act as a session it was not started by.
 */
export function discoverQuestCompanionCredentials(
  environment: CredentialEnvironment = process.env,
): CompanionCredentials | null {
  const sessionId = environment.COMPANION_SESSION_ID;
  const authToken = environment.COMPANION_AUTH_TOKEN;
  if (!sessionId || !authToken) return null;
  const envPort = Number(environment.COMPANION_PORT);
  const serverId = environment.COMPANION_SERVER_ID?.trim();
  return {
    sessionId,
    authToken,
    ...(Number.isFinite(envPort) && envPort > 0 ? { port: envPort } : {}),
    ...(serverId ? { serverId } : {}),
  };
}
