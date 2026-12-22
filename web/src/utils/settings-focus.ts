import { useEffect, useState } from "react";
import { noteUiScroll } from "./ui-log-sink.js";

/** Anchor of the assistant's settings, which its menu opens. */
export const ASSISTANT_SETTINGS_ID = "settings-assistant";

/** The DOM id of the Settings section asked for, until that section has shown itself. */
let requested: string | null = null;

const SETTINGS_FOCUS_EVENT = "takode:settings-focus";

/** Asks a Settings section (`useSettingsFocus`) to scroll into view and highlight itself once it is rendered. */
export function requestSettingsFocus(sectionId: string): void {
  requested = sectionId;
  // A section that is already on screen (Settings was open) hears this instead of waiting for a mount.
  window.dispatchEvent(new Event(SETTINGS_FOCUS_EVENT));
}

/** Whether this section was asked for; asking clears the request. */
export function takeSettingsFocusRequest(sectionId: string): boolean {
  if (requested !== sectionId) return false;
  requested = null;
  return true;
}

/**
 * Scrolls the element with this id into view when it is asked for, once `ready` (its content is
 * loaded, so later layout changes on the page can't move it out of view). True while it should be
 * highlighted.
 */
export function useSettingsFocus(sectionId: string, ready: boolean): boolean {
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!ready) return;
    let again: ReturnType<typeof setTimeout> | undefined;
    let unhighlight: ReturnType<typeof setTimeout> | undefined;
    const focus = () => {
      if (!takeSettingsFocusRequest(sectionId)) return;
      const scroll = () => {
        const section = document.getElementById(sectionId);
        noteUiScroll(section, "settings-section");
        section?.scrollIntoView({ block: "start" });
      };
      scroll();
      setFocused(true);
      again = setTimeout(scroll, 400);
      unhighlight = setTimeout(() => setFocused(false), 4000);
    };
    focus();
    window.addEventListener(SETTINGS_FOCUS_EVENT, focus);
    return () => {
      window.removeEventListener(SETTINGS_FOCUS_EVENT, focus);
      clearTimeout(again);
      clearTimeout(unhighlight);
    };
  }, [sectionId, ready]);
  return focused;
}

/** A section's class: room for the page's fixed search bar above it, and the outline while highlighted. */
export function settingsFocusClass(focused: boolean): string {
  return `scroll-mt-28 rounded-lg ${focused ? "outline-2 outline-offset-6 outline-cc-primary/60" : ""}`;
}
