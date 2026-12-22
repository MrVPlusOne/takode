// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { YourTurnRow } from "./YourTurnRows.js";

describe("YourTurnRow", () => {
  it("shows the evidence that it looks done under the thread, with Dismiss beside the row", () => {
    // The Needs attention row is where the user sees the mark, so the evidence sits there too.
    render(
      <YourTurnRow
        item={{
          key: "your-turn:leader:q-12",
          sessionId: "leader",
          threadKey: "q-12",
          note: "Choose a first game milestone",
          setAt: Date.now() - 3_600_000,
          looksDone: "Sam in #games: milestone two it is",
        }}
        onOpen={() => {}}
      />,
    );
    expect(screen.getByTestId("your-turn-looks-done")).toHaveTextContent(
      "Looks done: Sam in #games: milestone two it is",
    );
    expect(screen.getByTestId("your-turn-dismiss")).toBeInTheDocument();
  });
});
