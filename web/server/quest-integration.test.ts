import { readFile } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fsMocks = vi.hoisted(() => ({
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  existsSync: vi.fn(() => false),
  unlinkSync: vi.fn(),
  chmodSync: vi.fn(),
}));

// Skill files are written through fs/promises; templates are still read from the real repo.
const fsPromiseMocks = vi.hoisted(() => ({
  writeFile: vi.fn(async (_path: string, _content: string, _encoding?: string) => {}),
  mkdir: vi.fn(async (_path: string, _options?: unknown) => {}),
  lstat: vi.fn(async (_targetDir: string): Promise<any> => {
    throw missingPathError();
  }),
  unlink: vi.fn(async (_path: string) => {}),
  rm: vi.fn(async (_path: string, _options?: unknown) => {}),
}));

function missingPathError(): Error & { code: string } {
  return Object.assign(new Error("ENOENT"), { code: "ENOENT" });
}

const execMock = vi.hoisted(() =>
  vi.fn((command: string, options: { cwd?: string }, callback: (error: Error | null, stdout: string) => void) => {
    if (command.includes("rev-parse --git-common-dir")) {
      if (options.cwd?.startsWith("/repo")) {
        callback(null, "/repo/.git\n");
        return;
      }
      callback(null, "/main-checkout/.git\n");
      return;
    }
    callback(new Error(`Unexpected command: ${command}`), "");
  }),
);

vi.mock("node:os", () => ({
  homedir: () => "/home/tester",
}));

vi.mock("node:fs", () => fsMocks);
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  ...fsPromiseMocks,
}));
vi.mock("node:child_process", () => ({
  exec: execMock,
}));

import { ensureQuestmasterIntegration } from "./quest-integration.js";
import { installQuestSkill, renderQuestSkillTemplate } from "./quest-skill.js";

function writtenFile(path: string): string {
  const write = [...fsMocks.writeFileSync.mock.calls, ...fsPromiseMocks.writeFile.mock.calls].find(
    (call: unknown[]) => call[0] === path,
  ) as unknown[] | undefined;
  expect(write).toBeDefined();
  return String(write?.[1] ?? "");
}

function writtenSkillPaths(): string[] {
  return fsPromiseMocks.writeFile.mock.calls.map((call: unknown[]) => String(call[0]));
}

describe("renderQuestSkillTemplate", () => {
  // The block syntax is how templates mark guidance that exists only while
  // quizzes are on; markers never reach agents, and broken blocks fail loudly.
  const template = ["a", "<!-- if quest-quizzes -->", "on", "<!-- else -->", "off", "<!-- end if -->", "b"].join("\n");

  it("keeps the matching branch and drops the markers", () => {
    expect(renderQuestSkillTemplate(template, { questQuizzes: true })).toBe("a\non\nb");
    expect(renderQuestSkillTemplate(template, { questQuizzes: false })).toBe("a\noff\nb");
  });

  it("rejects unclosed or misplaced markers", () => {
    expect(() => renderQuestSkillTemplate("<!-- if quest-quizzes -->\nx", { questQuizzes: true })).toThrow(/Unclosed/);
    expect(() => renderQuestSkillTemplate("x\n<!-- end if -->", { questQuizzes: true })).toThrow(/Misplaced/);
  });
});

describe("ensureQuestmasterIntegration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fsMocks.existsSync.mockReturnValue(false);
    fsPromiseMocks.lstat.mockImplementation(async (_targetDir: string) => {
      throw missingPathError();
    });
  });

  it.each([false, true])("writes rendered quest files to both supported homes (quizzes=%s)", async (questQuizzes) => {
    // Prove installations receive the complete current templates rendered for
    // the Quest Quizzes setting, not just a few policy phrases. All writes and
    // cleanup remain mocked.
    await ensureQuestmasterIntegration(3456, "/repo/web", { questQuizzes });
    for (const [filename, template] of [
      ["SKILL.md", "quest-skill-docs.md"],
      ["memory-completion.md", "quest-memory-completion.md"],
    ]) {
      const canonical = await readFile(new URL(`./templates/${template}`, import.meta.url), "utf-8");
      for (const home of [".claude", ".agents"]) {
        expect(writtenFile(`/home/tester/${home}/skills/quest/${filename}`)).toBe(
          renderQuestSkillTemplate(canonical, { questQuizzes }),
        );
      }
    }
    expect(writtenSkillPaths()).not.toContain("/home/tester/.codex/skills/quest/SKILL.md");
  });

  it("tells agents nothing about quizzes while the Quest Quizzes setting is off", async () => {
    // The setting's contract: with quizzes off, no generated quest skill file
    // mentions them and an earlier quiz.md is removed, so agents never write one.
    await installQuestSkill({ questQuizzes: false });
    const questSkillWrites = fsPromiseMocks.writeFile.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes("/skills/quest/"),
    );
    expect(questSkillWrites).toHaveLength(4);
    for (const call of questSkillWrites) expect(String(call[1])).not.toMatch(/quiz/i);
    for (const home of [".claude", ".agents"]) {
      expect(fsPromiseMocks.rm).toHaveBeenCalledWith(`/home/tester/${home}/skills/quest/quiz.md`, { force: true });
    }
  });

  it("installs the quiz guide and its pointers while the Quest Quizzes setting is on", async () => {
    // Turning the setting on restores today's guidance: quiz.md, the skill's
    // pointer and trigger, the quiz commands, and the Memory section.
    await installQuestSkill({ questQuizzes: true });
    const quizGuide = await readFile(new URL("./templates/quest-quiz.md", import.meta.url), "utf-8");
    for (const home of [".claude", ".agents"]) {
      expect(writtenFile(`/home/tester/${home}/skills/quest/quiz.md`)).toBe(quizGuide);
      const skill = writtenFile(`/home/tester/${home}/skills/quest/SKILL.md`);
      expect(skill).toMatch(/^---\nname: quest\ndescription: ".*asks to be quizzed on a topic\."\n---\n/);
      expect(skill).toContain("quest quiz set <id>");
      expect(skill).toContain("Read `quiz.md`");
      expect(skill).not.toMatch(/<!-- (if quest-quizzes|else|end if) -->/);
      expect(writtenFile(`/home/tester/${home}/skills/quest/memory-completion.md`)).toContain("## Quest quiz metadata");
    }
    expect(fsPromiseMocks.rm).not.toHaveBeenCalledWith(expect.stringContaining("quiz.md"), expect.anything());
  });

  it("installs the generated memory skill for Claude and the shared non-Claude skill home", async () => {
    // Every Takode user's agents load the memory workflow from this generated skill, so it must
    // reach both backends from the canonical template, like the quest skill.
    await ensureQuestmasterIntegration(3456, "/repo/web");
    const canonical = await readFile(new URL("./templates/memory-skill-docs.md", import.meta.url), "utf-8");
    for (const home of [".claude", ".agents"]) {
      expect(writtenFile(`/home/tester/${home}/skills/memory/SKILL.md`)).toBe(canonical);
    }
  });

  it("replaces stale agents quest symlinks before writing the generated quest skill", async () => {
    // Covers the legacy migration state where ~/.agents/skills/quest pointed at
    // ~/.codex/skills/quest. The generated quest skill must become a real,
    // current agents skill before legacy Codex cleanup can remove that target.
    fsPromiseMocks.lstat.mockImplementation(async (targetDir: string) => {
      if (targetDir === "/home/tester/.agents/skills/quest") {
        return { isSymbolicLink: () => true, isDirectory: () => false };
      }
      throw missingPathError();
    });

    await ensureQuestmasterIntegration(3456, "/repo/web");

    expect(fsPromiseMocks.unlink).toHaveBeenCalledWith("/home/tester/.agents/skills/quest");
    expect(fsPromiseMocks.mkdir).toHaveBeenCalledWith("/home/tester/.agents/skills/quest", { recursive: true });
    expect(fsPromiseMocks.writeFile).toHaveBeenCalledWith(
      "/home/tester/.agents/skills/quest/SKILL.md",
      expect.stringContaining("name: quest"),
      "utf-8",
    );
    const unlinkCallIndex = fsPromiseMocks.unlink.mock.calls.findIndex(
      (call: unknown[]) => call[0] === "/home/tester/.agents/skills/quest",
    );
    const writeCallIndex = fsPromiseMocks.writeFile.mock.calls.findIndex(
      (call: unknown[]) => call[0] === "/home/tester/.agents/skills/quest/SKILL.md",
    );
    expect(fsPromiseMocks.unlink.mock.invocationCallOrder[unlinkCallIndex]).toBeLessThan(
      fsPromiseMocks.writeFile.mock.invocationCallOrder[writeCallIndex]!,
    );
  });

  it("writes a copied global quest wrapper targeting the stable main checkout", async () => {
    await ensureQuestmasterIntegration(3456, "/repo/worktrees/wt-1/web");

    const sharedWrite = fsMocks.writeFileSync.mock.calls.find(
      (call) => call[0] === "/home/tester/.companion/bin/quest",
    );
    expect(sharedWrite).toBeDefined();

    const sharedWrapper = String(sharedWrite?.[1] ?? "");
    expect(sharedWrapper).toContain('exec bun --cwd "/repo/web" "/repo/web/bin/quest.ts" "$@"');
    expect(sharedWrapper).toContain('exec "$HOME/.bun/bin/bun" --cwd "/repo/web" "/repo/web/bin/quest.ts" "$@"');
    expect(sharedWrapper).not.toContain("/repo/worktrees/wt-1/web/bin/quest.ts");
    expect(fsMocks.writeFileSync).not.toHaveBeenCalledWith(
      "/home/tester/.companion/bin/servers/server-a/quest",
      expect.anything(),
      "utf-8",
    );

    const memoryWrite = fsMocks.writeFileSync.mock.calls.find(
      (call) => call[0] === "/home/tester/.companion/bin/memory",
    );
    expect(memoryWrite).toBeDefined();
    const memoryWrapper = String(memoryWrite?.[1] ?? "");
    expect(memoryWrapper).toContain('exec bun --cwd "/repo/web" "/repo/web/bin/memory.ts" "$@"');
    expect(memoryWrapper).not.toContain("/repo/worktrees/wt-1/web/bin/memory.ts");

    const streamWrite = fsMocks.writeFileSync.mock.calls.find(
      (call) => call[0] === "/home/tester/.companion/bin/stream",
    );
    expect(streamWrite).toBeDefined();
    const streamWrapper = String(streamWrite?.[1] ?? "");
    expect(streamWrapper).toContain('exec bun --cwd "/repo/web" "/repo/web/bin/stream.ts" "$@"');
    expect(streamWrapper).not.toContain("/repo/worktrees/wt-1/web/bin/stream.ts");
  });

  it("writes ~/.local/bin quest, memory, and stream shims that delegate to ~/.companion/bin", async () => {
    await ensureQuestmasterIntegration(3456, "/repo/web");

    expect(fsMocks.mkdirSync).toHaveBeenCalledWith("/home/tester/.local/bin", { recursive: true });
    expect(fsMocks.writeFileSync).toHaveBeenCalledWith(
      "/home/tester/.local/bin/quest",
      expect.stringContaining('exec "$HOME/.companion/bin/quest" "$@"'),
      "utf-8",
    );
    expect(fsMocks.chmodSync).toHaveBeenCalledWith("/home/tester/.local/bin/quest", 0o755);
    expect(fsMocks.writeFileSync).toHaveBeenCalledWith(
      "/home/tester/.local/bin/memory",
      expect.stringContaining('exec "$HOME/.companion/bin/memory" "$@"'),
      "utf-8",
    );
    expect(fsMocks.chmodSync).toHaveBeenCalledWith("/home/tester/.local/bin/memory", 0o755);
    expect(fsMocks.writeFileSync).toHaveBeenCalledWith(
      "/home/tester/.local/bin/stream",
      expect.stringContaining('exec "$HOME/.companion/bin/stream" "$@"'),
      "utf-8",
    );
    expect(fsMocks.chmodSync).toHaveBeenCalledWith("/home/tester/.local/bin/stream", 0o755);
  });

  it("writes a ~/.local/bin/rg compatibility shim", async () => {
    await ensureQuestmasterIntegration(3456, "/repo/web");

    expect(fsMocks.writeFileSync).toHaveBeenCalledWith(
      "/home/tester/.local/bin/rg",
      expect.stringContaining("rg (companion shim) 0.0.0"),
      "utf-8",
    );
    expect(fsMocks.writeFileSync).toHaveBeenCalledWith(
      "/home/tester/.local/bin/rg",
      expect.stringContaining('if [ "$1" = "--files" ]; then'),
      "utf-8",
    );
    expect(fsMocks.writeFileSync).toHaveBeenCalledWith(
      "/home/tester/.local/bin/rg",
      expect.stringContaining("grep_args=("),
      "utf-8",
    );
    expect(fsMocks.writeFileSync).toHaveBeenCalledWith(
      "/home/tester/.local/bin/rg",
      expect.stringContaining('exec grep "${grep_args[@]}" -- "$pattern" "${positional[@]:1}"'),
      "utf-8",
    );
    expect(fsMocks.chmodSync).toHaveBeenCalledWith("/home/tester/.local/bin/rg", 0o755);
  });

  it("keeps copied quest wrappers identical across worktrees of the same repo", async () => {
    await ensureQuestmasterIntegration(3456, "/repo/worktrees/wt-a/web");
    await ensureQuestmasterIntegration(3456, "/repo/worktrees/wt-b/web");

    const sharedWrites = fsMocks.writeFileSync.mock.calls.filter(
      (call) => call[0] === "/home/tester/.companion/bin/quest",
    );
    expect(sharedWrites).toHaveLength(2);
    expect(sharedWrites[0]?.[1]).toBe(sharedWrites[1]?.[1]);

    const sharedWrapper = String(sharedWrites[1]?.[1] ?? "");
    expect(sharedWrapper).toContain("/repo/web/bin/quest.ts");
    expect(sharedWrapper).not.toContain("/repo/worktrees/wt-a/web/bin/quest.ts");
    expect(sharedWrapper).not.toContain("/repo/worktrees/wt-b/web/bin/quest.ts");
  });
});
