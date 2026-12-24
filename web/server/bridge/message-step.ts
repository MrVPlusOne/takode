import type { MessageStep } from "../../shared/message-progress.js";

/** `takode` commands by what they are for; the longest matching prefix wins. */
const TAKODE_STEPS: ReadonlyArray<readonly [prefix: string, step: MessageStep]> = [
  ["notify needs-input", "question"],
  ["council start", "council"],
  ["council ask", "council"],
  ["spawn", "worker"],
  ["batch create", "worker"],
  ["board set", "worker"],
  ["board promote", "worker"],
  ["board show", "check-workers"],
  ["board detail", "check-workers"],
  ["board", "board"],
  ["send", "tell-worker"],
  ["answer", "tell-worker"],
  ["interrupt", "tell-worker"],
  ["report", "report"],
  ["artifact", "report"],
  ["visual", "report"],
  ["review", "report"],
  ["todo", "todo"],
  ["list", "check-workers"],
  ["info", "check-workers"],
  ["peek", "check-workers"],
  ["pending", "check-workers"],
  ["herd", "check-workers"],
  ["council", "check-workers"],
  ["batch", "check-workers"],
  ["scan", "past-messages"],
  ["read", "past-messages"],
  ["grep", "past-messages"],
  ["activity", "past-messages"],
  ["land test", "tests"],
  ["land submit", "hand-in"],
  ["board work-to-memory", "hand-in"],
  ["land", "landing"],
  ["slack", "slack"],
];

const QUEST_STEPS: Readonly<Record<string, MessageStep>> = {
  create: "new-quest",
  reopen: "new-quest",
  show: "check-quest",
  status: "check-quest",
  list: "check-quest",
  grep: "check-quest",
  history: "check-quest",
  mine: "check-quest",
  tags: "check-quest",
};

/** When one command does several things, the step that says most to the user. */
const TELLING_FIRST: readonly MessageStep[] = [
  "question",
  "council",
  "worker",
  "new-quest",
  "tell-worker",
  "report",
  "todo",
  "quest",
  "board",
  "slack",
  "github",
  "check-workers",
  "check-quest",
  "past-messages",
  "hand-in",
  "tests",
  "browser",
  "commit",
  "landing",
  "memory",
];

const CLI_CALL = /(?:^|[\n;&|(]|\bdo|\bthen)\s*(takode|quest|memory|gh)\s+([a-z][a-z-]*)(?:\s+([a-z][a-z-]*))?/g;
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g;
const READS_FILES = /(?:^|[\n;&|(]\s*)(?:cat|sed|grep|rg|ls|head|tail|find|wc|git)\s/;

const RUNS_TESTS =
  /(?:^|[\n;&|(\s/])(?:vitest|pytest|unittest|jest|playwright test|(?:bun|npm|pnpm|yarn|cargo|go|make|deno)(?:\s+run|\s+-\S+)*\s+test)\b/;
const USES_BROWSER = /(?:^|[\n;&|(]\s*)agent-browser\s/;
const COMMITS = /(?:^|[\n;&|(]\s*)git(?:\s+-\S+(?:\s+[^\s-]\S*)?)*\s+commit\b/;

/** The step a tool call is, or null for one that says nothing about the user's request. */
export function messageStepOfTool(name: string, input: Record<string, unknown>): MessageStep | null {
  const command = typeof input.command === "string" ? input.command : null;
  if (command !== null) return commandStep(command);
  switch (name) {
    case "Read":
      return isUserPicture(input.file_path) ? "picture" : "files";
    case "Grep":
    case "Glob":
      return "files";
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return "edit";
    case "Skill":
      return "guide";
    case "Agent":
    case "Task":
      return "helper";
    case "AskUserQuestion":
      return "question";
    case "WebSearch":
    case "WebFetch":
      return "web";
    case "ToolSearch":
    case "TodoWrite":
      return null;
  }
  if (/slack/i.test(name)) return "slack";
  if (/web_?search/i.test(name)) return "web";
  return "tool";
}

function commandStep(command: string): MessageStep {
  // What is written into a file or piped to a command is text, not something being run.
  const run = command.replace(HEREDOC, "\n");
  const steps = new Set<MessageStep>();
  for (const [, program, verb, noun] of run.matchAll(CLI_CALL)) {
    const step = cliStep(program!, verb!, noun);
    if (step) steps.add(step);
  }
  if (RUNS_TESTS.test(run)) steps.add("tests");
  if (USES_BROWSER.test(run)) steps.add("browser");
  if (COMMITS.test(run)) steps.add("commit");
  const telling = TELLING_FIRST.find((step) => steps.has(step));
  if (telling) return telling;
  return READS_FILES.test(run) ? "files" : "command";
}

function cliStep(program: string, verb: string, noun?: string): MessageStep | null {
  if (program === "memory") return "memory";
  if (program === "gh") return "github";
  if (program === "quest") return QUEST_STEPS[verb] ?? "quest";
  const words = noun ? `${verb} ${noun}` : verb;
  return TAKODE_STEPS.find(([prefix]) => words === prefix || words.startsWith(`${prefix} `))?.[1] ?? null;
}

/** Images the user attached are kept in Takode's image folder. */
function isUserPicture(path: unknown): boolean {
  return typeof path === "string" && path.includes("/.companion/images/");
}
