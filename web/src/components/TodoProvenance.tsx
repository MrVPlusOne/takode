import { canUndoTodoStaleFix, describeTodoStaleFix } from "../../shared/todo-stale-fix.js";
import type { TodoActor, TodoAuthorization, TodoItem, TodoMutationProvenance } from "../../shared/todo-types.js";
import { useSdkSessionRow } from "../hooks/useSdkSessionRow.js";
import { timeAgo } from "../utils/quest-helpers.js";
import { SessionInlineLink } from "./SessionInlineLink.js";

/**
 * Who added a to-do and who last changed it, when that was an agent: the session or scheduled
 * workflow, where an added to-do came from, and what authorized the change. The user's own changes
 * stay unmarked. Agents' stale fixes are listed with their reasons and, while the to-do still shows
 * them, an Undo. Renders nothing for a to-do only the user has touched.
 */
export function TodoProvenance({
  item,
  className,
  onNavigate,
  onUndoFix,
  undoBusy,
}: {
  item: TodoItem;
  className?: string;
  onNavigate?: () => void;
  /** Undo the stale fix at this index in `item.staleFixes`. */
  onUndoFix?: (index: number) => void;
  undoBusy?: boolean;
}) {
  const added = byAgent(item.createdBy);
  const fixes = item.staleFixes ?? [];
  // The creating change is also the last one until something else changes the to-do, and a stale
  // fix shows in its own line.
  const changed =
    byAgent(item.lastModifiedBy) &&
    item.lastModifiedBy.at !== item.createdBy.at &&
    !fixes.some((fix) => fix.by.at === item.lastModifiedBy.at);
  if (!added && !changed && !fixes.length) return null;
  return (
    <div className={className} data-testid="todo-provenance">
      {added && (
        <p>
          Added by <ActorName actor={item.createdBy.actor} onNavigate={onNavigate} /> {timeAgo(item.createdBy.at)}
          {item.createdBy.source ? ` · from ${item.createdBy.source}` : ""}
          {authorityText(item.createdBy.authorization)}
        </p>
      )}
      {changed && (
        <p>
          Changed by <ActorName actor={item.lastModifiedBy.actor} onNavigate={onNavigate} />{" "}
          {timeAgo(item.lastModifiedBy.at)}
          {authorityText(item.lastModifiedBy.authorization)}
        </p>
      )}
      {fixes
        .map((fix, index) => ({ fix, index }))
        .reverse()
        .map(({ fix, index }) => (
          <p key={index} data-testid="todo-stale-fix">
            <ActorName actor={fix.by.actor} onNavigate={onNavigate} /> {describeTodoStaleFix(fix)} {timeAgo(fix.by.at)}
            {fix.by.authorization.reason ? `: ${fix.by.authorization.reason}` : ""}
            {onUndoFix && canUndoTodoStaleFix(item, fix) && (
              <>
                {" · "}
                <button
                  type="button"
                  disabled={undoBusy}
                  onClick={() => onUndoFix(index)}
                  className="text-cc-primary hover:underline disabled:opacity-40"
                >
                  Undo
                </button>
              </>
            )}
          </p>
        ))}
    </div>
  );
}

function byAgent(provenance: TodoMutationProvenance): boolean {
  return provenance.actor.kind === "session" || provenance.actor.kind === "workflow";
}

function authorityText(authorization: TodoAuthorization): string {
  switch (authorization.kind) {
    case "direct_message":
      return " · with your approval";
    case "standing_approval":
      return ` · standing approval: ${authorization.standingApproval ?? ""}`;
    case "stale_fix":
      return ` · ${authorization.reason ?? ""}`;
    case "grant":
      return " · under a grant";
    case "proposal_approval":
      return " · you approved its proposal";
    default:
      return "";
  }
}

function ActorName({ actor, onNavigate }: { actor: TodoActor; onNavigate?: () => void }) {
  const session = useSdkSessionRow(actor.sessionId ?? null);
  if (!session) {
    // A session's label is its name, or its number when it has none.
    return <>{actor.label?.replace(/^\d+$/, "#$&") ?? "an agent"}</>;
  }
  return (
    <SessionInlineLink
      sessionId={session.sessionId}
      sessionNum={session.sessionNum}
      className="text-cc-primary hover:underline"
      onNavigate={onNavigate}
    >
      {session.sessionNum != null ? `#${session.sessionNum}` : "session"}
      {session.name ? ` ${session.name}` : ""}
    </SessionInlineLink>
  );
}
