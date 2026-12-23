import { useEffect, useRef, useState } from "react";
import { api, type BackendModelInfo } from "../api.js";
import {
  COUNCIL_FOCUSES,
  type CouncilMemberChoice,
  type CouncilMembersView,
  councilModelName,
  MAX_COUNCIL_FOCUS_CHARS,
  MAX_COUNCIL_MEMBERS,
  MIN_COUNCIL_MEMBERS,
} from "../../shared/council-members.js";
import { COUNCIL_BACKEND_LABELS, COUNCIL_BACKENDS, type CouncilBackend } from "../../shared/council.js";
import { DEFAULT_ANTIGRAVITY_MODEL } from "../../shared/backend-defaults.js";
import {
  getAntigravityReasoningEffortOptions,
  getClaudeReasoningEffortOptions,
  getCodexReasoningEffortOptions,
  type ModeOption,
} from "../utils/backends.js";
import { type BackendModelLists, defaultsInputClass, modelOptions } from "./session-defaults-fields.js";

/** An agent or another browser may change the list, and the Settings page has no session socket to hear of it. */
const POLL_MS = 5_000;

/** Value of the focus dropdown for a focus in the user's own words. */
const OWN_FOCUS = "own";

/**
 * Who takes part in AI councils: one row per member with its model (of any provider), effort and
 * focus, which say what they are without column titles. The first member also merges. Every change saves at once.
 */
export function SettingsCouncilSection({ isActive = true }: { isActive?: boolean }) {
  const [view, setView] = useState<CouncilMembersView | null>(null);
  const [models, setModels] = useState<BackendModelLists>({ claude: [], codex: [], antigravity: [] });
  const [error, setError] = useState("");
  /** Counts saves, so a list read before one does not replace what it saved. */
  const saves = useRef(0);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    const load = async () => {
      const before = saves.current;
      const next = await api.getCouncilMembers();
      if (!cancelled && saves.current === before) setView(next);
    };
    load().catch((err: Error) => !cancelled && setError(err.message));
    const poll = setInterval(() => {
      if (document.visibilityState !== "hidden") load().catch(() => {}); // Asked again soon.
    }, POLL_MS);
    for (const backend of COUNCIL_BACKENDS) {
      api
        .getBackendModels(backend)
        .then((list: BackendModelInfo[]) => !cancelled && setModels((current) => ({ ...current, [backend]: list })))
        .catch(() => {}); // The dropdowns fall back to the built-in lists.
    }
    return () => {
      cancelled = true;
      clearInterval(poll);
    };
  }, [isActive]);

  if (!view) return error ? <p className="text-xs text-cc-error">{error}</p> : null;
  const { members, custom, installed } = view;

  async function save(next: CouncilMemberChoice[] | null) {
    setError("");
    saves.current += 1;
    try {
      setView(await api.setCouncilMembers(next));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      saves.current += 1;
    }
  }
  const change = (index: number, patch: Partial<CouncilMemberChoice>) =>
    void save(members.map((member, other) => (other === index ? { ...member, ...patch } : member)));

  return (
    <div className="@container space-y-3">
      <ul className="space-y-4 @xl:space-y-2">
        {members.map((member, index) => (
          // By place: a member's key follows from its model and focus, so it changes while they are edited.
          <li key={index}>
            <MemberRow
              number={index + 1}
              member={member}
              models={models}
              installed={installed}
              onChange={(patch) => change(index, patch)}
              onRemove={
                members.length > MIN_COUNCIL_MEMBERS
                  ? () => void save(members.filter((_, other) => other !== index))
                  : undefined
              }
              onMoveUp={
                index > 0
                  ? () => {
                      const next = [...members];
                      next.splice(index - 1, 2, members[index]!, members[index - 1]!);
                      void save(next);
                    }
                  : undefined
              }
            />
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        {members.length < MAX_COUNCIL_MEMBERS && (
          <button
            type="button"
            data-testid="settings-council-add"
            className={BUTTON}
            onClick={() => {
              const { backend, model, reasoningEffort } = members.at(-1)!;
              void save([...members, { backend, model, reasoningEffort, focus: "" }]);
            }}
          >
            Add member
          </button>
        )}
        {custom && (
          <button type="button" data-testid="settings-council-reset" className={BUTTON} onClick={() => void save(null)}>
            Reset to default
          </button>
        )}
      </div>
      {error && <p className="rounded-lg bg-cc-error/10 px-3 py-2 text-xs text-cc-error">{error}</p>}
    </div>
  );
}

const ROW = "grid grid-cols-2 gap-2 @xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_5.5rem]";
const BUTTON =
  "px-3 py-2 rounded-lg text-sm font-medium bg-cc-hover text-cc-fg hover:bg-cc-active transition-colors cursor-pointer";
const ICON_BUTTON =
  "flex h-9 w-9 items-center justify-center rounded-lg text-base text-cc-muted hover:bg-cc-hover hover:text-cc-fg cursor-pointer disabled:invisible";

function MemberRow({
  number,
  member,
  models,
  installed,
  onChange,
  onRemove,
  onMoveUp,
}: {
  number: number;
  member: CouncilMembersView["members"][number];
  models: BackendModelLists;
  installed: readonly CouncilBackend[];
  onChange: (patch: Partial<CouncilMemberChoice>) => void;
  onRemove?: () => void;
  onMoveUp?: () => void;
}) {
  const label = `Member ${number}`;
  const preset = COUNCIL_FOCUSES.some(({ id }) => id === member.focus);
  const [ownFocus, setOwnFocus] = useState<string | null>(null);
  const ownShown = ownFocus !== null || (member.focus !== "" && !preset);
  const providers = COUNCIL_BACKENDS.filter((backend) => installed.includes(backend) || backend === member.backend);

  return (
    <div className="space-y-2">
      <div className={ROW}>
        <select
          data-testid="settings-council-model"
          aria-label={`${label} model`}
          value={`${member.backend}:${member.model}`}
          onChange={(event) => {
            const [backend, ...model] = event.target.value.split(":");
            const next = { backend: backend as CouncilBackend, model: model.join(":") };
            const efforts = effortOptions(next.backend, next.model, models).map(({ value }) => value);
            onChange({ ...next, ...(efforts.includes(member.reasoningEffort) ? {} : { reasoningEffort: "" }) });
          }}
          className={`${defaultsInputClass} col-span-2 @xl:col-span-1`}
        >
          {providers.map((backend) => (
            <optgroup
              key={backend}
              label={`${COUNCIL_BACKEND_LABELS[backend]}${installed.includes(backend) ? "" : " (not set up on this machine)"}`}
            >
              {modelOptions(backend, models[backend], backend === member.backend ? member.model : "").map(
                ({ value, label: name }) => (
                  <option key={value} value={`${backend}:${value}`}>
                    {!value
                      ? `${COUNCIL_BACKEND_LABELS[backend]}: same as workers`
                      : name === value
                        ? councilModelName(value)
                        : name}
                  </option>
                ),
              )}
            </optgroup>
          ))}
        </select>
        <select
          data-testid="settings-council-effort"
          aria-label={`${label} reasoning effort`}
          value={member.reasoningEffort}
          onChange={(event) => onChange({ reasoningEffort: event.target.value })}
          className={defaultsInputClass}
        >
          {effortOptions(member.backend, member.model, models, member.reasoningEffort).map((option) => (
            <option key={option.value} value={option.value}>
              {option.value ? `${option.label} effort` : "Same effort as workers"}
            </option>
          ))}
        </select>
        <select
          data-testid="settings-council-focus"
          aria-label={`${label} focus`}
          value={ownShown ? OWN_FOCUS : member.focus}
          onChange={(event) => {
            const focus = event.target.value;
            setOwnFocus(focus === OWN_FOCUS ? "" : null);
            if (focus !== OWN_FOCUS) onChange({ focus });
          }}
          className={defaultsInputClass}
        >
          <option value="">No focus</option>
          {COUNCIL_FOCUSES.map(({ id, label: name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
          <option value={OWN_FOCUS}>Your own words</option>
        </select>
        {/* Above the member's fields on a phone, where it also says which member they belong to. */}
        <div className="order-first col-span-2 flex items-center justify-end text-xs text-cc-muted @xl:order-none @xl:col-span-1">
          <span className="mr-auto @xl:hidden">{label}</span>
          {onMoveUp ? (
            <button
              type="button"
              data-testid="settings-council-move-up"
              aria-label={`Move ${label.toLowerCase()} up`}
              onClick={onMoveUp}
              className={ICON_BUTTON}
            >
              ↑
            </button>
          ) : (
            <span title="Writes one answer from everyone's final answers">Merges</span>
          )}
          <button
            type="button"
            data-testid="settings-council-remove"
            aria-label={`Remove ${label.toLowerCase()}`}
            onClick={onRemove}
            disabled={!onRemove}
            className={ICON_BUTTON}
          >
            ×
          </button>
        </div>
      </div>
      {ownShown && (
        <input
          data-testid="settings-council-own-focus"
          aria-label={`${label} focus in your own words`}
          value={ownFocus ?? member.focus}
          maxLength={MAX_COUNCIL_FOCUS_CHARS}
          placeholder="What this member should pay most attention to, such as: cost and what it takes to run"
          onChange={(event) => setOwnFocus(event.target.value)}
          onBlur={() => {
            if (ownFocus === null) return;
            setOwnFocus(null);
            if (ownFocus.trim() !== member.focus) onChange({ focus: ownFocus.trim() });
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
          }}
          className={defaultsInputClass}
        />
      )}
    </div>
  );
}

function effortOptions(
  backend: CouncilBackend,
  model: string,
  models: BackendModelLists,
  current = "",
): Pick<ModeOption, "value" | "label">[] {
  const options = modelOptions(backend, models[backend], model);
  if (backend === "claude") {
    const efforts = getClaudeReasoningEffortOptions(options.find(({ value }) => value === model));
    return efforts.length > 0 ? efforts : [{ value: "", label: "" }];
  }
  if (backend === "antigravity") {
    return getAntigravityReasoningEffortOptions(options, model || DEFAULT_ANTIGRAVITY_MODEL, current);
  }
  return getCodexReasoningEffortOptions({ modelOptions: options, model, currentEffort: current });
}
