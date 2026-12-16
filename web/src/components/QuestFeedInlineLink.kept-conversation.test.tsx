// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { ReactNode } from "react";
import { api } from "../api.js";
import { useStore } from "../store.js";
import {
  hoverQuestLinkForPreview,
  quest,
  questLinkIcon,
  setUpQuestFeedLinkTest,
  tearDownQuestFeedLinkTest,
} from "../test-fixtures/quest-feed-inline-link.js";
import { KeptConversationViews } from "./KeptConversationViews.js";
import { QuestInlineLink } from "./QuestInlineLink.js";
import { TruncatedLine } from "./TruncatedLine.js";

vi.mock("../api.js", () => ({
  api: {
    getQuestValidated: vi.fn(),
  },
}));

// Recently viewed conversations stay mounted in a hidden Activity, which hides their own DOM but
// not what they portal to document.body, and turns off their effects (leave timers, Escape and
// scroll listeners). A quest link's title card open when the user went to another leader stayed
// on that leader's Home, and only a reload removed it (Jiayi, Dec 16). These cover the cards
// opened by hovering: gone while their conversation is hidden, and not back when it returns.

function KeptChats({ visible, view }: { visible: "a" | "b"; view: ReactNode }) {
  return (
    <KeptConversationViews
      conversations={[
        { sessionId: "a", view },
        { sessionId: "b", view: <p>Other leader's Home</p> },
      ]}
      visibleSessionId={visible}
    />
  );
}

/** A feed message with a link to one feedback entry, like the one in the report. */
function FeedMessage() {
  return (
    <div data-message-id="message-q-3596">
      <QuestInlineLink questId="q-3596" feedbackIndex={6} surface="chat-feed">
        q-3596 feedback #6
      </QuestInlineLink>
    </div>
  );
}

const titleCard = () => screen.queryByTestId("quest-feed-title-preview");

describe("hover cards of a kept conversation the user leaves", () => {
  beforeEach(() => {
    setUpQuestFeedLinkTest();
    useStore.setState({
      questDetails: new Map([["q-3596", quest({ questId: "q-3596", title: "v14 wallet", status: "done" })]]),
      questDetailEtags: new Map([["q-3596", '"q-3596-etag"']]),
    });
    vi.mocked(api.getQuestValidated).mockResolvedValue({ status: "not-modified", etag: '"q-3596-etag"' });
  });
  afterEach(tearDownQuestFeedLinkTest);

  it("drops a quest link's title card when its conversation is hidden, and keeps it closed on return", async () => {
    const view = render(<KeptChats visible="a" view={<FeedMessage />} />);
    fireEvent.pointerEnter(questLinkIcon("q-3596"), { pointerType: "mouse", clientX: 198, clientY: 110 });
    await act(async () => vi.advanceTimersByTime(250));
    expect(titleCard()).toBeInTheDocument();

    // Going to another conversation with the pointer still on the icon: no pointer leave reaches
    // the hidden link, and its leave timer is off while hidden.
    view.rerender(<KeptChats visible="b" view={<FeedMessage />} />);
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(titleCard()).toBeNull();

    view.rerender(<KeptChats visible="a" view={<FeedMessage />} />);
    expect(titleCard()).toBeNull();
  });

  it("forgets the pointer it saw before, so the next preview still closes on leave", async () => {
    // The link last saw the pointer on its icon. Had it kept believing that, a later preview from
    // the link's text would never close on leaving the text: the icon would still seem hovered.
    const view = render(<KeptChats visible="a" view={<FeedMessage />} />);
    fireEvent.pointerEnter(questLinkIcon("q-3596"), { pointerType: "mouse", clientX: 198, clientY: 110 });
    await act(async () => vi.advanceTimersByTime(250));
    view.rerender(<KeptChats visible="b" view={<FeedMessage />} />);
    view.rerender(<KeptChats visible="a" view={<FeedMessage />} />);

    await hoverQuestLinkForPreview("q-3596");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.pointerLeave(screen.getByRole("link", { name: "q-3596 feedback #6" }), {
      pointerType: "mouse",
      relatedTarget: null,
    });
    await act(async () => vi.advanceTimersByTime(150));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("drops a quest link's hover card outside the feed the same way", async () => {
    // Quest links outside the feed show the full hover card on mouse enter.
    const link = <QuestInlineLink questId="q-3596">q-3596</QuestInlineLink>;
    const view = render(<KeptChats visible="a" view={link} />);
    fireEvent.mouseEnter(screen.getByRole("link", { name: "q-3596" }));
    await act(async () => {});
    expect(screen.getByTestId("quest-hover-card")).toBeInTheDocument();

    view.rerender(<KeptChats visible="b" view={link} />);
    expect(screen.queryByTestId("quest-hover-card")).toBeNull();
    view.rerender(<KeptChats visible="a" view={link} />);
    expect(screen.queryByTestId("quest-hover-card")).toBeNull();
  });

  it("drops a cut line's full-text card, as on a leader's Home", async () => {
    const line = <TruncatedLine text="A news line too long for its row" testId="line" />;
    const view = render(<KeptChats visible="a" view={line} />);
    const element = screen.getByTestId("line");
    Object.defineProperty(element, "scrollWidth", { configurable: true, value: 400 });
    Object.defineProperty(element, "clientWidth", { configurable: true, value: 200 });
    fireEvent.pointerEnter(element, { pointerType: "mouse" });
    await act(async () => vi.advanceTimersByTime(350));
    expect(screen.getByTestId("truncated-line-card")).toBeInTheDocument();

    view.rerender(<KeptChats visible="b" view={line} />);
    expect(screen.queryByTestId("truncated-line-card")).toBeNull();
    view.rerender(<KeptChats visible="a" view={line} />);
    expect(screen.queryByTestId("truncated-line-card")).toBeNull();
  });
});
