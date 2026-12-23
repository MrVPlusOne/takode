import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMemoryHandle, renderMemoryCatalogView, RECENT_NOTE_LIMIT } from "./memory-catalog-view.js";
import { writeHelpfulMarks } from "./memory-repo-layout.js";
import { scanMemoryCatalog } from "./workstream-memory-store.js";

const execFileAsync = promisify(execFile);

let root: string;

beforeEach(async () => {
  root = join(await mkdtemp(join(tmpdir(), "memory-catalog-view-")), "repo");
  await mkdir(root, { recursive: true });
  await execFileAsync("git", ["-C", root, "init", "-q"]);
});

afterEach(async () => {
  await rm(join(root, ".."), { recursive: true, force: true });
});

async function note(path: string, fields: Record<string, string>, body = "Body."): Promise<void> {
  await mkdir(join(root, path, ".."), { recursive: true });
  const frontmatter = Object.entries(fields).map(([key, value]) => `${key}: ${value}`);
  await writeFile(join(root, path), ["---", ...frontmatter, "source:", "  - q-1", "---", "", body, ""].join("\n"));
}

async function readme(folder: string, description: string): Promise<void> {
  await mkdir(join(root, folder), { recursive: true });
  await writeFile(join(root, folder, "README.md"), `---\ndescription: "${description}"\n---\n`);
}

const catalog = () => scanMemoryCatalog({ root });

/** A catalog line without the size folder listings add after the path, such as ` (<1 KB)`. */
const withoutSize = (line: string) => line.replace(/ \((?:<1|\d+) KB(?:; [^)]*)?\)/, "");

describe("memory catalog view", () => {
  it("lists recently touched notes and one line per top-level folder, with a handle", async () => {
    // The recent list ranks by last touch (edit or helpful mark), pins fresh `current` notes and
    // leaves evidence/reference notes to their folders; folder lines count notes and recent ones.
    await readme("codex", "Read for Codex: recovery and models.");
    await note("codex/old-decision.md", { description: '"Read when old."', type: "decision", updated: "2026-01-01" });
    await note("codex/new-decision.md", { description: '"Read when new."', type: "decision", updated: "2026-09-01" });
    await note("codex/evidence.md", { description: '"Read for evidence."', type: "artifact", updated: "2026-10-01" });
    await note("codex/live.md", { description: '"Read for live state."', type: "current", updated: "2025-01-01" });
    await writeHelpfulMarks(root, { "codex/old-decision.md": "2026-10-02" });

    const view = await renderMemoryCatalogView(await catalog(), { mode: "overview" });

    const recent = view.text.split("\n").filter((line) => line.startsWith("codex/") && line.includes(".md:"));
    expect(recent).toEqual([
      "codex/live.md: Read for live state.",
      "codex/new-decision.md: Read when new.",
      "codex/old-decision.md: Read when old.",
    ]);
    expect(view.text).toContain("codex/ (4 notes; 3 in recent list): Read for Codex: recovery and models.");
    expect(view.handle).toMatch(/^mem-[0-9a-f]{10}$/);
    expect(
      view.text.endsWith(
        `[memory handle: ${view.handle}. Pass --seen ${view.handle} to your next memory catalog command.]`,
      ),
    ).toBe(true);
  });

  // The overview tells the reader where its session and the memory repo are,
  // right under the repo line; folder listings do not repeat it.
  it("shows the machine line under the repo line in the overview only", async () => {
    await note("topic/a.md", { description: '"Read when a."', type: "decision", updated: "2026-09-01" });
    const machine = "This session runs on machine `devbox`.";
    const overview = await renderMemoryCatalogView(await catalog(), { mode: "overview" }, { machine });
    const lines = overview.text.split("\n");
    expect(lines[0]).toMatch(/^Memory repo: /);
    expect(lines[1]).toBe(machine);
    const folder = await renderMemoryCatalogView(await catalog(), { mode: "folder", folder: "topic" }, { machine });
    expect(folder.text).not.toContain(machine);
  });

  // Every note records its machines; to stay small, the catalog names the most common
  // machine once and tags only notes written elsewhere or on several machines.
  it("tags notes not written on the repo's default machine alone", async () => {
    const fields = (machines: string) => ({ description: '"Read when x."', type: "decision", machines });
    await note("topic/a.md", fields("[laptop]"));
    await note("topic/b.md", fields("[laptop]"));
    await note("topic/c.md", fields("[devbox]"));
    await note("topic/d.md", fields("[laptop, devbox]"));
    await note("topic/e.md", { description: '"Read when x."', type: "decision" });

    const expected = [
      "Notes were written on machine `laptop` unless tagged with other machines after the path, like `note.md [other-machine]`.",
      "topic/a.md: Read when x.",
      "topic/b.md: Read when x.",
      "topic/c.md [devbox]: Read when x.",
      "topic/d.md [laptop, devbox]: Read when x.",
      "topic/e.md [unknown machine]: Read when x.",
    ];
    for (const request of [{ mode: "overview" }, { mode: "folder", folder: "topic" }, { mode: "all" }] as const) {
      const lines = (await renderMemoryCatalogView(await catalog(), request)).text.split("\n").map(withoutSize);
      expect({ request, lines: lines.filter((line) => expected.includes(line)) }).toEqual({ request, lines: expected });
    }

    // When the default machine changes, lines whose tag changed are shown again despite --seen.
    const first = await renderMemoryCatalogView(await catalog(), { mode: "folder", folder: "topic" });
    await note("topic/f.md", fields("[devbox]"));
    await note("topic/g.md", fields("[devbox]"));
    const second = await renderMemoryCatalogView(
      await catalog(),
      { mode: "folder", folder: "topic" },
      { seen: first.handle },
    );
    expect(second.text).toContain("Notes were written on machine `devbox`");
    expect(second.text).toContain("topic/a.md [laptop] (<1 KB): Read when x.");
    expect(second.text).toContain("topic/f.md (<1 KB): Read when x.");
    expect(second.text).not.toContain("topic/d.md");
  });

  it("leaves notes untagged while no note records a machine", async () => {
    await note("topic/a.md", { description: '"Read when a."', type: "decision" });
    const view = await renderMemoryCatalogView(await catalog(), { mode: "overview" });
    expect(view.text).not.toContain("machine");
    expect(view.text).toContain("topic/a.md: Read when a.");
  });

  it("caps the recent list and ranks by the later of edit and helpful dates", async () => {
    for (let index = 0; index < RECENT_NOTE_LIMIT + 2; index++) {
      const day = String(1 + (index % 28)).padStart(2, "0");
      await note(`topic/note-${String(index).padStart(2, "0")}.md`, {
        description: `"Read for note ${index}."`,
        type: "knowledge",
        updated: `2026-0${1 + Math.floor(index / 28)}-${day}`,
      });
    }
    // note-00 is the oldest edit, but a recent helpful mark counts as touching it.
    await writeHelpfulMarks(root, { "topic/note-00.md": "2026-12-31" });

    const view = await renderMemoryCatalogView(await catalog(), { mode: "overview" });
    const listed = view.text.split("\n").filter((line) => line.startsWith("topic/note-"));
    expect(listed).toHaveLength(RECENT_NOTE_LIMIT);
    expect(listed.some((line) => line.startsWith("topic/note-00.md"))).toBe(true);
    expect(listed.some((line) => line.startsWith("topic/note-01.md"))).toBe(false);
  });

  it("omits entries already shown under a handle, counts them, and reprints changed ones", async () => {
    await readme("voice", "Read for voice.");
    await note("voice/a.md", { description: '"Read when a."', type: "decision", updated: "2026-09-01" });
    await note("voice/b.md", { description: '"Read when b."', type: "artifact", updated: "2026-09-01" });

    const first = await renderMemoryCatalogView(await catalog(), { mode: "overview" });
    // a.md was shown in the recent list; b.md (artifact) was not.
    const listing = await renderMemoryCatalogView(
      await catalog(),
      { mode: "folder", folder: "voice" },
      { seen: first.handle },
    );
    expect(listing.text).not.toContain("voice/a.md");
    expect(listing.text).toContain("voice/b.md (<1 KB): Read when b.");
    expect(listing.omitted).toBe(1);
    expect(listing.text).toContain("1 entry omitted as already shown");

    const again = await renderMemoryCatalogView(
      await catalog(),
      { mode: "folder", folder: "voice" },
      { seen: listing.handle },
    );
    expect(again.omitted).toBe(2);
    expect(again.handle).toBe(listing.handle); // Nothing new shown: the same set, the same handle.

    await note("voice/a.md", { description: '"Read when a changed."', type: "decision", updated: "2026-09-02" });
    const changed = await renderMemoryCatalogView(
      await catalog(),
      { mode: "folder", folder: "voice" },
      { seen: listing.handle },
    );
    expect(changed.text).toContain("voice/a.md (<1 KB): Read when a changed.");
    expect(changed.omitted).toBe(1);
  });

  it("keeps handles independent, so a subagent's reads never change the parent's", async () => {
    await note("voice/a.md", { description: '"Read when a."', type: "artifact" });
    await note("voice/b.md", { description: '"Read when b."', type: "artifact" });
    const parent = await renderMemoryCatalogView(await catalog(), { mode: "overview" });

    // A subagent handed the parent's handle lists the folder and gets its own newer handle.
    const child = await renderMemoryCatalogView(
      await catalog(),
      { mode: "folder", folder: "voice" },
      { seen: parent.handle },
    );
    expect(child.omitted).toBe(0);
    // The parent still holds its own handle and sees the full listing.
    const parentListing = await renderMemoryCatalogView(
      await catalog(),
      { mode: "folder", folder: "voice" },
      { seen: parent.handle },
    );
    expect(parentListing.omitted).toBe(0);
    expect(parentListing.text).toContain("voice/a.md");
  });

  it("falls back to full output for unknown handles and stores each set once", async () => {
    await note("voice/a.md", { description: '"Read when a."', type: "decision" });
    const view = await renderMemoryCatalogView(
      await catalog(),
      { mode: "folder", folder: "voice" },
      { seen: "mem-0000000000" },
    );
    expect(view.unknownHandle).toBe(true);
    expect(view.text).toContain("voice/a.md");
    expect(view.text).toContain("unknown handle mem-0000000000; showing full output.");

    await renderMemoryCatalogView(await catalog(), { mode: "folder", folder: "voice" });
    expect(await readdir(join(root, ".git", "takode-memory-handles"))).toHaveLength(1);
  });

  it("names subfolders in a parent's line and lists them when the parent is listed", async () => {
    await readme("codex", "Read for Codex.");
    await readme("codex/recovery", "Read for Codex recovery.");
    await note("codex/recovery/policy.md", { description: '"Read when recovering."', type: "decision" });
    await note("codex/setup.md", { description: '"Read when setting up."', type: "procedure" });

    const overview = await renderMemoryCatalogView(await catalog(), { mode: "overview" });
    expect(overview.text).toContain("codex/ (2 notes; 2 in recent list; subfolders: recovery): Read for Codex.");
    const listing = await renderMemoryCatalogView(await catalog(), { mode: "folder", folder: "codex" });
    expect(listing.text).toContain("codex/recovery/ (1 note): Read for Codex recovery.");
    expect(listing.text).toContain("codex/setup.md (<1 KB): Read when setting up.");
    await expect(renderMemoryCatalogView(await catalog(), { mode: "folder", folder: "nope" })).rejects.toThrow(
      'No memory folder "nope"',
    );
  });

  // A note that outgrew the size limit is a note folder: its README says when to read the whole
  // folder (`kind: note`) and each note in it says when to read that note. Catalogs show the
  // folder as one entry; listing the folder shows the generated index of its notes.
  it("shows a note folder as one entry and lists it as a tree of its notes", async () => {
    await readme("tools", "Read for tools.");
    await note("tools/other.md", { description: '"Read when other."', type: "knowledge", updated: "2026-09-01" });
    await mkdir(join(root, "tools", "tako"), { recursive: true });
    await writeFile(
      join(root, "tools", "tako", "README.md"),
      '---\ndescription: "Read before changing Tako."\nkind: note\n---\n',
    );
    await note("tools/tako/tako-overview.md", {
      description: '"Read first for Tako."',
      type: "current",
      updated: "2026-12-10",
    });
    await note(
      "tools/tako/tako-release.md",
      { description: '"Read before releasing."', type: "procedure", updated: "2026-12-14" },
      "x".repeat(2400),
    );
    await mkdir(join(root, "tools", "tako", "tako-evals"), { recursive: true });
    await writeFile(
      join(root, "tools", "tako", "tako-evals", "README.md"),
      '---\ndescription: "Read before evaluating Tako."\nkind: note\n---\n',
    );
    await note("tools/tako/tako-evals/tako-corpus.md", {
      description: '"Read for the corpus."',
      type: "knowledge",
      updated: "2026-12-01",
    });
    await note("tools/tako/tako-evals/tako-replay.md", {
      description: '"Read for replay."',
      type: "knowledge",
      updated: "2026-12-02",
    });

    // The recent list names the folder once, with the note in it that changed last.
    const overview = await renderMemoryCatalogView(await catalog(), { mode: "overview" }, { storeHandle: false });
    const recent = overview.text
      .split("\n")
      .filter((line) => line.startsWith("tools/") && !line.startsWith("tools/ ("));
    expect(recent).toEqual([
      "tools/other.md: Read when other.",
      "tools/tako/ (note folder, 4 notes; just changed: tako-release.md): Read before changing Tako.",
    ]);
    // A topic listing shows the note folder as one line with its total size.
    const topic = await renderMemoryCatalogView(
      await catalog(),
      { mode: "folder", folder: "tools" },
      { storeHandle: false },
    );
    expect(topic.text).toContain("tools/tako/ (note folder, 4 notes, 3 KB): Read before changing Tako.");
    expect(topic.text).not.toContain("tako-release.md");
    // Listing the note folder prints its index, nested note folders expanded under their line.
    const tree = await renderMemoryCatalogView(
      await catalog(),
      { mode: "folder", folder: "tools/tako" },
      { storeHandle: false },
    );
    expect(tree.text.split("\n").slice(0, -1)).toEqual([
      "tools/tako/ (note folder, 4 notes, 3 KB): Read before changing Tako.",
      "A command that prints over 30,000 characters may reach you only as a short preview; read more than that in separate calls.",
      "├─ tako-evals/ (note folder, 2 notes, <1 KB): Read before evaluating Tako.",
      "│  ├─ tako-corpus.md (knowledge, <1 KB, 2026-12-01): Read for the corpus.",
      "│  └─ tako-replay.md (knowledge, <1 KB, 2026-12-02): Read for replay.",
      "├─ tako-overview.md (current, <1 KB, 2026-12-10): Read first for Tako.",
      "└─ tako-release.md (procedure, 3 KB, 2026-12-14): Read before releasing.",
    ]);
  });

  // A `current` note keeps its pin only while someone updates, verifies or marks it: a stale one
  // must not crowd fresh notes out of the recent list (one busy space pinned 28, 17 of them stale).
  it("pins current notes only while they were touched in the last 30 days", async () => {
    for (let index = 0; index < RECENT_NOTE_LIMIT; index++) {
      await note(`topic/note-${String(index).padStart(2, "0")}.md`, {
        description: `"Read for note ${index}."`,
        type: "knowledge",
        updated: "2026-12-01",
      });
    }
    await note("topic/fresh-state.md", {
      description: '"Read for fresh state."',
      type: "current",
      updated: "2026-11-30",
    });
    await note("topic/stale-state.md", {
      description: '"Read for stale state."',
      type: "current",
      updated: "2026-10-01",
    });
    const { selectRecentNotes } = await import("./memory-catalog-view.js");
    const paths = selectRecentNotes((await catalog()).entries, RECENT_NOTE_LIMIT, "2026-12-16").map(
      (entry) => entry.path,
    );
    expect(paths).toContain("topic/fresh-state.md");
    expect(paths).not.toContain("topic/stale-state.md");
  });

  it("issues handles for arbitrary keyed lines, as catalog diff does", async () => {
    const lines = [{ text: "header" }, { text: "x.md: changed", key: "x.md", version: "v2" }];
    const first = await applyMemoryHandle(root, lines);
    const second = await applyMemoryHandle(root, lines, { seen: first.handle });
    expect(second.omitted).toBe(1);
    expect(second.text.split("\n")[0]).toBe("header");
  });
});
