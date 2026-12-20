import { QuestServerRefusal, type QuestServerClient } from "./quest-server-client.js";
import { formatHandoffResult, type ThreadHandoffResult } from "./thread-handoff-format.js";

/**
 * `--source-message uN`: the user's message this quest was filed from, by the `id:uN` its
 * source tag showed; the server resolves the ID in the calling session's conversation.
 * `--own-thread`: the quest is its own conversation rather than a side quest of the thread
 * where the message was asked: the leader follows its result up with the user in its own thread.
 */
export interface SourceMessageFlags {
  startedFromUserMessageId?: string;
  ownThread?: true;
}

export function parseSourceMessageFlags(
  option: (name: string) => string | undefined,
  flag: (name: string) => boolean,
): SourceMessageFlags {
  const raw = option("source-message")?.trim();
  if (raw !== undefined && !/^u\d+$/.test(raw)) {
    throw new Error(`--source-message takes a user message ID like u12, not "${raw}"`);
  }
  return {
    ...(raw !== undefined ? { startedFromUserMessageId: raw } : {}),
    ...(flag("own-thread") ? { ownThread: true as const } : {}),
  };
}

/**
 * The requests `quest create --handoff` hands off to the new quest: the ones it names
 * (`--handoff u34`, say the user's confirmation after the request), else the `--source-message`
 * request. Undefined without `--handoff`.
 */
export function parseCreateHandoff(
  args: readonly string[],
  sourceUserMessageId: string | undefined,
): { userMessageIds: string[] } | { error: string } | undefined {
  const index = args.indexOf("--handoff");
  if (index === -1) return undefined;
  const named = args[index + 1];
  if (named !== undefined && HANDOFF_IDS_RE.test(named)) return { userMessageIds: named.split(",") };
  if (sourceUserMessageId) return { userMessageIds: [sourceUserMessageId] };
  return { error: "--handoff hands off the --source-message request, or the requests it names (--handoff u12)." };
}

/** The value `--handoff` may take: user message IDs, comma-separated. */
export const HANDOFF_IDS_RE = /^u\d+(,u\d+)*$/;

/** What the source-message commands need from the running `quest` CLI. */
export interface SourceMessageCli {
  questServer: QuestServerClient;
  sessionId: string | undefined;
  json: boolean;
}

/**
 * Hands the leader's requests off to a quest it just filed or reopened, as `takode thread handoff`
 * does: at once when the quest is already active on its board, else when `takode board set` puts
 * it there (that command's output then says so). Returns whether it did or will. A refused
 * handoff leaves the quest saved: the leader is told how to hand off once the problem is fixed,
 * unless the request was already answered, which no retry changes.
 */
export async function handOffWhenOnBoard(
  cli: SourceMessageCli,
  questId: string,
  userMessageIds: string[],
): Promise<boolean> {
  try {
    if (!cli.sessionId) throw new Error("--handoff needs a Takode leader session");
    const { value } = await cli.questServer.request<ThreadHandoffResult>(
      "POST",
      `/sessions/${encodeURIComponent(cli.sessionId)}/thread/handoff`,
      { questId, userMessageIds, whenOnBoard: true },
      { throwRefusals: true },
    );
    if (!cli.json) console.log(formatHandoffResult({ ...value, questId }));
    return true;
  } catch (e) {
    const answered = e instanceof QuestServerRefusal && e.reason === "answered";
    const retry = answered
      ? ""
      : `; hand off with \`takode thread handoff ${questId} --user ${userMessageIds.join(" ")}\``;
    console.error(`Not handed off: ${(e as Error).message}. ${questId} is saved${retry}.`);
    process.exitCode = 1;
    return false;
  }
}

/**
 * After a quest was filed or edited from the user's message: tell the leader what it is now, a side
 * quest whose result goes back to the thread where the user asked, or its own conversation. When it
 * was just filed as a side quest, also say how to make it its own conversation instead.
 */
export async function reportStartedQuest(cli: SourceMessageCli, questId: string, justFiled: boolean): Promise<void> {
  if (cli.json || !cli.sessionId) return;
  const kind = await cli.questServer.read<{ note: string | null; sideQuest: boolean }>(
    `/sessions/${encodeURIComponent(cli.sessionId)}/started-quests/${encodeURIComponent(questId)}/kind`,
    { allowNotFound: true },
  );
  if (!kind?.note) return;
  const instead =
    justFiled && kind.sideQuest
      ? ` If you will follow its result up with the user in its own thread instead, run \`quest edit ${questId} --own-thread\`.`
      : "";
  console.log(kind.note + instead);
}
