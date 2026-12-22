import { useEffect, useState } from "react";
import { api, type AppSettings } from "../api.js";
import { assistantApi } from "../api/assistant.js";
import {
  DEFAULT_ASSISTANT_CONTEXT_LIMIT_TOKENS,
  MAX_ASSISTANT_CONTEXT_LIMIT_TOKENS,
  MIN_ASSISTANT_CONTEXT_LIMIT_TOKENS,
} from "../../shared/assistant-context-limit.js";
import { ASSISTANT_SETTINGS_ID, settingsFocusClass, useSettingsFocus } from "../utils/settings-focus.js";
import { NumberStepper, SettingsRow, SettingsSubsection } from "./settings-controls.js";

type AssistantBackend = NonNullable<AppSettings["assistantBackend"]>;

/**
 * Settings of the assistant, the one agent that keeps the Threads list in order across leaders and
 * reminds them of what slips: which backend runs it, the context limit that bounds what its turns
 * cost, and the user's lasting instructions for it. A backend change applies when it next starts.
 */
export function SettingsAssistantSection({
  settings,
  hidden = false,
}: {
  settings: AppSettings | null;
  hidden?: boolean;
}) {
  const [backend, setBackend] = useState<AssistantBackend>("auto");
  const [contextLimit, setContextLimit] = useState(DEFAULT_ASSISTANT_CONTEXT_LIMIT_TOKENS);
  const [instructions, setInstructions] = useState<{ saved: string; draft: string } | null>(null);
  const [error, setError] = useState("");
  const focused = useSettingsFocus(ASSISTANT_SETTINGS_ID, settings !== null);

  useEffect(() => {
    if (settings?.assistantBackend) setBackend(settings.assistantBackend);
    if (settings?.assistantContextLimitTokens) setContextLimit(settings.assistantContextLimitTokens);
  }, [settings]);

  useEffect(() => {
    if (settings)
      setInstructions({ saved: settings.assistantInstructions ?? "", draft: settings.assistantInstructions ?? "" });
  }, [settings]);

  async function save(patch: { assistantBackend?: AssistantBackend; assistantContextLimitTokens?: number }) {
    const previous = { backend, contextLimit };
    if (patch.assistantBackend) setBackend(patch.assistantBackend);
    if (patch.assistantContextLimitTokens) setContextLimit(patch.assistantContextLimitTokens);
    setError("");
    try {
      const res = await api.updateSettings(patch);
      setBackend(res.assistantBackend ?? "auto");
      setContextLimit(res.assistantContextLimitTokens ?? DEFAULT_ASSISTANT_CONTEXT_LIMIT_TOKENS);
    } catch (err: unknown) {
      setBackend(previous.backend);
      setContextLimit(previous.contextLimit);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveInstructions(text: string) {
    setError("");
    try {
      const res = await assistantApi.setInstructions(text);
      setInstructions({ saved: res.instructions, draft: res.instructions });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <SettingsSubsection
      id={ASSISTANT_SETTINGS_ID}
      className={settingsFocusClass(focused)}
      title="Assistant"
      description="One agent keeps your Threads list in order across leaders (names, one-line summaries, what each item needs from you) and reminds leaders of what slips. It makes no technical decisions and acts on nothing for you."
      hidden={hidden}
    >
      <SettingsRow
        label="Assistant backend"
        htmlFor="assistant-backend"
        description="By default, the one most of your leaders use. A change starts a new assistant session with its next message."
      >
        <select
          id="assistant-backend"
          data-testid="assistant-backend"
          value={backend}
          onChange={(event) => void save({ assistantBackend: event.target.value as AssistantBackend })}
          className="w-full px-3 py-2 text-sm bg-cc-input-bg border border-cc-border rounded-lg text-cc-fg focus:outline-none focus:border-cc-primary/60"
        >
          <option value="auto">Same as the leaders (default)</option>
          <option value="claude">Claude</option>
          <option value="codex">Codex</option>
        </select>
      </SettingsRow>
      <SettingsRow
        label="Assistant context limit"
        htmlFor="assistant-context-limit"
        description={`The assistant keeps running and compacts its conversation before it grows past this, which keeps each turn cheap. A change restarts it at once, or when it finishes its turn; its conversation continues. Default ${DEFAULT_ASSISTANT_CONTEXT_LIMIT_TOKENS / 1000}K.`}
      >
        <NumberStepper
          id="assistant-context-limit"
          label="Assistant context limit"
          value={contextLimit / 1000}
          step={32}
          min={MIN_ASSISTANT_CONTEXT_LIMIT_TOKENS / 1000}
          max={MAX_ASSISTANT_CONTEXT_LIMIT_TOKENS / 1000}
          suffix="K"
          onChange={(next) => void save({ assistantContextLimitTokens: next * 1000 })}
        />
      </SettingsRow>
      <SettingsRow
        label="Instructions for the assistant"
        htmlFor="assistant-instructions"
        description="How you want your list kept, in your own words. You can also just tell the assistant or a leader."
      >
        <textarea
          id="assistant-instructions"
          data-testid="assistant-instructions"
          value={instructions?.draft ?? ""}
          disabled={!instructions}
          onChange={(event) => setInstructions((value) => value && { ...value, draft: event.target.value })}
          rows={3}
          placeholder="For example: a draft I asked for is my move until I post it."
          className="w-full resize-y rounded-lg border border-cc-border bg-cc-input-bg px-3 py-2 text-sm text-cc-fg outline-none placeholder:text-cc-muted focus:border-cc-primary/60"
        />
        {instructions && instructions.draft.trim() !== instructions.saved.trim() && (
          <div className="mt-1 flex justify-end gap-2 text-sm">
            <button
              type="button"
              onClick={() => setInstructions({ ...instructions, draft: instructions.saved })}
              data-testid="assistant-instructions-cancel"
              className="px-2 py-1 text-cc-muted hover:text-cc-fg"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void saveInstructions(instructions.draft)}
              data-testid="assistant-instructions-save"
              className="rounded-md bg-cc-primary px-2.5 py-1 text-white"
            >
              Save
            </button>
          </div>
        )}
      </SettingsRow>
      {error && (
        <div className="px-3 py-2 rounded-lg bg-cc-error/10 border border-cc-error/20 text-xs text-cc-error">
          {error}
        </div>
      )}
    </SettingsSubsection>
  );
}
