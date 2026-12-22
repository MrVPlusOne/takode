// @vitest-environment jsdom
/**
 * Links to a report say whether the user has read it, so what counts as reading must be something the
 * user did: opening it in full, or scrolling in it. A report that only came on screen (a message in the
 * feed, the side column as it was left, a new version arriving in an open window) must not count.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArtifactDetail } from "../../shared/artifact-library.js";
import { makeMarkdownReportFixture } from "../../shared/test-fixtures/markdown-report.js";
import { normalizeHistoryMessageToChatMessages } from "../utils/history-message-normalization.js";
import { refreshLinkedArtifact } from "../utils/linked-artifacts.js";
import { ArtifactWindow } from "./library/ArtifactWindow.js";
import { ArtifactViewer } from "./library/ArtifactViewer.js";
import { MarkdownContent } from "./MarkdownContent.js";
import { MessageBubble } from "./MessageBubble.js";

let detail: ArtifactDetail;
let opened: string[];

/** A report whose versions were opened (true), not opened (false) or from before that was recorded (null). */
function reportWith(id: string, reads: Array<boolean | null>): ArtifactDetail {
  const versions = reads.map((read, index) => ({
    n: index + 1,
    at: 1,
    bytes: 10,
    kept: true,
    ...(read === null ? {} : { openedAt: read ? 5 : null }),
    source: { sessionId: "s1", messageId: `m${index}`, threadKey: "main", at: 1 },
  }));
  const latest = versions.at(-1)!;
  return { id, kind: "report", title: "Cache report", versionCount: versions.length, versions, latest } as never;
}

beforeEach(() => {
  opened = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = /\/versions\/(\d+)(\/opened)?$/.exec(url);
      if (path?.[2]) opened.push(path[1]!);
      return Response.json(path && !path[2] ? { kind: "report", markdown: `Text of version ${path[1]}` } : detail);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("links to a report", () => {
  const link = () => screen.getByTestId("artifact-inline-link");
  const marker = () => screen.queryByTestId("artifact-link-marker")?.dataset.status;

  it("go from unread to Read once it was opened anywhere, and back when a new version comes", async () => {
    detail = reportWith("aaaa1111-1", [false]);
    render(<MarkdownContent text="See [the report](artifact:aaaa1111)." />);
    await waitFor(() => expect(marker()).toBe("unread"));
    expect(link().textContent).not.toContain("Read");
    detail = reportWith("aaaa1111-1", [true]);
    act(() => refreshLinkedArtifact("aaaa1111-1"));
    await waitFor(() => expect(marker()).toBe("read"));
    expect(link().textContent).toContain("Read");
    detail = reportWith("aaaa1111-1", [true, false]);
    act(() => refreshLinkedArtifact("aaaa1111-1"));
    await waitFor(() => expect(marker()).toBe("unread"));
  });

  it("say nothing about a report from before opening was recorded", async () => {
    detail = reportWith("bbbb1111-1", [null]);
    render(<MarkdownContent text="See [the report](artifact:bbbb1111)." />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await act(async () => {});
    expect(marker()).toBeUndefined();
  });

  it("to an older version are read once that version or a later one was", async () => {
    detail = reportWith("cccc1111-1", [false, true, false]);
    render(<MarkdownContent text="[one](artifact:cccc1111:v1)" />);
    await waitFor(() => expect(marker()).toBe("read"));
  });
});

describe("a report counts as opened", () => {
  const showMessage = (id: string) => {
    const [message] = normalizeHistoryMessageToChatMessages(makeMarkdownReportFixture(), 0);
    const marker = { id, kind: "report" as const, title: "Cache report", version: 2, versionCount: 2 };
    message!.metadata = { ...message!.metadata, artifacts: [marker] };
    render(<MessageBubble message={message!} sessionId="s1" />);
  };

  it("when its card is opened in the reading panel, not when the feed shows it", async () => {
    detail = reportWith("dddd1111-1", [false, false]);
    showMessage("dddd1111-1");
    await act(async () => {});
    expect(opened).toEqual([]);
    fireEvent.click(screen.getByTestId("artifact-panel-button"));
    expect(opened).toEqual(["2"]);
  });

  it("when opened in the Library", async () => {
    detail = reportWith("eeee1111-1", [false, false]);
    render(<ArtifactViewer id="eeee1111-1" />);
    await screen.findByText("Text of version 2");
    expect(opened).toEqual(["2"]);
  });

  it("in the side column only once the user scrolls in it", async () => {
    detail = reportWith("ffff1111-1", [false]);
    render(<ArtifactViewer id="ffff1111-1" restored />);
    const text = await screen.findByText("Text of version 1");
    expect(opened).toEqual([]);
    fireEvent.wheel(text);
    fireEvent.wheel(text);
    expect(opened).toEqual(["1"]);
  });

  it("in a window of its own for the version opened, not for a newer one that replaced it by itself", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      detail = reportWith("abab1111-1", [false]);
      render(<ArtifactWindow id="abab1111-1" />);
      await screen.findByText("Text of version 1");
      detail = reportWith("abab1111-1", [true, false]);
      await act(async () => vi.advanceTimersByTime(15_000));
      const text = await screen.findByText("Text of version 2");
      expect(opened).toEqual(["1"]);
      fireEvent.pointerDown(text);
      expect(opened).toEqual(["1", "2"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
