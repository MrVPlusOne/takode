/**
 * Returns true if the device is touch-only (no hover, coarse pointer).
 * This maps to "device has a virtual keyboard" — used to adjust
 * composer behavior: Enter inserts newline, blur after send.
 */
export function isTouchDevice(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

/**
 * Whether Takode runs as an iPhone or iPad Home Screen app. Such an app has no tabs, address bar
 * or back button, so a page on Takode's own origin opened "in a new tab" replaces the whole app
 * and leaves no way back short of quitting it. Other origins open in iOS's own browser sheet.
 */
export function isIosHomeScreenApp(): boolean {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
