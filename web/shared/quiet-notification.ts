/**
 * A question or result that asks for nothing now: the user muted or snoozed the question, or put its
 * row in Later. It stays open or unread, but shows no colour and is in no count, badge, ring or reminder.
 */
export function isQuietNotification(notification: { muted?: boolean; later?: boolean }): boolean {
  return notification.muted === true || notification.later === true;
}
