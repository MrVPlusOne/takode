import { useLayoutEffect, type ReactElement, type ReactNode } from "react";
import { createPortal } from "./conversation-portal.js";

const listeners = new Set<(open: number) => void>();
let open = 0;

function change(delta: number) {
  open += delta;
  for (const listener of listeners) listener(open);
}

/** Calls `listener` with how many hover previews are open, each time that changes. */
export function subscribeHoverPreviews(listener: (open: number) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Around everything that opens because the mouse rests on something else: a link's card, a cut-off
 * line's full text. Tooltips keep out of its way (`AppTooltips`): what the mouse rested on shows the
 * preview and no tooltip as well, and a control inside the preview explains itself only once the mouse
 * moves onto it. Jiayi, Dec 22: tooltips kept landing on previews, fixed for some links and not for
 * others. `hover-previews.test.ts` fails on a hover layer without it.
 */
export function HoverPreview({ children }: { children: ReactNode }) {
  useLayoutEffect(() => {
    change(1);
    return () => change(-1);
  }, []);
  return (
    <div className="contents" data-hover-preview="">
      {children}
    </div>
  );
}

/** `createPortal` for a hover preview, which is one of these unless it opens in place. */
export function createHoverPreviewPortal(children: ReactNode, container: Element | DocumentFragment): ReactElement {
  return createPortal(<HoverPreview>{children}</HoverPreview>, container);
}
