import { useState } from "react";
import type { TopicListResponse } from "../../../shared/library-topics.js";
import { topicApi } from "../../api/topics.js";

/**
 * The parts of a leader's topic panel around the topic pages (`TopicView`): recent changes to the
 * topics (each with Undo) and rename suggestions.
 */

/** Renames suggested for topics the user named: nothing changes until accepted. */
export function RenameSuggestions({ data, act }: { data: TopicListResponse; act: (action: Promise<unknown>) => void }) {
  if (data.suggestions.length === 0) return null;
  return (
    <div className="border-b border-cc-border px-4 py-2 text-[13px]" data-testid="topic-suggestions">
      {data.suggestions.map((suggestion) => (
        <div key={suggestion.id} className="py-1">
          <div className="text-cc-fg">
            Rename “{suggestion.topicName}” to “{suggestion.name}”?
          </div>
          {suggestion.reason && <div className="text-cc-muted">{suggestion.reason}</div>}
          <div className="mt-1 flex gap-2">
            <button
              type="button"
              onClick={() => act(topicApi.answerSuggestion(suggestion.id, true))}
              className="rounded-md bg-cc-primary px-2.5 py-1 text-white"
            >
              Accept
            </button>
            <button
              type="button"
              onClick={() => act(topicApi.answerSuggestion(suggestion.id, false))}
              className="rounded-md px-2.5 py-1 text-cc-muted hover:bg-cc-hover"
            >
              Dismiss
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Recent changes to the topics (mostly a Scribe's tidying), folded into one line so they don't
 * crowd the list: Show lists them with Undo, Dismiss puts them away. The server drops undone ones
 * and those older than a day.
 */
export function ChangeList({ data, act }: { data: TopicListResponse; act: (action: Promise<unknown>) => void }) {
  const [open, setOpen] = useState(false);
  const changes = data.changes;
  if (changes.length === 0) return null;
  return (
    <div className="border-b border-cc-border px-4 py-1.5 text-[13px]" data-testid="topic-changes">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="min-w-0 flex-1 truncate text-left text-cc-muted hover:text-cc-fg"
        >
          {open ? "▾" : "›"} {changes.length === 1 ? "1 recent change" : `${changes.length} recent changes`} to topics
        </button>
        <button
          type="button"
          onClick={() => act(topicApi.dismissChanges(changes.map((change) => change.id)))}
          className="shrink-0 text-cc-muted hover:text-cc-fg"
          title="Keep these changes and stop showing them"
        >
          Dismiss
        </button>
      </div>
      {open &&
        changes.map((change) => (
          <div key={change.id} className="flex items-center gap-2 py-0.5 pl-3.5">
            <span className="min-w-0 flex-1 truncate text-cc-fg">{change.text}</span>
            <button
              type="button"
              onClick={() => act(topicApi.undo(change.id))}
              className="shrink-0 text-cc-primary hover:underline"
            >
              Undo
            </button>
          </div>
        ))}
    </div>
  );
}
