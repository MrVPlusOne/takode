import { COUNCIL_BACKENDS, type CouncilBackend } from "../shared/council.js";
import { ANTIGRAVITY_PROGRAM } from "./cli-launcher-antigravity.js";
import { onMachine } from "./remote-host/host-operations.js";
import { machineProgram } from "./remote-host/session-machine.js";

/**
 * The backends whose program is installed on a machine (this one, or the remote host `hostId`), in
 * the app's usual order. It does not say whether they are signed in.
 */
export async function installedBackends(hostId: string | undefined): Promise<CouncilBackend[]> {
  const found = await onMachine(
    hostId,
    "findPrograms",
    COUNCIL_BACKENDS.map((id) => (id === "antigravity" ? ANTIGRAVITY_PROGRAM : machineProgram(hostId, id))),
  );
  return COUNCIL_BACKENDS.filter((_, index) => found[index] ?? false);
}
