import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProgrammaticHistoryFollowUp } from "./session-types.js";
import { leaderSkillPreloadSourceId, leaderSkillPreloadSourceLabel } from "../shared/injected-event-message.js";
import { renderQuestSkillTemplate } from "./quest-skill.js";
import { getSettings } from "./settings-manager.js";

export interface LeaderSkillPreloadFile {
  repoPath: string;
  sourcePath: string;
  /** What the preload delivers: the source without its omitted sections. */
  content: string;
  /** Headings of the sections left out, in source order. */
  omittedSections: string[];
}

export interface LeaderSkillPreloadBundle {
  skillName: string;
  source: string;
  files: LeaderSkillPreloadFile[];
  content: string;
  agentSource: { sessionId: string; sessionLabel: string };
}

interface LeaderSkillPreloadManifestEntry {
  skillName: string;
  source: string;
  files: string[];
  /** A generated skill is a template: its files become what the skill installer writes. */
  generated?: "quest";
  /**
   * Headings (without `#`) of reference sections left out of the preload, each with its subsections.
   * Leaders reload the preload after every compaction, so only the core stays in it: command
   * reference that `--help` also gives, and guidance for workers. The preload names what it left out.
   */
  omitSections?: string[];
}

export interface LeaderSkillPreloadBuildOptions {
  packageRoot?: string;
  readFile?: (path: string, encoding: "utf-8") => Promise<string>;
  /** The Quest Quizzes setting the generated quest skill is rendered for; the server's setting by default. */
  questQuizzes?: boolean;
}

const DEFAULT_PACKAGE_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

export const LEADER_SKILL_PRELOAD_MANIFEST: readonly LeaderSkillPreloadManifestEntry[] = [
  {
    skillName: "takode-orchestration",
    source: "repo:.claude/skills/takode-orchestration",
    files: [".claude/skills/takode-orchestration/SKILL.md"],
    omitSections: [
      "`takode list [--herd] [--active] [--all] [--json]`",
      "`takode search <query> [--all] [--json]`",
      "`takode activity [--since <time>] [--until <time>] [--space <names>|all] [--full] [--json]`",
      "`takode info <session> [--json] [--details | --include <fields>]`",
      "`takode tasks <session> [--json]`",
      "`takode scan <session> [--from N] [--until N] [--count N] [--json]`",
      "`takode peek <session> [--from N] [--until N] [--count N] [--turn N] [--task N] [--detail --turns N] [--json]`",
      "`takode read <session> <msg-id> [--offset N] [--limit N] [--json]`",
      "`takode grep <session> <pattern> [--type user|assistant|result] [--count N] [--json]`",
      "`takode export <session> <path>`",
      "`takode notify <category> <summary> [--suggest <answer>]...`",
      "`takode notify needs-input <summary> [--context <markdown> | --context-file <path|->] [--answers <u1,u2>] --question <prompt> [--suggest <answer>]... [--question <prompt> ...]`",
      "`takode phases [--json]`",
      "`takode pending <session>`",
      "`takode reconnect <session...>` / `takode reconnect --all`",
      "`takode herd <session> [<session> ...]`",
      "`takode rename <session> <name>`",
      "Session Identification",
      "Session Naming",
    ],
  },
  {
    skillName: "leader-dispatch",
    source: "repo:.claude/skills/leader-dispatch",
    files: [".claude/skills/leader-dispatch/SKILL.md"],
  },
  {
    skillName: "leader-decision-communication",
    source: "repo:.claude/skills/leader-decision-communication",
    files: [".claude/skills/leader-decision-communication/SKILL.md"],
  },
  {
    skillName: "confirm",
    source: "repo:.claude/skills/confirm",
    files: [".claude/skills/confirm/SKILL.md"],
  },
  {
    skillName: "quest",
    source: "generated:quest-skill-docs",
    files: ["web/server/templates/quest-skill-docs.md"],
    generated: "quest",
    omitSections: [
      "Quests vs Personal To-dos vs Built-in TodoWrite",
      "Required `/quest-design` before quest creation or refinement",
      "Commands (Quick Reference)",
      "⚠️ Important: Flag Names",
      "Quest Link Guidance",
      "Delivery Commit Chips",
      "File Link Guidance",
      "Quest Journey Phase Documentation",
      "Complete Flag Reference",
      "Usage Examples",
      "When assigned a quest",
      "Environment",
      "On-demand Memory and completion details",
      "Status flow and transition guidelines",
    ],
  },
];

export async function buildLeaderSkillPreloadBundles(
  options: LeaderSkillPreloadBuildOptions = {},
): Promise<LeaderSkillPreloadBundle[]> {
  const packageRoot = options.packageRoot ?? DEFAULT_PACKAGE_ROOT;
  const read = options.readFile ?? readFile;
  const questQuizzes = options.questQuizzes ?? getSettings().questQuizzesEnabled === true;
  return Promise.all(
    LEADER_SKILL_PRELOAD_MANIFEST.map(async (entry) => {
      const agentSource = {
        sessionId: leaderSkillPreloadSourceId(entry.skillName),
        sessionLabel: leaderSkillPreloadSourceLabel(entry.skillName),
      };
      const readFiles = Promise.all(
        entry.files.map(async (repoPath) => {
          const sourcePath = join(packageRoot, repoPath);
          const template = await read(sourcePath, "utf-8");
          const source = entry.generated === "quest" ? renderQuestSkillTemplate(template, { questQuizzes }) : template;
          const { content, omittedSections } = omitMarkdownSections(source, entry.omitSections ?? []);
          return { repoPath, sourcePath, content, omittedSections };
        }),
      );
      let files: LeaderSkillPreloadFile[];
      try {
        files = await readFiles;
      } catch (err) {
        // The leader is told its skills are loaded, so a missing one must say so, and must not take the others along.
        console.error(`[leader-skill-preload] Failed to read ${entry.skillName}:`, err);
        const content = `Required leader skill NOT preloaded: ${entry.skillName}. Takode could not read it, so its rules are missing from your context: load the \`${entry.skillName}\` skill yourself before you go on.`;
        return { skillName: entry.skillName, source: entry.source, files: [], content, agentSource };
      }
      return {
        skillName: entry.skillName,
        source: entry.source,
        files,
        content: renderLeaderSkillPreloadBundle(entry.skillName, files),
        agentSource,
      };
    }),
  );
}

export function buildLeaderPreloadDeliveryContent(
  primaryMessage: string,
  bundles: readonly LeaderSkillPreloadBundle[],
): string {
  if (bundles.length === 0) return primaryMessage;
  return [
    primaryMessage,
    "The following required leader skill contents are included as startup/recovery context. Use them as already-loaded context and do not reread them unless checking freshness or debugging. Each skill ends with the sections it left out; read that skill in full when you need one of them.",
    ...bundles.map((bundle) => bundle.content),
  ].join("\n\n");
}

export function buildLeaderSkillPreloadHistoryFollowUps(
  bundles: readonly LeaderSkillPreloadBundle[],
): ProgrammaticHistoryFollowUp[] {
  return bundles.map((bundle) => ({
    content: bundle.content,
    agentSource: bundle.agentSource,
  }));
}

/**
 * Remove the sections whose heading text is in `headings`, each with its subsections: everything up to
 * the next heading of the same or a higher level. Lines inside fenced code blocks are never headings.
 * A heading the source lacks removes nothing, so a renamed section stays preloaded rather than vanishing;
 * the manifest test catches the rename.
 */
export function omitMarkdownSections(
  markdown: string,
  headings: readonly string[],
): { content: string; omittedSections: string[] } {
  const wanted = new Set(headings);
  const omittedSections: string[] = [];
  const kept: string[] = [];
  // The open code fence, if any: a closing fence needs the same character and at least its length (CommonMark).
  let fence: { char: string; length: number } | null = null;
  let omitLevel: number | null = null;
  for (const line of markdown.split("\n")) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    let heading: RegExpExecArray | null = null;
    if (fence) {
      const run = fenceMatch?.[1];
      if (run && run[0] === fence.char && run.length >= fence.length && !fenceMatch![2]!.trim()) fence = null;
    } else if (fenceMatch && !(fenceMatch[1]![0] === "`" && fenceMatch[2]!.includes("`"))) {
      fence = { char: fenceMatch[1]![0]!, length: fenceMatch[1]!.length };
    } else {
      heading = /^ {0,3}(#{1,6})\s+(.*?)\s*$/.exec(line);
    }
    if (heading) {
      const level = heading[1]!.length;
      if (omitLevel !== null && level <= omitLevel) omitLevel = null;
      if (omitLevel === null && wanted.has(heading[2]!)) {
        omitLevel = level;
        omittedSections.push(heading[2]!);
      }
    }
    if (omitLevel === null) kept.push(line);
  }
  return { content: kept.join("\n"), omittedSections };
}

/** A skill's frontmatter says when to load it, which no longer matters once it is loaded. */
function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---\n[\s\S]*?\n---\n+/, "");
}

/** A command heading such as "`takode scan <session> [--from N]`" is listed by its command words alone. */
function omittedSectionLabel(heading: string): string {
  const command = /^`([a-z][\w-]*(?: [a-z][\w-]*)*)/.exec(heading);
  return command ? `\`${command[1]}\`` : heading;
}

function renderLeaderSkillPreloadBundle(skillName: string, files: readonly LeaderSkillPreloadFile[]): string {
  const omitted = [...new Set(files.flatMap((file) => file.omittedSections.map(omittedSectionLabel)))];
  return [
    `Required leader skill preloaded: ${skillName}`,
    "",
    ...files.map((file) => stripFrontmatter(file.content).trimEnd()),
    ...(omitted.length > 0
      ? [
          "",
          `Left out of this preload (mostly command reference and worker guidance; read the full \`${skillName}\` skill when you need one): ${omitted.join("; ")}.`,
        ]
      : []),
  ]
    .join("\n")
    .trimEnd();
}
