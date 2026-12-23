import { describeDoneSteps, describeMissingSteps, TIMER_EVENT_FORMS } from "../shared/timer-events.js";
import {
  apiDelete,
  apiGet,
  apiPost,
  err,
  formatInlineText,
  formatTimestampCompact,
  getCallerSessionId,
  parseFlags,
  readOptionTextFile,
  printTimerRows,
  formatTimerNextFire,
  TIMER_CREATE_GUIDANCE,
  type SessionTimerDetail,
} from "./takode-core.js";
import { normalizeThreadTarget } from "../shared/thread-routing.js";

export async function handleRefreshBranch(base: string, args: string[]): Promise<void> {
  const sessionRef = args[0];
  if (!sessionRef) err("Usage: takode refresh-branch <session> [--json]");

  const flags = parseFlags(args.slice(1));
  const jsonMode = flags.json === true;

  const result = (await apiPost(base, `/sessions/${encodeURIComponent(sessionRef)}/refresh-branch`)) as {
    ok: boolean;
    gitBranch: string | null;
    gitDefaultBranch: string | null;
    diffBaseBranch: string | null;
    gitAhead: number;
    gitBehind: number;
  };

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`Branch: ${result.gitBranch || "(unknown)"}`);
  if (result.gitDefaultBranch) console.log(`Default: ${result.gitDefaultBranch}`);
  if (result.diffBaseBranch) console.log(`Diff Base: ${result.diffBaseBranch}`);
  const ahead = result.gitAhead ? `${result.gitAhead}↑` : "";
  const behind = result.gitBehind ? `${result.gitBehind}↓` : "";
  const delta = [ahead, behind].filter(Boolean).join(" ");
  if (delta) console.log(`Status: ${delta}`);
}

export async function handleBranch(base: string, args: string[]): Promise<void> {
  const subcommand = args[0] || "status";
  const subArgs = args.slice(1);

  switch (subcommand) {
    case "status": {
      const flags = parseFlags(subArgs);
      const jsonMode = flags.json === true;

      const result = (await apiGet(base, `/sessions/self/branch/status`)) as {
        ok: boolean;
        gitBranch: string | null;
        diffBaseBranch: string | null;
        gitDefaultBranch: string | null;
        gitHeadSha: string | null;
        gitAhead: number;
        gitBehind: number;
        totalLinesAdded: number;
        totalLinesRemoved: number;
        isWorktree: boolean;
      };

      if (jsonMode) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }

      console.log(`Branch Info:`);
      console.log(`  Current branch: ${result.gitBranch || "(unknown)"}`);
      console.log(`  Base branch:    ${result.diffBaseBranch || "(default)"}`);
      if (result.gitDefaultBranch) console.log(`  Default branch: ${result.gitDefaultBranch}`);
      if (result.gitHeadSha) console.log(`  HEAD SHA:       ${result.gitHeadSha.slice(0, 8)}`);
      const ahead = result.gitAhead || 0;
      const behind = result.gitBehind || 0;
      console.log(`  Ahead:          ${ahead}`);
      console.log(`  Behind:         ${behind}`);
      if (result.totalLinesAdded || result.totalLinesRemoved) {
        console.log(`  Lines added:    +${result.totalLinesAdded || 0}`);
        console.log(`  Lines removed:  -${result.totalLinesRemoved || 0}`);
      }
      if (result.isWorktree) console.log(`  Worktree:       yes`);
      break;
    }
    case "set-base": {
      const branch = subArgs[0];
      if (!branch) err("Usage: takode branch set-base <branch> [--json]");
      const flags = parseFlags(subArgs.slice(1));
      const jsonMode = flags.json === true;

      const result = (await apiPost(base, `/sessions/self/branch/set-base`, { branch })) as {
        ok: boolean;
        diffBaseBranch: string | null;
        gitBranch: string | null;
        gitAhead: number;
        gitBehind: number;
      };

      if (jsonMode) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`Base branch set to: ${result.diffBaseBranch || "(default)"}`);
      const ahead = result.gitAhead ? `${result.gitAhead}↑` : "";
      const behind = result.gitBehind ? `${result.gitBehind}↓` : "";
      const delta = [ahead, behind].filter(Boolean).join(" ");
      if (delta) console.log(`Status: ${delta}`);
      break;
    }
    default:
      err(`Unknown branch subcommand: ${subcommand}. Use 'status' or 'set-base'.`);
  }
}

// ─── Scan handler ────────────────────────────────────────────────────────────

export async function handleTimer(base: string, args: string[]): Promise<void> {
  const sub = args[0];
  const sessionId = getCallerSessionId();

  switch (sub) {
    case "create": {
      // Parse: takode timer create "Check build health" --desc "Inspect the latest failing shard." --in 30m
      //        takode timer create "Deploy reminder" --at 3pm
      //        takode timer create "Refresh context" --every 10m
      const title = args[1];
      if (!title) {
        err(
          "Usage: takode timer create <title> [--desc <description> | --desc-file <path|->] [--thread main|q-N] --in|--at|--every <spec>|--when <event> [--check <command> [--host <machine>]] [--remind-after <time>]",
        );
      }

      const body: Record<string, string | string[]> = { title };
      const when: string[] = [];
      let descriptionFile: string | undefined;
      for (let i = 2; i < args.length; i++) {
        if (args[i] === "--in" && args[i + 1]) {
          body.in = args[++i];
        } else if (args[i] === "--at" && args[i + 1]) {
          body.at = args[++i];
        } else if (args[i] === "--every" && args[i + 1]) {
          body.every = args[++i];
        } else if ((args[i] === "--desc" || args[i] === "--description") && args[i + 1]) {
          body.description = args[++i];
        } else if (args[i] === "--desc-file") {
          const value = args[++i];
          if (!value || value.startsWith("--")) err("--desc-file requires a path or '-' for stdin.");
          descriptionFile = value;
        } else if (args[i] === "--check") {
          const value = args[++i];
          if (!value) err("--check requires a command, e.g. --check 'grep -q DONE build.log'");
          body.check = value;
        } else if (args[i] === "--host" && args[i + 1]) {
          body.host = args[++i];
        } else if (args[i] === "--when") {
          const value = args[++i];
          if (!value) err(`--when takes ${TIMER_EVENT_FORMS}`);
          when.push(value);
        } else if (args[i] === "--remind-after") {
          const value = args[++i];
          if (!value) err("--remind-after requires a length of time, e.g. 6h");
          body.remindAfter = value;
        } else if (args[i] === "--wake-every") {
          err(
            "--wake-every is gone: use --remind-after <time>, e.g. --remind-after 6h; each reminder doubles the wait.",
          );
        } else if (args[i] === "--thread") {
          const target = args[++i] ? normalizeThreadTarget(args[i]) : null;
          if (!target) err("--thread requires main, q-N or t-N");
          body.threadKey = target.threadKey;
        }
      }

      if (when.length > 0) body.when = when;
      if (!body.in && !body.at && !body.every && !body.when) {
        err(
          "Usage: takode timer create <title> [--desc <description> | --desc-file <path|->] [--thread main|q-N] --in|--at|--every <spec>|--when <event> [--check <command> [--host <machine>]] [--remind-after <time>]\n" +
            '  e.g. --in 30m, --at 3pm, --at "sat 11am", --every 10m, --when restart\n' +
            `  ${TIMER_CREATE_GUIDANCE}`,
        );
      }

      if (body.host !== undefined && body.check === undefined) err("--host applies to a timer with a --check.");
      if (body.remindAfter !== undefined && body.check === undefined && !body.when) {
        err("--remind-after applies to a timer with a --check or --when.");
      }

      if (descriptionFile !== undefined) {
        if (body.description !== undefined) err("Use either --desc/--description or --desc-file, not both.");
        body.description = await readOptionTextFile(descriptionFile, "--desc-file");
      }

      const result = (await apiPost(base, `/sessions/${sessionId}/timers`, body)) as {
        timer: SessionTimerDetail;
      };
      const t = result.timer;
      if (t.check?.lastResult?.exitCode === 0) {
        console.log(`The check already passes on ${t.check.host}, so no timer was created. Its output:`);
        console.log(t.check.lastResult.output.trim() || "(no output)");
        break;
      }
      if (t.waitsFor && !describeMissingSteps(t.waitsFor)) {
        console.log(`Already so, and no timer was created: ${describeDoneSteps(t.waitsFor)}.`);
        break;
      }
      const next =
        t.nextFireAt === null
          ? `waits for ${describeMissingSteps(t.waitsFor ?? [])}`
          : `next fire at ${formatTimerNextFire(t.nextFireAt)}`;
      console.log(`Created timer ${t.id} (${t.type}): "${formatInlineText(t.title)}" -- ${next}`);
      if (t.check) {
        const first = t.check.lastResult;
        console.log(
          `Check on ${t.check.host}: wakes you when it exits 0, and until then with its latest result as a reminder.`,
        );
        if (first) {
          console.log(`First check: exit ${first.exitCode}. Output:`);
          console.log(first.output.trim() || "(no output)");
        }
      }
      if (t.reminder) {
        console.log(
          `First reminder if nothing has happened: ${formatTimerNextFire(t.reminder.at)}, then after twice as long each time.`,
        );
      }
      if (t.threadKey) console.log(`Thread: ${t.threadKey}`);
      if (t.description) console.log(`Description: ${formatInlineText(t.description)}`);
      break;
    }
    case "list": {
      const result = (await apiGet(base, `/sessions/${sessionId}/timers`)) as {
        timers: SessionTimerDetail[];
      };
      if (result.timers.length === 0) {
        console.log("No active timers.");
        break;
      }
      console.log(`Active timers (${result.timers.length}):\n`);
      printTimerRows(result.timers);
      break;
    }
    case "cancel": {
      const timerId = args[1];
      if (!timerId) err("Usage: takode timer cancel <timer-id>");

      await apiDelete(base, `/sessions/${sessionId}/timers/${timerId}`);
      console.log(`Cancelled timer ${timerId}`);
      break;
    }
    default:
      err(
        "Usage: takode timer <subcommand>\n\n" +
          "Subcommands:\n" +
          "  create <title> [--desc <description> | --desc-file <path|->] [--thread main|q-N] --in|--at|--every <spec>|--when <event> [--check <command> [--host <machine>]] [--remind-after <time>]   Create a timer\n" +
          "  list                                       List active timers\n" +
          "  cancel <timer-id>                          Cancel a timer\n\n" +
          `${TIMER_CREATE_GUIDANCE}\n\n` +
          "Examples:\n" +
          '  takode timer create "Check build health" --desc "Inspect the latest failing shard if red." --in 30m\n' +
          '  takode timer create "Deploy reminder" --at 3pm\n' +
          '  takode timer create "Refresh context" --desc "Summarize new blockers since the last run." --every 10m\n' +
          `  takode timer create "Wave 1 at Harbor" --every 5m --host cobalt --check 'grep -q "harbor: passed" ~/logs/build.log'\n` +
          '  takode timer create "Check the fix live" --desc "Open a long thread and scroll." --when live:q-12\n' +
          "  takode timer list\n" +
          "  takode timer cancel t1",
      );
  }
}

/** `takode slack list|stop`: the Slack conversations this session watches for Slack updates. */
export async function handleSlack(base: string, args: string[]): Promise<void> {
  const sessionId = getCallerSessionId();
  const [sub, ...rest] = args;
  if (sub === "list") {
    const { conversations } = (await apiGet(base, `/sessions/${sessionId}/slack-watch`)) as {
      conversations: { id: string; label: string; lastReadAt: number }[];
    };
    if (conversations.length === 0) {
      console.log("Not watching any Slack conversations.");
      return;
    }
    for (const c of conversations) {
      console.log(
        `${c.id}  ${formatInlineText(c.label)}  (last read or linked ${formatTimestampCompact(c.lastReadAt)})`,
      );
    }
    return;
  }
  if (sub === "stop" && rest.length > 0) {
    const all = rest.length === 1 && rest[0] === "--all";
    const { stopped } = (await apiPost(
      base,
      `/sessions/${sessionId}/slack-watch/stop`,
      all ? { all: true } : { ids: rest },
    )) as {
      stopped: string[];
    };
    const missing = all ? [] : rest.filter((id) => !stopped.includes(id));
    if (stopped.length > 0) console.log(`Stopped watching ${stopped.join(", ")}.`);
    if (missing.length > 0)
      err(`Not watching ${missing.join(", ")}. \`takode slack list\` shows what this session watches.`);
    if (stopped.length === 0 && all) console.log("Not watching any Slack conversations.");
    return;
  }
  err(SLACK_HELP);
}

export const SLACK_HELP = `Usage: takode slack <list|stop> ...

Slack conversations this session watches: new messages in them are added to
its next input as Slack updates. A conversation is watched for 3 days after the
session last read it or the user sent a link to it, at most 10 at a time.

  takode slack list
      The watched conversations, by the ID Slack updates name them with.
  takode slack stop <id>... | --all
      Stop watching, such as when the topic is closed.`;

/** Prints the user's OpenAI test key, failing loudly when none is set so callers never fall back to the live key. */
export async function handleOpenAITestKey(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const result = (await apiGet(base, "/settings/openai-test-key")) as { apiKey: string | null; baseUrl: string };
  if (flags.json === true) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (!result.apiKey) {
    err(
      "No OpenAI test key is set. Ask the user to add one in Settings > API Keys > OpenAI Test Key for Agents; " +
        "do not use the live key instead.",
    );
  }
  console.log(result.apiKey);
}

/** Prints the user's Gemini test key, failing loudly when none is set so callers never fall back to the live key. */
export async function handleGeminiTestKey(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const result = (await apiGet(base, "/settings/gemini-test-key")) as { apiKey: string | null };
  if (flags.json === true) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (!result.apiKey) {
    err(
      "No Gemini test key is set. Ask the user to add one in Settings > API Keys > Gemini Test Key for Agents; " +
        "do not use the live key instead.",
    );
  }
  console.log(result.apiKey);
}
