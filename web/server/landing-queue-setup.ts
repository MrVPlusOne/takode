import { LANDING_QUEUE_MESSAGE_SOURCE, type LandingEntry } from "../shared/landing-queue.js";
import { workedAheadLandingBlock } from "./bridge/worked-ahead.js";
import type { CliLauncher } from "./cli-launcher.js";
import { LandingGateStore } from "./landing-gate-store.js";
import { LandingQueueManager } from "./landing-queue-manager.js";
import { LandingQueueStore } from "./landing-queue-store.js";
import { setLandingRunnerApiPort, startLandingRunner } from "./landing-runner-launcher.js";
import type { HostLinkManager } from "./remote-host/host-link-manager.js";
import { onMachine } from "./remote-host/host-operations.js";
import type { ResourceLeaseManager } from "./resource-lease-manager.js";
import type { WsBridge } from "./ws-bridge.js";

/** The server's landing queue, wired to its sessions, leases and machines. Call `start` once hosts may connect. */
export function createLandingQueue(deps: {
  serverId: string;
  port: number;
  leases: ResourceLeaseManager;
  launcher: CliLauncher;
  wsBridge: WsBridge;
  links: Pick<HostLinkManager, "startBlocker" | "status">;
  machineName: (hostId: string | undefined) => string;
}): LandingQueueManager {
  const { launcher, wsBridge, links } = deps;
  const notify = (sessionId: string, text: string) => {
    wsBridge.injectUserMessage(sessionId, text, LANDING_QUEUE_MESSAGE_SOURCE);
  };
  setLandingRunnerApiPort(deps.port);
  const queue = new LandingQueueManager(
    {
      leases: deps.leases,
      notify,
      launchRunner: async ({ hostId, ...input }) => {
        // On this machine the server watches the runner, so a run it leaves behind is taken back at once.
        if (!hostId)
          await startLandingRunner(input, {
            onExit: (detail) => void queue.runnerExited(input.launchId, detail),
          });
        else await onMachine(hostId, "startLandingRunner", input);
      },
      onEntryResolved: (entry) => wsBridge.landingHandoff?.entryResolved(entry) ?? Promise.resolve(false),
      workedAheadBlock: (entry) =>
        workedAheadLandingBlock(
          launcher.listSessions().flatMap((info) => wsBridge.getSession(info.sessionId) ?? []),
          entry.sessionId,
          entry.questId,
        ),
      alertLeaders: (entries: LandingEntry[], text) => {
        const leaders = new Set(entries.map((entry) => launcher.getSession(entry.sessionId)?.herdedBy).filter(Boolean));
        for (const leader of leaders) notify(leader!, text);
      },
      sessionNum: (sessionId) => launcher.getSessionNum(sessionId),
      machineName: deps.machineName,
      hostUnavailable: (hostId) => {
        const why = links.startBlocker(hostId);
        return why ? { why: why.split(";")[0]!, since: links.status(hostId).lastSeenAt } : null;
      },
      invalidateSession: (sessionId) => wsBridge.invalidateSessionNavigation(sessionId),
    },
    new LandingQueueStore(deps.serverId),
    new LandingGateStore(deps.serverId),
  );
  return queue;
}
