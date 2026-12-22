import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  buildLeaderPreloadDeliveryContent,
  buildLeaderSkillPreloadBundles,
  buildLeaderSkillPreloadHistoryFollowUps,
  LEADER_SKILL_PRELOAD_MANIFEST,
  omitMarkdownSections,
} from "./leader-skill-preload.js";
import {
  isLeaderSkillPreloadSourceId,
  LEADER_SKILL_PRELOAD_SOURCE_ID_PREFIX,
} from "../shared/injected-event-message.js";
import { renderQuestSkillTemplate } from "./quest-skill.js";

describe("leader skill preload builder", () => {
  it("builds one manifest-backed preload bundle per mandatory leader skill", async () => {
    const readFile = vi.fn(async (path: string) => `content for ${path}`);

    const bundles = await buildLeaderSkillPreloadBundles({ packageRoot: "/repo", readFile, questQuizzes: false });

    expect(bundles.map((bundle) => bundle.skillName)).toEqual([
      "takode-orchestration",
      "leader-dispatch",
      "leader-decision-communication",
      "confirm",
      "quest",
    ]);
    expect(LEADER_SKILL_PRELOAD_MANIFEST.find((entry) => entry.skillName === "takode-orchestration")?.files).toEqual([
      ".claude/skills/takode-orchestration/SKILL.md",
    ]);
    // The injected leader prompt calls this skill preloaded, so the manifest must make that claim true.
    expect(
      LEADER_SKILL_PRELOAD_MANIFEST.find((entry) => entry.skillName === "leader-decision-communication")?.files,
    ).toEqual([".claude/skills/leader-decision-communication/SKILL.md"]);
    expect(LEADER_SKILL_PRELOAD_MANIFEST.find((entry) => entry.skillName === "quest")?.files).toEqual([
      "web/server/templates/quest-skill-docs.md",
    ]);
    expect(readFile).toHaveBeenCalledTimes(5);

    const orchestration = bundles[0]!;
    expect(orchestration.content).toContain("content for /repo/.claude/skills/takode-orchestration/SKILL.md");
    expect(orchestration.content).not.toContain("quest-journey.md");
    expect(orchestration.content).not.toContain("board-usage.md");
    expect(orchestration.agentSource.sessionId).toBe(`${LEADER_SKILL_PRELOAD_SOURCE_ID_PREFIX}takode-orchestration`);
    expect(isLeaderSkillPreloadSourceId(orchestration.agentSource.sessionId)).toBe(true);
  });

  it.each([
    false,
    true,
  ])("loads each canonical skill source into the actual preload bundle, minus its omitted sections (quizzes %s)", async (questQuizzes) => {
    // Real-source integration catches a stale/wrong source or dropped content.
    // Editing a skill's prose does not require a second copy in this test.
    // The generated quest skill arrives rendered, as the installer writes it, for both settings,
    // since the Quest Quizzes setting adds and removes sections.
    const bundles = await buildLeaderSkillPreloadBundles({ questQuizzes });
    for (const bundle of bundles) {
      const entry = LEADER_SKILL_PRELOAD_MANIFEST.find((item) => item.skillName === bundle.skillName)!;
      expect(bundle.files.map((file) => file.repoPath)).toEqual(entry.files);
      for (const file of bundle.files) {
        const source = await readFile(new URL(`../../${file.repoPath}`, import.meta.url), "utf-8");
        const canonical = entry.generated ? renderQuestSkillTemplate(source, { questQuizzes }) : source;
        const expected = omitMarkdownSections(canonical, entry.omitSections ?? []);
        expect(file.content).toBe(expected.content);
        // Everything after the frontmatter, which only says when to load the skill.
        expect(bundle.content).toContain(expected.content.replace(/^---\n[\s\S]*?\n---\n+/, "").trimEnd());
        expect(bundle.content).not.toMatch(/^description: /m);
        // A renamed or deleted heading would silently stay preloaded (or the manifest would go stale),
        // so every omitted heading must still name exactly one section of its source.
        expect([...file.omittedSections].sort()).toEqual([...(entry.omitSections ?? [])].sort());
      }
      // The preload must tell the leader what it left out, or the left-out guidance is unreachable.
      if (entry.omitSections?.length) expect(bundle.content).toMatch(/\nLeft out of this preload \(.*\): .+\.$/);
      else expect(bundle.content).not.toContain("Left out of this preload");
    }
  });

  it("omits whole sections with their subsections, ignoring headings inside code fences", () => {
    const markdown = [
      "# Skill",
      "intro",
      "## Keep A",
      "a",
      "## Drop",
      "dropped",
      "```bash",
      "# a shell comment, not a heading",
      "## still inside the fence",
      "```",
      "### Drop child",
      "child",
      "## Keep B",
      "b",
      "### `tool cmd <arg> [--flag]`",
      "cmd docs",
    ].join("\n");

    const result = omitMarkdownSections(markdown, ["Drop", "`tool cmd <arg> [--flag]`", "Missing heading"]);

    expect(result.content).toBe(["# Skill", "intro", "## Keep A", "a", "## Keep B", "b"].join("\n"));
    // A heading the source lacks removes nothing and is not reported as omitted.
    expect(result.omittedSections).toEqual(["Drop", "`tool cmd <arg> [--flag]`"]);
  });

  it("closes a code fence only with a fence of the same kind and at least its length", () => {
    // A four-backtick fence often wraps a three-backtick example; its inner fences and shell
    // comments must neither end the outer fence nor read as headings.
    const markdown = [
      "## Drop",
      "````markdown",
      "```bash",
      "# comment inside the example",
      "```",
      "## Not a heading: still inside the four-backtick fence",
      "````",
      "dropped tail",
      "~~~",
      "## Keep inside tildes is not a heading either",
      "```",
      "~~~",
      "## Keep",
      "kept",
    ].join("\n");

    const result = omitMarkdownSections(markdown, ["Drop", "Keep inside tildes is not a heading either"]);

    expect(result.content).toBe(["## Keep", "kept"].join("\n"));
    expect(result.omittedSections).toEqual(["Drop"]);
  });

  it("lists omitted command sections by their command words", async () => {
    const readFile = vi.fn(async (path: string) =>
      path.endsWith("takode-orchestration/SKILL.md")
        ? "# T\ncore\n### `takode list [--herd] [--active] [--all] [--json]`\nlist docs\n## Session Naming\nnames\n"
        : `content for ${path}`,
    );
    const bundles = await buildLeaderSkillPreloadBundles({ packageRoot: "/repo", readFile, questQuizzes: false });
    const orchestration = bundles.find((bundle) => bundle.skillName === "takode-orchestration")!;

    expect(orchestration.content).toContain("core");
    expect(orchestration.content).not.toContain("list docs");
    expect(orchestration.content).toContain("skill when you need one): `takode list`; Session Naming.");
  });

  // One unreadable file used to drop every skill, while the leader was still told they were all loaded.
  it("says which skill is missing when one cannot be read, and keeps the others", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const readFile = vi.fn(async (path: string) => {
      if (path.endsWith("leader-dispatch/SKILL.md")) throw new Error("ENOENT");
      return `content for ${path}`;
    });
    const bundles = await buildLeaderSkillPreloadBundles({ packageRoot: "/repo", readFile, questQuizzes: false });
    const missing = bundles.filter((bundle) => bundle.content.includes("NOT preloaded"));

    expect(missing.map((bundle) => bundle.skillName)).toEqual(["leader-dispatch"]);
    expect(missing[0]!.content).toContain("load the `leader-dispatch` skill yourself");
    expect(bundles).toHaveLength(5);
    expect(errorLog).toHaveBeenCalledOnce();
    errorLog.mockRestore();
  });

  it("keeps visible preload events separate while model delivery is atomic", async () => {
    const readFile = vi.fn(async (path: string) => `content for ${path}`);
    const bundles = await buildLeaderSkillPreloadBundles({ packageRoot: "/repo", readFile, questQuizzes: false });

    const delivery = buildLeaderPreloadDeliveryContent("Leader kickoff", bundles);
    const followUps = buildLeaderSkillPreloadHistoryFollowUps(bundles);

    expect(delivery.startsWith("Leader kickoff")).toBe(true);
    for (const bundle of bundles) expect(delivery).toContain(bundle.content);
    expect(followUps).toEqual(bundles.map(({ content, agentSource }) => ({ content, agentSource })));
  });
});
