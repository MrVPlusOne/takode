import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, readlink, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { HostCliHarness, waitFor } from "../server/test-fixtures/host-cli-harness.js";
import { handleCp, splitEnd } from "./takode-cp.js";

/** `takode cp` end to end: the real command, routes and node (see {@link HostCliHarness}). */
describe("takode cp", () => {
  let harness: HostCliHarness;
  let dir: string;
  let home: string;
  let remote: string;
  let output: string[];
  let errors: string[];

  beforeEach(async () => {
    harness = await HostCliHarness.start();
    ({ dir, home, remote } = harness);
    output = [];
    errors = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void output.push(line));
    vi.spyOn(console, "error").mockImplementation((line: string) => void errors.push(line));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.stop();
  });

  const cp = (...args: string[]) => handleCp(harness.base, args);
  const result = () => output.filter((line) => line.startsWith("Copied ")).at(-1);
  /** Archives and other temporary files of copies on either machine. */
  const temporary = async () => (await readdir(tmpdir())).filter((name) => name.startsWith("takode-cp."));

  // Bytes arrive exactly, in both directions, for sizes around the part size; the mode comes along
  // and no unfinished file stays behind.
  it.each([0, 1, 256 * 1024, 3 * 256 * 1024 + 17])("copies a file of %i bytes there and back", async (size) => {
    const data = randomBytes(size);
    await writeFile(join(dir, "here", "file.bin"), data, { mode: 0o750 });
    await cp(join(dir, "here", "file.bin"), `${remote}/data/copy.bin`);
    expect((await readFile(join(home, "data", "copy.bin"))).equals(data)).toBe(true);
    expect((await stat(join(home, "data", "copy.bin"))).mode & 0o777).toBe(0o750);
    // Into an existing folder, under its own name.
    await cp(`cobalt:~/${basename(home)}/data/copy.bin`, join(dir, "here"));
    expect((await readFile(join(dir, "here", "copy.bin"))).equals(data)).toBe(true);
    expect(await readdir(join(home, "data"))).toEqual(["copy.bin"]);
    expect((await readdir(join(dir, "here"))).sort()).toEqual(["copy.bin", "file.bin"]);
  });

  // Text crosses compressed, and only a few parts are ever on the link at once.
  it("compresses what it sends", async () => {
    await writeFile(join(home, "data", "log.txt"), "the same line again\n".repeat(200_000));
    await cp(`${remote}/data/log.txt`, join(dir, "here", "log.txt"));
    expect((await stat(join(dir, "here", "log.txt"))).size).toBe(4_000_000);
    const crossed = harness.links[0]!.frames.reduce((sum, { frame }) => sum + frame.length, 0);
    expect(crossed).toBeLessThan(200_000);
    expect(result()).toMatch(/^Copied cobalt:.*log\.txt to .*log\.txt: 4\.0 MB, .* sent, in /);
  });

  // A folder arrives whole, links included, and its archives are removed on both sides.
  it("copies a folder", async () => {
    const source = join(home, "data", "it's a run");
    await mkdir(join(source, "deep"), { recursive: true });
    await writeFile(join(source, "deep", "a.txt"), "a");
    await symlink("deep/a.txt", join(source, "link"));
    const before = await temporary();
    await cp(`${remote}/data/it's a run`, `${join(dir, "here")}/`);
    const copy = join(dir, "here", "it's a run");
    expect(await readFile(join(copy, "deep", "a.txt"), "utf-8")).toBe("a");
    expect(await readlink(join(copy, "link"))).toBe("deep/a.txt");
    expect(await temporary()).toEqual(before);
  });

  // The link drops in the middle: the parts that were lost are asked for again.
  it("goes on after the link dropped", async () => {
    const data = randomBytes(5_000_000);
    await writeFile(join(home, "data", "big.bin"), data);
    let parts = 0;
    harness.onRequest = (path) => {
      if (path.endsWith("/files/part") && ++parts === 10) harness.drop();
    };
    await cp(`${remote}/data/big.bin`, join(dir, "here", "big.bin"));
    expect(harness.links.length).toBe(2);
    expect((await readFile(join(dir, "here", "big.bin"))).equals(data)).toBe(true);
  }, 20_000);

  // A file still being written must not pass for a complete copy, nor replace the old one.
  it("fails when the source changes during the copy and leaves the target alone", async () => {
    await writeFile(join(home, "data", "growing"), randomBytes(1_000_000));
    await writeFile(join(dir, "here", "growing"), "old");
    let grown: Promise<void> | null = null;
    harness.onRequest = (path) => {
      if (path.endsWith("/files/part")) grown ??= writeFile(join(home, "data", "growing"), "x", { flag: "a" });
    };
    await expect(cp(`${remote}/data/growing`, join(dir, "here", "growing"))).rejects.toThrow(
      "changed while it was copied",
    );
    expect(await readdir(join(dir, "here"))).toEqual(["growing"]);
    expect(await readFile(join(dir, "here", "growing"), "utf-8")).toBe("old");
  });

  // Reasons the copy cannot happen come back in plain words.
  it("says why it cannot copy", async () => {
    await expect(cp(`${remote}/data/none`, join(dir, "here"))).rejects.toThrow(`${remote}/data/none does not exist`);
    await expect(cp("elsewhere:x", join(dir, "here"))).rejects.toThrow("No machine named elsewhere; machines: cobalt");
    harness.disabled = true;
    await expect(cp(`${remote}/data`, join(dir, "here"))).rejects.toThrow("is turned off in Settings");
  });

  // A pipe or device reports no size: before, one arrived as an empty file in place of a good one.
  it("refuses pipes and devices and leaves the target alone", async () => {
    execFileSync("mkfifo", [join(home, "data", "pipe")]);
    const target = join(dir, "here", "file");
    await writeFile(target, "precious");
    await expect(cp(`${remote}/data/pipe`, target)).rejects.toThrow("is neither a file nor a folder");
    await expect(cp("/dev/null", `${remote}/data/x`)).rejects.toThrow("is neither a file nor a folder");
    await expect(cp(target, `${remote}/data/pipe`)).rejects.toThrow("is neither a file nor a folder");
    // Files the system makes up as they are read say they are empty.
    if (process.platform === "linux") {
      await expect(cp("cobalt:/proc/meminfo", target)).rejects.toThrow("gives no size; write what it gives to a file");
      await expect(cp("/proc/meminfo", `${remote}/data/x`)).rejects.toThrow("gives no size");
    }
    expect(await readdir(join(home, "data"))).toEqual(["pipe"]);
    expect(await readFile(target, "utf-8")).toBe("precious");
    expect((await stat(join(home, "data", "pipe"))).isFIFO()).toBe(true);
  });

  // While it is copied, a private file is as private as its source.
  it("keeps unfinished files to the user", async () => {
    await writeFile(join(dir, "here", "secret"), randomBytes(700_000), { mode: 0o600 });
    const modes = new Set<number>();
    harness.onRequest = async () => {
      for (const name of await readdir(join(home, "data"))) {
        const info = await stat(join(home, "data", name)).catch(() => null);
        if (info) modes.add(info.mode & 0o777);
      }
    };
    await cp(join(dir, "here", "secret"), `${remote}/data/secret`);
    expect([...modes]).toEqual([0o600]);
    expect((await stat(join(home, "data", "secret"))).mode & 0o777).toBe(0o600);
  });

  // Everything has crossed when the link drops, at the last look at the source.
  it("goes on when the link drops at the last look at the source", async () => {
    const data = randomBytes(1_000_000);
    await writeFile(join(home, "data", "big"), data);
    let infos = 0;
    harness.onRequest = (path) => {
      if (path.endsWith("/files/info") && ++infos === 3) harness.drop();
    };
    await cp(`${remote}/data/big`, join(dir, "here", "big"));
    expect(infos).toBe(3);
    expect(harness.links.length).toBe(2);
    expect((await readFile(join(dir, "here", "big"))).equals(data)).toBe(true);
  }, 20_000);

  // The server restarts just as a folder is about to be unpacked, or its answer to the request is
  // lost: the transfer is not thrown away, and nothing is unpacked twice.
  it("goes on when the server is away for a step on the machine", async () => {
    await mkdir(join(dir, "here", "run"));
    await writeFile(join(dir, "here", "run", "a"), "a");
    let steps = 0;
    harness.onRequest = async (path, init) => {
      if (path !== "/api/takode/exec" || !String(init?.body).includes("-xpf") || ++steps > 2) return;
      if (steps === 1) throw new TypeError("connection refused");
      await harness.exec.start({
        ...JSON.parse(String(init!.body)),
        sessionId: "session-a",
        sessionNum: 4,
        questId: null,
      });
      throw new TypeError("connection closed");
    };
    await cp(join(dir, "here", "run"), `${remote}/data/`);
    expect(steps).toBe(3);
    expect(await readdir(join(home, "data"))).toEqual(["run"]);
    expect(await readFile(join(home, "data", "run", "a"), "utf-8")).toBe("a");
    expect(harness.exec.list().filter((job) => job.command.includes("-xpf"))).toHaveLength(1);
  }, 20_000);

  // Interrupted while the folder is still being packed: the packing stops and its archive goes.
  it("removes the archive when it is interrupted while packing", async () => {
    // A tar that takes its time, as for a large folder.
    const bin = join(dir, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "tar"), '#!/bin/sh\necho part > "$4"\nexec sleep 30\n', { mode: 0o755 });
    await mkdir(join(dir, "here", "run"));
    const before = await temporary();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const failed = vi.fn();
      void cp(join(dir, "here", "run"), `${remote}/data/`).catch(failed);
      await waitFor(async () => (await temporary()).length === before.length + 1);
      await new Promise((resolve) => setTimeout(resolve, 200));
      process.emit("SIGTERM");
      await waitFor(() => exit.mock.calls.length > 0);
      expect(exit).toHaveBeenCalledWith(143);
      expect(await temporary()).toEqual(before);
      // Failing by itself would end the process before the clean-up did.
      expect(failed).not.toHaveBeenCalled();
    } finally {
      process.env.PATH = path;
    }
  });

  // What cannot be removed is named, so somebody can.
  it("names what it could not remove", async () => {
    await writeFile(join(dir, "here", "file"), randomBytes(600_000));
    harness.onRequest = (path, init) => {
      if (path.endsWith("/files/finish")) return Response.json({ error: "No space left on device" }, { status: 400 });
      if (path === "/api/takode/exec" && String(init?.body).includes("rm -rf"))
        return Response.json({ error: "turned off" }, { status: 403 });
    };
    await expect(cp(join(dir, "here", "file"), `${remote}/data/file`)).rejects.toThrow("No space left on device");
    expect(errors.join()).toMatch(
      /could not remove cobalt:.*\/data\/\.file\.takode-part-\w+ \(turned off\); delete what is there yourself/,
    );
  });

  // A folder that is there already is only merged into or replaced when asked, and the result says
  // which happened. Before, a copy silently mixed with what an earlier one had left.
  it("copies onto an existing folder only as asked", async () => {
    const source = join(home, "data", "run");
    const target = join(dir, "here", "run");
    await mkdir(source, { mode: 0o700 });
    await writeFile(join(source, "same"), "new");
    await mkdir(target);
    await writeFile(join(target, "same"), "old");
    await writeFile(join(target, "other"), "kept");
    const before = await temporary();

    await expect(cp(`${remote}/data/run`, join(dir, "here"))).rejects.toThrow(
      `${target} is there already; add --merge to copy into it (its other files stay) or --replace`,
    );
    expect(await readFile(join(target, "same"), "utf-8")).toBe("old");

    await cp("--merge", `${remote}/data/run`, join(dir, "here"));
    expect(result()).toContain("here/run, merged into the folder that was there: ");
    expect((await readdir(target)).sort()).toEqual(["other", "same"]);
    expect(await readFile(join(target, "same"), "utf-8")).toBe("new");

    await cp("--replace", `${remote}/data/run`, join(dir, "here"));
    expect(result()).toContain("here/run, replacing the folder that was there: ");
    expect(await readdir(target)).toEqual(["same"]);
    expect((await stat(target)).mode & 0o777).toBe(0o700);
    expect(await readdir(join(dir, "here"))).toEqual(["run"]);
    expect(await temporary()).toEqual(before);

    await writeFile(join(dir, "here", "plain"), "file");
    await expect(cp(`${remote}/data/run`, join(dir, "here", "plain"))).rejects.toThrow("a folder cannot replace it");
    await cp(join(dir, "here", "plain"), `${remote}/data/run/same`);
    expect(result()).toContain("data/run/same, replacing the file that was there: ");
  });

  // As with cp, a target that is a symbolic link stays one, and what it leads to is replaced.
  it("copies through a symbolic link at the target", async () => {
    await writeFile(join(home, "data", "real"), "old");
    await symlink("real", join(home, "data", "link"));
    await writeFile(join(dir, "here", "file"), "new");
    await cp(join(dir, "here", "file"), `${remote}/data/link`);
    expect(await readlink(join(home, "data", "link"))).toBe("real");
    expect(await readFile(join(home, "data", "real"), "utf-8")).toBe("new");
  });

  it("tells machine paths from local ones", () => {
    expect(splitEnd("cobalt:~/a b")).toEqual({ machine: "cobalt", path: "~/a b" });
    expect(splitEnd("cobalt:")).toEqual({ machine: "cobalt", path: "~" });
    expect(splitEnd("./a:b")).toEqual({ machine: null, path: "./a:b" });
    expect(splitEnd("/tmp/a:b")).toEqual({ machine: null, path: "/tmp/a:b" });
  });
});
