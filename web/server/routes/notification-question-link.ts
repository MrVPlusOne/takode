import { formatNotificationMarkdownLink } from "../../shared/notification-link.js";
import type { SessionNotification } from "../session-types.js";
import type { RouteContext } from "./context.js";

/** A question as agents read it in Takode's messages: its link when the session has a number, else its summary. */
export function questionLink(
  ctx: Pick<RouteContext, "launcher">,
  sessionId: string,
  notification: Pick<SessionNotification, "id" | "summary">,
): string {
  const summary = notification.summary?.trim() || "the question";
  const sessionNum = ctx.launcher.getSessionNum(sessionId);
  return typeof sessionNum === "number"
    ? formatNotificationMarkdownLink(sessionNum, notification.id, summary)
    : `"${summary}"`;
}
