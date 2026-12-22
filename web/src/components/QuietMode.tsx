import { useState } from "react";
import type { QuietModeSource, QuietModeState } from "../../shared/quiet-mode.js";
import { turnQuietOff, turnQuietOn, useQuietMode, useQuietModeStore } from "../utils/quiet-mode.js";
import { ContextMenu, useMenuButton, type ContextMenuItem } from "./ContextMenu.js";
import { formatSnoozeUntil } from "./RemindLaterChoices.js";
import { SettingsRow } from "./settings-controls.js";

/*
 * Quiet mode in the UI: a moon in the sessions panel's bottom row turns it on, and while it is on a moon
 * in the top bar says so on every page, on phone and desktop. Both open the same menu.
 */

const HOUR_MS = 3_600_000;
const SET_BY: Record<QuietModeSource, string> = {
  user: "",
  agent: "An agent turned it on.",
  away: "On because you said you'd be away.",
};
const EXPLANATION =
  "No Takode sound on any device, questions included. Phone alerts wait, then come as one if something still needs you.";

function until(quiet: QuietModeState): string {
  return quiet.until === undefined ? "until you turn it off" : `until ${formatSnoozeUntil(quiet.until)}`;
}

/** The moon in the sessions panel's bottom row. */
export function QuietModeButton() {
  const quiet = useQuietMode();
  const { menu, toggle, close } = useMenuButton();
  return (
    <>
      <button
        type="button"
        data-testid="sidebar-quiet-button"
        title={quiet ? `Quiet mode is on ${until(quiet)}` : "Quiet mode: silence Takode for a while"}
        aria-pressed={!!quiet}
        onClick={toggle}
        className={`p-2 rounded-lg transition-colors cursor-pointer ${
          quiet ? "bg-cc-active text-cc-primary" : "text-cc-muted hover:text-cc-fg hover:bg-cc-hover"
        }`}
      >
        <MoonIcon filled={!!quiet} />
      </button>
      {menu && <QuietModeMenu quiet={quiet} menu={menu} onClose={close} />}
    </>
  );
}

/** The top bar's moon, only while quiet mode is on: why nothing rings, and the way to end it. */
export function QuietModeIndicator() {
  const quiet = useQuietMode();
  const { menu, toggle, close } = useMenuButton();
  if (!quiet) return null;
  return (
    <>
      <button
        type="button"
        data-testid="topbar-quiet-indicator"
        title={`Quiet mode is on ${until(quiet)}: no Takode sounds on any device`}
        onClick={toggle}
        className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-cc-primary transition-colors hover:bg-cc-hover"
      >
        <MoonIcon filled />
      </button>
      {menu && <QuietModeMenu quiet={quiet} menu={menu} onClose={close} />}
    </>
  );
}

function QuietModeMenu({
  quiet,
  menu,
  onClose,
}: {
  quiet: QuietModeState | null;
  menu: { x: number; y: number; anchor: HTMLElement };
  onClose: () => void;
}) {
  const choices = useQuietChoices();
  const items: ContextMenuItem[] = [
    ...(quiet ? [{ label: "Turn off now", onClick: () => run(turnQuietOff()), testId: "quiet-off" }] : []),
    ...choices.map(({ label, until, id }) => ({
      label,
      onClick: () => run(turnQuietOn(until())),
      testId: `quiet-${id}`,
    })),
  ];
  return (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      anchor={menu.anchor}
      items={items}
      onClose={onClose}
      widthClassName="w-[min(17rem,calc(100vw-1.5rem))]"
      header={
        <div className="border-b border-cc-border/50 px-3 pb-2 pt-1" data-testid="quiet-menu-header">
          <div className="text-[12px] text-cc-fg">{quiet ? `Quiet ${until(quiet)}` : "Quiet mode"}</div>
          <div className="mt-0.5 text-[11px] leading-snug text-cc-muted">
            {quiet && SET_BY[quiet.by] ? `${SET_BY[quiet.by]} ` : ""}
            {EXPLANATION}
          </div>
        </div>
      }
      footer={<UntilTime onDone={onClose} />}
    />
  );
}

/** A time of day of the user's own: the next time the clock shows it. */
function UntilTime({ onDone }: { onDone: () => void }) {
  const [time, setTime] = useState("");
  return (
    <form
      className="mt-1 flex items-center gap-2 border-t border-cc-border/50 px-3 pb-1 pt-2 text-[12px] text-cc-fg"
      onSubmit={(event) => {
        event.preventDefault();
        const at = nextTimeOfDay(time);
        if (at === null) return;
        run(turnQuietOn(at));
        onDone();
      }}
    >
      <label className="flex min-w-0 flex-1 items-center gap-2">
        Until
        <input
          type="time"
          value={time}
          onChange={(event) => setTime(event.target.value)}
          data-testid="quiet-until-time"
          className="min-w-0 flex-1 rounded-md border border-cc-border bg-cc-input-bg px-2 py-1 text-[12px] text-cc-fg focus:border-cc-primary/60 focus:outline-none [color-scheme:light] dark:[color-scheme:dark]"
        />
      </label>
      <button
        type="submit"
        disabled={!time}
        data-testid="quiet-until-set"
        className="cursor-pointer rounded-md px-2.5 py-1 text-[12px] text-cc-primary hover:bg-cc-hover disabled:cursor-default disabled:text-cc-muted disabled:opacity-60"
      >
        Set
      </button>
    </form>
  );
}

/** Quiet mode in Settings > Notifications, above what each device plays: it applies to all of them. */
export function QuietModeSettingsRow({ hidden = false }: { hidden?: boolean }) {
  const quiet = useQuietMode();
  const { menu, toggle, close } = useMenuButton();
  return (
    <SettingsRow label="Quiet Mode" description={EXPLANATION} hidden={hidden}>
      <button
        type="button"
        onClick={toggle}
        data-testid="settings-quiet-button"
        className="flex cursor-pointer items-center gap-2 rounded-md border border-cc-border px-2.5 py-1.5 text-sm text-cc-fg transition-colors hover:bg-cc-active"
      >
        <span className={quiet ? "text-cc-primary" : "text-cc-muted"}>
          <MoonIcon filled={!!quiet} />
        </span>
        {quiet ? `On ${until(quiet)}` : "Off"}
      </button>
      {menu && <QuietModeMenu quiet={quiet} menu={menu} onClose={close} />}
    </SettingsRow>
  );
}

/** How long, shortest first; "Until 10:00 AM" is when the user is usually back, while that is within a night. */
function useQuietChoices(): Array<{ id: string; label: string; until: () => number | undefined }> {
  const usualReturnAt = useQuietModeStore((state) => state.usualReturnAt);
  const hours = (count: number) => ({
    id: `${count}h`,
    label: `For ${count} ${count === 1 ? "hour" : "hours"}`,
    until: () => Date.now() + count * HOUR_MS,
  });
  const ahead = usualReturnAt === null ? 0 : usualReturnAt - Date.now();
  return [
    hours(1),
    hours(3),
    hours(8),
    ...(ahead > 0 && ahead < 16 * HOUR_MS
      ? [{ id: "usual-return", label: `Until ${formatSnoozeUntil(usualReturnAt!)}`, until: () => usualReturnAt! }]
      : []),
    { id: "open", label: "Until I turn it off", until: () => undefined },
  ];
}

/** "07:30" as the next such moment; null when it isn't a time. */
export function nextTimeOfDay(time: string, now = Date.now()): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(time);
  if (!match) return null;
  const at = new Date(now);
  at.setHours(Number(match[1]), Number(match[2]), 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

function run(change: Promise<void>): void {
  change.catch((error) => console.warn("[quiet-mode] Could not change quiet mode:", error));
}

function MoonIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
      aria-hidden="true"
    >
      <path d="M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a6.8 6.8 0 0 0 10.7 10.7Z" />
    </svg>
  );
}
