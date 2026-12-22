// @vitest-environment jsdom
/**
 * Takode draws every button's tooltip (Jiayi, Nov 2: every button should say what it does on
 * hover). The browser's own `title` tooltip came late and not at all for icon buttons named only by
 * `aria-label`; one page-wide listener now shows the same tooltip for both, beside the element.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HoverPreview } from "./HoverPreview.js";
import { AppTooltips, placeTooltip, repeatsVisibleText, TOOLTIP_DELAY_MS, tooltipFor } from "./AppTooltips.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A mouse pointer event (jsdom has no PointerEvent, so `pointerType` is set by hand). */
function pointer(
  type: "pointerover" | "pointerout" | "pointerdown" | "pointermove",
  target: Element,
  related?: Element,
  at = { x: 10, y: 10 },
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    relatedTarget: related ?? null,
    clientX: at.x,
    clientY: at.y,
  });
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  act(() => {
    target.dispatchEvent(event);
  });
}

const icon = <svg aria-hidden="true" />;

describe("AppTooltips", () => {
  it("shows an icon button's aria-label after a short rest, and hides it when the mouse leaves", () => {
    vi.useFakeTimers();
    render(
      <>
        <AppTooltips />
        <button type="button" aria-label="Collapse the side column">
          {icon}
        </button>
        <span data-testid="elsewhere">elsewhere</span>
      </>,
    );
    const button = screen.getByRole("button");
    pointer("pointerover", button.querySelector("svg")!);
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Collapse the side column");
    pointer("pointerout", button, screen.getByTestId("elsewhere"));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows a title instead of the browser's own tooltip, and gives the title back after", () => {
    vi.useFakeTimers();
    render(
      <>
        <AppTooltips />
        <button type="button" title="Start a new thread">
          {icon}
        </button>
      </>,
    );
    const button = screen.getByRole("button");
    pointer("pointerover", button);
    // Held back while ours shows, so the browser doesn't draw a second one.
    expect(button.hasAttribute("title")).toBe(false);
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Start a new thread");
    pointer("pointerdown", button);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(button.getAttribute("title")).toBe("Start a new thread");
  });

  it("shows nothing for a title that repeats the visible label, and still holds back the browser's", () => {
    // The text-selection menu's items carry `title={label}` so a cut-off label can be read in full;
    // when the label fits, a tooltip saying "Comment" over "Comment" is only noise (Jiayi, Dec 18).
    vi.useFakeTimers();
    render(
      <>
        <AppTooltips />
        <button type="button" title="Comment">
          Comment
        </button>
      </>,
    );
    const button = screen.getByRole("button");
    pointer("pointerover", button);
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
    // Without this the browser would draw the same repeated label a moment later.
    expect(button.hasAttribute("title")).toBe(false);
  });

  it("leaves touch alone", () => {
    vi.useFakeTimers();
    render(
      <>
        <AppTooltips />
        <button type="button" title="Collapse">
          {icon}
        </button>
      </>,
    );
    const event = new MouseEvent("pointerover", { bubbles: true });
    Object.defineProperty(event, "pointerType", { value: "touch" });
    act(() => {
      screen.getByRole("button").dispatchEvent(event);
      vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

/**
 * One hover never shows a preview and a tooltip (Jiayi, Dec 22: tooltips kept landing on link previews,
 * fixed for some links and not for others). The rule is here, not in each link: nothing below opts out.
 */
describe("AppTooltips beside hover previews", () => {
  const page = (open: boolean) => (
    <>
      <AppTooltips />
      <a href="#x" title="Open notification in session #5">
        手机什么时候该响
      </a>
      {open && (
        <HoverPreview>
          <div data-testid="card">
            <button type="button" title="Open quest">
              {icon}
            </button>
          </div>
        </HoverPreview>
      )}
    </>
  );
  const rest = () => act(() => void vi.advanceTimersByTime(TOOLTIP_DELAY_MS));

  it("shows none for what opened the preview, not even the browser's own", () => {
    vi.useFakeTimers();
    const { rerender } = render(page(false));
    const link = screen.getByRole("link");
    pointer("pointerover", link);
    rerender(page(true));
    rest();
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(link.hasAttribute("title")).toBe(false);
    // Into the card and back: still the link that opened it.
    pointer("pointerout", link, screen.getByTestId("card"));
    pointer("pointerover", link);
    rest();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("takes away a tooltip that came before a slow preview", () => {
    vi.useFakeTimers();
    const { rerender } = render(page(false));
    pointer("pointerover", screen.getByRole("link"));
    rest();
    expect(screen.getByRole("tooltip")).toBeTruthy();
    rerender(page(true));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("explains a control in the preview only once the mouse moves onto it", () => {
    vi.useFakeTimers();
    const { rerender } = render(page(false));
    pointer("pointerover", screen.getByRole("link"));
    rerender(page(true));
    const control = screen.getByRole("button");
    // The card opened under the resting mouse: the browser reports it over the control, unmoved.
    pointer("pointerover", control);
    rest();
    expect(screen.queryByRole("tooltip")).toBeNull();
    pointer("pointermove", control, undefined, { x: 30, y: 10 });
    rest();
    expect(screen.getByRole("tooltip").textContent).toBe("Open quest");
  });

  it("holds back the title of an element marked as having its own preview", () => {
    vi.useFakeTimers();
    render(
      <>
        <AppTooltips />
        <a href="#x" title="Loading q-7 preview" data-tooltip="off">
          q-7
        </a>
      </>,
    );
    const link = screen.getByRole("link");
    pointer("pointerover", link);
    rest();
    expect(screen.queryByRole("tooltip")).toBeNull();
    // Left in place, the browser drew it over the preview: the black label in the user's screenshot.
    expect(link.hasAttribute("title")).toBe(false);
  });
});

describe("tooltipFor", () => {
  it("uses a title, else the aria-label of a control with no text of its own", () => {
    document.body.innerHTML = `
      <button id="titled" title="Open in the main view" aria-label="Open"><svg></svg></button>
      <button id="icon" aria-label="Close"><svg></svg></button>
      <button id="text" aria-label="Start a new thread">New thread</button>
      <div role="button" id="row" aria-label="Fold"><span></span></div>`;
    const at = (id: string) =>
      tooltipFor(document.getElementById(id)!.firstElementChild ?? document.getElementById(id));
    expect(at("titled")?.text).toBe("Open in the main view");
    expect(at("icon")?.text).toBe("Close");
    // Its text already says what it does.
    expect(at("text")).toBeNull();
    expect(at("row")?.text).toBe("Fold");
    document.body.innerHTML = "";
  });
});

describe("repeatsVisibleText", () => {
  it("is true only for the element's own words shown in full", () => {
    document.body.innerHTML = `
      <button id="same">  Ask in
        new thread </button>
      <button id="cut"><span id="label">A long quest title that does not fit</span></button>`;
    const same = document.getElementById("same")!;
    expect(repeatsVisibleText(same, "Ask in new thread")).toBe(true);
    // A title that adds something (a shortcut, an explanation) is not a repeat.
    expect(repeatsVisibleText(same, "Ask in new thread (Ctrl+T)")).toBe(false);
    // A label cut off by `truncate` keeps its tooltip, so it can be read in full. jsdom has no
    // layout, so the overflow `truncate` causes in a browser is set by hand.
    const cut = document.getElementById("cut")!;
    expect(repeatsVisibleText(cut, "A long quest title that does not fit")).toBe(true);
    Object.defineProperty(document.getElementById("label")!, "scrollWidth", { value: 400 });
    expect(repeatsVisibleText(cut, "A long quest title that does not fit")).toBe(false);
    document.body.innerHTML = "";
  });
});

describe("placeTooltip", () => {
  const viewport = { width: 1000, height: 800 };
  const size = { width: 120, height: 24 };
  it("centres under the element, never over it", () => {
    expect(placeTooltip({ left: 440, top: 100, right: 480, bottom: 130 }, size, viewport)).toEqual({
      left: 400,
      top: 136,
    });
  });
  it("goes above when there is no room below, and stays inside the window", () => {
    expect(placeTooltip({ left: 980, top: 770, right: 996, bottom: 790 }, size, viewport)).toEqual({
      left: 874,
      top: 740,
    });
  });
});
