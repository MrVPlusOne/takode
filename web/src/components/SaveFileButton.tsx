import { useEffect, useRef, useState } from "react";
import {
  type SaveableFile,
  type SaveOptions,
  ShareNeedsTapError,
  saveFileToDevice,
  savesThroughShareSheet,
} from "../api/file-link-actions.js";

/** A save on its way, with the part fetched (0 to 1) once known, or how it went. */
export type SaveState = "idle" | { fetched: number | null } | "tap-again" | { error: string };

/**
 * Runs a save to the device and tracks it for the button's label: on a phone the file is fetched
 * before the share sheet opens, a slow fetch needs another tap ("tap-again"), and a failure says
 * why. Closing what shows the button stops a fetch; a download handed to the browser goes on.
 */
export function useSaveToDevice(save: (options: SaveOptions) => Promise<void>): {
  state: SaveState;
  run: () => void;
  /** Clears a failure. */
  dismiss: () => void;
} {
  const [state, setState] = useState<SaveState>("idle");
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const run = () => {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setState({ fetched: null });
    save({ signal: controller.signal, onProgress: (fetched) => setState({ fetched }) })
      .then(
        () => setState("idle"),
        (error: unknown) =>
          setState(
            error instanceof ShareNeedsTapError
              ? "tap-again"
              : { error: error instanceof Error ? error.message : String(error) },
          ),
      )
      .finally(() => (running.current = null));
  };
  return { state, run, dismiss: () => setState("idle") };
}

/** What a phone's save button says; `idle` is its label at rest. */
export function saveLabel(state: SaveState, idle: string): string {
  if (state === "idle") return idle;
  if (state === "tap-again") return "Tap to save";
  if ("error" in state) return "Save failed: retry";
  return state.fetched === null ? "Downloading" : `Downloading ${Math.floor(state.fetched * 100)}%`;
}

/** Whether a save is still fetching its file. */
export function isSaving(state: SaveState): boolean {
  return typeof state === "object" && "fetched" in state;
}

/**
 * A viewer's Download button, beside Copy image: saves the file to the device the browser runs
 * on, as a download on a desktop and through the share sheet (Save Image, Save to Files) on a
 * phone, where a download would replace Takode with the system's file page.
 */
export function SaveFileButton({ file, className }: { file: SaveableFile; className: string }) {
  const { state, run } = useSaveToDevice((options) => saveFileToDevice(file, options));
  const label = !savesThroughShareSheet() ? "Download" : saveLabel(state, "Save");
  return (
    <button
      type="button"
      className={className}
      disabled={isSaving(state)}
      onClick={(event) => {
        event.stopPropagation();
        run();
      }}
      title={typeof state === "object" && "error" in state ? state.error : `${label}: ${file.name}`}
      data-testid="save-file-button"
    >
      {label}
    </button>
  );
}
