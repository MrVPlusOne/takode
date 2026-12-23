import { COUNCIL_BACKEND_LABELS, COUNCIL_BACKENDS, type CouncilBackend, isCouncilBackend } from "./council.js";
import { normalizeClaudeReasoningEffort, normalizeCodexReasoningEffort } from "./session-defaults.js";

/**
 * Who takes part in AI councils: the list the user keeps in Settings, what a council
 * uses while there is none, and what members are called.
 */

/** One member of the user's council; empty values mean the workers' default and no focus. */
export interface CouncilMemberChoice {
  backend: CouncilBackend;
  model: string;
  reasoningEffort: string;
  /** What the member pays most attention to: the id of one of `COUNCIL_FOCUSES`, or the user's own words. */
  focus: string;
}

/** The members as Settings and `takode council members` show them. */
export interface CouncilMembersView {
  members: (CouncilMemberChoice & { key: string; name: string })[];
  /** The user chose them; otherwise they are the defaults for the providers in `installed`. */
  custom: boolean;
  /** The providers set up on the asking agent's machine, or the coordinator's for Settings. */
  installed: CouncilBackend[];
}

export const MIN_COUNCIL_MEMBERS = 2;
/** Every member reads every other answer, so cost grows with the square of this. */
export const MAX_COUNCIL_MEMBERS = 6;
/** Longest focus in the user's own words. */
export const MAX_COUNCIL_FOCUS_CHARS = 400;

/** The effort level a provider's member can run with, or "" for its default and anything unsupported. */
export function normalizeCouncilEffort(backend: CouncilBackend, value: unknown): string {
  return backend === "codex" ? normalizeCodexReasoningEffort(value) : normalizeClaudeReasoningEffort(value);
}

/** Focuses to pick from. They make members with the same model look at a question differently. */
export const COUNCIL_FOCUSES = [
  {
    id: "practical",
    label: "Practical",
    prompt:
      "Start from the real situation: what the people involved really do, what already exists, and the smallest thing that would work soon. Distrust anything that needs explaining, new parts or perfect behavior.",
  },
  {
    id: "skeptical",
    label: "Skeptical",
    prompt:
      "First assume the answer most experts would give is wrong, and look for what breaks it: the evidence it lacks, the cases it handles badly, the side effects nobody mentions. Recommend what survives.",
  },
  {
    id: "exploratory",
    label: "Exploratory",
    prompt:
      "Look well past the obvious options: how other fields solve the same problem, a different framing of what is really asked, an option nobody has named. Then judge honestly whether any of these beats the ordinary answer.",
  },
] as const;

/** The members of a council while the user has not chosen any, from the providers set up on the machine. */
export function defaultCouncilMembers(installed: readonly CouncilBackend[]): CouncilMemberChoice[] {
  const member = (backend: CouncilBackend, focus = ""): CouncilMemberChoice => ({
    backend,
    model: "",
    reasoningEffort: "",
    focus,
  });
  // One provider's models think alike, so there a focus each sets them apart.
  if (installed.length === 1) return COUNCIL_FOCUSES.map(({ id }) => member(installed[0]!, id));
  return installed.map((backend) => member(backend));
}

/**
 * Who a council on a machine asks: the user's list, as far as those providers are set up there, or
 * the default members. `left` names the listed providers it goes without.
 */
export function councilMembersOn(
  installed: readonly CouncilBackend[],
  chosen: readonly CouncilMemberChoice[] | null | undefined,
): { members: CouncilMemberChoice[]; left: CouncilBackend[] } {
  const usable = (chosen ?? []).filter(({ backend }) => installed.includes(backend));
  const left = COUNCIL_BACKENDS.filter(
    (backend) => !installed.includes(backend) && chosen?.some((member) => member.backend === backend),
  );
  return { members: usable.length >= MIN_COUNCIL_MEMBERS ? usable : defaultCouncilMembers(installed), left };
}

/** What a member with this focus is told, on top of the brief; null without one. */
export function councilFocusPrompt(focus: string | undefined): string | null {
  if (!focus) return null;
  const words = COUNCIL_FOCUSES.find(({ id }) => id === focus)?.prompt ?? focus;
  return `**Your focus in this council.** Answer the whole question, with this in mind above all: ${words}`;
}

/** A short word for a focus: a preset's name, or "Own focus". */
export function councilFocusLabel(focus: string): string {
  return COUNCIL_FOCUSES.find(({ id }) => id === focus)?.label ?? "Own focus";
}

/** "Fable 5.2", "GPT-6.3 Astra" or "Gemini 4 Neon" for a model id; short names such as `fable` work too. */
export function councilModelName(model: string): string {
  const words = model
    .replace(/\[[^\]]*\]$/, "")
    .replace(/-\d{8}$/, "")
    .replace(/^claude-/, "")
    .replace(/(\d)-(?=\d)/g, "$1.")
    .replace(/^gpt-/i, "GPT~")
    .split("-");
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
    .replace("~", "-");
}

/**
 * What each member is called, and the key commands use for it. A provider's only member goes by the
 * provider ("Claude", `claude`); several go by their models ("Sonnet 5.6"), those with the same model
 * by their focuses ("Skeptical Fable 5.2", `skeptical`), and any still alike by a number.
 */
export function nameCouncilMembers(members: readonly CouncilMemberChoice[]): { key: string; name: string }[] {
  const modelNames = members.map(({ backend, model }) =>
    model && members.filter((other) => other.backend === backend).length > 1
      ? councilModelName(model)
      : COUNCIL_BACKEND_LABELS[backend],
  );
  const names = members.map(({ focus }, index) => {
    const model = modelNames[index]!;
    const preset = COUNCIL_FOCUSES.find(({ id }) => id === focus)?.label;
    const sameModel = members.filter((_, other) => modelNames[other] === model);
    const told = preset && sameModel.length > 1 && sameModel.filter((other) => other.focus === focus).length === 1;
    return told ? `${preset} ${model}` : model;
  });
  return members.map(({ backend, focus }, index) => {
    const name = names[index]!;
    if (names.filter((other) => other === name).length > 1) {
      const number = names.slice(0, index + 1).filter((other) => other === name).length;
      return { key: slug(`${name}-${number}`), name: `${name} no. ${number}` };
    }
    if (name === COUNCIL_BACKEND_LABELS[backend]) return { key: backend, name };
    // The focus alone is a shorter key, unless another member has it too.
    const byFocus = name !== modelNames[index] && members.filter((other) => other.focus === focus).length === 1;
    return { key: byFocus ? focus : slug(name), name };
  });
}

/** The model to show beside a member's name, or undefined when the name says it already. */
export function councilModelBeside(name: string, model: string | undefined): string | undefined {
  return model && !name.includes(councilModelName(model)) ? model : undefined;
}

/** Lowercase letters, digits, dots and dashes, as a batch item's key allows. */
function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9.]+/g, "-");
}

/**
 * The user's list as saved, or null when councils pick their members themselves. Before the list,
 * each provider had one model and effort for councils; those choices become its members.
 */
export function normalizeCouncilMembers(value: unknown): CouncilMemberChoice[] | null {
  const text = (field: unknown) => (typeof field === "string" ? field.trim() : "");
  const choice = (backend: CouncilBackend, raw: Record<string, unknown>): CouncilMemberChoice => ({
    backend,
    model: text(raw.model),
    reasoningEffort: normalizeCouncilEffort(backend, raw.reasoningEffort),
    focus: text(raw.focus).slice(0, MAX_COUNCIL_FOCUS_CHARS),
  });
  if (Array.isArray(value)) {
    const members = value
      .filter((raw): raw is Record<string, unknown> => isCouncilBackend((raw as { backend?: unknown } | null)?.backend))
      .slice(0, MAX_COUNCIL_MEMBERS)
      .map((raw) => choice(raw.backend as CouncilBackend, raw));
    return members.length > 0 ? members : null;
  }
  if (!value || typeof value !== "object") return null;
  const perProvider = value as Partial<Record<CouncilBackend, Record<string, unknown>>>;
  const members = COUNCIL_BACKENDS.map((backend) => choice(backend, perProvider[backend] ?? {}));
  return members.some((member) => member.model || member.reasoningEffort) ? members : null;
}
