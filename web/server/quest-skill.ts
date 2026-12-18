import { lstat, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

/**
 * The generated `quest` skill, rendered for the Quest Quizzes setting. It
 * touches only this machine's skill folders, never `~/.companion`: on a
 * remote host the coordinator runs `installQuestSkill` with its own setting,
 * so the host needs no Takode configuration of its own.
 */

const TEMPLATES_DIR = join(dirname(fileURLToPath(import.meta.url)), "templates");
/** `quizzesOnly` files are installed only while the Quest Quizzes setting is on, and removed otherwise. */
const GENERATED_QUEST_SKILL_FILES = [
  { relativePath: "SKILL.md", templatePath: join(TEMPLATES_DIR, "quest-skill-docs.md") },
  { relativePath: "memory-completion.md", templatePath: join(TEMPLATES_DIR, "quest-memory-completion.md") },
  { relativePath: "quiz.md", templatePath: join(TEMPLATES_DIR, "quest-quiz.md"), quizzesOnly: true },
] as const;

export type GeneratedSkillFile = {
  relativePath: string;
  /** Null when the file is not installed and an earlier copy is removed. */
  content: string | null;
};

/** What the generated quest skill says depends on these Takode settings. */
export interface QuestSkillOptions {
  /** The Quest Quizzes setting: whether agents are told about quest quizzes at all. */
  questQuizzes: boolean;
}

const QUIZ_BLOCK_START = "<!-- if quest-quizzes -->";
const QUIZ_BLOCK_ELSE = "<!-- else -->";
const QUIZ_BLOCK_END = "<!-- end if -->";

/**
 * Render a quest skill template for the Quest Quizzes setting. Lines between
 * `<!-- if quest-quizzes -->` and `<!-- end if -->` (each marker alone on its
 * line) are kept only while quizzes are on; an optional `<!-- else -->` line
 * starts lines kept only while they are off. Marker lines never reach the
 * output, so a block may sit anywhere, frontmatter and code fences included.
 */
export function renderQuestSkillTemplate(template: string, options: QuestSkillOptions): string {
  const kept: string[] = [];
  let block: "none" | "on" | "off" = "none";
  for (const line of template.split("\n")) {
    const marker = line.trim();
    if (marker === QUIZ_BLOCK_START && block === "none") block = "on";
    else if (marker === QUIZ_BLOCK_ELSE && block === "on") block = "off";
    else if (marker === QUIZ_BLOCK_END && block !== "none") block = "none";
    else if (marker === QUIZ_BLOCK_START || marker === QUIZ_BLOCK_ELSE || marker === QUIZ_BLOCK_END)
      throw new Error(`Misplaced quest skill template marker: ${marker}`);
    else if (block === "none" || (block === "on") === options.questQuizzes) kept.push(line);
  }
  if (block !== "none") throw new Error(`Unclosed ${QUIZ_BLOCK_START} block in a quest skill template`);
  return kept.join("\n");
}

let pendingQuestSkillInstall: Promise<void> = Promise.resolve();
let questSkillTemplates: { relativePath: string; content: string; quizzesOnly?: boolean }[] | null = null;

/**
 * Write the generated quest skill for Claude and the shared non-Claude skill
 * home as `options` call for. Runs at startup and again on each machine when
 * the Quest Quizzes setting changes (see `quest-skill-delivery.ts`).
 */
export function installQuestSkill(options: QuestSkillOptions): Promise<void> {
  // One install at a time, in call order, so quick flips never leave a mix of both variants.
  const install = pendingQuestSkillInstall.then(async () => {
    const skillFiles = await getQuestSkillFiles(options);
    await writeGeneratedSkill(join(homedir(), ".claude", "skills", "quest"), skillFiles);
    await writeGeneratedSkill(join(homedir(), ".agents", "skills", "quest"), skillFiles);
  });
  pendingQuestSkillInstall = install.catch(() => {});
  return install;
}

/** Write a Takode-generated skill folder, replacing a link or file in its place and removing files whose content is null. */
export async function writeGeneratedSkill(skillDir: string, files: GeneratedSkillFile[]): Promise<void> {
  await prepareGeneratedSkillDir(skillDir);
  for (const file of files) {
    const skillPath = join(skillDir, file.relativePath);
    if (file.content === null) {
      await rm(skillPath, { force: true });
      continue;
    }
    await mkdir(dirname(skillPath), { recursive: true });
    await writeFile(skillPath, file.content, "utf-8");
  }
}

async function getQuestSkillFiles(options: QuestSkillOptions): Promise<GeneratedSkillFile[]> {
  questSkillTemplates ??= await Promise.all(
    GENERATED_QUEST_SKILL_FILES.map(async (file) => ({ ...file, content: await readFile(file.templatePath, "utf-8") })),
  );
  return questSkillTemplates.map((file) => ({
    relativePath: file.relativePath,
    content: file.quizzesOnly && !options.questQuizzes ? null : renderQuestSkillTemplate(file.content, options),
  }));
}

async function prepareGeneratedSkillDir(skillDir: string): Promise<void> {
  try {
    const stat = await lstat(skillDir);
    if (stat.isSymbolicLink()) {
      await unlink(skillDir);
    } else if (!stat.isDirectory()) {
      await rm(skillDir, { recursive: true, force: true });
    }
  } catch (error) {
    if (!isMissingPathError(error)) throw error;
  }
  await mkdir(skillDir, { recursive: true });
}

function isMissingPathError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "ENOENT";
}
