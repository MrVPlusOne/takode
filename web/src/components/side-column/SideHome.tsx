import { LeaderHomeContent } from "../LeaderHomePage.js";

/**
 * A leader's Home in the side column (Jiayi, Nov 1): its threads as its Home lists them, a switcher
 * for the main view, since what is clicked there opens in the main view.
 */
export function SideHome({ leaderId }: { leaderId: string }) {
  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto px-1 py-2" data-testid="side-home">
      <LeaderHomeContent leaderId={leaderId} />
    </div>
  );
}
