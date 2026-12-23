import type { AttentionTriage } from "../../shared/attention-triage.js";
import {
  attentionPlaceFacts,
  isNotYetPossible,
  orderAttentionPlaces,
  ORDER_SECTION_OF,
  ORDER_SECTION_TITLE,
} from "../../shared/attention-order.js";
import type { YourTurnMark } from "../../shared/your-turn.js";
import type { AssistantPlace } from "./assistant-attention.js";

/**
 * What an item waiting on the user is called in the assistant order, for every place that names it:
 * its row and section in the list, the chip in its thread, its hover card and menus. They used to
 * decide it each on their own, so a thread the user had read stood under To read while its chip said
 * Your turn about an optional step (the user, Dec 22: "these things aren't consistent with each other").
 */

/** Why a place sits where it is, and how loudly a row says it. */
export interface AttentionReason {
  text: string;
  /** What `text` means for someone who never saw it: why it is there, and what clears it. */
  meaning: string;
  /** `urgent` and `blocked` stand out (something is held up); `quiet` names a group of Other. */
  tone: "urgent" | "blocked" | "quiet";
  /**
   * Drawn in the row as this symbol instead of a pill: the words took a third of a sidebar row and
   * only named its group (Jiayi, Dec 22). `none`: the row's place in Other says it. Absent for what
   * is specific or presses: Paused, who is waiting, a time.
   */
  symbol?: "working" | "clock" | "sorting" | "news" | "none";
}

/**
 * The reason a row has beside its step: a stated time or Urgent at the top, what is held up for the
 * blocked ("Paused", "Petru is waiting"), Sorting for a new item whose label is due, and which kind of
 * Other it is (a timed Later says until when, a step that can only be done from a time says from
 * when). Ordinary next steps and results to read need none: their section says it. Each explains
 * itself where the user hovers it, or in the row's menu (the user, Dec 22: never assume a new label is
 * known). "Paused" covers work the board stopped and work the assistant says an agent stopped: they
 * were "Paused" and "Blocking", two names for one thing.
 */
export function attentionReason(place: AssistantPlace, now = Date.now()): AttentionReason | undefined {
  const label = place.label;
  const by = label?.by ? formatBy(label.by, now) : undefined;
  const quiet = (text: string, meaning: string, symbol?: AttentionReason["symbol"]): AttentionReason => ({
    text,
    meaning,
    tone: "quiet",
    ...(symbol ? { symbol } : {}),
  });
  const sorting = quiet(
    "Sorting",
    "Just arrived. The assistant is working out where it belongs, in a minute or two.",
    "sorting",
  );
  if (place.sorting) return sorting;
  switch (place.lane) {
    case "urgent":
      return by
        ? {
            text: `by ${by}`,
            meaning: `Best done by ${by}, which is close. Clears when you deal with it.`,
            tone: "urgent",
          }
        : {
            text: "Urgent",
            meaning: "Marked urgent, or a reminder you set has come due. Clears when you have read it.",
            tone: "urgent",
          };
    case "blocked":
      return !place.paused && label?.waits === "person"
        ? {
            // "Reply owed" read as an unanswered question in this chat (Dec 22): it is someone outside.
            text: `${label.who ?? "Someone"} is waiting`,
            meaning: `${label.who ?? "Someone"}, a person outside Takode, is waiting to hear from you. The step here says what for. Clears when you Dismiss it or say it's done.`,
            tone: "blocked",
          }
        : {
            text: "Paused",
            meaning: "Work has stopped here until you answer. Clears when you answer.",
            tone: "blocked",
          };
    case "arriving":
      return sorting;
    case "optional":
      return quiet("Optional", "You have read this, and nothing is held up. Do it if you like, or Dismiss it.", "none");
    case "scheduled": {
      const from = label?.from ? formatBy(label.from, now) : undefined;
      return quiet(
        from ? `from ${from}` : "Not yet",
        `You can't do this ${from ? `before ${from}` : "yet"}. It comes up by itself shortly before then.`,
      );
    }
    case "later": {
      const until = place.laterUntil ? formatBy(place.laterUntil, now) : undefined;
      return until
        ? quiet(
            `until ${until}`,
            `Put off until ${until}. It comes back by itself then, or when something new arrives.`,
          )
        : quiet("Later", "Put off. It comes back when something new arrives, or when you Bring it back.", "clock");
    }
    case "waiting":
      return quiet(
        "In progress",
        "Agents are still working here, so there is nothing to do yet. It moves up when they finish.",
        "working",
      );
    case "fyi":
      return quiet(
        "FYI",
        "Just so you know: nothing to do or decide. It comes last and made no sound. Clears when you have read it.",
        "news",
      );
    default:
      // A result to read now whose step can only be taken later.
      if (label?.from && isNotYetPossible(label, now)) {
        const from = formatBy(label.from, now);
        return quiet(`from ${from}`, `Read it now if you like; what it asks can't be done before ${from}.`);
      }
      return by ? quiet(`by ${by}`, `Best done by ${by}. It moves to the top when that gets close.`) : undefined;
  }
}

/** A place's state in one word or two: its section's name, or which kind of Other it is. */
export function attentionStateName(place: Pick<AssistantPlace, "lane">): string {
  switch (place.lane) {
    case "optional":
      return "Optional";
    case "scheduled":
      return "Not yet";
    case "later":
      return "Later";
    case "waiting":
      return "In progress";
    case "fyi":
      return "FYI";
    default:
      return ORDER_SECTION_TITLE[ORDER_SECTION_OF[place.lane]];
  }
}

/**
 * What the assistant asks of the user there, in the same words wherever it shows: its label's step,
 * else (none yet, or older than the mark) the mark's note.
 */
export function askText(
  label: AssistantPlace["label"],
  mark: Pick<YourTurnMark, "note" | "setAt"> | undefined,
): string | undefined {
  if (!mark) return label?.step;
  return label && label.at >= mark.setAt ? label.step : mark.note;
}

/** How a Your turn mark reads: the state its thread's row has once its result was read, and the ask. */
export interface YourTurnFace {
  name: string;
  /** What `name` means, when the list explains it. */
  meaning?: string;
  /** Said beside the name: what is held up, or a time. */
  reason?: AttentionReason;
  text: string;
  /** Nothing the user needs to do now, so it reads quieter. */
  quiet: boolean;
  /** Its step waits for the work still running in the thread, so the thread doesn't ask for it yet. */
  waitsForWork?: boolean;
}

/** The mark's face in the assistant order, from the same rules that place its row. */
export function yourTurnFace(mark: YourTurnMark, triage: AttentionTriage | undefined, now = Date.now()): YourTurnFace {
  const facts = attentionPlaceFacts({
    key: "",
    kind: "your-turn",
    since: mark.setAt,
    arrivedAt: mark.setAt,
    ...(triage ? { triage } : {}),
  });
  const ordered = orderAttentionPlaces([facts], now)[0]!;
  const place: AssistantPlace = {
    lane: ordered.lane,
    since: mark.setAt,
    ...(ordered.label ? { label: ordered.label } : {}),
    ...(ordered.lane === "later" && triage?.laterUntil ? { laterUntil: triage.laterUntil } : {}),
    ...(facts.paused ? { paused: true } : {}),
  };
  const reason = attentionReason(place, now);
  return {
    name: attentionStateName(place),
    ...(reason ? { meaning: reason.meaning } : {}),
    ...(reason && !reason.symbol ? { reason } : {}),
    text: askText(place.label, mark) ?? mark.note,
    quiet: ORDER_SECTION_OF[place.lane] === "else",
    ...(place.lane === "waiting" ? { waitsForWork: true } : {}),
  };
}

/** The mark's face with the assistant order off: it is the user's turn, in the assistant's words. */
export function plainYourTurnFace(mark: YourTurnMark): YourTurnFace {
  return { name: "Your turn", text: mark.note, quiet: false };
}

export function formatBy(at: number, now: number): string {
  const date = new Date(at);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  const text = sameDay
    ? date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
  // "Tue 8 PM", not "Tue 8:00 PM": the pill is small.
  return text.replace(":00 ", " ");
}
