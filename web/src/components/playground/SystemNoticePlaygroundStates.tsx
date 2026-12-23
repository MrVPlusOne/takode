import type { ChatMessage } from "../../types.js";
import { MessageBubble } from "../MessageBubble.js";
import { HOST_EXEC_MESSAGE_SOURCE } from "../../../shared/host-exec.js";
import { COMMAND_OVERRUN_MESSAGE_SOURCE, commandOverrunMessage } from "../../../shared/command-overrun.js";
import { COMMAND_STOPPED_MESSAGE_SOURCE, commandStoppedMessage } from "../../../shared/command-stopped.js";
import { BATCH_MESSAGE_SOURCE } from "../../../shared/batches.js";
import { MEMORY_GUARD_MESSAGE_SOURCE } from "../../../shared/memory-guard.js";
import {
  formatMemoryLockBrokenNotice,
  MEMORY_CORRECTION_MESSAGE_SOURCE,
  MEMORY_LOCK_MESSAGE_SOURCE,
} from "../../../shared/memory-correction.js";
import { STOPPED_BACKGROUND_TASKS_SOURCE } from "../../../shared/injected-event-message.js";
import { CLAUDE_SLOW_UPLOAD_NOTICE, CLAUDE_SLOW_UPLOAD_SOURCE } from "../../../shared/claude-slow-upload.js";
import {
  antigravityStalledRequestNotice,
  CLAUDE_REQUEST_CUT_SOURCE,
  claudeRequestCutNotice,
} from "../../../shared/claude-request-cut.js";
import { CLAUDE_SAFEGUARD_SOURCE, claudeSafeguardNotice } from "../../../shared/claude-safeguard-fallback.js";
import { stoppedBackgroundTasksNotice } from "../../../shared/stopped-background-tasks.js";
import { formatSlackUpdatesNotice, SLACK_UPDATES_SOURCE } from "../../../shared/slack-updates.js";
import { formatWaitingCheck, THREAD_WAIT_CHECK_SOURCE } from "../../../shared/thread-wait-check.js";
import {
  WORKING_AHEAD_SOURCE,
  proceedAheadMessage,
  STALLED_ATTENTION_SOURCE,
  stalledAttentionMessage,
} from "../../../shared/working-ahead.js";
import {
  formatReplyLanguageReminder,
  REPLY_LANGUAGE_REMINDER_SOURCE,
} from "../../../shared/reply-language-reminder.js";

const LANDING_QUEUE_SOURCE = { sessionId: "landing-queue", sessionLabel: "Landing Queue" };

const LANDING_MESSAGES: Record<"landed" | "bounced", string> = {
  landed: [
    "[Landing queue] q-12 landed on jiayi and Takode completed it with final Memory's results.",
    "Target SHAs in order: e26ee0c65e679d8342964f9dd4484f4c73d99217",
    "Delivery a1b285f5b2ffc1ee6b63adbb3d5bb1c3: `quest commit-links q-12 --delivery a1b285f5b2ffc1ee6b63adbb3d5bb1c3`",
  ].join("\n"),
  bounced: [
    "[Landing queue] Your change for q-12 bounced from jiayi (run lr-4f2 on devbox, log /tmp/landing/lr-4f2.log) and did not land.",
    "",
    "Reason: 2 test files failed",
    "",
    "```",
    "FAIL src/components/MessageBubble.test.tsx > renders chips",
    "```",
    "",
    "Fix it (or rebase onto origin/jiayi), rerun `takode land test`, then `takode land submit` again.",
  ].join("\n"),
};

export function PlaygroundLandingQueueMessage({ outcome }: { outcome: "landed" | "bounced" }) {
  const message: ChatMessage = {
    id: `playground-landing-queue-${outcome}`,
    role: "user",
    content: LANDING_MESSAGES[outcome],
    timestamp: Date.now() - 13_000,
    agentSource: LANDING_QUEUE_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-landing-queue" showTimestamp={false} />;
}

export function PlaygroundSessionRecoveryMessage() {
  const message: ChatMessage = {
    id: "playground-session-recovery-msg",
    role: "user",
    content: [
      "Takode had to rebuild part of this session before this launch. What was kept and what was lost:",
      "- Worktree: /home/coder/worktrees/app-wt-12 no longer existed (it was removed, or the session's machine was replaced), so Takode created /home/coder/worktrees/app-wt-12 on your branch app-wt-12. Kept: the commits on app-wt-12. Lost: uncommitted changes and untracked files that were only in the old folder.",
      "Check `git status` and `git log` before continuing, and redo any lost work you still need.",
    ].join("\n\n"),
    timestamp: Date.now() - 12_500,
    agentSource: { sessionId: "system:session-recovery", sessionLabel: "System" },
  };
  return <MessageBubble message={message} sessionId="playground-session-recovery" showTimestamp={false} />;
}

export function PlaygroundSkillChangeMessage() {
  const message: ChatMessage = {
    id: "playground-skill-change-msg",
    role: "user",
    content: [
      "[Skills changed] These skills changed after you loaded them: `quest`, `takode-orchestration`.",
      "",
      "`quest` changed only as shown; the rest is as you loaded it, so you need not load it again:",
      "```diff",
      "@@ -41,5 +41,5 @@",
      " ## When assigned a quest",
      " ",
      "-1. **Read and verify**: `quest show q-N` first.",
      "+1. **Read and verify**: `quest show q-N`, then check its feedback.",
      " 2. **Claim immediately**: `quest claim q-N`.",
      " 3. **Polish metadata**.",
      "```",
      "",
      "`takode-orchestration` changed too much to show here (64 lines added, 31 removed, a 9,412-character diff). Your copy is out of date: load it again (the Skill tool, or read its SKILL.md) only if you need it for what you are doing now.",
    ].join("\n"),
    timestamp: Date.now() - 12_000,
    agentSource: {
      sessionId: "system:skill-change-notice",
      sessionLabel: "Skills Changed",
    },
  };
  return <MessageBubble message={message} sessionId="playground-skill-change" showTimestamp={false} />;
}

export function PlaygroundInstructionChangeMessage() {
  const message: ChatMessage = {
    id: "playground-instruction-change-msg",
    role: "user",
    content: [
      "[Instructions changed] Takode's instructions for you changed since this conversation began. Follow them as changed here; the rest is as you have it:",
      "```diff",
      "@@ -88,4 +88,4 @@",
      " ## Session Timers",
      " ",
      "-Use `takode timer` to create session-scoped timers.",
      "+Use `takode timer` to create session-scoped timers that fire within this session.",
      " ",
      "```",
    ].join("\n"),
    timestamp: Date.now() - 11_000,
    agentSource: { sessionId: "system:instruction-change-notice", sessionLabel: "Instructions Changed" },
  };
  return <MessageBubble message={message} sessionId="playground-instruction-change" showTimestamp={false} />;
}

const COMMAND_FINISHED_MESSAGES: Record<"succeeded" | "failed", string> = {
  succeeded: [
    "[Command finished] x-12 on cobalt-agent-host: exit 0 after 14m 3s.",
    "",
    "```text",
    "$ cd ~/images && docker build -t trainer:latest .",
    "#12 exporting layers 41.2s done",
    "#12 naming to docker.io/library/trainer:latest done",
    "```",
    "",
    "All of its output: `takode exec logs x-12`.",
  ].join("\n"),
  failed: [
    "[Command finished] x-13 on cobalt-agent-host: exit 2 after 8s.",
    "",
    "```text",
    "$ python publish_dataset.py --split eval",
    "FileNotFoundError: /data/data/eval/manifest.json",
    "```",
    "",
    "All of its output: `takode exec logs x-13`.",
  ].join("\n"),
};

export function PlaygroundCommandFinishedMessage({ outcome }: { outcome: "succeeded" | "failed" }) {
  const message: ChatMessage = {
    id: `playground-command-finished-${outcome}`,
    role: "user",
    content: COMMAND_FINISHED_MESSAGES[outcome],
    timestamp: Date.now() - 11_000,
    agentSource: HOST_EXEC_MESSAGE_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-command-finished" showTimestamp={false} />;
}

/** A command still going past its agent's notify-after limit: a `takode exec` one, or one run here with `takode run`. */
export function PlaygroundCommandOverrunMessage({ where }: { where: "exec" | "here" }) {
  const message: ChatMessage = {
    id: `playground-command-overrun-${where}`,
    role: "user",
    content: commandOverrunMessage({
      command:
        where === "exec"
          ? "cd ~/tmp/eval && python phrase_eval.py --corpus ctx-zh --lengths 300,1000,3000,10000"
          : "bun run bench --runs 40",
      ranMs: 20 * 60_000,
      notifyAfterMs: 10 * 60_000,
      ...(where === "exec" ? { job: { id: "x-236707", host: "laptop" } } : {}),
    }),
    timestamp: Date.now() - 9_000,
    agentSource: COMMAND_OVERRUN_MESSAGE_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-command-overrun" showTimestamp={false} />;
}

/** Takode stopped two commands whose waiting shells ended in a restart, and cancelled the timers watching them. */
export function PlaygroundCommandStoppedMessage() {
  const message: ChatMessage = {
    id: "playground-command-stopped",
    role: "user",
    content: commandStoppedMessage({
      commands: [
        {
          id: "x-676941",
          host: "build-host",
          command: "cd ~/data/sources && bash run.sh > run.log 2>&1; tail -20 run.log",
          ranMs: 16 * 60_000,
        },
        {
          id: "x-677474",
          host: "build-host",
          command: "bash ~/pkg/build.sh v6 package > ~/pkg/logs-build-v6.txt 2>&1",
          ranMs: 11 * 60_000,
        },
      ],
      cancelledTimers: [
        { id: "t28", title: "v6 package build done" },
        { id: "t29", title: "sources rerun done" },
      ],
      keptTimers: [],
    }),
    timestamp: Date.now() - 8_000,
    agentSource: COMMAND_STOPPED_MESSAGE_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-command-stopped" showTimestamp={false} />;
}

/** A batch tells its owner about finished items; with a Blocked one, the chip asks for a look. */
export function PlaygroundBatchReportMessage({ blocked = false }: { blocked?: boolean }) {
  const content = blocked
    ? [
        "[Batch] figures: 1 item finished. 28 items: 13 merged, 2 done, 1 blocked, 8 running, 4 queued, 0 failed.",
        "",
        "## dna-bands: blocked (#4121, 22m)",
        "Blocked: the band positions in the source data disagree with the figure caption; which is right?",
        "",
        "Full report: `takode batch show bt-playgrd1 --item <key>`.",
      ]
    : [
        "[Batch] figures: 2 items finished. 28 items: 13 merged, 2 done, 8 running, 5 queued, 0 failed.",
        "",
        "## sickle-race: done (#4119, 14m)",
        "Branch `jiayi-wt-4119` at 9b2e04c1d8aa (started from 4f1a9c2e7b3d).",
        "Done: rebuilt the sickle-race figure with draggable controls; one commit on its branch.",
        "",
        "## pea-coat: done (#4120, 12m)",
        "Branch `jiayi-wt-4120` at 0c7d1e93ab42 (started from 4f1a9c2e7b3d).",
        "Done: the pea-coat figure now animates the cross; checked at phone width.",
        "",
        "Full report: `takode batch show bt-playgrd1 --item <key>`.",
        "After merging or skipping a result: `takode batch mark bt-playgrd1 <keys> merged|rejected` (this archives the item).",
      ];
  const message: ChatMessage = {
    id: blocked ? "playground-batch-blocked" : "playground-batch-report",
    role: "user",
    content: content.join("\n"),
    timestamp: Date.now() - 6_000,
    agentSource: { ...BATCH_MESSAGE_SOURCE, sessionLabel: "Batch figures" },
  };
  return <MessageBubble message={message} sessionId="playground-batch-owner" showTimestamp={false} />;
}

/** The memory guard killed a session's runaway build, as the server words it. */
export function PlaygroundMemoryGuardMessage() {
  const message: ChatMessage = {
    id: "playground-memory-guard",
    role: "user",
    content: [
      "[Memory guard] Killed 94 processes of this session on `devbox`, holding 47.3 GB: `lean ×93`, `lake`.",
      "",
      "The machine was nearly out of memory (54.2 of 56.0 GB in use), and these were the largest user among its sessions. Running out of memory there can stall or kill the Takode server and every other session, so Takode stopped them. If you need that work, rerun it with less parallelism (fewer jobs, workers or threads), or run it on a machine with more room using `takode exec --host <machine>`.",
    ].join("\n"),
    timestamp: Date.now() - 7_000,
    agentSource: MEMORY_GUARD_MESSAGE_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-memory-guard" showTimestamp={false} />;
}

/** A memory note this worker read was corrected by another session, as the server words the notice. */
export function PlaygroundMemoryCorrectionMessage() {
  const message: ChatMessage = {
    id: "playground-memory-correction",
    role: "user",
    content: [
      '[Memory correction] `port-worktrees/batched-landing-queue.md` was corrected after you read it: "Landing runs use the full-suite pool, not their own" (#3901, q-3602).',
      "",
      "If your work relies on what it said before, check it against the corrected version.",
      "Re-read: `memory read port-worktrees/batched-landing-queue.md`",
    ].join("\n"),
    timestamp: Date.now() - 6_000,
    agentSource: MEMORY_CORRECTION_MESSAGE_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-memory-correction" showTimestamp={false} />;
}

/** Another session broke this worker's memory repo lock with `memory lock release --force`. */
export function PlaygroundMemoryLockBrokenMessage() {
  const message: ChatMessage = {
    id: "playground-memory-lock",
    role: "user",
    content: formatMemoryLockBrokenNotice("#4233"),
    timestamp: Date.now() - 5_000,
    agentSource: MEMORY_LOCK_MESSAGE_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-memory-lock" showTimestamp={false} />;
}

/** A worker's process ended with sub-agents and a command running, as the server words the notice. */
export function PlaygroundStoppedBackgroundTasksMessage() {
  const message: ChatMessage = {
    id: "playground-stopped-background-tasks",
    role: "user",
    content: stoppedBackgroundTasksNotice([
      { id: "a783ea05743767263", description: "Formalize C batch c-18", kind: "agent" },
      { id: "acf42518b6dc4af95", description: "VST probe group A", kind: "agent" },
      { id: "a9c0e11b2f6d3a774", description: "Check one problem", kind: "agent", nested: true },
      { id: "b2c51d9e", description: "Run the Lean checks for c-18", kind: "shell" },
    ]),
    timestamp: Date.now() - 5_000,
    agentSource: STOPPED_BACKGROUND_TASKS_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-stopped-background-tasks" showTimestamp={false} />;
}

/** A turn continuing at a lower effort after the provider cut a 10-minute request. */
export function PlaygroundRequestCutMessage() {
  const message: ChatMessage = {
    id: "playground-request-cut",
    role: "user",
    content: claudeRequestCutNotice("high", "medium"),
    timestamp: Date.now() - 4_000,
    agentSource: CLAUDE_REQUEST_CUT_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-request-cut" showTimestamp={false} />;
}

/** A turn continuing after Takode compacted its conversation, which had become too slow to upload. */
export function PlaygroundSlowUploadMessage() {
  const message: ChatMessage = {
    id: "playground-slow-upload",
    role: "user",
    content: CLAUDE_SLOW_UPLOAD_NOTICE,
    timestamp: Date.now() - 4_000,
    agentSource: CLAUDE_SLOW_UPLOAD_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-slow-upload" showTimestamp={false} />;
}

/** A turn continuing on another model after its own model's safeguards stopped it. */
export function PlaygroundModelSwitchedMessage() {
  const message: ChatMessage = {
    id: "playground-model-switched",
    role: "user",
    content: claudeSafeguardNotice(
      { from: "Opus 5.6", to: "Opus 5.5", chosen: "Opus 5.6", turns: 3, category: "frontier_llm" },
      { continued: false },
    ),
    timestamp: Date.now() - 4_000,
    agentSource: CLAUDE_SAFEGUARD_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-model-switched" showTimestamp={false} />;
}

/** An Antigravity turn continuing after Copilot left its request silent, already at the lowest effort. */
export function PlaygroundStalledRequestMessage() {
  const message: ChatMessage = {
    id: "playground-stalled-request",
    role: "user",
    content: antigravityStalledRequestNotice("low", null),
    timestamp: Date.now() - 4_000,
    agentSource: CLAUDE_REQUEST_CUT_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-stalled-request" showTimestamp={false} />;
}

/**
 * Takode asks an idle leader to settle threads it still marks Waiting: one whose quest finished
 * (with a request still unanswered) and one nothing is tied to.
 */
export function PlaygroundWaitingCheckMessage() {
  const day = 24 * 60 * 60 * 1000;
  const message: ChatMessage = {
    id: "playground-waiting-check",
    role: "user",
    content: formatWaitingCheck([
      {
        thread: "q-12",
        since: Date.now() - 9 * day,
        summary: "waiting for the landing queue",
        why: "q-12 is done",
        pendingRequestIds: ["u41"],
      },
      {
        thread: "t-34",
        since: Date.now() - 3 * day,
        summary: "three investigations in Work",
        why: "no open quest, question, side quest or timer of yours is tied to it",
        pendingRequestIds: [],
      },
    ]),
    timestamp: Date.now() - 4_000,
    agentSource: THREAD_WAIT_CHECK_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-waiting-check" showTimestamp={false} />;
}

/** Nobody answered a question with a default within its time: the asker goes ahead on the reversible part. */
export function PlaygroundProceedAheadMessage() {
  const message: ChatMessage = {
    id: "playground-proceed-ahead",
    role: "user",
    content: proceedAheadMessage({
      question: "[S1: two decisions left](session:2957:notification:3860)",
      questionId: "3860",
      items: [{ prompt: "Build the play judge next?", defaultAnswer: "Yes, build it" }],
      stillWaiting: ["Run a 3-task judged smoke on the shared pool?"],
      guardedQuestIds: ["q-3592"],
      waited: "30m",
      userStatus: "The user has been inactive for 42m (last on phone); usually away 3 AM-10 AM.",
    }),
    timestamp: Date.now() - 6_000,
    agentSource: WORKING_AHEAD_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-proceed-ahead" showTimestamp={false} />;
}

/** Things that sat on the user through hours of their online time: the leader is asked to make them easier. */
export function PlaygroundStalledAttentionMessage() {
  const message: ChatMessage = {
    id: "playground-stalled-attention",
    role: "user",
    content: stalledAttentionMessage(
      [
        {
          thread: "q-3592",
          title: "S1: two decisions left",
          kind: "question",
          waited: "4d 22h",
          onlineWaited: "21h",
          notNowCount: 0,
          step: "read the Vulkan and crop notes, then choose how to run the smoke",
        },
        {
          thread: "q-3688",
          title: "Two physics short films",
          kind: "your-turn",
          waited: "13h",
          onlineWaited: "3h",
          notNowCount: 2,
        },
      ],
      "The user has been inactive for 25m (last on desktop).",
    ),
    timestamp: Date.now() - 5_000,
    agentSource: STALLED_ATTENTION_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-stalled-attention" showTimestamp={false} />;
}

/** A leader that drifted into English with a user who writes Chinese, reminded with its next input. */
export function PlaygroundReplyLanguageMessage() {
  const message: ChatMessage = {
    id: "playground-reply-language",
    role: "user",
    content: formatReplyLanguageReminder(
      "Chinese",
      "English",
      "I've asked the Takode leader to look into this, including whether Takode's instructions need changing. I sent it the evidence: my replies before 12:30 are stored in Chinese.",
    ),
    timestamp: Date.now() - 4_000,
    agentSource: REPLY_LANGUAGE_REMINDER_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-reply-language" showTimestamp={false} />;
}

/**
 * New Slack messages attached to a session's next input. The first notice
 * explains the format and names each conversation; a repeated update of the
 * same thread carries only its ID and the new messages.
 */
export function PlaygroundSlackUpdatesMessage({ repeat }: { repeat: boolean }) {
  const thread = {
    channelId: "C1DATAP01",
    threadTs: "1793914798.906149",
    label: "public benchmark eval proposal :thread:",
    threadKey: "q-12",
    introduce: !repeat,
  };
  const updates = repeat
    ? [
        {
          ...thread,
          messages: [
            {
              ts: "1794362001.000200",
              author: "Eli Novak",
              time: "2026-11-10 17:53:21 PST",
              text: "Decontam numbers are in.",
            },
          ],
          omitted: 0,
        },
      ]
    : [
        {
          ...thread,
          messages: [
            {
              ts: "1794358314.762619",
              author: "Omar Haddad",
              time: "2026-11-10 16:51:54 PST",
              text: "yeah, I was discussing exactly the same thing with Nora about diversity.\nWe can sample uniformly and dedupe before the scaling fit.",
            },
            {
              ts: "1794358401.100200",
              author: "Nora Quinn",
              time: "2026-11-10 16:53:21 PST",
              text: "Sounds good, let's do both.",
            },
          ],
          omitted: 2,
        },
        {
          channelId: "D0A1B2C3D4E",
          label: "@Eli Novak",
          introduce: true,
          messages: [
            {
              ts: "1794359000.000100",
              author: "Eli Novak",
              time: "2026-11-10 17:03:20 PST",
              text: "Sent you the decontam script.",
            },
          ],
          omitted: 0,
        },
      ];
  const message: ChatMessage = {
    id: `playground-slack-updates-${repeat ? "repeat" : "first"}`,
    role: "user",
    // The feed's copy, which links each conversation in Slack.
    content: formatSlackUpdatesNotice(updates, { explain: !repeat, linkOrigin: "https://acme.enterprise.slack.com" }),
    timestamp: Date.now() - 4_000,
    agentSource: SLACK_UPDATES_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-slack-updates" showTimestamp={false} />;
}

/**
 * A watched group DM whose discussion moved into threads: one message started
 * a thread with replies in the same update, another thread's first message is
 * older, and the last reply arrives after midnight. Some replies use Slack's
 * own markup: a mention, a link, bold and a code block opened mid-line.
 */
export function PlaygroundSlackThreadRepliesMessage() {
  const channelId = "C1GROUPDM";
  const parentTs = "1795332328.445269";
  const olderThreadTs = "1795320000.100100";
  const at = (clock: string, date = "2026-11-21") => `${date} ${clock} PST`;
  const reply = (ts: string, author: string, clock: string, text: string, threadTs = parentTs, date?: string) => ({
    ts,
    author,
    time: at(clock, date),
    text,
    threadTs,
  });
  const updates = [
    {
      channelId,
      label: "Group DM",
      introduce: false,
      messages: [
        {
          ts: parentTs,
          author: "Ada Park",
          time: at("23:25:28"),
          text: "Why does the grader start its verifier session while the candidate starts? Looks like over-engineering.",
          replies: 3,
        },
        reply(
          "1795332338.000100",
          "Ada Park",
          "23:25:38",
          "<@U0B10RTIZ|Ben Ortiz> do you have context? It came in <https://github.com/acme/grader/pull/12|the prewarm PR>.",
        ),
        reply("1795332467.000200", "Ben Ortiz", "23:27:47", "Not sure what it is for."),
        reply("1795332504.000300", "Ben Ortiz", "23:28:24", "So the grader starts when the rollout starts?"),
        reply(
          "1795332806.000400",
          "Ben Ortiz",
          "23:33:26",
          "Probably because pulling the image is slow:\n```# Started with the candidate, since pulling the image is slow.\nVERIFIER_PREWARM = True```",
        ),
        reply("1795332811.000500", "Ben Ortiz", "23:33:31", "We could do without it."),
        reply("1795332918.000600", "Cleo Ito", "23:35:18", "No idea, someone else approved it.", olderThreadTs),
        reply(
          "1795333000.000700",
          "Ada Park",
          "23:36:40",
          "I'll ask the author directly, and revert if nothing special.",
        ),
        reply("1795333057.000800", "Cleo Ito", "23:37:37", "Fine by me."),
        reply("1795333322.000900", "Ben Ortiz", "00:02:02", "*Reverted.*", parentTs, "2026-11-22"),
      ],
      omitted: 0,
    },
  ];
  const message: ChatMessage = {
    id: "playground-slack-thread-replies",
    role: "user",
    content: formatSlackUpdatesNotice(updates, { explain: false, linkOrigin: "https://acme.enterprise.slack.com" }),
    timestamp: Date.now() - 4_000,
    agentSource: SLACK_UPDATES_SOURCE,
  };
  return <MessageBubble message={message} sessionId="playground-slack-thread-replies" showTimestamp={false} />;
}
