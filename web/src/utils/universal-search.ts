/** Opens Search Everything from anywhere in the app; `App` holds it. */
export const OPEN_UNIVERSAL_SEARCH_EVENT = "takode:open-universal-search";

/** Opens it on that leader's recent threads, with nothing typed. */
export function openUniversalSearch(leaderId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_UNIVERSAL_SEARCH_EVENT, { detail: { leaderId } }));
}
