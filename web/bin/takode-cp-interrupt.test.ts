import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostCliHarness, waitFor } from "../server/test-fixtures/host-cli-harness.js";
import { handleCp } from "./takode-cp.js";

const FILES = 40;
/** In the step that puts the new folder in place, and no other. */
const SWAP = "-new";

/**
 * `takode cp` interrupted (Ctrl-C, a tool's timeout) at every step. Whatever
 * the moment, the target must be exactly what it was or exactly the copy, and
 * nothing the copy made may stay without being named. An earlier version
 * cleaned up while its next step was starting, so it could delete the new
 * folder in its place and the old one with it.
 */
describe("takode cp, interrupted", () => {
  let harness: HostCliHarness;
  let data: string;
  let output: string[];
  let errors: string[];
  let exit: ReturnType<typeof vi.fn>;
  let temporaryBefore: string[];

  beforeEach(async () => {
    harness = await HostCliHarness.start();
    data = join(harness.home, "data");
    exit = vi.fn();
    vi.spyOn(process, "exit").mockImplementation(exit as never);
    vi.spyOn(console, "log").mockImplementation((line: string) => void output.push(line));
    vi.spyOn(console, "error").mockImplementation((line: string) => void errors.push(line));
    await fill(join(data, "source"), "new");
    await writeFile(join(data, "file"), "new".repeat(300_000));
    temporaryBefore = await temporary();
    reset();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.stop();
  });

  /** Before each copy: its messages, and the signal handlers of the one before. */
  function reset(): void {
    output = [];
    errors = [];
    exit.mockClear();
    harness.onRequest = null;
    harness.onAnswer = null;
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.removeAllListeners(signal);
  }

  async function fill(folder: string, text: string): Promise<void> {
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder);
    await Promise.all(Array.from({ length: FILES }, (_, index) => writeFile(join(folder, `${text}-${index}`), text)));
  }

  const temporary = async () => (await readdir(tmpdir())).filter((name) => name.startsWith("takode-cp.")).sort();

  /** What a copy left on the machine, by full path. */
  async function leftovers(folder = data): Promise<string[]> {
    const beside = (await readdir(folder)).filter((name) => name.includes(".takode-part-"));
    const archives = (await temporary()).filter((name) => !temporaryBefore.includes(name));
    return [...beside.map((name) => join(folder, name)), ...archives.map((name) => join(tmpdir(), name))];
  }

  /** `old`, `new` or `none` when the folder is exactly that, else what it holds. */
  async function stateOf(folder: string): Promise<string> {
    const names = await readdir(folder).catch(() => null);
    if (!names) return "none";
    for (const text of ["old", "new"]) {
      if (names.length === FILES && names.every((name) => name.startsWith(`${text}-`))) return text;
    }
    return `damaged: ${names.length} files, such as ${names.slice(0, 3)}`;
  }

  const ended = () => waitFor(() => exit.mock.calls.length > 0, 15_000);
  const interrupt = () => void process.emit("SIGTERM");

  /**
   * Run the copy over and over, interrupted at its first request, its second
   * and so on until one runs to its end: as the request leaves (which then
   * still arrives, a little later) or as its answer comes.
   */
  async function atEveryStep(
    moment: "sent" | "answered",
    args: string[],
    prepare: () => Promise<void>,
    check: (step: number) => Promise<void>,
  ): Promise<number> {
    for (let step = 1; ; step++) {
      await prepare();
      reset();
      let requests = 0;
      let interrupted = false;
      const now = () => {
        interrupted = true;
        interrupt();
      };
      if (moment === "sent") {
        harness.onRequest = async () => {
          if (++requests !== step) return;
          now();
          await new Promise((resolve) => setTimeout(resolve, 5 + ((step * 7) % 40)));
        };
      } else {
        harness.onAnswer = () => {
          if (++requests === step) now();
        };
      }
      const copy = handleCp(harness.base, args);
      copy.catch(() => {});
      await Promise.race([copy, ended()]);
      if (interrupted) await ended();
      await check(step);
      if (!interrupted) return step - 1;
      expect(exit, `step ${step}`).toHaveBeenCalledWith(143);
    }
  }

  const remote = (name: string) => `${harness.remote}/data/${name}`;

  /** The old folder where the copy is to go, for `--replace` and `--merge`. */
  async function prepareTarget(): Promise<void> {
    const target = join(data, "target");
    await rm(target, { recursive: true, force: true });
    await mkdir(target);
    await fill(join(target, "source"), "old");
  }

  const copied = () => output.some((line) => line.startsWith("Copied "));

  it("replaces a folder whole or not at all, leaving nothing, as any step is sent", async () => {
    const target = join(data, "target");
    const seen = new Set<string>();
    const steps = await atEveryStep(
      "sent",
      ["--replace", remote("source"), remote("target")],
      prepareTarget,
      async (step) => {
        const state = await stateOf(join(target, "source"));
        expect(["old", "new"], `step ${step}`).toContain(state);
        seen.add(state);
        // A copy that says it is done is done, and one that is done says so.
        expect(copied(), `step ${step}`).toBe(state === "new");
        expect([...(await leftovers()), ...(await leftovers(target))], `step ${step}: ${errors}`).toEqual([]);
      },
    );
    expect(steps).toBeGreaterThan(15);
    expect([...seen].sort()).toEqual(["new", "old"]);
  }, 180_000);

  // The machine also refuses the clean-up here: everything the copy made is then named.
  it("replaces a folder whole or not at all, naming what is left, as any step is answered", async () => {
    const target = join(data, "target");
    let named = 0;
    await atEveryStep(
      "answered",
      ["--replace", remote("source"), remote("target")],
      async () => {
        for (const path of await leftovers()) await rm(path, { recursive: true });
        await prepareTarget();
        const start = harness.exec.start.bind(harness.exec);
        vi.spyOn(harness.exec, "start").mockImplementation((input) =>
          input.command.includes("rm -rf") && !input.command.includes(SWAP)
            ? start({ ...input, command: "echo refused; exit 1" })
            : start(input),
        );
      },
      async (step) => {
        const state = await stateOf(join(target, "source"));
        expect(["old", "new"], `step ${step}`).toContain(state);
        expect(copied(), `step ${step}`).toBe(state === "new");
        for (const path of [...(await leftovers()), ...(await leftovers(target))]) {
          expect(errors.join(), `step ${step}`).toContain(path);
          named++;
        }
        vi.mocked(harness.exec.start).mockRestore();
      },
    );
    expect(named).toBeGreaterThan(10);
  }, 180_000);

  /** Run the copy, interrupted as the step whose script has `text` in it leaves, which still arrives. */
  async function interruptedAt(text: string, args: string[]): Promise<void> {
    harness.onRequest = async (path, init) => {
      if (path !== "/api/takode/exec" || !String(init?.body).includes(text)) return;
      harness.onRequest = null;
      interrupt();
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    handleCp(harness.base, args).catch(() => {});
    await ended();
  }

  // A new folder takes the same steps as a replaced one, apart from the last.
  it("puts a new folder in place when interrupted as that step leaves", async () => {
    await interruptedAt(SWAP, [remote("source"), remote("target")]);
    expect(await stateOf(join(data, "target"))).toBe("new");
    expect(copied()).toBe(true);
    expect(await leftovers()).toEqual([]);
  });

  // A merge writes into the folder itself: old files are never lost, and a folder that may hold
  // only some of the new ones is named.
  it("keeps the old files of a merge and says that it stopped halfway", async () => {
    await prepareTarget();
    await interruptedAt("tar -C", ["--merge", remote("source"), remote("target")]); // packing
    expect(errors).toEqual([]);
    expect(await stateOf(join(data, "target", "source"))).toBe("old");
    reset();
    await interruptedAt("-xpf", ["--merge", remote("source"), remote("target")]);
    expect(errors.join()).toContain("may already have some of the new files");
    const names = await readdir(join(data, "target", "source"));
    expect(names.filter((name) => name.startsWith("old-"))).toHaveLength(FILES);
    expect([...(await leftovers()), ...(await leftovers(join(data, "target")))]).toEqual([]);
  });

  it.each(["sent", "answered"] as const)("replaces a file whole or not at all (as a step is %s)", async (moment) => {
    const target = join(data, "target");
    await atEveryStep(
      moment,
      [remote("file"), remote("target")],
      () => writeFile(target, "old"),
      async (step) => {
        expect(["old", "new".repeat(300_000)].includes(await readFile(target, "utf-8")), `step ${step}`).toBe(true);
        expect(await leftovers(), `step ${step}: ${errors}`).toEqual([]);
      },
    );
  }, 180_000);

  // To this machine, the steps are local processes; interrupted at any time.
  it("replaces a local folder whole or not at all, interrupted at any time", async () => {
    const here = join(harness.dir, "here");
    const target = join(here, "source");
    const args = ["--replace", remote("source"), here];
    await fill(target, "old");
    const started = performance.now();
    await handleCp(harness.base, args);
    const took = performance.now() - started;
    expect(await stateOf(target)).toBe("new");
    for (let round = 0; round < 10; round++) {
      await fill(target, "old");
      reset();
      const copy = handleCp(harness.base, args);
      copy.catch(() => {});
      // More of them near the end, where the folders change places.
      await new Promise((resolve) => setTimeout(resolve, took * Math.sqrt(Math.random()) * 1.1));
      if (copied()) await copy;
      interrupt();
      await ended();
      const state = await stateOf(target);
      expect(["old", "new"], `round ${round}`).toContain(state);
      expect(copied(), `round ${round}`).toBe(state === "new");
      expect(await leftovers(here), `round ${round}: ${errors}`).toEqual([]);
    }
  }, 180_000);

  // Another program makes the target again just as the old folder was moved aside: the copy would
  // land inside it, and must not pass for done with the old folder deleted.
  it("keeps the old folder when something else takes its place meanwhile", async () => {
    const here = join(harness.dir, "here");
    const target = join(here, "source");
    await fill(target, "old");
    const bin = join(harness.dir, "bin");
    await mkdir(bin);
    const mv = `#!/bin/sh\nPATH=${process.env.PATH} mv "$@" || exit 1\ncase $2 in *-old) mkdir "$1" ;; esac\n`;
    await writeFile(join(bin, "mv"), mv, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      await expect(handleCp(harness.base, ["--replace", remote("source"), here])).rejects.toThrow(
        /something else appeared there, and the copy is now in it: .*source\/\.source\.takode-part-\w+-new$/,
      );
    } finally {
      process.env.PATH = path;
    }
    const [old, ...more] = await leftovers(here);
    expect(more).toEqual([]);
    expect(await stateOf(old!)).toBe("old");
    expect(errors.join()).toContain(old);
    expect(await stateOf((await leftovers(target))[0]!)).toBe("new");
  });

  // The last step fails, or nobody knows how it ended: nothing is deleted, the old folder is where
  // it was, and what is left is named.
  it("deletes nothing when the last step fails", async () => {
    const target = join(data, "target");
    await mkdir(target);
    await fill(join(target, "source"), "old");
    harness.onRequest = async (path, init) => {
      if (path !== "/api/takode/exec" || !String(init?.body).includes(SWAP)) return;
      return Response.json({ error: "Running commands is turned off" }, { status: 403 });
    };
    await expect(handleCp(harness.base, ["--replace", remote("source"), remote("target")])).rejects.toThrow(
      /^Could not put the copy in place at cobalt:.*target\/source: Running commands is turned off/,
    );
    expect(await stateOf(join(target, "source"))).toBe("old");
    const left = await leftovers(target);
    expect(left).toHaveLength(1);
    expect(await stateOf(left[0]!)).toBe("new");
    expect(errors.join()).toContain(left[0]);
    expect(await leftovers()).toEqual([]);
  });
});
