import type { OrderSection } from "../../../shared/attention-order.js";
import { useRecentSessionNodes } from "../../hooks/useRecentSessionNodes.js";
import { useStore } from "../../store.js";
import { useThreadsModeData } from "./SidebarThreadsMode.js";
import { ThreadsList } from "./ThreadsList.js";

/**
 * The Threads list for one leader as a card of its own: what its Next chip opens, and with `section`
 * alone what its Your turn, To read and FYI tabs open. Rows hold still while it is open.
 */
export function LeaderThreadsList({
  leaderId,
  section,
  onOpened,
}: {
  leaderId: string;
  section?: OrderSection;
  /** Called after a row opened something. */
  onOpened: () => void;
}) {
  const nodes = useRecentSessionNodes();
  const { leaders } = useThreadsModeData(nodes, true, leaderId);
  const currentSessionId = useStore((state) => state.currentSessionId);
  return (
    <ThreadsList
      variant="card"
      leaders={leaders}
      currentSessionId={currentSessionId}
      onOpened={onOpened}
      only={{ leaderId, ...(section ? { section } : {}) }}
    />
  );
}
