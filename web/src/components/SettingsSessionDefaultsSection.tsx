import { useEffect, useState } from "react";
import { api, type BackendModelInfo } from "../api.js";
import {
  CODEX_DEFAULT_EFFECTIVE_CONTEXT_WINDOW_PERCENT,
  DEFAULT_SESSION_DEFAULTS,
  normalizeSessionDefaults,
  workerSessionRoleDefaults,
  type SessionDefaultsSettings,
  type SessionRoleDefaults,
} from "../../shared/session-defaults.js";
import {
  backendFields,
  backendNote,
  defaultsInputClass,
  DEFAULTS_BACKENDS,
  type BackendModelLists,
  type DefaultsBackend,
} from "./session-defaults-fields.js";

interface SettingsSessionDefaultsSectionProps {
  isActive?: boolean;
  sessionDefaults?: SessionDefaultsSettings | null;
  onSaved?: (defaults: SessionDefaultsSettings) => void;
}

/**
 * Worker and leader defaults for new sessions: one card per backend, each setting a row
 * with the worker and leader values side by side. While leaders use the worker defaults,
 * a card shows one value column for both.
 */
export function SettingsSessionDefaultsSection({
  isActive = true,
  sessionDefaults,
  onSaved,
}: SettingsSessionDefaultsSectionProps) {
  const [defaults, setDefaults] = useState<SessionDefaultsSettings>(() => normalizeSessionDefaults(sessionDefaults));
  const [models, setModels] = useState<BackendModelLists>({ claude: [], codex: [], antigravity: [] });
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!dirty) setDefaults(normalizeSessionDefaults(sessionDefaults ?? DEFAULT_SESSION_DEFAULTS));
  }, [sessionDefaults]); // Preserve local edits until save resolves.

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    for (const { id } of DEFAULTS_BACKENDS) {
      api
        .getBackendModels(id)
        .then((list: BackendModelInfo[]) => {
          if (!cancelled) setModels((current) => ({ ...current, [id]: list }));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [isActive]);

  const shared = defaults.leaderUsesWorkerDefaults;
  const contextPercent = defaults.codex.effectiveContextWindowPercent;

  function edit(update: (current: SessionDefaultsSettings) => SessionDefaultsSettings) {
    setDirty(true);
    setDefaults(update);
  }

  const fieldsFor = (backend: DefaultsBackend, role: "worker" | "leader") =>
    role === "worker"
      ? backendFields({
          backend,
          roleId: "worker-defaults",
          roleLabel: "Worker defaults",
          defaults: workerSessionRoleDefaults(defaults),
          models,
          effectiveContextWindowPercent: contextPercent,
          onChange: (next: SessionRoleDefaults) =>
            edit((current) => ({
              ...current,
              codex: { ...next.codex, effectiveContextWindowPercent: current.codex.effectiveContextWindowPercent },
              claude: next.claude,
              antigravity: next.antigravity,
            })),
        })
      : backendFields({
          backend,
          roleId: "leader-defaults",
          roleLabel: "Leader defaults",
          defaults: defaults.leader,
          models,
          effectiveContextWindowPercent: contextPercent,
          onChange: (leader) => edit((current) => ({ ...current, leader })),
        });

  /** The model and effort of the backend's member in AI councils, one value for every session. */
  const councilFields = (backend: DefaultsBackend) => {
    const worker = workerSessionRoleDefaults(defaults);
    return backendFields({
      backend,
      roleId: "council",
      roleLabel: "AI council",
      defaults: { ...worker, [backend]: { ...worker[backend], ...defaults.council[backend] } },
      models,
      effectiveContextWindowPercent: contextPercent,
      emptyLabel: "Same as workers",
      onChange: (next: SessionRoleDefaults) =>
        edit((current) => ({
          ...current,
          council: {
            ...current.council,
            [backend]: { model: next[backend].model, reasoningEffort: next[backend].reasoningEffort },
          },
        })),
    }).slice(0, 2);
  };

  async function save() {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const response = await api.updateSettings({ sessionDefaults: defaults });
      const savedDefaults = normalizeSessionDefaults(response.sessionDefaults);
      setDefaults(savedDefaults);
      setDirty(false);
      onSaved?.(savedDefaults);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  // Wide cards put the label beside a Workers and a Leaders column. Narrow ones (phones) put the
  // label above and each role on its own line, so long model names are never cut off.
  const layout = shared
    ? {
        row: "grid gap-y-1.5 @lg:grid-cols-[minmax(0,9rem)_minmax(0,22rem)] @lg:gap-x-4",
        heading: "",
        value: "",
      }
    : {
        row: "grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 @lg:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_minmax(0,1fr)]",
        heading: "col-span-2 @lg:col-span-1",
        value: "col-span-2 @lg:col-span-1",
      };
  const labelClass = `${layout.heading} block text-xs font-medium text-cc-fg @lg:pt-2.5`;
  const roleCaption = "pt-2.5 text-xs text-cc-muted @lg:hidden";

  return (
    <div className="border-b border-cc-border pb-4 space-y-4" data-settings-item-id="session-defaults">
      <div>
        <h3 className="text-sm font-semibold text-cc-fg">Session Defaults</h3>
        <p className="mt-1 text-xs text-cc-muted">
          Applied to future sessions when creation does not specify an override.
        </p>
      </div>

      <div className="space-y-1 rounded-xl bg-cc-hover px-3 py-2.5">
        <label className="flex items-center gap-2 text-sm text-cc-fg">
          <input
            type="checkbox"
            checked={shared}
            onChange={(event) => {
              const next = event.target.checked;
              edit((current) => ({ ...current, leaderUsesWorkerDefaults: next }));
            }}
          />
          <span>Use same as worker defaults</span>
        </label>
        <p className="text-xs text-cc-muted">
          {shared
            ? "Workers and leaders start with the same settings. Leaders' own saved values are kept for when you turn this off."
            : "Leaders start with their own settings. Worker values are used by workers and other non-leader sessions."}
        </p>
      </div>

      {DEFAULTS_BACKENDS.map(({ id: backend, label: name }) => {
        const workerFields = fieldsFor(backend, "worker");
        const leaderFields = fieldsFor(backend, "leader");
        return (
          <section
            key={backend}
            aria-label={`${name} defaults`}
            className="@container space-y-3 rounded-xl border border-cc-border p-4"
          >
            <div className={layout.row}>
              <div className={`${layout.heading} text-xs font-semibold uppercase tracking-[0.12em] text-cc-muted`}>
                {name}
              </div>
              {!shared && (
                <>
                  <div className="hidden text-xs text-cc-muted @lg:block">Workers</div>
                  <div className="hidden text-xs text-cc-muted @lg:block">Leaders</div>
                </>
              )}
            </div>
            {workerFields.map((field, index) => {
              const leaderField = leaderFields[index]!;
              return (
                <div key={field.key} className={layout.row}>
                  <label htmlFor={field.controlId} className={labelClass}>
                    {field.label}
                  </label>
                  {!shared && <span className={roleCaption}>Workers</span>}
                  <div className="min-w-0 space-y-1.5">
                    {field.control}
                    {field.detail}
                  </div>
                  {!shared && (
                    <>
                      <span className={roleCaption}>Leaders</span>
                      <div className="min-w-0 space-y-1.5">
                        {leaderField.control}
                        {leaderField.detail}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
            {backend === "codex" && (
              <div className={layout.row}>
                <label htmlFor="codex-context-estimate" className={labelClass}>
                  Usable context estimate (%)
                </label>
                <div className={`${layout.value} min-w-0 space-y-1.5`}>
                  <input
                    id="codex-context-estimate"
                    aria-label="Codex usable context estimate percent"
                    type="number"
                    min={1}
                    max={100}
                    value={contextPercent}
                    onChange={(event) => {
                      const percent = parsePercent(event.target.value);
                      edit((current) => ({
                        ...current,
                        codex: { ...current.codex, effectiveContextWindowPercent: percent },
                      }));
                    }}
                    className={defaultsInputClass}
                  />
                  <p className="text-xs text-cc-muted">
                    The share of a Codex model&apos;s context it can really use, for context previews of both roles. Not
                    a launch setting.
                  </p>
                </div>
              </div>
            )}
            {councilFields(backend).map((field) => (
              <div key={`council-${field.key}`} className={layout.row}>
                <label htmlFor={field.controlId} className={labelClass}>
                  AI council {field.key}
                </label>
                <div className={`${layout.value} min-w-0`}>{field.control}</div>
              </div>
            ))}
            <p className="text-xs text-cc-muted">{backendNote(backend)}</p>
          </section>
        );
      })}

      {error && <div className="rounded-lg bg-cc-error/10 px-3 py-2 text-xs text-cc-error">{error}</div>}
      {saved && <div className="rounded-lg bg-cc-success/10 px-3 py-2 text-xs text-cc-success">Defaults saved.</div>}
      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving}
          onClick={save}
          className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
            saving
              ? "bg-cc-hover text-cc-muted cursor-not-allowed"
              : "bg-cc-primary hover:bg-cc-primary-hover text-white cursor-pointer"
          }`}
        >
          {saving ? "Saving..." : "Save Defaults"}
        </button>
      </div>
    </div>
  );
}

function parsePercent(value: string): number {
  const numeric = Number(value.trim());
  return Number.isSafeInteger(numeric) && numeric >= 1 && numeric <= 100
    ? numeric
    : CODEX_DEFAULT_EFFECTIVE_CONTEXT_WINDOW_PERCENT;
}
