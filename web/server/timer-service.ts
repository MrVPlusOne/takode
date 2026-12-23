import type { ServerCheckout } from "./server-checkout.js";
import type { CliLauncher } from "./cli-launcher.js";
import type { WsBridge } from "./ws-bridge.js";
import type { HostExec } from "./remote-host/host-exec.js";
import type { LandingQueueManager } from "./landing-queue-manager.js";
import type { HostLinkManager } from "./remote-host/host-link-manager.js";
import { LOCAL_HOST_ID } from "./remote-host/host-registry.js";
import { turnIsIdle } from "./remote-host/host-restart-gate.js";
import { hasUndeliveredInput } from "./batch-item-history.js";
import { createCommitLocator } from "./server-checkout-commits.js";
import { getQuest } from "./quest-store.js";
import { TimerEventReader } from "./timer-event-reader.js";
import { TimerManager } from "./timer-manager.js";
import { sessionHasResumeSource } from "./ws-bridge-deps.js";

/** Session timers wired to the server: where checks run, and what `--when` events are read from. */
export function createTimerManager(deps: {
  launcher: CliLauncher;
  wsBridge: WsBridge;
  /** Parts the server creates after its timers; read only when a timer needs them. */
  later: () => {
    hostExec: HostExec;
    hostLinks: HostLinkManager;
    landingQueue: LandingQueueManager;
    checkout: ServerCheckout;
    checkoutDir: string;
    runningCommit: string | null;
  };
  serverStartedAt: number;
}): TimerManager {
  const { launcher, wsBridge, later, serverStartedAt } = deps;
  let locate: ReturnType<typeof createCommitLocator> | null = null;

  const events = new TimerEventReader({
    serverStartedAt,
    getQuest,
    getQueuedChanges: (questId, since) => later().landingQueue.questChanges(questId, since),
    locateCommits: (shas) => {
      const { checkout, checkoutDir, runningCommit } = later();
      locate ??= createCommitLocator({ dir: checkoutDir, runningCommit, checkout });
      return locate(shas);
    },
    getSession: (sessionNum) => {
      const id = launcher.resolveSessionId(String(sessionNum));
      const info = id ? launcher.getSession(id) : undefined;
      if (!id || !info) return null;
      const session = wsBridge.getSession(id);
      const finished =
        !session ||
        (turnIsIdle(session, serverStartedAt) &&
          !hasUndeliveredInput(session) &&
          !sessionHasResumeSource(wsBridge, id));
      return { id, archived: info.archived === true, finished };
    },
    getMachine: async (name) => {
      const { hostExec, hostLinks } = later();
      const machine = await hostExec.findMachine(name);
      return machine && { online: machine.id === LOCAL_HOST_ID || hostLinks.status(machine.id).online };
    },
  });

  return new TimerManager(
    wsBridge,
    {
      // A check runs on the session's own machine, in its folder, unless another machine is named.
      target: async (sessionId, host) => {
        const session = launcher.getSession(sessionId);
        const own = session?.hostId ?? LOCAL_HOST_ID;
        const machine = await later().hostExec.findMachine(host ?? own);
        if (!machine) throw new Error(`No machine named ${host ?? own}`);
        return { host: machine.name, ...(machine.id === own && session?.cwd ? { cwd: session.cwd } : {}) };
      },
      run: ({ sessionId, ...input }) =>
        later().hostExec.check({ ...input, env: launcher.getSessionIdentityEnv(sessionId) }),
    },
    events,
  );
}
