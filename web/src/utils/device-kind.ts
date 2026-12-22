/** The kind of device a Takode window runs on, as the UI log and presence reports name it. */
export type DeviceKind = "phone" | "tablet" | "desktop";

/**
 * A phone or tablet when a finger is the main pointer or the browser says it is a mobile device,
 * told apart by the screen's short side; otherwise a desktop.
 */
export function deviceKindOf(win: Window): DeviceKind {
  const coarse =
    (win.matchMedia?.("(pointer: coarse)").matches ?? false) ||
    win.navigator.maxTouchPoints > 0 ||
    /iPhone|iPad|Android/.test(win.navigator.userAgent);
  if (!coarse) return "desktop";
  const shortSide = Math.min(win.screen?.width ?? win.innerWidth, win.screen?.height ?? win.innerHeight);
  return shortSide < 600 ? "phone" : "tablet";
}
