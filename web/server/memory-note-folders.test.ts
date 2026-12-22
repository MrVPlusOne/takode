import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMemoryCommand, type MemoryCommandContext } from "./memory-command.js";
import { readHelpfulMarks, readVerifiedMarks } from "./memory-repo-layout.js";
import { readMemoryUsage } from "./memory-usage-log.js";
import { MEMORY_NOTE_CHAR_LIMIT } from "./workstream-memory-types.js";

const execFileAsync = promisify(execFile);
let root: string;

beforeEach(async () => {
  root = join(await mkdtemp(join(tmpdir(), "memory-note-folders-")), "repo");
  await mkdir(root, { recursive: true });
  await execFileAsync("git", ["-C", root, "init", "-q"]);
});

afterEach(async () => {
  await rm(join(root, ".."), { recursive: true, force: true });
});

async function file(path: string, content: string): Promise<void> {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), content);
}

const note = (description: string, body = "Body.", type = "knowledge", extra = "") =>
  `---\ndescription: "${description}"\ntype: ${type}\n${extra}source:\n  - q-1\n---\n\n${body}\n`;
const readme = (description: string, kind = false) =>
  `---\ndescription: "${description}"\n${kind ? "kind: note\n" : ""}---\n`;

async function commitAll(): Promise<void> {
  await execFileAsync("git", ["-C", root, "add", "-A"]);
  await execFileAsync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "seed"]);
}

/** A topic folder with five small notes, committed, so folder rules start clean. */
async function seedTopic(folder = "tools"): Promise<void> {
  await file(`${folder}/README.md`, readme(`Read for ${folder}.`));
  for (const name of ["a", "b", "c", "d", "e"])
    await file(`${folder}/${folder}-${name}.md`, note(`Read when ${name}.`));
  await commitAll();
}

/** Run a memory command as a session that the server knows works on `quest` (q-7 by default) in Work. */
function as(session: string, extra: Partial<MemoryCommandContext> = {}, quest = "q-7") {
  return (args: string[], draft = "") =>
    runMemoryCommand(args, {
      defaults: { root },
      session,
      describeSession: (id) => ({
        session: id,
        sessionNum: Number(id.replace(/\D/g, "")) || undefined,
        quest,
        phase: "work",
        questLeader: "s5",
      }),
      readTextFile: async () => draft,
      ...extra,
    });
}

describe("note size and note folder lint", () => {
  // A note past the limit can't reach its reader whole (Claude previews long output), so the
  // session that changes it must turn it into a note folder; untouched big notes only warn.
  it("refuses a commit that changes a note over the size limit, and only warns about others", async () => {
    await seedTopic();
    await file("tools/tools-big.md", note("Read when big.", "x".repeat(MEMORY_NOTE_CHAR_LIMIT)));
    await commitAll();
    const run = as("s1");

    const untouched = await run(["lint"]);
    expect(untouched.exitCode).toBe(0);
    expect(untouched.stdout).toContain("No uncommitted changes.");
    // Its size, and its one long line.
    expect(untouched.stdout).toMatch(/Elsewhere: 2 warnings about notes and folders you didn't change/);

    await file("tools/tools-big.md", note("Read when big.", "y".repeat(MEMORY_NOTE_CHAR_LIMIT)));
    const changed = await run(["lint"]);
    expect(changed.exitCode).toBe(1);
    expect(changed.stdout).toContain("What you changed");
    expect(changed.stdout).toMatch(/error: tools\/tools-big\.md: Note has [\d,]+ characters, over the 24,000 limit/);
    expect(changed.stdout).toContain("look at tools/ as a whole");
    await run(["lock", "acquire"]);
    const commit = await run(["commit", "--message", "Grow", "--source", "q-7", "--quest", "q-7"]);
    expect(commit.exitCode).toBe(1);
    expect(commit.stderr).toContain("over the 24,000 limit");
  });

  // Splitting the note into a note folder is the fix: README with `kind: note`, the notes
  // inside it, and references to the old path pointed at the folder.
  it("accepts the split into a note folder and checks the folder's own rules", async () => {
    await seedTopic();
    await file("tools/tools-a.md", note("Read when a.", "See [big](tools-big.md)."));
    await file("tools/tools-big.md", note("Read when big.", "x".repeat(MEMORY_NOTE_CHAR_LIMIT)));
    await commitAll();
    const run = as("s1");
    await run(["lock", "acquire"]);

    await rm(join(root, "tools/tools-big.md"));
    await file("tools/tools-big/README.md", readme("Read when big.", true));
    await file(
      "tools/tools-big/tools-big-setup.md",
      note("Read before setting up big.", "x".repeat(12_000), "procedure"),
    );
    // A link to the split note blocks the commit: removing the note put it in scope.
    const lint = await run(["lint"]);
    expect(lint.stdout).toContain(
      "error: tools/tools-a.md: Reference to tools/tools-big.md, which is now the note folder tools/tools-big/",
    );
    // One note is not a folder's worth; that is advice, not a block.
    expect(lint.stdout).toContain("suggestion: tools/tools-big/: Note folder has 1 entry; keep 2-25");
    await file("tools/tools-a.md", note("Read when a.", "See [big](tools-big/README.md)."));
    await file("tools/tools-big/tools-big-history.md", note("Read for big's history.", "x".repeat(12_000), "decision"));
    const commit = await run(["commit", "--message", "Split big", "--source", "q-7", "--quest", "q-7"]);
    expect(commit.stderr).toBe("");
    expect(commit.stdout).toMatch(/^committed /);

    // Folder rules: a note folder belongs in a topic folder; a folder in a topic folder is a note folder.
    await file("loose/README.md", readme("Read when loose.", true));
    await file("loose/loose-a.md", note("Read when loose a."));
    await file("tools/plain/README.md", readme("Read for plain."));
    await file("tools/plain/plain-a.md", note("Read when plain a."));
    const all = (await run(["lint", "--all"])).stdout;
    expect(all).toContain("loose/: A note folder belongs inside a topic folder");
    expect(all).toContain("tools/plain/: A folder inside a topic or note folder is a note folder");
  });

  // A split once failed in use: pointing two big notes' links at the new folder pulled their size
  // into the commit, so the agent abandoned the split. Fixing references must not require
  // splitting the referring note; adding content to it still does.
  it("lets a big note's references follow a split without splitting it, but not new content", async () => {
    await seedTopic();
    const words = (n: number) => "word ".repeat(n);
    await file(
      "tools/tools-huge.md",
      note("Read when huge.", `See tools/tools-old.md and [old](tools-old.md).\n\n${words(5_000)}`),
    );
    await file("tools/tools-old.md", note("Read when old.", "Old."));
    await commitAll();
    const run = as("s1");
    await run(["lock", "acquire"]);
    await rm(join(root, "tools/tools-old.md"));
    await file("tools/tools-old/README.md", readme("Read when old.", true));
    await file("tools/tools-old/tools-old-a.md", note("Read for old a.", "A."));
    await file("tools/tools-old/tools-old-b.md", note("Read for old b.", "B."));
    await file(
      "tools/tools-huge.md",
      note("Read when huge.", `See tools/tools-old/ and [old](tools-old/tools-old-a.md).\n\n${words(5_000)}`),
    );
    const lint = await run(["lint"]);
    expect(lint.stdout).toMatch(
      /suggestion: tools\/tools-huge\.md: Note has [\d,]+ characters.*only updates its references/,
    );
    const commit = await run(["commit", "--message", "Split old", "--source", "q-7", "--quest", "q-7"]);
    expect(commit.stderr).toBe("");

    await file(
      "tools/tools-huge.md",
      note("Read when huge.", `See tools/tools-old/ and [old](tools-old/tools-old-a.md). New fact.\n\n${words(5_000)}`),
    );
    expect((await run(["lint"])).stdout).toMatch(/error: tools\/tools-huge\.md: Note has [\d,]+ characters, over/);
  });

  it("suggests breaking up very long paragraphs without blocking the commit", async () => {
    await seedTopic();
    await file("tools/tools-a.md", note("Read when a.", `Intro.\n\n- ${"word ".repeat(700)}`));
    const run = as("s1");
    const lint = await run(["lint"]);
    expect(lint.exitCode).toBe(0);
    expect(lint.stdout).toMatch(
      /suggestion: tools\/tools-a\.md: A paragraph or list item over 3,000 characters \(line 10\)/,
    );
  });
});

describe("note folder reads", () => {
  it("prints a note folder's index for the folder and for the note it grew from", async () => {
    await seedTopic();
    await file("tools/tako/README.md", readme("Read before changing Tako.", true));
    await file(
      "tools/tako/tako-setup.md",
      note("Read before setting up Tako.", "Setup.", "procedure", "updated: 2026-12-01\n"),
    );
    await file(
      "tools/tako/tako-evals.md",
      note("Read before evaluating Tako.", "Evals.", "knowledge", "updated: 2026-12-02\n"),
    );
    const run = as("s1");

    const folder = await run(["read", "tools/tako"]);
    expect(folder.exitCode).toBe(0);
    expect(folder.stdout.split("\n")).toEqual([
      "tools/tako/ (note folder, 2 notes, <1 KB): Read before changing Tako.",
      "A command that prints over 30,000 characters may reach you only as a short preview; read more than that in separate calls.",
      "├─ tako-evals.md (knowledge, <1 KB, 2026-12-02): Read before evaluating Tako.",
      "└─ tako-setup.md (procedure, <1 KB, 2026-12-01): Read before setting up Tako.",
      "",
    ]);
    // Old references to the note still lead somewhere useful.
    const old = await run(["read", "tools/tako.md"]);
    expect(old.exitCode).toBe(0);
    expect(old.stdout).toContain("tools/tako.md is now the note folder tools/tako/.");
    expect(old.stdout).toContain("tako-setup.md (procedure");
    expect((await run(["read", "tools/missing.md"])).stderr).toContain("Not a memory note: tools/missing.md");
  });
});

describe("memory usage records", () => {
  // Reads are recorded per session and quest, so Memory sees what its quest relied on, a
  // helpful mark says why, and curation can count reads.
  it("records reads, lists them for the quest's Memory, and keeps reasons with helpful marks", async () => {
    await seedTopic();
    const worker = as("s12");
    expect((await worker(["read", "tools/tools-a.md", "tools/tools-b.md"])).exitCode).toBe(0);
    const events = await readMemoryUsage(root);
    expect(events.map((event) => [event.kind, event.path, event.quest, event.phase, event.sessionNum])).toEqual([
      ["read", "tools/tools-a.md", "q-7", "work", 12],
      ["read", "tools/tools-b.md", "q-7", "work", 12],
    ]);
    expect(events[0]!.version).toMatch(/^[0-9a-f]{64}$/);

    expect((await worker(["helpful", "tools/tools-a.md", "--why", "named the right flag"])).exitCode).toBe(0);
    expect((await readHelpfulMarks(root))["tools/tools-a.md"]).toBeDefined();
    expect((await readMemoryUsage(root)).at(-1)).toMatchObject({
      kind: "helpful",
      why: "named the right flag",
      quest: "q-7",
    });

    const lint = (await worker(["lint"])).stdout;
    expect(lint).toContain("Notes read for q-7");
    expect(lint).toContain("  tools/tools-a.md (work #12; marked helpful)");
    expect(lint).toContain("  tools/tools-b.md (work #12)");

    // Reading a note again (to edit it, say) still counts one reader.
    await worker(["read", "tools/tools-a.md"]);
    const all = (await worker(["catalog", "show", "--all"])).stdout;
    expect(all).toContain("tools/tools-a.md (<1 KB; 1 reader, 1 helpful): Read when a.");
    expect(all).toContain("tools/tools-c.md (<1 KB; 0 readers, 0 helpful): Read when c.");

    // A local read-only run (no server) records nothing.
    await runMemoryCommand(["read", "tools/tools-c.md"], {
      defaults: { root },
      readOnly: true,
      readTextFile: async () => "",
    });
    expect((await readMemoryUsage(root)).some((event) => event.path === "tools/tools-c.md")).toBe(false);
  });

  // `memory verify` confirms a `current` note without editing it, so its staleness warning
  // and lost pin come back only when nobody has checked it for 30 days.
  it("clears a stale current note's warning with memory verify", async () => {
    await seedTopic();
    await file("tools/tools-state.md", note("Read for the live state.", "State.", "current", "updated: 2020-01-01\n"));
    await commitAll();
    const run = as("s1");
    // Reading it asks the reader to verify it, since lint's advice reaches only agents that edit it.
    const read = (await run(["read", "tools/tools-state.md"])).stdout;
    expect(read).toContain("[This current note was last updated or verified on 2020-01-01.");
    expect(read).toContain('memory verify tools/tools-state.md --why "<what you checked>"');
    expect((await run(["read", "tools/tools-a.md"])).stdout).not.toContain("memory verify");
    expect((await run(["lint", "--all"])).stdout).toContain(
      "tools/tools-state.md: Current note last updated 2020-01-01",
    );
    expect((await run(["verify", "tools/tools-state.md"])).stderr).toContain("--why is required");
    expect((await run(["verify", "tools/tools-state.md", "--why", "matches the running setup"])).exitCode).toBe(0);
    expect((await readVerifiedMarks(root))["tools/tools-state.md"]).toBeDefined();
    expect((await run(["lint", "--all"])).stdout).not.toContain("Current note last updated");
    expect((await run(["read", "tools/tools-state.md"])).stdout).not.toContain("memory verify");
  });

  it("drops a removed note's helpful and verified marks", async () => {
    await seedTopic();
    const run = as("s1");
    await run(["helpful", "tools/tools-e.md", "--why", "x"]);
    await run(["verify", "tools/tools-e.md", "--why", "y"]);
    await run(["lock", "acquire"]);
    expect((await run(["rm", "tools/tools-e.md"])).exitCode).toBe(0);
    expect(await readHelpfulMarks(root)).toEqual({});
    expect(await readVerifiedMarks(root)).toEqual({});
  });
});

describe("memory correction notices", () => {
  // A `supersede` commit corrects what notes said: sessions that read an earlier version
  // are told which notes changed and why, and nobody else is (the committer, sessions that
  // already read the corrected text, archived sessions, and ordinary updates). Nor is the
  // correcting quest's own team: in use, leaders were woken about their own quest's corrections.
  it("tells sessions that read the old version, only for corrections", async () => {
    await seedTopic();
    const told: { session: string; text: string; notes: string[] }[] = [];
    const notifySession = (session: string, notice: { text: string; notes: string[] }) => {
      if (session === "s4") return false; // Archived.
      told.push({ session, ...notice });
      return true;
    };
    for (const reader of ["s2", "s3", "s4"]) await as(reader, {}, "q-8")(["read", "tools/tools-a.md"]);
    // The quest's leader and another session of the same quest read it too.
    await as("s5", {}, "")(["read", "tools/tools-a.md"]);
    await as("s6")(["read", "tools/tools-a.md"]);
    const writer = as("s9", { notifySession });
    await writer(["read", "tools/tools-a.md"]);
    await writer(["lock", "acquire"]);

    await writer(["write", "tools/tools-a.md", "--file", "-"], note("Read when a.", "Updated."));
    expect(
      (await writer(["commit", "--message", "Add a detail", "--source", "q-7", "--quest", "q-7"])).stdout,
    ).not.toContain("Told");
    expect(told).toEqual([]);

    // s3 reads the updated version before the correction; it still gets told about the correction.
    await as("s3", {}, "q-8")(["read", "tools/tools-a.md"]);
    await writer(["write", "tools/tools-a.md", "--file", "-"], note("Read when a.", "Corrected."));
    const commit = await writer([
      "commit",
      "--message",
      "The flag is --fast, not --quick",
      "--source",
      "q-7",
      "--quest",
      "q-7",
      "--operation",
      "supersede",
    ]);
    expect(commit.stdout).toContain("Told 2 session(s) that read the earlier version");
    expect(told.map((entry) => entry.session).sort()).toEqual(["s2", "s3"]);
    // The notes travel with the text, so a later correction of the same note can replace a waiting notice.
    expect(told[0]!.notes).toEqual(["tools/tools-a.md"]);
    expect(told[0]!.text).toBe(
      [
        '[Memory correction] `tools/tools-a.md` was corrected after you read it: "The flag is --fast, not --quick" (#9, q-7).',
        "",
        "If your work relies on what it said before, check it against the corrected version.",
        "Re-read: `memory read tools/tools-a.md`",
      ].join("\n"),
    );
    expect(await readFile(join(root, "tools/tools-a.md"), "utf-8")).toContain("Corrected.");
  });
});
