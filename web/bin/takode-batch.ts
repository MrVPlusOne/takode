import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  type BatchItemView,
  type BatchView,
  FINISHED_ITEM_STATES,
  batchWakeText,
  itemWaitLabel,
  parseBatchWake,
} from "../shared/batches.js";
import { parseDuration } from "../server/timer-parse.js";
import { apiGet, apiPost, err, formatInlineText, parseFlags, readOptionTextFile } from "./takode-core.js";

export const BATCH_HELP = `Usage: takode batch <create|list|show|add|send|retry|mark|cancel|release|wake|close|budget> ...

A batch runs many similar one-off pieces of a quest (per-item reviews, rewrites, designs, builds)
as light sessions under the quest's owner. Takode starts them as the batch's concurrency and pool
allow, sends each finished item's report straight to the owner, and keeps a manifest. Items use no
worker slots and never wake the leader; the owner merges or uses each result.

  create q-N --name <name> --items <file|-> [--preamble <file>] [--backend claude|codex|antigravity]
         [--model <m>] [--effort <e>] [--worktree | --cwd <dir>] [--pool <pool>] [--concurrency N]
         [--wake done|each|<N>] [--deadline <duration>] [--pilot N] [--json]
      The quest's owner (within the budget its leader set) or the owner's leader starts a batch.
      --items: JSON lines (or one JSON array) of {"key", "brief" or "briefFile", "backend"?,
      "model"?, "effort"?}; a briefFile is read relative to the items file. --preamble is put
      before every brief. --worktree gives each item its own worktree and branch off the owner's
      branch (as it is when each item starts); otherwise give items a folder with --cwd. Items run
      on the owner's machine, with the permission mode of the owner's leader; a prompt or question
      one raises goes to that leader. --pool names a lease pool each
      running item holds a slot of (size it with takode lease configure). --wake done (default)
      sends the reports once, when all have finished; --wake each sends them as items finish; a
      number sends each of the first N, then the rest once. Blocked items, ones whose report does
      not say how they ended, and 3 failures in a row reach the owner at once in every mode. When
      the --deadline passes with items unfinished, the owner hears and the mode becomes each.
      --pilot N starts only the first N items; their reports come as soon as they have finished,
      and the rest wait until you check them and run release (or cancel and re-add items whose
      briefs need fixing).
  list [q-N] [--all] [--json]                 Open batches (--all: closed ones too) and their progress.
  show <batch> [--item <key>] [--json]        Items with state, session and report start; --item: all of one.
  add <batch> --items <file|->                More items for an open batch.
  send <batch> <keys|all|failed> --message <text> | --message-file <file|->
      Send finished items more in their own conversation (a next round, an answer to a Blocked
      report); rounds start as the batch's concurrency and pool allow.
  retry <batch> <keys|all|failed>             Start failed, blocked or cancelled items over in new sessions;
                                              earlier attempts stay in show --item.
  mark <batch> <keys|all> merged|rejected [--discard]
      Record what you did with finished items; this archives them. Refused while an item's worktree
      has uncommitted files, or cannot be checked, unless --discard throws them away.
  cancel <batch> <keys|all>                   Stop queued or running items.
  release <batch>                             Start the items waiting behind a --pilot.
  wake <batch> done|each|<N>                  Change when the owner hears, at any time (N: each of the next N,
                                              then once at the end).
  close <batch>                               Stop what still runs and archive every item (items with
                                              uncommitted work are only stopped, and named).
  budget q-N [--items N --concurrency N]      Leaders: let the quest's owner start batches itself, up to
                                              N items in total and N running at once. Without flags: show it.

<batch> is a batch ID (bt-...) or an open batch's name. <keys> is a comma-separated list of item keys.
`;

/** Options that take a value; anything else starting with -- is a switch. */
const VALUE_FLAGS = new Set([
  "name",
  "items",
  "preamble",
  "backend",
  "model",
  "effort",
  "cwd",
  "pool",
  "concurrency",
  "wake",
  "deadline",
  "pilot",
  "item",
  "message",
  "message-file",
  "owner",
]);

export async function handleBatch(base: string, args: string[]): Promise<void> {
  const [subcommand = "list", ...rest] = args;
  const flags = parseFlags(rest);
  const positionals = positionalArgs(rest);
  const json = flags.json === true;
  const print = (value: unknown, text: () => void) => (json ? console.log(JSON.stringify(value, null, 2)) : text());

  switch (subcommand) {
    case "create": {
      const questId = positionals[0] ?? err("Usage: takode batch create q-N --name <name> --items <file|->");
      const name = stringFlag(flags, "name") ?? err("--name is required");
      const itemsPath = stringFlag(flags, "items") ?? err("--items is required");
      const deadline = stringFlag(flags, "deadline");
      const body = {
        questId,
        name,
        items: await readItems(itemsPath),
        ...(stringFlag(flags, "preamble")
          ? { preamble: await readOptionTextFile(stringFlag(flags, "preamble")!, "--preamble") }
          : {}),
        ...optionalStrings(flags, ["backend", "model", "effort", "pool", "owner"]),
        ...(flags.worktree === true ? { worktree: true } : {}),
        ...(stringFlag(flags, "cwd") ? { cwd: resolve(stringFlag(flags, "cwd")!) } : {}),
        ...(stringFlag(flags, "concurrency") ? { concurrency: Number(stringFlag(flags, "concurrency")) } : {}),
        ...(stringFlag(flags, "wake") ? { wake: stringFlag(flags, "wake") } : {}),
        ...(deadline ? { deadlineMs: durationMs(deadline) } : {}),
        ...(stringFlag(flags, "pilot") ? { pilot: Number(stringFlag(flags, "pilot")) } : {}),
      };
      const { batch } = (await apiPost(base, "/takode/batches", body)) as { batch: BatchView };
      print(batch, () => {
        console.log(`Started batch ${batch.name} (${batch.id}) on ${batch.questId} for #${batch.ownerNum}.`);
        console.log(
          `${batch.progressText}; up to ${batch.concurrency} at once${batch.pool ? ` in pool ${batch.pool}` : ""}.`,
        );
        console.log(
          `The owner hears ${batchWakeText(batch.wake)}; Blocked items and failures in a row at once. Change it with \`takode batch wake ${batch.id} each|done|<N>\`.`,
        );
        if (batch.pilotKeys) {
          console.log(
            `Pilot: only ${batch.pilotKeys.join(", ")} start${batch.pilotKeys.length === 1 ? "s" : ""}; check their reports, then \`takode batch release ${batch.id}\` starts the rest.`,
          );
        }
      });
      return;
    }
    case "list": {
      const questId = positionals[0];
      const query = new URLSearchParams({ ...(questId ? { questId } : {}), ...(flags.all ? { all: "1" } : {}) });
      const { batches } = (await apiGet(base, `/batches?${query}`)) as { batches: BatchView[] };
      print(batches, () => {
        if (batches.length === 0) return console.log(questId ? `No open batches on ${questId}.` : "No open batches.");
        for (const batch of batches) {
          const closed = batch.closedAt
            ? ` (closed${batch.kept ? `, ${batch.kept} kept with uncommitted work` : ""})`
            : "";
          console.log(`${batch.id}  ${batch.name}  ${batch.questId}  owner #${batch.ownerNum}${closed}`);
          console.log(`  ${batch.progressText}`);
        }
      });
      return;
    }
    case "show": {
      const ref = positionals[0] ?? err("Usage: takode batch show <batch> [--item <key>]");
      const { batch } = (await apiGet(base, `/batches/${encodeURIComponent(ref)}`)) as { batch: BatchView };
      const key = stringFlag(flags, "item");
      if (key) {
        const item = batch.items.find((candidate) => candidate.key === key) ?? err(`No item ${key} in ${batch.name}`);
        print(item, () => printItemDetail(batch, item));
        return json ? undefined : noteRead(base, batch, [item]);
      }
      print(batch, () => printBatch(batch));
      // The list shows a report's first line: all of a short one.
      return json ? undefined : noteRead(base, batch, batch.items.filter(shownWhole));
    }
    case "add": {
      const ref = positionals[0] ?? err("Usage: takode batch add <batch> --items <file|->");
      const itemsPath = stringFlag(flags, "items") ?? err("--items is required");
      const { batch } = (await apiPost(base, `/takode/batches/${encodeURIComponent(ref)}/items`, {
        items: await readItems(itemsPath),
      })) as { batch: BatchView };
      return print(batch, () => console.log(`${batch.name}: ${batch.progressText}`));
    }
    case "send": {
      const [ref, keys] = positionals;
      if (!ref || !keys)
        err("Usage: takode batch send <batch> <keys|all|failed> --message <text> | --message-file <file|->");
      const message =
        stringFlag(flags, "message") ??
        (stringFlag(flags, "message-file")
          ? await readOptionTextFile(stringFlag(flags, "message-file")!, "--message-file")
          : undefined) ??
        err("--message or --message-file is required");
      const result = await apiPost(base, `/takode/batches/${encodeURIComponent(ref!)}/send`, {
        keys: parseKeys(keys!),
        message,
      });
      return print(result, () => console.log(`Sent to ${(result as { items: string[] }).items.join(", ")}.`));
    }
    case "retry":
    case "cancel": {
      const [ref, keys] = positionals;
      if (!ref || !keys)
        err(`Usage: takode batch ${subcommand} <batch> <keys|all${subcommand === "retry" ? "|failed" : ""}>`);
      const result = (await apiPost(base, `/takode/batches/${encodeURIComponent(ref!)}/${subcommand}`, {
        keys: parseKeys(keys!),
      })) as { items: string[] };
      const verb = subcommand === "retry" ? "Starting over" : "Cancelled";
      return print(result, () =>
        console.log(result.items.length ? `${verb}: ${result.items.join(", ")}.` : "Nothing to do."),
      );
    }
    case "mark": {
      const [ref, keys, decision] = positionals;
      if (!ref || !keys || (decision !== "merged" && decision !== "rejected")) {
        err("Usage: takode batch mark <batch> <keys|all> merged|rejected [--discard]");
      }
      const result = (await apiPost(base, `/takode/batches/${encodeURIComponent(ref!)}/mark`, {
        keys: parseKeys(keys!),
        decision,
        ...(flags.discard === true ? { discard: true } : {}),
      })) as { items: string[] };
      return print(result, () => console.log(`Marked ${decision}, archived: ${result.items.join(", ")}.`));
    }
    case "wake": {
      const [ref, mode] = positionals;
      const wake = parseBatchWake(mode);
      if (!ref || !wake) err("Usage: takode batch wake <batch> done|each|<N>");
      const { batch } = (await apiPost(base, `/takode/batches/${encodeURIComponent(ref!)}/wake`, { wake })) as {
        batch: BatchView;
      };
      return print(batch, () => console.log(`${batch.name}: the owner now hears ${batchWakeText(batch.wake)}.`));
    }
    case "release": {
      const ref = positionals[0] ?? err("Usage: takode batch release <batch>");
      const { batch } = (await apiPost(base, `/takode/batches/${encodeURIComponent(ref)}/release`, {})) as {
        batch: BatchView;
      };
      return print(batch, () => console.log(`Released ${batch.name}: ${batch.progressText}.`));
    }
    case "close": {
      const ref = positionals[0] ?? err("Usage: takode batch close <batch>");
      const { batch } = (await apiPost(base, `/takode/batches/${encodeURIComponent(ref)}/close`, {})) as {
        batch: BatchView;
      };
      return print(batch, () => {
        console.log(`Closed ${batch.name}: ${batch.progressText}.`);
        for (const item of batch.items.filter((entry) => entry.sessionId && !entry.archived)) {
          console.log(
            `  kept ${item.key}${item.sessionNum != null ? ` (#${item.sessionNum})` : ""}: ${item.note ?? "not archived"}`,
          );
        }
      });
    }
    case "budget": {
      const questId = positionals[0] ?? err("Usage: takode batch budget q-N [--items N --concurrency N]");
      const items = stringFlag(flags, "items");
      const concurrency = stringFlag(flags, "concurrency");
      if (items === undefined && concurrency === undefined) {
        const { budget } = (await apiGet(base, `/takode/batch-budgets/${encodeURIComponent(questId)}`)) as {
          budget: { maxItems: number; maxConcurrency: number } | null;
        };
        return print(budget, () =>
          console.log(
            budget
              ? `${questId}: its owner may start batches of up to ${budget.maxItems} items in total, ${budget.maxConcurrency} at once.`
              : `${questId}: no budget; only the owner's leader can start batches.`,
          ),
        );
      }
      if (items === undefined || concurrency === undefined) err("Give both --items and --concurrency");
      const { budget } = (await apiPost(base, `/takode/batch-budgets/${encodeURIComponent(questId)}`, {
        maxItems: Number(items),
        maxConcurrency: Number(concurrency),
      })) as { budget: { maxItems: number; maxConcurrency: number } };
      return print(budget, () =>
        console.log(
          `${questId}: its owner may now start batches of up to ${budget.maxItems} items in total, ${budget.maxConcurrency} at once.`,
        ),
      );
    }
    default:
      console.log(BATCH_HELP);
      if (subcommand !== "help") process.exitCode = 1;
  }
}

/** Arguments that are neither options nor the values of options. */
function positionalArgs(args: string[]): string[] {
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg.startsWith("--")) {
      if (VALUE_FLAGS.has(arg.slice(2)) && index + 1 < args.length) index += 1;
      continue;
    }
    positionals.push(arg);
  }
  return positionals;
}

function stringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const value = flags[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") err(`--${name} needs a value`);
  return value;
}

function optionalStrings(flags: Record<string, string | boolean>, names: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = stringFlag(flags, name);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

function parseKeys(raw: string): string[] | "all" | "failed" {
  if (raw === "all" || raw === "failed") return raw;
  return raw
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
}

function durationMs(spec: string): number {
  try {
    return parseDuration(spec);
  } catch (error) {
    err(`Invalid --deadline: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Items from JSON lines or a JSON array; `briefFile` paths are read relative to the file. */
async function readItems(pathOrDash: string): Promise<Record<string, unknown>[]> {
  const text = await readOptionTextFile(pathOrDash, "--items");
  const folder = pathOrDash === "-" ? process.cwd() : dirname(resolve(pathOrDash));
  let entries: unknown[];
  const trimmed = text.trim();
  try {
    entries = trimmed.startsWith("[")
      ? (JSON.parse(trimmed) as unknown[])
      : trimmed
          .split("\n")
          .filter((line) => line.trim())
          .map((line) => JSON.parse(line));
  } catch (error) {
    err(`--items must be JSON lines or a JSON array: ${error instanceof Error ? error.message : String(error)}`);
  }
  return Promise.all(
    entries.map(async (entry, index) => {
      if (!entry || typeof entry !== "object") err(`Item ${index + 1} is not a JSON object`);
      const { briefFile, ...item } = entry as Record<string, unknown>;
      if (typeof briefFile === "string" && item.brief === undefined) {
        try {
          item.brief = await readFile(resolve(folder, briefFile), "utf-8");
        } catch (error) {
          err(`Cannot read the brief of item ${String(item.key)} from ${briefFile}: ${String(error)}`);
        }
      }
      return item;
    }),
  );
}

/**
 * Tell the server which finished items' whole reports this session has now seen, so its owner is
 * not sent them again. Not for `--json`: a script that polls a batch has not read its reports.
 */
async function noteRead(base: string, batch: BatchView, items: BatchItemView[]): Promise<void> {
  const keys = items.filter((item) => FINISHED_ITEM_STATES.has(item.state)).map((item) => item.key);
  if (keys.length === 0 || !process.env.COMPANION_SESSION_ID) return;
  await apiPost(base, `/takode/batches/${batch.id}/read`, { keys });
}

/** Whether `printBatch` shows all of the item's report. */
function shownWhole(item: BatchItemView): boolean {
  const report = item.report?.trim();
  return !!report && !report.includes("\n") && item.reportHead === report;
}

function printBatch(batch: BatchView): void {
  const closed = batch.closedAt ? ", closed" : batch.orphanedAt ? ", its owner was archived: nothing new starts" : "";
  console.log(`${batch.name} (${batch.id}) on ${batch.questId}, owner #${batch.ownerNum}${closed}`);
  console.log(
    `${batch.progressText}. Up to ${batch.concurrency} at once${batch.pool ? ` in pool ${batch.pool}` : ""}; the owner hears ${batchWakeText(batch.wake)}${
      batch.deadline ? `, deadline ${new Date(batch.deadline).toLocaleString()}` : ""
    }.`,
  );
  if (batch.pilotKeys && !batch.pilotReleased) {
    console.log(`Pilot: ${batch.pilotKeys.join(", ")}; the other items wait for \`takode batch release ${batch.id}\`.`);
  }
  for (const item of batch.items) {
    const session = item.sessionNum != null ? ` #${item.sessionNum}` : "";
    const decision = item.decision ? ` (${item.decision})` : "";
    const ran = item.startedAt ? ` ${formatMinutes((item.endedAt ?? Date.now()) - item.startedAt)}` : "";
    const commit = item.commit ? ` ${item.commit.slice(0, 10)}` : "";
    console.log(`  ${item.key}  ${item.state}${decision}${session}${ran}${commit}`);
    const waiting = itemWaitLabel(item, batch);
    if (waiting) console.log(`    ${waiting}`);
    if (item.note) console.log(`    note: ${formatInlineText(item.note)}`);
    if (item.reportHead) console.log(`    ${formatInlineText(item.reportHead.split("\n")[0] ?? "")}`);
  }
}

function printItemDetail(batch: BatchView, item: BatchItemView): void {
  console.log(`${batch.name} / ${item.key}: ${item.state}${item.decision ? ` (${item.decision})` : ""}`);
  console.log(`Batch: ${batch.progressText}`);
  if (item.sessionNum != null) console.log(`Session: #${item.sessionNum}${item.archived ? " (archived)" : ""}`);
  if (item.branch) {
    const kept = item.archived ? ` (archived: its commits are kept under refs/companion/archived/${item.branch})` : "";
    console.log(`Branch: ${item.branch}${item.commit ? ` at ${item.commit}` : ""}${kept}`);
  }
  if (item.uncommitted) console.log(`Uncommitted files left: ${item.uncommitted}`);
  if (item.transcript) console.log(`Transcript: ${item.transcript}`);
  if (item.note) console.log(`Note: ${item.note}`);
  console.log(`\nBrief:\n${item.brief ?? ""}`);
  console.log(`\nReport:\n${item.report ?? "(none yet)"}`);
  for (const attempt of item.attempts ?? []) {
    const session = attempt.sessionNum != null ? ` #${attempt.sessionNum}` : "";
    console.log(`\nAttempt ${attempt.attempt}: ${attempt.state}${session}${attempt.note ? ` (${attempt.note})` : ""}`);
    if (attempt.commit) console.log(`Commit: ${attempt.commit}${attempt.branch ? ` (branch ${attempt.branch})` : ""}`);
    if (attempt.transcript) console.log(`Transcript: ${attempt.transcript}`);
    if (attempt.report) console.log(attempt.report);
  }
}

function formatMinutes(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}
