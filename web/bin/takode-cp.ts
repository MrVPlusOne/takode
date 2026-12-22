/**
 * `takode cp`: copy a file or folder between this machine and another one
 * with a `takode node`. The file crosses in small parts, so a copy never holds
 * up the machine's link, and each part is asked for again when the link or
 * the server was away.
 */

import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { ExecJob } from "../shared/host-exec.js";
import { FILE_PART_GZIP_HEADER, FILE_SIZE_HEADER } from "../shared/host-files.js";
import { HOST_PART_BYTES, type FilePart, type HostResponse } from "../shared/host-protocol.js";
import { formatLeaseWaitDuration as formatDuration } from "../shared/resource-lease-message.js";
import { partPath, performFileRequest, unpackPart } from "../server/remote-host/file-parts.js";
import { err, postWithRetry } from "./takode-core.js";
import { fetchWithRetry } from "./takode-exec.js";

const CP_USAGE = "Usage: takode cp [--merge | --replace] <from> <to>    (each a local path or <machine>:<path>)";

export const CP_HELP = `${CP_USAGE}

  takode cp build-box:~/run/out.tar .
  takode cp ./scripts build-box:work/
  takode cp --replace build-box:/data/frames laptop:~/Desktop/

Copy a file or a folder (with everything in it) between this machine and
another one that has a Takode node (takode host list), or between two others.
A remote path without a leading / is in that machine's home; quote a leading ~.
As with cp, a target that is an existing folder, or ends in /, receives the
source under its own name. A file that is there already is replaced once the
copy is complete and checked. Files keep their permissions, folders also their
symbolic links. Pipes and devices cannot be copied; write them to a file first.

A folder is not copied over a folder that is there already (such as from an
earlier copy) unless you say how:
  --merge    unpack into it: files of the same name are replaced, others stay
  --replace  put the copy in its place, removing everything it held

Interrupted, a copy removes its temporary files and names any it could not.
A folder it was to replace is then either the whole old one or the whole new
one; one it was merging into can hold some new files already.

Parts are compressed on the way, and a copy goes on after the link or the
server was away for up to 5 minutes. A long copy prints its progress every
30 s; run it like any long command. The first thing to save on a big transfer
is the transfer: make the contact sheet, archive or summary on the machine
that has the data and copy only that.

The user can turn this off for a machine together with takode exec. Files on
another machine are still yours to ask about: check with the user first
wherever you would before changing them here.`;

/** Parts of one copy under way at once. The server limits them again per machine, by how fast its link is. */
const PARTS_AT_ONCE = 8;
const PROGRESS_EVERY_MS = 30_000;
/** How long an unfinished copy tries to remove what it left behind. */
const CLEAN_UP_MS = 20_000;

type FileInfo = Extract<HostResponse, { kind: "file_info" }>;

/** One side of a copy. */
interface End {
  /** Shown before the path, such as `build-box:`; empty for this machine. */
  prefix: string;
  path: string;
  /** What is at a path. Once the copy is `underWay`, an offline machine is waited for. */
  info(path: string, underWay?: boolean): Promise<FileInfo>;
  read(path: string, offset: number): Promise<FilePart & { size: number }>;
  write(path: string, offset: number, part: FilePart): Promise<void>;
  finish(file: { part: string; path: string; size: number; sha256: string; mode?: number }): Promise<void>;
  /** Run a shell script there and return what it prints. {@link stop} leaves an `unstoppable` one alone. */
  shell(script: string, options?: { unstoppable?: boolean }): Promise<string>;
  /** Stop the script running there and wait for its end. */
  stop(): Promise<void>;
}

/** One side of a copy under way: see {@link sideOf}. */
interface Side extends End {
  /** The end itself, for cleaning up after an interruption. */
  end: End;
  /** Steps under way that make or change something. */
  running: Set<Promise<unknown>>;
  /** What the copy makes there that has to go again. Never the target, nor anything that may become it. */
  leftovers: Set<string>;
}

type OntoFolder = "merge" | "replace" | null;

/** One run of the command. */
interface Copy {
  from: Side;
  to: Side;
  ontoFolder: OntoFolder;
  /** Interrupted or over: no step starts any more. */
  stopped: boolean;
  /** The step that puts a folder in its place, from the moment it is sent. */
  swap: { ended: Promise<unknown>; leftBehind: string } | null;
  /** What an interruption now would leave half done. */
  halfDone: string | null;
  cleanedUp: Promise<void> | null;
}

export async function handleCp(base: string, args: string[]): Promise<void> {
  const flags = args.filter((arg) => arg.startsWith("-") && arg !== "-r"); // folders always copy whole
  const unknown = flags.find((flag) => flag !== "--merge" && flag !== "--replace");
  if (unknown) err(`Unknown option ${unknown}\n${CP_USAGE}`);
  if (new Set(flags).size > 1) err(`Use --merge or --replace, not both\n${CP_USAGE}`);
  const [source, target, ...extra] = args.filter((arg) => !arg.startsWith("-"));
  if (!source || !target || extra.length > 0) err(CP_USAGE);
  const ends = [parseEnd(base, source), parseEnd(base, target)] as const;
  if (!ends[0].prefix && !ends[1].prefix) err(`Name a machine on one side, or use cp\n${CP_USAGE}`);

  const isStopped = () => copy.stopped;
  const copy: Copy = {
    from: sideOf(ends[0], isStopped),
    to: sideOf(ends[1], isStopped),
    ontoFolder: (flags[0]?.slice(2) ?? null) as OntoFolder,
    stopped: false,
    swap: null,
    halfDone: null,
    cleanedUp: null,
  };
  const { from, to } = copy;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => void cleanUp(copy).finally(() => process.exit(128 + (constants.signals[signal] ?? 2))));
  }
  const started = Date.now();
  try {
    const { path, info } = await from.info(from.path);
    if (!info) throw new Error(`${source} does not exist`);
    if (!info.isFile && !info.isDirectory) {
      throw new Error(`${source} is neither a file nor a folder; write what it gives to a file and copy that`);
    }
    const place = await placeIn(to, basename(path));
    const { sent, note } = await (info.isDirectory ? copyFolder : copyFileInto)(copy, path, place);
    console.log(
      `Copied ${from.prefix}${path} to ${to.prefix}${place.path}${note}: ${formatSize(sent.size)}` +
        `${sent.packed < sent.size ? `, ${formatSize(sent.packed)} sent` : ""}, in ${formatDuration(Date.now() - started)}`,
    );
  } catch (error) {
    // Interrupted, its steps fail because they were stopped: the signal's own clean-up ends the process.
    if (copy.stopped) await never();
    throw error;
  } finally {
    await cleanUp(copy);
  }
}

/**
 * An end for one copy. Everything the copy does goes through here, so that
 * once it is interrupted nothing starts any more: a step asked for after that
 * never answers, which holds the copy where it is until the process ends.
 */
function sideOf(end: End, isStopped: () => boolean): Side {
  const running = new Set<Promise<unknown>>();
  const step =
    <Args extends unknown[], Result>(act: (...args: Args) => Promise<Result>, changes: boolean) =>
    (...args: Args): Promise<Result> => {
      if (isStopped()) return never();
      const answer = act(...args);
      if (changes) {
        running.add(answer);
        const done = () => running.delete(answer);
        answer.then(done, done);
      }
      return answer;
    };
  return {
    ...end,
    end,
    running,
    leftovers: new Set(),
    info: step(end.info, false),
    read: step(end.read, false),
    write: step(end.write, true),
    finish: step(end.finish, true),
    shell: step(end.shell, true),
  };
}

/** Never answers. */
function never<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

/** Stop the copy and remove what it left, naming what could not be removed. */
function cleanUp(copy: Copy): Promise<void> {
  copy.stopped = true;
  copy.cleanedUp ??= stopAndRemove(copy);
  return copy.cleanedUp;
}

async function stopAndRemove(copy: Copy): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error("no answer")), CLEAN_UP_MS);
  });
  timeUp.catch(() => {});
  if (copy.halfDone) console.error(`[takode cp] not finished: ${copy.halfDone}`);
  if (copy.swap) {
    // Sent, it is let finish; the copy itself then says how that went.
    const ended = copy.swap.ended.catch(() => {});
    await Promise.race([ended, timeUp]).catch(() =>
      console.error(`[takode cp] stopped waiting for the last step: ${copy.swap!.leftBehind}`),
    );
  }
  const removeFrom = async (side: Side) => {
    let reason: string | null = null;
    try {
      // First what still runs, which would put the files back.
      await Promise.race([side.end.stop().then(() => Promise.allSettled(side.running)), timeUp]);
      if (side.leftovers.size === 0) return;
      const paths = [...side.leftovers].map(quote).join(" ");
      await Promise.race([side.end.shell(`rm -rf ${paths}`), timeUp]);
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    if (reason === null || side.leftovers.size === 0) return;
    const paths = [...side.leftovers].map((path) => `${side.prefix}${path}`).join(", ");
    console.error(`[takode cp] could not remove ${paths} (${reason}); delete what is there yourself`);
  };
  await Promise.all([removeFrom(copy.from), removeFrom(copy.to)]);
  clearTimeout(timer);
}

/** Where a copy goes, and what is there now. */
interface Place {
  /** Absolute, with symbolic links followed when something is there: the copy replaces what they lead to. */
  path: string;
  info: FileInfo["info"];
}

/** Inside a target that is a folder, otherwise the target itself. */
async function placeIn(to: End, name: string): Promise<Place> {
  let { path, info } = await to.info(to.path);
  if (info?.isDirectory || to.path.endsWith("/")) ({ path, info } = await to.info(join(path, name)));
  if (info && !info.isFile && !info.isDirectory) throw new Error(`${to.prefix}${path} is neither a file nor a folder`);
  return { path: info?.realPath ?? path, info };
}

interface Sent {
  size: number;
  /** Bytes that crossed, after compression. */
  packed: number;
}

type CopyInto = (copy: Copy, path: string, place: Place) => Promise<{ sent: Sent; note: string }>;

const copyFileInto: CopyInto = async (copy, path, place) => {
  if (place.info?.isDirectory) throw new Error(`${copy.to.prefix}${place.path} is a folder; a file cannot replace it`);
  const sent = await copyFile(copy, path, place.path);
  return { sent, note: place.info ? ", replacing the file that was there" : "" };
};

/**
 * A folder travels as one archive. It is unpacked next to its place and moved
 * there whole, so an interrupted copy never leaves half a folder; only a merge
 * unpacks into the folder that is there.
 */
const copyFolder: CopyInto = async (copy, path, place) => {
  const { from, to, ontoFolder } = copy;
  const target = place.path;
  if (place.info?.isFile) throw new Error(`${to.prefix}${target} is a file; a folder cannot replace it`);
  if (place.info && !ontoFolder) {
    throw new Error(
      `${to.prefix}${target} is there already; add --merge to copy into it (its other files stay) or --replace to put the copy in its place`,
    );
  }
  // Known before it is made, so it can be removed whenever the copy stops.
  const temporary = async (side: Side) => {
    const file = `${await side.shell('echo "${TMPDIR:-/tmp}"')}/takode-cp.${randomBytes(8).toString("hex")}`;
    side.leftovers.add(file);
    return file;
  };
  const archive = await temporary(from);
  // The trap covers a caller that was killed outright: Takode then stops the command.
  await from.shell(
    `trap 'trap "" TERM; rm -f ${quote(archive).replaceAll("'", "'\\''")}; exit 1' TERM; umask 077; COPYFILE_DISABLE=1 tar -C ${quote(path)} -cf ${quote(archive)} .`,
  );
  const received = await temporary(to);
  const sent = await copyFile(copy, archive, received);
  if (place.info && ontoFolder === "merge") {
    copy.halfDone = `${to.prefix}${target} may already have some of the new files, the last of them incomplete; its other files are as they were`;
    await to.shell(`tar -C ${quote(target)} -xpf ${quote(received)}`);
    copy.halfDone = null;
    return { sent, note: ", merged into the folder that was there" };
  }
  const unpacked = partPath(target, randomBytes(4).toString("hex"));
  to.leftovers.add(unpacked);
  // Closed to others until tar gives it the source folder's own mode at the end.
  await to.shell(
    `mkdir -p ${quote(dirname(target))} && (umask 077; mkdir ${quote(unpacked)}) && tar -C ${quote(unpacked)} -xpf ${quote(received)}`,
  );
  await putInPlace(copy, unpacked, place);
  return { sent, note: place.info ? ", replacing the folder that was there" : "" };
};

/**
 * Move the unpacked folder to its place, and only then delete the one that
 * was there. All of it is one script that nothing stops, and from the moment
 * it is sent, the folders in it are its own: a clean-up here that deleted the
 * unpacked folder could be deleting it in its new place. If the script fails,
 * or nobody knows how it ended, nothing is deleted and the error names what
 * can be left.
 */
async function putInPlace(copy: Copy, unpacked: string, place: Place): Promise<void> {
  const { to } = copy;
  const target = place.path;
  const [ready, old] = [`${unpacked}-new`, `${unpacked}-old`];
  // mv moves the copy into a folder that another program made there meanwhile, instead of to its place.
  const inside = quote(join(target, basename(ready)));
  const refuseInside = `if [ -e ${inside} ]; then echo "something else appeared there, and the copy is now in it:" ${inside}; exit 1; fi`;
  const script = [
    "trap '' TERM INT HUP",
    // Should the server ever run it twice, only one finds the folder here.
    `mv ${quote(unpacked)} ${quote(ready)} || exit 1`,
    ...(place.info
      ? [
          `mv ${quote(target)} ${quote(old)} || exit 1`,
          `mv ${quote(ready)} ${quote(target)} || { [ -e ${quote(target)} ] || mv ${quote(old)} ${quote(target)}; exit 1; }`,
          refuseInside,
          `rm -rf ${quote(old)} 2>/dev/null || echo kept`,
        ]
      : [
          `if [ -e ${quote(target)} ] || [ -L ${quote(target)} ]; then echo "something else appeared there"; exit 1; fi`,
          `mv ${quote(ready)} ${quote(target)} || exit 1`,
          refuseInside,
        ]),
  ].join("\n");
  const leftBehind =
    `the copy may be left as ${to.prefix}${unpacked} or ${ready}` +
    (place.info ? `, and the folder that was there as ${old}` : "");
  // As before any step, but here also before the folder stops being one to clean up.
  if (copy.stopped) return never();
  to.leftovers.delete(unpacked);
  const swapped = to.shell(script, { unstoppable: true }).catch((error: Error) => {
    console.error(`[takode cp] ${leftBehind}`);
    throw new Error(`Could not put the copy in place at ${to.prefix}${target}: ${error.message}`);
  });
  copy.swap = { ended: swapped, leftBehind };
  if ((await swapped) === "kept") {
    console.error(`[takode cp] could not remove all of the folder that was there; delete ${to.prefix}${old} yourself`);
  }
}

async function copyFile(copy: Copy, path: string, target: string): Promise<Sent> {
  const { from, to } = copy;
  const { info } = await from.info(path, true);
  if (!info) throw new Error(`${from.prefix}${path} is gone`);
  const { size } = info;
  const part = partPath(target, randomBytes(4).toString("hex"));
  to.leftovers.add(part);

  // Files the system makes up as they are read, as in /proc, also say they are empty.
  if (size === 0 && (await unpackPart(await from.read(path, 0))).length > 0) {
    throw new Error(`${from.prefix}${path} gives no size; write what it gives to a file and copy that`);
  }
  const hash = createHash("sha256");
  const reads: Promise<FilePart>[] = [];
  const writes = new Set<Promise<void>>();
  let packed = 0;
  let nextRead = 0;
  let notedAt = Date.now();
  for (let offset = 0; offset < size; offset += HOST_PART_BYTES) {
    for (; nextRead < size && reads.length < PARTS_AT_ONCE; nextRead += HOST_PART_BYTES) {
      const read = from.read(path, nextRead);
      read.catch(() => {}); // thrown when its turn comes
      reads.push(read);
    }
    const piece = await reads.shift()!;
    const data = await unpackPart(piece);
    if (data.length !== Math.min(HOST_PART_BYTES, size - offset)) throw changed(from, path);
    hash.update(data);
    packed += Buffer.byteLength(piece.data, "base64");
    const write = to.write(part, offset, { data: piece.data, ...(piece.gzip ? { gzip: true } : {}) });
    const settled = write.finally(() => writes.delete(settled));
    settled.catch(() => {}); // thrown by the wait below
    writes.add(settled);
    if (writes.size >= PARTS_AT_ONCE) await Promise.race(writes);
    if (Date.now() - notedAt >= PROGRESS_EVERY_MS) {
      notedAt = Date.now();
      console.error(`[takode cp] ${formatSize(offset + data.length)} of ${formatSize(size)}`);
    }
  }
  await Promise.all(writes);
  const after = (await from.info(path, true)).info;
  if (after?.size !== size || after.mtimeMs !== info.mtimeMs) throw changed(from, path);
  await to.finish({ part, path: target, size, sha256: hash.digest("hex"), mode: info.mode });
  to.leftovers.delete(part);
  return { size, packed };
}

function changed(from: End, path: string): Error {
  return new Error(`${from.prefix}${path} changed while it was copied; copy it again once it is complete`);
}

/** `machine:path`, or a path on this machine; `./a:b` names a local file with a colon. */
export function splitEnd(text: string): { machine: string | null; path: string } {
  const match = /^([^/:]+):(.*)$/s.exec(text);
  return match ? { machine: match[1]!, path: match[2] || "~" } : { machine: null, path: text };
}

function parseEnd(base: string, text: string): End {
  const { machine, path } = splitEnd(text);
  return machine ? remoteEnd(base, machine, path) : localEnd(path);
}

function localEnd(path: string): End {
  let running: { stop: () => void; ended: Promise<unknown> } | null = null;
  return {
    prefix: "",
    path,
    info: async (at) => (await performFileRequest({ kind: "file_info", path: resolve(at) })) as FileInfo,
    read: async (at, offset) =>
      (await performFileRequest({ kind: "file_read", path: at, offset, length: HOST_PART_BYTES })) as FilePart & {
        size: number;
      },
    write: async (at, offset, part) =>
      void (await performFileRequest({ kind: "file_write", path: at, offset, ...part })),
    finish: async (file) => void (await performFileRequest({ kind: "file_finish", ...file })),
    shell: (script, { unstoppable = false } = {}) => {
      // In a process group of its own, so stopping it stops what it started, and a Ctrl-C here reaches only takode.
      const child = spawn("/bin/sh", ["-c", script], { stdio: ["ignore", "pipe", "pipe"], detached: true });
      const ended = new Promise<string>((done, fail) => {
        let output = "";
        let errors = "";
        child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf-8")));
        child.stderr.on("data", (chunk: Buffer) => (errors = (errors + chunk.toString("utf-8")).slice(-4_000)));
        child.once("error", fail);
        child.once("close", (code) => {
          if (code === 0) return done(output.trim());
          fail(new Error(`A step on this machine failed: ${`${output}${errors}`.trim() || `exit ${code}`}`));
        });
      });
      if (unstoppable) return ended;
      const step = { stop: () => child.pid && process.kill(-child.pid, "SIGTERM"), ended };
      running = step;
      const over = () => (running = running === step ? null : running);
      ended.then(over, over);
      return ended;
    },
    stop: async () => {
      const step = running;
      step?.stop();
      await step?.ended.catch(() => {});
    },
  };
}

function remoteEnd(base: string, machine: string, path: string): End {
  const query = (fields: Record<string, string>) => new URLSearchParams({ host: machine, ...fields }).toString();
  let running: { kill: () => Promise<void>; ended: Promise<unknown> } | null = null;
  return {
    prefix: `${machine}:`,
    path,
    info: async (at, underWay) => {
      const wait: Record<string, string> = underWay ? { wait: "1" } : {};
      return (await fetchWithRetry(base, `/takode/files/info?${query({ path: at, ...wait })}`)).json() as never;
    },
    read: async (at, offset) => {
      const response = await fetchWithRetry(base, `/takode/files/part?${query({ path: at, offset: String(offset) })}`);
      return {
        data: Buffer.from(await response.arrayBuffer()).toString("base64"),
        gzip: response.headers.get(FILE_PART_GZIP_HEADER) === "1",
        size: Number(response.headers.get(FILE_SIZE_HEADER)),
      };
    },
    write: async (at, offset, part) => {
      await fetchWithRetry(base, `/takode/files/part?${query({ path: at, offset: String(offset) })}`, {
        method: "POST",
        headers: part.gzip ? { [FILE_PART_GZIP_HEADER]: "1" } : {},
        body: Buffer.from(part.data, "base64"),
      });
    },
    finish: async (file) =>
      void (await fetchWithRetry(base, "/takode/files/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host: machine, ...file }),
        timeout: false, // checking a large file takes a while
      } as RequestInit)),
    shell: (script, { unstoppable = false } = {}) => {
      const started = startRemoteShell(base, machine, script);
      const ended = started.then((job) => finishRemoteShell(base, machine, script, job));
      if (unstoppable) return ended;
      const kill = async () => {
        const job = await started;
        await postWithRetry(base, `/takode/exec/jobs/${job.id}/kill`, {});
      };
      const step = { kill, ended };
      running = step;
      const over = () => (running = running === step ? null : running);
      ended.then(over, over);
      return ended;
    },
    stop: async () => {
      const step = running;
      if (!step) return;
      await step.kill();
      await step.ended.catch(() => {});
    },
  };
}

/** Start a step on the machine as a `takode exec` command, once, however often the request has to be sent. */
async function startRemoteShell(base: string, machine: string, script: string): Promise<ExecJob> {
  const { job } = (await postWithRetry(base, "/takode/exec", {
    host: machine,
    command: `exec /bin/sh -c ${quote(script)}`,
    requestId: randomUUID(),
    waitForHost: true,
  })) as { job: ExecJob };
  return job;
}

async function finishRemoteShell(base: string, machine: string, script: string, started: ExecJob): Promise<string> {
  let job = started;
  while (job.status === "running") {
    ({ job } = (await (await fetchWithRetry(base, `/takode/exec/jobs/${job.id}?wait=25`)).json()) as { job: ExecJob });
  }
  const { output } = (await (await fetchWithRetry(base, `/takode/exec/jobs/${job.id}/output`)).json()) as {
    output: string;
  };
  if (job.exitCode !== 0) throw new Error(`A step on ${machine} failed: ${output.trim() || job.error || script}`);
  return output.trim();
}

function quote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  const power = Math.min(units.length, Math.floor(Math.log10(bytes) / 3));
  return `${(bytes / 1000 ** power).toFixed(1)} ${units[power - 1]}`;
}
