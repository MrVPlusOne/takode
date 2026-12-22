/** "10:00 AM" today, "Tue 10:00 AM" on another day within a week, else "Dec 21 10:00 AM". */
export function formatDayTime(at: number, now: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  const days = Math.abs(at - now) / (24 * 3_600_000);
  const day =
    days < 6
      ? date.toLocaleDateString("en-US", { weekday: "short" })
      : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${day} ${time}`;
}
