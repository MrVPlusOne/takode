import type { ReactNode } from "react";
import type { BackendModelInfo } from "../api.js";
import {
  getAntigravityReasoningEffortOptions,
  getClaudePermissionMenuOptions,
  getCodexReasoningEffortOptions,
  getModelsForBackend,
  labelForReasoningEffort,
  toModelOptions,
  type ModelOption,
} from "../utils/backends.js";
import {
  contextWindowLimitWarning,
  contextWindowPreview,
  effectiveContextPercentForModel,
} from "../utils/context-window.js";
import {
  CLAUDE_1M_CONTEXT_TOKENS,
  CLAUDE_REASONING_EFFORTS,
  type SessionRoleDefaults,
} from "../../shared/session-defaults.js";
import { DEFAULT_ANTIGRAVITY_MODEL } from "../../shared/backend-defaults.js";
import { SwitchTrack } from "./settings-controls.js";

export type DefaultsBackend = "claude" | "codex" | "antigravity";

/** Backends in the order the rest of the app lists them. */
export const DEFAULTS_BACKENDS: ReadonlyArray<{
  id: DefaultsBackend;
  label: string;
}> = [
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "antigravity", label: "Antigravity" },
];

export type BackendModelLists = Record<DefaultsBackend, BackendModelInfo[]>;

/** One labelled setting of one backend, with its control already wired to a role's defaults. */
export interface DefaultsField {
  key: string;
  label: string;
  /** The `id` of the control, so a visible label can point at it. */
  controlId: string;
  control: ReactNode;
  /** Notes about this role's value (context preview, limit warning), shown under its control. */
  detail?: ReactNode;
}

export const defaultsInputClass =
  "w-full px-3 py-2.5 text-sm bg-cc-input-bg border border-cc-border rounded-lg text-cc-fg focus:outline-none focus:border-cc-primary/60";

/** A note about a backend's settings that is the same for every role. */
export function backendNote(backend: DefaultsBackend): string {
  if (backend === "claude") {
    return `Max context length is optional; empty keeps the backend default. Supported value: ${CLAUDE_1M_CONTEXT_TOKENS.toLocaleString()} tokens.`;
  }
  if (backend === "codex") {
    return "Usable context capacity is in tokens; empty leaves the selected model's usable capacity unchanged.";
  }
  return "Copilot's Gemini models. A level the model lacks is lowered to the nearest one it has.";
}

/**
 * The settings of one backend for one role (worker or leader), in the same order for
 * every backend: model, reasoning effort, permissions, then what only that backend has.
 * Controls keep accessible names like "Worker defaults Codex model".
 */
export function backendFields({
  backend,
  roleId,
  roleLabel,
  defaults,
  models,
  effectiveContextWindowPercent,
  emptyLabel,
  onChange,
}: {
  backend: DefaultsBackend;
  roleId: string;
  roleLabel: string;
  defaults: SessionRoleDefaults;
  models: BackendModelLists;
  effectiveContextWindowPercent: number;
  /** What an empty choice is called, when it is not the backend's own default. */
  emptyLabel?: string;
  onChange: (defaults: SessionRoleDefaults) => void;
}): DefaultsField[] {
  const name = DEFAULTS_BACKENDS.find((entry) => entry.id === backend)!.label;
  const idFor = (key: string) => `${roleId}-${backend}-${key}`;
  const field = (key: string, label: string, control: ReactNode, detail?: ReactNode): DefaultsField => ({
    key,
    label,
    controlId: idFor(key),
    control,
    detail,
  });
  const select = (
    key: string,
    ariaName: string,
    value: string,
    options: ReadonlyArray<{ value: string; label: string }>,
    change: (value: string) => void,
  ) => (
    <select
      id={idFor(key)}
      aria-label={`${roleLabel} ${name} ${ariaName}`}
      value={value}
      onChange={(event) => change(event.target.value)}
      className={defaultsInputClass}
    >
      {options.map((option) => (
        <option key={option.value || "default"} value={option.value}>
          {(!option.value && emptyLabel) || option.label}
        </option>
      ))}
    </select>
  );
  const numberInput = (key: string, ariaName: string, value: number | null, change: (value: number | null) => void) => (
    <input
      id={idFor(key)}
      aria-label={`${roleLabel} ${name} ${ariaName}`}
      type="number"
      min={1}
      value={value ? String(value) : ""}
      onChange={(event) => change(parseOptionalPositiveInteger(event.target.value))}
      placeholder="No override"
      className={defaultsInputClass}
    />
  );
  const backendDefault = { value: "", label: "Backend default" };

  if (backend === "claude") {
    const claude = defaults.claude;
    const set = (patch: Partial<SessionRoleDefaults["claude"]>) =>
      onChange({ ...defaults, claude: { ...claude, ...patch } });
    return [
      field(
        "model",
        "Model",
        select("model", "model", claude.model, modelOptions("claude", models.claude, claude.model), (model) =>
          set({ model }),
        ),
      ),
      field(
        "effort",
        "Reasoning effort",
        select(
          "effort",
          "reasoning effort",
          claude.reasoningEffort,
          [
            backendDefault,
            ...CLAUDE_REASONING_EFFORTS.map((value) => ({
              value,
              label: labelForReasoningEffort(value),
            })),
          ],
          (value) => set({ reasoningEffort: value as typeof claude.reasoningEffort }),
        ),
      ),
      field(
        "permission",
        "Permission mode",
        select(
          "permission",
          "permission mode",
          claude.permissionMode,
          [backendDefault, ...getClaudePermissionMenuOptions(claude.permissionMode)],
          (permissionMode) => set({ permissionMode }),
        ),
      ),
      field(
        "context",
        "Max context length",
        numberInput("context", "max context length", claude.maxContextLength, (maxContextLength) =>
          set({ maxContextLength }),
        ),
      ),
    ];
  }

  if (backend === "antigravity") {
    const antigravity = defaults.antigravity;
    const set = (patch: Partial<SessionRoleDefaults["antigravity"]>) =>
      onChange({ ...defaults, antigravity: { ...antigravity, ...patch } });
    const antigravityModels = modelOptions("antigravity", models.antigravity, antigravity.model);
    const efforts = getAntigravityReasoningEffortOptions(
      antigravityModels,
      antigravity.model || DEFAULT_ANTIGRAVITY_MODEL,
      antigravity.reasoningEffort,
    ).filter((option) => option.value);
    return [
      field(
        "model",
        "Model",
        select("model", "model", antigravity.model, antigravityModels, (model) => set({ model })),
      ),
      field(
        "effort",
        "Reasoning effort",
        select("effort", "reasoning effort", antigravity.reasoningEffort, [backendDefault, ...efforts], (value) =>
          set({
            reasoningEffort: value as typeof antigravity.reasoningEffort,
          }),
        ),
      ),
      field(
        "permission",
        "Permission mode",
        select(
          "permission",
          "permission mode",
          antigravity.permissionMode,
          [backendDefault, ...getClaudePermissionMenuOptions(antigravity.permissionMode, "antigravity")],
          (permissionMode) => set({ permissionMode }),
        ),
      ),
    ];
  }

  const codex = defaults.codex;
  const set = (patch: Partial<SessionRoleDefaults["codex"]>) =>
    onChange({ ...defaults, codex: { ...codex, ...patch } });
  const codexModels = modelOptions("codex", models.codex, codex.model);
  const selectedModel = models.codex.find((model) => model.value === codex.model);
  const selectedModelOption = codexModels.find((option) => option.value === codex.model);
  const effectivePercent = effectiveContextPercentForModel(selectedModelOption, effectiveContextWindowPercent);
  const contextWarning = contextWindowLimitWarning(codex.maxContextLength, selectedModelOption, { effectivePercent });
  const efforts = getCodexReasoningEffortOptions({
    modelOptions: codexModels,
    model: codex.model,
    currentEffort: codex.reasoningEffort,
    includeDefault: false,
  });
  const speeds = [
    { value: "", label: "Standard" },
    ...(selectedModel?.serviceTiers ?? []).map((tier) => ({
      value: tier.id,
      label: tier.name || tier.id,
    })),
  ];
  return [
    field(
      "model",
      "Model",
      select("model", "model", codex.model, codexModels, (model) => set({ model, serviceTier: null })),
    ),
    field(
      "effort",
      "Reasoning effort",
      select("effort", "reasoning effort", codex.reasoningEffort, [backendDefault, ...efforts], (reasoningEffort) =>
        set({ reasoningEffort }),
      ),
    ),
    field(
      "internet",
      "Internet access",
      <button
        id={idFor("internet")}
        type="button"
        role="switch"
        aria-checked={codex.internetAccess}
        aria-label={`${roleLabel} ${name} internet access`}
        onClick={() => set({ internetAccess: !codex.internetAccess })}
        className={`${defaultsInputClass} flex cursor-pointer items-center justify-between gap-3 text-left`}
      >
        <span>{codex.internetAccess ? "On" : "Off"}</span>
        <SwitchTrack checked={codex.internetAccess} />
      </button>,
    ),
    field(
      "speed",
      "Speed",
      select("speed", "speed", codex.serviceTier ?? "", speeds, (tier) => set({ serviceTier: tier || null })),
    ),
    field(
      "context",
      "Usable context capacity",
      numberInput("context", "usable context capacity", codex.maxContextLength, (maxContextLength) =>
        set({ maxContextLength }),
      ),
      // The card's note explains an empty value, so only a set value gets its own preview line.
      <>
        {codex.maxContextLength && (
          <p className="text-xs leading-relaxed text-cc-muted">
            {contextWindowPreview(codex.maxContextLength, effectivePercent)}
          </p>
        )}
        {contextWarning && (
          <p className="rounded-lg border border-cc-warning/30 bg-cc-warning/10 px-3 py-2 text-xs leading-relaxed text-cc-fg">
            {contextWarning}
          </p>
        )}
      </>,
    ),
  ];
}

function modelOptions(backend: DefaultsBackend, models: BackendModelInfo[], currentModel: string): ModelOption[] {
  const fallback = getModelsForBackend(backend);
  // Antigravity's fallback lists real models and no "Default": an empty saved model means Gemini 4 Neon.
  const antigravity = backend === "antigravity";
  const dynamic = models.length ? toModelOptions(models) : antigravity ? fallback : [];
  const neonLabel = fallback.find((option) => option.value === DEFAULT_ANTIGRAVITY_MODEL)?.label;
  const defaultOption = antigravity
    ? { value: "", label: `Default (${neonLabel})`, icon: "" }
    : fallback.find((option) => option.value === "");
  const merged = defaultOption ? [defaultOption, ...dynamic.filter((option) => option.value !== "")] : dynamic;
  if (currentModel && !merged.some((option) => option.value === currentModel)) {
    merged.push({ value: currentModel, label: currentModel, icon: "" });
  }
  return merged;
}

function parseOptionalPositiveInteger(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const numeric = Number(trimmed);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
}
