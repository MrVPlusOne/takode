import { describe, expect, it } from "vitest";
import { deviceKindOf } from "./device-kind.js";

/** A fake window with a pointer kind, touch points, user agent and screen size. */
function fakeWindow(options: { coarse?: boolean; touchPoints?: number; userAgent?: string; screen: [number, number] }) {
  return {
    matchMedia: (query: string) => ({ matches: query === "(pointer: coarse)" && options.coarse === true }),
    navigator: { maxTouchPoints: options.touchPoints ?? 0, userAgent: options.userAgent ?? "Mozilla/5.0 (Macintosh)" },
    screen: { width: options.screen[0], height: options.screen[1] },
    innerWidth: options.screen[0],
    innerHeight: options.screen[1],
  } as unknown as Window;
}

// Presence reports and the UI log name the device the same way: a mouse is a desktop, and a touch
// device is a phone or a tablet by its screen's short side.
describe("deviceKindOf", () => {
  it("tells desktops, phones and tablets apart", () => {
    expect(deviceKindOf(fakeWindow({ screen: [1512, 982] }))).toBe("desktop");
    expect(deviceKindOf(fakeWindow({ coarse: true, screen: [430, 932] }))).toBe("phone");
    expect(deviceKindOf(fakeWindow({ userAgent: "Mozilla/5.0 (iPad)", screen: [820, 1180] }))).toBe("tablet");
  });
});
