// @vitest-environment jsdom
/**
 * The session-wide Next chip, to the next thing for the user, belongs to the main feed: a conversation
 * open in the side column leaves it out, so it never shows twice.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
vi.mock("./NotificationChip.js", () => ({ NotificationChip: () => <span data-testid="mock-next-chip" /> }));
import { FeedStatusPill } from "./MessageFeedStatus.js";
import { SecondaryFeedContext } from "./secondary-feed.js";

afterEach(cleanup);

describe("FeedStatusPill session chip", () => {
  it("shows it in the main feed", () => {
    render(<FeedStatusPill sessionId="s1" currentThreadKey="q-2" />);
    expect(screen.getByTestId("mock-next-chip")).toBeTruthy();
  });

  it("leaves it out of a feed in the side column", () => {
    render(
      <SecondaryFeedContext.Provider value="side-feed">
        <FeedStatusPill sessionId="s1" currentThreadKey="q-2" />
      </SecondaryFeedContext.Provider>,
    );
    expect(screen.queryByTestId("mock-next-chip")).toBeNull();
  });
});
