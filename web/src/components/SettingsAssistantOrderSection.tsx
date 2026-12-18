import { useState } from "react";
import { api } from "../api.js";
import { useStore } from "../store.js";
import { SettingsSubsection, SettingsToggle } from "./settings-controls.js";

/**
 * The assistant order of the Needs attention lists, for every browser: on, each leader's Scribe also
 * labels what each question and thread needs from the user, and the lists follow those labels.
 */
export function SettingsAssistantOrderSection({ hidden = false }: { hidden?: boolean }) {
  const enabled = useStore((s) => s.assistantOrderEnabled);
  const [error, setError] = useState("");

  async function save(next: boolean) {
    setError("");
    try {
      const res = await api.updateSettings({ assistantOrderEnabled: next });
      useStore.setState({ assistantOrderEnabled: res.assistantOrderEnabled === true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <SettingsSubsection title="Needs attention" hidden={hidden}>
      <SettingsToggle
        label="Assistant Order"
        description="Leaders' Scribes note what each question or result needs from you and its next step, and the attention lists group them: what is due, then Quick, Errands and Think. Counts, colours and alerts stay the same."
        checked={enabled}
        onChange={(next) => void save(next)}
      />
      {error && <p className="text-xs text-cc-error">{error}</p>}
    </SettingsSubsection>
  );
}
