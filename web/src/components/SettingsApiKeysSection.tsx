import { useEffect, useState, type ReactNode } from "react";
import { api, type AppSettings, type TranscriptionConfig } from "../api.js";

type ApiKeyField = "apiKey" | "testApiKey" | "geminiApiKey" | "geminiTestApiKey";
type ApiKeyValues = Record<ApiKeyField, string> & { baseUrl: string };

const EMPTY_VALUES: ApiKeyValues = { apiKey: "", testApiKey: "", geminiApiKey: "", geminiTestApiKey: "", baseUrl: "" };

/**
 * The model-provider API keys, each named for its provider. They are stored in
 * the transcription config, where voice input and Read aloud read them, and
 * saving sends only these fields so the Voice group's own settings stay as saved.
 * A set key arrives masked as "***"; saving it back keeps the stored key.
 */
export function SettingsApiKeysSection({ settings, loading }: { settings: AppSettings | null; loading: boolean }) {
  const [values, setValues] = useState<ApiKeyValues>(EMPTY_VALUES);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (settings?.transcriptionConfig) setValues(keyValues(settings.transcriptionConfig));
  }, [settings]);

  function set(field: keyof ApiKeyValues, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  async function save() {
    setError("");
    setSaved(false);
    setSaving(true);
    try {
      const res = await api.updateSettings({ transcriptionConfig: values });
      setValues(keyValues(res.transcriptionConfig));
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <KeyInput
        id="openai-api-key"
        label="OpenAI API Key"
        placeholder="sk-..."
        values={values}
        field="apiKey"
        set={set}
      >
        Voice input (speech-to-text and its cleanup) and Read aloud use it.
      </KeyInput>
      <KeyInput
        id="openai-test-api-key"
        label="OpenAI Test Key for Agents"
        placeholder="sk-..."
        values={values}
        field="testApiKey"
        set={set}
      >
        A separate OpenAI key for agents' tests and experiments (validation servers, probe scripts), so their spend
        stays off the OpenAI API key. This server never uses it.
      </KeyInput>
      <div>
        <label className="block text-xs font-medium text-cc-muted mb-1.5" htmlFor="openai-base-url">
          OpenAI Base URL
        </label>
        <input
          id="openai-base-url"
          data-testid="settings-openai-base-url"
          type="text"
          value={values.baseUrl}
          onChange={(e) => set("baseUrl", e.target.value)}
          placeholder="https://api.openai.com/v1"
          className={INPUT_CLASS}
        />
        <p className="mt-1 text-xs text-cc-muted">
          Where both OpenAI keys send their requests. Leave empty for OpenAI; use a custom URL for an OpenAI-compatible
          service such as Groq or local Whisper.
        </p>
      </div>
      <KeyInput
        id="gemini-api-key"
        label="Gemini API Key"
        placeholder="AIza..."
        values={values}
        field="geminiApiKey"
        set={set}
      >
        Read aloud speaks with Gemini's voices (Leda by default) while this is set, and with OpenAI's otherwise. Both
        can be picked in the player. Rewriting replies for listening still uses the OpenAI key.
      </KeyInput>
      <KeyInput
        id="gemini-test-api-key"
        label="Gemini Test Key for Agents"
        placeholder="AIza..."
        values={values}
        field="geminiTestApiKey"
        set={set}
      >
        A separate Gemini key for agents' tests and experiments, so their spend stays off the Gemini API key. This
        server never uses it.
      </KeyInput>

      {error && (
        <div className="px-3 py-2 rounded-lg bg-cc-error/10 border border-cc-error/20 text-xs text-cc-error">
          {error}
        </div>
      )}
      {saved && (
        <div className="px-3 py-2 rounded-lg bg-cc-success/10 border border-cc-success/20 text-xs text-cc-success">
          API keys saved.
        </div>
      )}

      <div className="flex justify-end">
        <button
          type="button"
          data-testid="settings-api-keys-save"
          disabled={saving || loading}
          onClick={save}
          className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
            saving || loading
              ? "bg-cc-hover text-cc-muted cursor-not-allowed"
              : "bg-cc-primary hover:bg-cc-primary-hover text-white cursor-pointer"
          }`}
        >
          {saving ? "Saving..." : "Save"}
        </button>
      </div>
    </>
  );
}

const INPUT_CLASS =
  "w-full px-3 py-2.5 text-sm bg-cc-input-bg border border-cc-border rounded-lg text-cc-fg focus:outline-none focus:border-cc-primary/60 font-mono";

function keyValues(config: TranscriptionConfig): ApiKeyValues {
  return {
    apiKey: config.apiKey || "",
    testApiKey: config.testApiKey || "",
    geminiApiKey: config.geminiApiKey || "",
    geminiTestApiKey: config.geminiTestApiKey || "",
    baseUrl: config.baseUrl || "",
  };
}

/** A password field for one key; focusing a masked key clears it so a new one can be typed. */
function KeyInput({
  id,
  label,
  placeholder,
  values,
  field,
  set,
  children,
}: {
  id: string;
  label: string;
  placeholder: string;
  values: ApiKeyValues;
  field: ApiKeyField;
  set: (field: ApiKeyField, value: string) => void;
  children: ReactNode;
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-cc-muted mb-1.5" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        data-testid={`settings-${id}`}
        type="password"
        value={values[field]}
        onChange={(e) => set(field, e.target.value)}
        onFocus={() => {
          if (values[field] === "***") set(field, "");
        }}
        placeholder={placeholder}
        className={INPUT_CLASS}
      />
      <p className="mt-1 text-xs text-cc-muted">{children}</p>
    </div>
  );
}
