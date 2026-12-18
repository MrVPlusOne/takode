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

// The Quest Quizzes setting is off by default and then agents must not hear
// about quizzes anywhere. Only the generated quest skill and the injected
// leader instructions can follow the setting, so quiz guidance belongs there;
// these checks catch it creeping back into instructions that cannot.
describe("quest quizzes off", () => {
  it("keeps quiz guidance out of global skills and phase briefs, which ignore the setting", async () => {
    const dirs = [
      ...GLOBAL_SKILL_SLUGS.map((slug) => join(REPO_ROOT, ".claude", "skills", slug)),
      join(REPO_ROOT, "web", "shared", "quest-journey-phases"),
    ];
    for (const dir of dirs) {
      for (const file of await markdownFiles(dir)) {
        expect(await readFile(file, "utf-8"), file).not.toMatch(/quiz/i);
      }
    }
  });

  it("leaves quizzes out of leader instructions and preloaded skills unless the setting is on", async () => {
    for (const backend of ["claude-sdk", "codex"] as const) {
      expect(buildInjectedSystemPromptForDebug({ backend, isOrchestrator: true })).not.toMatch(/quiz/i);
      expect(buildInjectedSystemPromptForDebug({ backend, isOrchestrator: true, questQuizzes: true })).toContain(
        "{[(Quest Quiz: q-N)]}",
      );
    }
    const off = await buildLeaderSkillPreloadBundles({ questQuizzes: false });
    for (const bundle of off) expect(bundle.content, bundle.skillName).not.toMatch(/quiz/i);
    const on = await buildLeaderSkillPreloadBundles({ questQuizzes: true });
    expect(on.find((bundle) => bundle.skillName === "quest")?.content).toContain("Read `quiz.md`");
  });
});
