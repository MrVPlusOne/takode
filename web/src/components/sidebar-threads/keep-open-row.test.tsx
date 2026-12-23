// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import { useOpenRowKeptInView } from "./keep-open-row.js";

/**
 * While rows above the open one fold away, the list scrolls up with them so the open row stays where the
 * user sees it (Dec 23). jsdom lays nothing out, so the row's place in the content is given here.
 */
describe("useOpenRowKeptInView", () => {
  function setUp({ scrollTop, contentHeight = 1000 }: { scrollTop: number; contentHeight?: number }) {
    const layout = { above: 300, contentHeight };
    function List({ folding }: { folding: boolean }) {
      const list = useRef<HTMLDivElement | null>(null);
      useOpenRowKeptInView(list, folding);
      return (
        <div style={{ overflowY: "auto" }}>
          <div ref={list}>
            <button type="button" aria-current="page" />
          </div>
        </div>
      );
    }
    const { rerender, container } = render(<List folding={false} />);
    const scroller = container.firstElementChild as HTMLElement;
    const row = scroller.querySelector("button")!;
    let top = scrollTop;
    const furthest = () => layout.contentHeight - 200;
    Object.defineProperties(scroller, {
      clientHeight: { get: () => 200 },
      scrollHeight: { get: () => layout.contentHeight },
      // The browser keeps the scroll position within the content by itself.
      scrollTop: { get: () => Math.min(top, furthest()), set: (value: number) => (top = value) },
    });
    const box = (y: number, height: number) => ({ top: y, bottom: y + height, height }) as DOMRect;
    scroller.getBoundingClientRect = () => box(0, 200);
    row.getBoundingClientRect = () => box(layout.above - scroller.scrollTop, 40);
    const seenAt = () => row.getBoundingClientRect().top;

    return { layout, scroller, seenAt, draw: (folding: boolean) => rerender(<List folding={folding} />) };
  }

  it("scrolls up with what folds above the open row, and hands scrolling back afterwards", () => {
    const { layout, scroller, seenAt, draw } = setUp({ scrollTop: 200 });
    draw(true);
    expect(scroller.style.overflowAnchor).toBe("none");
    for (const above of [280, 255, 250]) {
      layout.above = above;
      draw(true);
      expect(seenAt()).toBe(100);
    }
    // The user scrolls meanwhile: that stays theirs.
    scroller.scrollTop += 30;
    layout.above = 240;
    draw(false);
    expect(seenAt()).toBe(70);
    expect(scroller.style.overflowAnchor).toBe("");
  });

  it("doesn't scroll twice when the content gets too short for the scroll position", () => {
    const { layout, seenAt, draw } = setUp({ scrollTop: 200, contentHeight: 400 });
    draw(true);
    layout.above = 260;
    layout.contentHeight = 360;
    draw(false);
    expect(seenAt()).toBe(100);
  });

  it("lets the row move up once the list is at its top, and leaves a row out of sight alone", () => {
    const atTop = setUp({ scrollTop: 120 });
    atTop.draw(true);
    atTop.layout.above = 150;
    atTop.draw(false);
    expect(atTop.scroller.scrollTop).toBe(0);
    expect(atTop.seenAt()).toBe(150);

    const outOfSight = setUp({ scrollTop: 0 });
    outOfSight.draw(true);
    outOfSight.layout.above = 250;
    outOfSight.draw(false);
    expect(outOfSight.scroller.scrollTop).toBe(0);
  });
});
