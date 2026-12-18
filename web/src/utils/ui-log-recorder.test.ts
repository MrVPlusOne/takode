// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeKey, startUiLog } from "./ui-log-recorder.js";
import { captureScreen, nodeAt } from "./ui-moment.js";
import { uiLogEventSchema } from "../../server/ui-log-schema.js";

/**
 * The UI log recorder's privacy and naming: whatever the page shows or the user types, uploads
 * carry only control names (test IDs) and IDs. Marker strings placed in visible text, labels,
 * titles, a draft, the clipboard and a hidden pane must never reach an upload. Only a marked
 * moment's screen snapshot keeps visible text, as the user decided.
 */

const MARKERS = [
  "MARKER_TEXT",
  "MARKER_ARIA",
  "MARKER_TITLE",
  "MARKER_DRAFT",
  "MARKER_CLIP",
  "MARKER_HIDDEN",
  "MARKER_ID",
];

let stop: (() => void) | null = null;
const bodies: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  bodies.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return { ok: true, json: async () => ({}) };
    }),
  );
  document.body.innerHTML = `
    <div data-session-id="s-1" data-thread-key="q-12">
      <div data-ui-list="attention" data-testid="attention-list">
        <button data-testid="attention-row" data-ui-item="q-12" data-ui-kind="question" aria-label="MARKER_ARIA" title="MARKER_TITLE">MARKER_TEXT</button>
        <button data-testid="attention-row" data-ui-item="q-13">Another MARKER_TEXT</button>
      </div>
      <button data-testid="MARKER_ID Secret Label">MARKER_TEXT</button>
      <textarea data-testid="composer-textarea"></textarea>
      <button data-testid="session-row-0b6a1c2d-1111-4222-8333-444455556666">row</button>
      <div data-hidden style="display:none"><span>MARKER_HIDDEN</span></div>
    </div>`;
  (document.querySelector("textarea") as HTMLTextAreaElement).value = "MARKER_DRAFT";
  document.elementFromPoint = () => document.querySelector('[data-ui-item="q-12"]');
});

afterEach(() => {
  stop?.();
  stop = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function uploaded(): Array<Record<string, unknown>> {
  return bodies.flatMap((body) => (JSON.parse(body) as { events: Array<Record<string, unknown>> }).events);
}

function key(target: Element, init: KeyboardEventInit) {
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
}

describe("UI log recorder", () => {
  it("names a press by test ID, list position and surrounding IDs, and judges what it led to", async () => {
    stop = startUiLog();
    const row = document.querySelector('[data-ui-item="q-12"]')!;
    row.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 5, clientY: 5 }));
    row.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 5, clientY: 5 }));
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    // Nothing on the page changed in response: the result is "none".
    await vi.advanceTimersByTimeAsync(25_000);
    const press = uploaded().find((event) => event.k === "press");
    expect(press).toMatchObject({
      down: { id: "attention-row", list: "attention", item: "q-12", index: 0, thread: "q-12", session: "s-1" },
      result: "none",
    });
    expect(press?.noClick).toBeUndefined();
  });

  it("never uploads visible text, labels, titles, drafts, clipboard contents or hidden panes", async () => {
    stop = startUiLog();
    const textarea = document.querySelector("textarea")!;
    for (const character of "MARKER_DRAFT") key(textarea, { key: character, code: `Key${character}` });
    key(textarea, { key: "Enter", code: "Enter" });
    key(document.body, { key: "k", code: "KeyK", metaKey: true, shiftKey: true });
    const paste = new Event("paste", { bubbles: true }) as Event & { clipboardData?: unknown };
    paste.clipboardData = { getData: () => "MARKER_CLIP", types: ["text/plain"], files: [] };
    textarea.dispatchEvent(paste);
    for (const element of document.querySelectorAll("button")) {
      element.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      element.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(500);
    }
    await vi.advanceTimersByTimeAsync(25_000);
    const all = bodies.join("\n");
    expect(bodies.length).toBeGreaterThan(0);
    for (const marker of MARKERS) expect(all).not.toContain(marker);
    // Typed characters are not even recorded as keys; Enter in a field and the shortcut are.
    const keys = uploaded()
      .filter((event) => event.k === "key")
      .map((event) => event.key);
    expect(keys).toEqual(["Enter", "Meta+Shift+k"]);
    // A test ID that isn't a plain name falls back to the element's tag.
    expect(uploaded().some((event) => event.k === "press" && (event.down as { id: string }).id === "button")).toBe(
      true,
    );
  });

  it("reports what a list offered and what was on screen, in events the server accepts", async () => {
    // jsdom lays nothing out: give every element a box so the list counts as shown.
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 100,
      bottom: 20,
      width: 100,
      height: 20,
    } as DOMRect);
    stop = startUiLog();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(uploaded().find((event) => event.k === "offer")).toMatchObject({
      list: "attention",
      items: [{ item: "q-12", kind: "question" }, { item: "q-13" }],
      visible: [0, 1],
      total: 2,
    });
    // Instances count by kind: a session row is "session-row-*", not one name per session.
    expect(uploaded().find((event) => event.k === "view")?.controls).toContain("session-row-*");
    // Everything the page sends passes the server's allowlist, or the server would drop it.
    for (const event of uploaded()) expect(uiLogEventSchema.safeParse(event).success, JSON.stringify(event)).toBe(true);
  });
});

describe("describeKey", () => {
  const field = document.createElement("textarea");
  const keyEvent = (init: KeyboardEventInit, target: EventTarget = document.body) => {
    const event = new KeyboardEvent("keydown", init);
    Object.defineProperty(event, "target", { value: target });
    return event;
  };
  it("keeps shortcuts and named keys, never characters", () => {
    expect(describeKey(keyEvent({ key: "a", code: "KeyA" }))).toBeNull();
    expect(describeKey(keyEvent({ key: "A", code: "KeyA", shiftKey: true }))).toBeNull();
    expect(describeKey(keyEvent({ key: "Escape", code: "Escape" }))).toBe("Escape");
    expect(describeKey(keyEvent({ key: "ArrowDown", code: "ArrowDown" }))).toBe("ArrowDown");
    expect(describeKey(keyEvent({ key: "b", code: "KeyB", ctrlKey: true }))).toBe("Ctrl+b");
    // In a text field only keys that act: arrows and Backspace edit text there.
    expect(describeKey(keyEvent({ key: "ArrowLeft", code: "ArrowLeft" }, field))).toBeNull();
    expect(describeKey(keyEvent({ key: "Backspace", code: "Backspace" }, field))).toBeNull();
    expect(describeKey(keyEvent({ key: "å", code: "KeyA", altKey: true }, field))).toBeNull();
    expect(describeKey(keyEvent({ key: "Enter", code: "Enter" }, field))).toBe("Enter");
  });
});

describe("marked moment screen", () => {
  it("keeps visible text and labels, but not drafts or hidden panes", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const hidden = this.closest("[data-hidden]");
      const size = hidden ? 0 : 20;
      return { left: 0, top: 0, right: size * 5, bottom: size, width: size * 5, height: size, x: 0, y: 0 } as DOMRect;
    });
    vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
      return (this.closest("[data-hidden]") ? [] : [{}]) as unknown as DOMRectList;
    });
    const snapshot = captureScreen(window);
    const text = JSON.stringify(snapshot);
    expect(text).toContain("MARKER_TEXT");
    expect(text).toContain("MARKER_ARIA");
    expect(text).not.toContain("MARKER_DRAFT");
    expect(text).not.toContain("MARKER_HIDDEN");
    const row = snapshot.nodes.findIndex((node) => node.text === "MARKER_TEXT" && node.id === "attention-row");
    expect(snapshot.nodes[row].refs).toMatchObject({ list: "attention", item: "q-12", thread: "q-12" });
  });

  it("points at the smallest named box under the finger", () => {
    const nodes = [
      { box: [0, 0, 400, 400] as [number, number, number, number], tag: "div", bg: "rgb(0, 0, 0)" },
      { box: [10, 10, 100, 20] as [number, number, number, number], tag: "button", id: "send-button" },
    ];
    expect(nodeAt(nodes, 20, 15)).toBe(1);
    expect(nodeAt(nodes, 300, 300)).toBe(0);
    expect(nodeAt(nodes, 500, 500)).toBeNull();
  });
});
