// @vitest-environment jsdom
/** A scene learns where the conversation covers it, from the conversation on screen only. */
import { afterEach, expect, it } from "vitest";
import { paperOver } from "./paper-over-scene.js";

afterEach(() => {
  document.body.innerHTML = "";
});

it("reads the shown conversation's sheets in the scene's pixels, and follows them as they scroll", () => {
  // Conversations viewed recently stay in the page, hidden, and must not count.
  const conversation = (id: string, hidden: boolean) => `
    <section style="visibility: ${hidden ? "hidden" : "visible"}">
      <div data-testid="message-feed-scroll-container" id="${id}-feed">
        <div class="turn-container">
          <div id="${id}-row"><div data-testid="user-message-bubble" id="${id}-bubble"></div></div>
          <div id="${id}-answer"></div>
        </div>
      </div>
      <div data-testid="composer-minimizer" id="${id}-box"></div>
    </section>`;
  document.body.innerHTML = `<main><div><canvas></canvas></div>${conversation("old", true)}${conversation("now", false)}</main>`;
  const at = (selector: string, x: number, y: number, width: number, height: number) => {
    document.querySelector(selector)!.getBoundingClientRect = () => new DOMRect(x, y, width, height);
  };
  at("canvas", 100, 50, 800, 600);
  at("#now-feed", 100, 120, 800, 480);
  at("#now-row", 200, 200, 600, 60);
  at("#now-bubble", 500, 200, 300, 60);
  at("#now-answer", 200, 300, 600, 200);
  at("#now-box", 200, 600, 600, 50);
  at("#old-answer", 100, 50, 800, 600);

  const sheets = paperOver(document.querySelector("canvas")!);
  const inOrder = [...sheets(0)].sort((a, b) => a.top - b.top);
  expect(inOrder).toEqual([
    { left: 0, top: -600, right: 800, bottom: 70 }, // The tabs and title above the feed.
    // The bubble, not its whole row: beside it the painting shows.
    { left: 400, top: 150, right: 700, bottom: 210 },
    { left: 100, top: 250, right: 700, bottom: 450 },
    { left: 100, top: 550, right: 700, bottom: 600 },
  ]);
  at("#now-answer", 200, -300, 600, 200);
  expect(sheets(0.05)).toHaveLength(3);
});
