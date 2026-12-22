import type { ReactNode, Ref } from "react";

/**
 * What is happening to a message, across its lower edge: beside the menu slot for user bubbles,
 * under the icon for left-side event cards. It is outside the layout, so it can come, change and go
 * without moving the feed.
 */
export function BubbleStatusPill({
  testId,
  side = "right",
  failed = false,
  ref,
  children,
}: {
  testId: string;
  side?: "left" | "right";
  failed?: boolean;
  ref?: Ref<HTMLSpanElement>;
  children: ReactNode;
}) {
  return (
    <div
      className={`absolute -bottom-2.5 z-20 flex max-w-[calc(100%-3rem)] text-[11px] leading-4 ${
        side === "right" ? "right-[34px] justify-end" : "left-9"
      }`}
      data-testid={testId}
    >
      <span
        ref={ref}
        className={`flex min-w-0 items-center gap-1.5 rounded-full border bg-cc-card px-2 py-0.5 shadow-sm ${
          failed ? "border-cc-error/30 text-cc-error" : "border-cc-border text-cc-muted"
        }`}
      >
        {children}
      </span>
    </div>
  );
}
