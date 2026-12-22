import { create } from "zustand";
import { setLocalStorageItem } from "./scoped-storage.js";

/**
 * Whether the side column shows. On desktop it is part of the layout beside the conversation, open
 * by default and collapsible to a slim rail; whether it is collapsed is remembered in this browser.
 * On phones it is a page that slides in from the right, opened from the top bar. Local UI state.
 * One column for every leader (Nov 1, 2026); each leader used to have its own.
 */
interface SideColumnOpenState {
  /** Desktop: open (true) or collapsed to the rail (false). */
  open: boolean;
  /** Phones: whether the sheet is open. */
  sheet: boolean;
}

const OPEN_KEY = "cc-side-column-open";
/** Where each leader's column remembered being collapsed, before there was one column. */
const LEADER_PANELS_KEY = "cc-topic-panels";

function storedOpen(): boolean {
  if (typeof localStorage === "undefined") return true;
  localStorage.removeItem(LEADER_PANELS_KEY);
  return localStorage.getItem(OPEN_KEY) !== "false";
}

export const useSideColumnOpenState = create<SideColumnOpenState>(() => ({ open: storedOpen(), sheet: false }));

/** Expands the desktop column or collapses it to the rail. */
export function setSideColumnOpen(open: boolean): void {
  useSideColumnOpenState.setState({ open });
  setLocalStorageItem(OPEN_KEY, String(open));
}

/** Opens or closes the phone sheet. */
export function setSideSheetOpen(open: boolean): void {
  useSideColumnOpenState.setState({ sheet: open });
}

/** Whether the desktop column is expanded (rather than collapsed to the rail). */
export function useSideColumnOpen(): boolean {
  return useSideColumnOpenState((state) => state.open);
}

export function useSideSheetOpen(): boolean {
  return useSideColumnOpenState((state) => state.sheet);
}
