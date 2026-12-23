import { useStore } from "../store.js";
import {
  reportInputGlitch,
  useInputTraceRecording,
  useInputTraceSaveStatus,
  useLastInputGlitchReport,
} from "../utils/input-trace.js";
import { useState } from "react";
import { useUiLogStatus } from "../utils/ui-log-recorder.js";
import { getShortcutHint } from "../shortcuts.js";
import { SettingsToggle } from "./settings-controls.js";

/**
 * Settings > Diagnostics: recordings that help developers find bugs, each off until the user
 * turns it on. A new diagnostic gets its own toggle here and its own field in
 * `shared/diagnostics-settings.ts`.
 */
export function SettingsDiagnosticsSection({ isRowHidden }: { isRowHidden: (itemId: string) => boolean }) {
  return (
    <>
      <InputTraceSetting hidden={isRowHidden("input-trace")} />
      <UiLogSetting hidden={isRowHidden("ui-log")} />
    </>
  );
}

function InputTraceSetting({ hidden }: { hidden: boolean }) {
  const diagnostics = useStore((s) => s.diagnostics);
  const setDiagnostics = useStore((s) => s.setDiagnostics);
  const recording = useInputTraceRecording();
  const lastReport = useLastInputGlitchReport();
  const lastSave = useInputTraceSaveStatus();
  return (
    <div className="space-y-2" hidden={hidden}>
      <SettingsToggle
        label="Input trace"
        description={
          <>
            Automatically sends key presses, pastes and focus changes to this Takode server while on. Each page's latest
            hour is saved, up to 10,000 events, so an agent can investigate even after a reload. It never records what
            you type or paste: letters show up only as "a character" and text only as its length. Turning this off stops
            recording; automatically saved events expire from the available window after an hour.
          </>
        }
        checked={diagnostics.inputTrace}
        onChange={(inputTrace) => setDiagnostics({ ...diagnostics, inputTrace })}
      />
      {diagnostics.inputTrace && (
        <div className="flex flex-wrap items-center gap-3 px-3 py-2 text-xs text-cc-muted">
          <span role="status">
            {lastSave?.error
              ? `Automatic save failed; retrying: ${lastSave.error}`
              : lastSave
                ? `Automatically saved at ${new Date(lastSave.at).toLocaleTimeString()}.`
                : "Recording; new activity saves automatically."}
          </span>
          <button
            type="button"
            disabled={!recording}
            onClick={() => reportInputGlitch()}
            className="rounded-lg bg-cc-hover px-3 py-1.5 text-sm text-cc-fg transition-colors hover:bg-cc-active disabled:cursor-wait disabled:opacity-60 cursor-pointer"
          >
            Report input glitch
          </button>
          <span>
            {lastReport && "error" in lastReport
              ? `Could not send the report: ${lastReport.error}`
              : lastReport
                ? `Sent ${lastReport.eventCount} events at ${new Date(lastReport.at).toLocaleTimeString()}.`
                : "Optional: save a snapshot in the server log, also available as a shortcut under Keyboard. Agents can read automatic recordings with takode input-trace."}
          </span>
        </div>
      )}
    </div>
  );
}

/** The UI log (see `shared/ui-log.ts`): its switch, what it records, and Clear. */
function UiLogSetting({ hidden }: { hidden: boolean }) {
  const diagnostics = useStore((s) => s.diagnostics);
  const setDiagnostics = useStore((s) => s.setDiagnostics);
  const shortcuts = useStore((s) => s.shortcutSettings);
  const { paused, lastSave } = useUiLogStatus();
  const [cleared, setCleared] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const shortcut = getShortcutHint(shortcuts, "mark_ui_moment");
  return (
    <div className="space-y-2" hidden={hidden}>
      <SettingsToggle
        label="UI log"
        description={
          <>
            While on, every browser you use records how you use Takode so agents can study it: which controls you press
            and what happened, where you go and how, scrolling, menus and tooltips, what lists offered, changes you
            didn&apos;t make (such as something that flickers) and slowness. It records no text: controls are named by
            their test IDs and the threads or messages they belong to. Steps are kept 30 days, their exact positions 3
            days. To show an agent something, mark the moment{" "}
            {shortcut ? `(${shortcut}, or the red dot at the right edge)` : "(the red dot at the right edge)"}: it keeps
            the last two minutes and the screen including its text, and attaches it to your next message.
          </>
        }
        checked={diagnostics.uiLog}
        onChange={(uiLog) => setDiagnostics({ ...diagnostics, uiLog })}
      />
      <div className="flex flex-wrap items-center gap-3 px-3 py-2 text-xs text-cc-muted">
        {diagnostics.uiLog && (
          <span role="status">
            {paused ??
              (lastSave?.error
                ? `Saving failed; retrying: ${lastSave.error}`
                : lastSave
                  ? `Saved at ${new Date(lastSave.at).toLocaleTimeString()}.`
                  : "Recording; saves every 20 seconds.")}
          </span>
        )}
        <button
          type="button"
          onClick={() => {
            // A second press confirms: everything recorded so far is deleted.
            if (!confirming) {
              setConfirming(true);
              setCleared(null);
              return;
            }
            setConfirming(false);
            fetch("/api/ui-log", { method: "DELETE" })
              .then((response) => setCleared(response.ok ? "Cleared." : `Could not clear (${response.status}).`))
              .catch((error: unknown) => setCleared(`Could not clear: ${String(error)}`));
          }}
          className="rounded-lg bg-cc-hover px-3 py-1.5 text-sm text-cc-fg transition-colors hover:bg-cc-active cursor-pointer"
        >
          {confirming ? "Delete everything recorded?" : "Clear UI log"}
        </button>
        {cleared && <span>{cleared}</span>}
        <span>Agents read it with takode ui log, takode ui stats and takode ui moment.</span>
      </div>
    </div>
  );
}
