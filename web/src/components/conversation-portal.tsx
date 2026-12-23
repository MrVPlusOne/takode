import type { ReactElement, ReactNode } from "react";
import { createPortal as createReactPortal } from "react-dom";
import { useConversationShown } from "./KeptConversationViews.js";

/**
 * React's `createPortal`, the one app code uses (`conversation-portals.guard.test.ts` keeps it so). A kept
 * conversation hidden in an Activity hides its own DOM but not what it portals to document.body or
 * elsewhere, and runs none of its effects, so a hover card, menu or viewer open when the user went to
 * another conversation stayed on top of that one with nothing able to close it (Jiayi, Dec 16: a quest
 * link's title card stuck on another leader's Home until a reload). These portals render nothing
 * while their conversation is hidden; outside kept conversations they are React's own.
 */
export function createPortal(children: ReactNode, container: Element | DocumentFragment): ReactElement {
  return <ConversationPortal container={container}>{children}</ConversationPortal>;
}

function ConversationPortal({ children, container }: { children: ReactNode; container: Element | DocumentFragment }) {
  return useConversationShown() ? createReactPortal(children, container) : null;
}
