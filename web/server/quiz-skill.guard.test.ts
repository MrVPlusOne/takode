import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildInjectedSystemPromptForDebug } from "./cli-launcher-instructions.js";
import { buildLeaderSkillPreloadBundles } from "./leader-skill-preload.js";
import { GLOBAL_SKILL_SLUGS } from "./skill-symlink.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

async function markdownFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

// Quizzes are made only when the user asks (December 22, 2026): hardly anyone used the ones agents made
// on their own. Everything about them is in the global `quiz` skill, which only its description
// announces; these checks catch guidance creeping back into what sessions load anyway.
describe("quiz guidance", () => {
  it("lives in the quiz skill, not in other global skills, generated skills or phase briefs", async () => {
    expect(GLOBAL_SKILL_SLUGS).toContain("quiz");
    const dirs = [
      ...GLOBAL_SKILL_SLUGS.filter((slug) => slug !== "quiz").map((slug) => join(REPO_ROOT, ".claude/skills", slug)),
      join(REPO_ROOT, "web/shared/quest-journey-phases"),
      join(REPO_ROOT, "web/server/templates"),
    ];
    for (const dir of dirs) {
      for (const file of await markdownFiles(dir)) {
        expect(await readFile(file, "utf-8"), file).not.toMatch(/quiz/i);
      }
    }
  });

  it("is in no session's startup instructions or leader preload", async () => {
    for (const backend of ["claude-sdk", "codex", "antigravity"] as const) {
      for (const isOrchestrator of [true, false]) {
        expect(buildInjectedSystemPromptForDebug({ backend, isOrchestrator })).not.toMatch(/quiz/i);
      }
    }
    for (const bundle of await buildLeaderSkillPreloadBundles()) {
      expect(bundle.content, bundle.skillName).not.toMatch(/quiz/i);
    }
  });
});
