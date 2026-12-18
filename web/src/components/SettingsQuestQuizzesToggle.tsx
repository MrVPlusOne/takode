import { useEffect, useState } from "react";
import { api, type AppSettings } from "../api.js";
import { SettingsToggle } from "./settings-controls.js";

/** Quest Quizzes on/off; applies immediately, and agents see the change when they next load their instructions. */
export function SettingsQuestQuizzesToggle({
  settings,
  hidden = false,
}: {
  settings: AppSettings | null;
  hidden?: boolean;
}) {
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (settings) setEnabled(settings.questQuizzesEnabled === true);
  }, [settings]);

  async function onToggle(next: boolean) {
    setEnabled(next);
    setSaving(true);
    try {
      const res = await api.updateSettings({ questQuizzesEnabled: next });
      setEnabled(res.questQuizzesEnabled === true);
    } catch {
      setEnabled(!next);
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsToggle
      label="Quest Quizzes"
      description="Let agents write short quizzes on what a quest taught, shown as cards with hidden answers. When off, agents are not told about quizzes at all; quizzes already written still show. Sessions that already loaded their instructions pick up a change when they next start."
      checked={enabled}
      disabled={saving}
      hidden={hidden}
      onChange={(next) => void onToggle(next)}
    />
  );
}
