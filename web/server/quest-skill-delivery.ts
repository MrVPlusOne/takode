import type { HostLinkManager } from "./remote-host/host-link-manager.js";
import { LOCAL_HOST_ID } from "./remote-host/host-registry.js";
import { onMachine } from "./remote-host/host-operations.js";
import { getSettings } from "./settings-manager.js";

interface HostAccess {
  links: Pick<HostLinkManager, "status" | "onStatusChange">;
  listHostIds: () => Promise<string[]>;
}

let hosts: HostAccess | null = null;

/**
 * Keep the generated quest skill on remote hosts in step with the Quest
 * Quizzes setting. A node installs the skill from its own checkout before it
 * connects, without the coordinator's settings, so each host gets the current
 * variant whenever it connects; `deliverQuestSkill` covers setting changes.
 */
export function startQuestSkillDelivery(access: HostAccess): void {
  hosts = access;
  const online = new Map<string, boolean>();
  access.links.onStatusChange((status) => {
    if (status.hostId === LOCAL_HOST_ID) return; // this machine's node shares this machine's files
    const was = online.get(status.hostId) ?? false;
    online.set(status.hostId, status.online);
    if (status.online && !was) void installOn(status.hostId, "host connected");
  });
}

/** Rewrite the quest skill on this machine and every connected host, after the Quest Quizzes setting changed. */
export async function deliverQuestSkill(reason: string): Promise<void> {
  const hostIds = (await hosts?.listHostIds().catch(() => [])) ?? [];
  const online = hostIds.filter((id) => id !== LOCAL_HOST_ID && hosts?.links.status(id).online);
  await Promise.all([null, ...online].map((hostId) => installOn(hostId, reason)));
}

/** Failures are logged, never thrown: a machine left with the other variant still works, and catches up when it reconnects. */
async function installOn(hostId: string | null, reason: string): Promise<void> {
  try {
    await onMachine(hostId, "installQuestSkill", { questQuizzes: getSettings().questQuizzesEnabled === true });
  } catch (error) {
    const machine = hostId ? `host ${hostId}` : "this machine";
    console.warn(`[quest-skill] Could not install the quest skill on ${machine} (${reason}):`, error);
  }
}
