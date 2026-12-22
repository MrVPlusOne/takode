// @vitest-environment jsdom
/**
 * Recently viewed, the clock button (Jiayi, Dec 22: the desktop had one, the phone none): at the left of
 * the Next chip on a phone and beside Back and Forward on desktop, both opening the server's one list.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentView } from "../../shared/recent-views.js";
const desktop = vi.hoisted(() => ({ value: false }));
vi.mock("../hooks/useDesktopShellLayout.js", () => ({ useDesktopShellLayout: () => desktop.value }));
vi.mock("../api/threads.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/threads.js")>();
  const pending = vi.fn(() => new Promise(() => {}));
  return { ...actual, threadApi: { ...actual.threadApi, homeLines: pending, list: pending, questMap: pending } };
});
import { useStore } from "../store.js";
import { fingerTap } from "../test-fixtures/finger-tap.js";
import { NavigationButtons } from "./NavigationButtons.js";
import { RecentlyViewedChip } from "./RecentlyViewed.js";

let views: RecentView[];
let respond: () => Response;
beforeEach(() => {
  desktop.value = false;
  views = [
    { sessionId: "leader", threadKey: "q-12", viewedAt: Date.now() - 60_000 },
    { sessionId: "leader", threadKey: "q-13", viewedAt: Date.now() - 5 * 60_000 },
    { sessionId: "worker", threadKey: null, viewedAt: Date.now() - 2 * 3_600_000 },
  ];
  respond = () => new Response(JSON.stringify({ views }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => (url === "/api/recently-viewed" ? respond() : new Response("{}"))),
  );
  window.location.hash = "#/session/leader?thread=q-12";
  useStore.setState({
    currentSessionId: "leader",
    sdkSessions: [
      {
        sessionId: "leader",
        state: "connected",
        cwd: "/repo",
        createdAt: 1,
        sessionNum: 7,
        name: "Leader",
        isOrchestrator: true,
      },
      { sessionId: "worker", state: "connected", cwd: "/repo", createdAt: 2, sessionNum: 9, name: "Fix the tabs" },
    ],
    questTitlePreviews: new Map([
      ["q-12", { questId: "q-12", title: "On screen now", version: 1 }],
      ["q-13", { questId: "q-13", title: "Make tabs faster", version: 1 }],
    ]),
  } as never);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useStore.setState({ currentSessionId: null, sdkSessions: [], questTitlePreviews: new Map() });
});

const card = () => screen.queryByRole("dialog", { name: "Recently viewed" });
const rows = async () => within(await screen.findByTestId("recently-viewed")).findAllByTestId("threads-mode-row");

describe("RecentlyViewedChip", () => {
  it("lists what was viewed, newest first, without the thread on screen, and a second tap closes it", async () => {
    render(<RecentlyViewedChip />);
    const chip = screen.getByTestId("recently-viewed-chip");
    fingerTap(chip);
    const listed = await rows();
    expect(listed.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Make tabs faster5m/),
      expect.stringMatching(/^Fix the tabs2h/),
    ]);
    // The press that would dismiss the card is the button's own, which must not open it again.
    fingerTap(chip);
    expect(card()).toBeNull();
  });

  it("opens the chosen place once the card's back step is gone", async () => {
    render(<RecentlyViewedChip />);
    fingerTap(screen.getByTestId("recently-viewed-chip"));
    const [thread] = await rows();
    await act(async () => {
      fingerTap(thread!);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(window.location.hash).toContain("thread=q-13");
    expect(card()).toBeNull();
  });

  it("says when the list can't load", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    respond = () => new Response("{}", { status: 503 });
    render(<RecentlyViewedChip />);
    fingerTap(screen.getByTestId("recently-viewed-chip"));
    expect(await screen.findByText(/Couldn't load this list/)).toBeInTheDocument();
  });

  it("stays off desktop, whose clock is beside Back and Forward and opens the same list", async () => {
    desktop.value = true;
    render(
      <>
        <RecentlyViewedChip />
        <NavigationButtons />
      </>,
    );
    expect(screen.queryByTestId("recently-viewed-chip")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Recently viewed" }));
    const [, session] = await rows();
    // A session without threads opens as itself.
    fireEvent.click(session!);
    expect(window.location.hash).toBe("#/session/worker");
    expect(card()).toBeNull();
  });
});
