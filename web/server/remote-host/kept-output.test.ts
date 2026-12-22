import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeLogEnds, locateLines, locateTail, readRange, shortLogEnds } from "./command-log.js";
import { KeptOutputs } from "./kept-output.js";

/** Command output that stays on the machine that ran the command. */
describe("kept command output", () => {
  let dir: string;
  let outputs: KeptOutputs;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kept-output-"));
    outputs = new KeptOutputs(() => {}, join(dir, "out"));
  });

  afterEach(() => rm(dir, { recursive: true, force: true }));

  const decode = (base64: string) => Buffer.from(base64, "base64").toString();

  // Most commands print little: all of it goes with the report and nothing is left on disk.
  it("reports short output whole and keeps no file", async () => {
    const output = outputs.open("a");
    output.write(Buffer.from("one\n"));
    output.write(Buffer.from("two"));
    const ends = await outputs.close("a");
    expect({ ...ends, head: decode(ends.head) }).toEqual({ total: 7, bytes: 7, lines: 2, head: "one\ntwo", tail: "" });
    expect(await outputs.locate({ kind: "command_output", procId: "a" })).toEqual({
      kind: "command_output",
      output: null,
    });
    await expect(readdir(join(dir, "out"))).rejects.toThrow("ENOENT");
  });

  // Long output: both ends cut at line breaks, the rest found by lines, tail or whole.
  it("reports the ends of long output and finds any part of the rest", async () => {
    const all = Array.from({ length: 30_000 }, (_, index) => `${index + 1}\n`).join("");
    const output = outputs.open("a");
    for (let start = 0; start < all.length; start += 7_000) output.write(Buffer.from(all.slice(start, start + 7_000)));

    // While it runs, too.
    const during = (await outputs.locate({ kind: "command_output", procId: "a", tail: 2, ends: true })).output!;
    expect((await readRange(during.path, during.offset, during.offset + during.length)).toString()).toBe(
      "29999\n30000\n",
    );
    expect(during.ends).toMatchObject({ total: all.length, bytes: all.length, lines: 30_000 });

    const ends = await outputs.close("a");
    expect(ends).toMatchObject({ total: all.length, bytes: all.length, lines: 30_000 });
    expect(all.startsWith(decode(ends.head)) && all.endsWith(decode(ends.tail))).toBe(true);
    expect(decode(ends.head).endsWith("\n")).toBe(true);
    const shown = describeLogEnds(
      { ...ends, head: Buffer.from(ends.head, "base64"), tail: Buffer.from(ends.tail, "base64") },
      "x-1",
    );
    const [, from, to] = shown.match(/lines (\d+)-(\d+) not shown/)!;
    const hidden = (await outputs.locate({ kind: "command_output", procId: "a", lines: [Number(from), Number(to)] }))
      .output!;
    const middle = (await readRange(hidden.path, hidden.offset, hidden.offset + hidden.length)).toString();
    expect(decode(ends.head) + middle + decode(ends.tail)).toBe(all);
  });

  // Output without line breaks (such as base64) is cut anywhere but inside a character, and its
  // note points to takode cp, since that is how files were moved before.
  it("cuts output without line breaks at whole characters", async () => {
    const output = outputs.open("a");
    output.write(Buffer.from("字".repeat(20_000)));
    const ends = await outputs.close("a");
    const [head, tail] = [Buffer.from(ends.head, "base64"), Buffer.from(ends.tail, "base64")];
    expect(`${head}${tail}`).toMatch(/^字+$/);
    const shown = describeLogEnds({ ...ends, head, tail }, "x-1");
    expect(shown).toContain(`[... bytes ${head.length + 1}-${60_000 - tail.length} not shown`);
    expect(shown).toContain("takode cp");
  });

  // Line and tail lookups agree with splitting the text, whatever its last line looks like.
  it.each(["a\nb\nc\n", "a\nb\nc", "\n\n", "x", "a\n\nb\n"])("finds lines and tails of %j", async (text) => {
    const path = join(dir, "log");
    await writeFile(path, text);
    const lines = text.match(/[^\n]*\n|[^\n]+$/g)!;
    const read = async (range: { offset: number; length: number }) =>
      (await readRange(path, range.offset, range.offset + range.length)).toString();
    for (let from = 1; from <= lines.length + 1; from++) {
      expect(await read(await locateTail(path, from))).toBe(lines.slice(-from).join(""));
      for (let to = from; to <= lines.length + 1; to++) {
        expect(await read(await locateLines(path, from, to))).toBe(lines.slice(from - 1, to).join(""));
      }
    }
    expect(shortLogEnds(Buffer.from(text)).lines).toBe(lines.length);
  });

  // Many sessions read logs at once. Bun's file streams could come back empty when another one was
  // left early, as a line lookup does, so a lookup now and then found nothing.
  it("finds lines while many others look", async () => {
    const wrong: string[] = [];
    const reader = async (id: number) => {
      const path = join(dir, `log-${id}`);
      for (let round = 0; round < 150; round++) {
        await writeFile(path, "\n\n");
        for (const to of [2, 3]) {
          const { length } = await locateLines(path, 1, to);
          if (length !== 2) wrong.push(`${id}/${round}: ${length} bytes of lines 1-${to}`);
        }
      }
    };
    await Promise.all(Array.from({ length: 16 }, (_, id) => reader(id)));
    expect(wrong).toEqual([]);
  });

  // The machine deletes output nobody can want any more by itself, and never a running command's.
  it("deletes output older than a week when new output needs room", async () => {
    await mkdir(join(dir, "out"));
    for (const [name, days] of [
      ["old", 8],
      ["recent", 6],
    ] as const) {
      const path = join(dir, "out", `${name}.log`);
      await writeFile(path, name);
      const at = Date.now() / 1000 - days * 86_400;
      await utimes(path, at, at);
    }
    outputs.open("new").write(Buffer.alloc(30_000, "x"));
    await outputs.close("new");
    expect((await readdir(join(dir, "out"))).sort()).toEqual(["new.log", "recent.log"]);
  });

  // A full disk is when someone runs commands to look into it: what a command printed must still
  // arrive, all of it when short and both ends when long, with what was lost and why.
  it("reports output from memory when the disk takes none", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await writeFile(join(dir, "out"), "a file where the folder should be");
    const short = outputs.open("short");
    short.write(Buffer.from("No space left: /home\n"));
    await short.spill(); // as after two seconds
    short.write(Buffer.from("done\n"));
    const during = await outputs.locate({ kind: "command_output", procId: "short", ends: true });
    expect(decode(during.output!.ends!.head)).toBe("No space left: /home\ndone\n");
    const ends = await outputs.close("short");
    expect({ ...ends, head: decode(ends.head) }).toMatchObject({
      head: "No space left: /home\ndone\n",
      tail: "",
      lines: 2,
    });

    const all = Array.from({ length: 30_000 }, (_, index) => `${index + 1}\n`).join("");
    const long = outputs.open("long");
    for (let start = 0; start < all.length; start += 7_000) long.write(Buffer.from(all.slice(start, start + 7_000)));
    const text = decode((await outputs.close("long")).head);
    expect(text.startsWith(all.slice(0, 10_000))).toBe(true);
    expect(text.endsWith(all.slice(-10_000))).toBe(true);
    expect(text).toMatch(/\[\.\.\. 148894 bytes of output lost: this machine could not store them: .*(ENOTDIR|EEXIST)/);
    vi.restoreAllMocks();
  });
});
