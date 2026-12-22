import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttentionListEntry } from "../shared/attention-order.js";
import { AttentionNudges } from "./attention-nudges.js";

const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;
let dir: string | null = null;
/** Every instance a test made: their saves finish before the directory is removed. */
let made: AttentionNudges[] = [];

afterEach(async () => {
  await Promise.all(made.map((nudges) => nudges.flush()));
  made = [];
  const removing = dir;
  dir = null;
  if (removing) await rm(removing, { recursive: true, force: true });
});

function entry(overrides: Partial<AttentionListEntry> = {}): AttentionListEntry {
  return {
    lane: "step",
    kind: "question",
    sessionId: "leader-1",
    sessionNum: 7,
    sessionName: "Daily Leader",
    thread: "q-12",
    title: "S1: two decisions left",
    ref: "n-3",
    since: T0,
    label: { effort: "think", waits: "next", step: "read the notes, then pick", at: T0 },
    ...overrides,
  };
}

async function setup(
  entries: AttentionListEntry[],
  options: {
    onlineMs: number;
    active?: boolean;
    held?: (entry: AttentionListEntry) => boolean;
    acted?: (entry: AttentionListEntry, since: number) => boolean;
  },
) {
  dir ??= await mkdtemp(join(tmpdir(), "attention-nudges-"));
  const clock = { now: T0 + 4 * 24 * HOUR };
  const deliver = vi.fn();
  const makeNudges = () => {
    const nudges = new AttentionNudges({
      listEntries: () => entries,
      ...(options.held ? { isHeld: options.held } : {}),
      ...(options.acted ? { userActedSince: options.acted } : {}),
      presence: {
        onlineMsBetween: () => options.onlineMs,
        status: () => ({
          active: options.active ?? false,
          lastActiveAt: null,
          lastDevice: null,
          away: null,
          usualAway: null,
        }),
      },
      deliver,
      filePath: join(dir!, "nudges.json"),
      now: () => clock.now,
    });
    made.push(nudges);
    return nudges;
  };
  return { clock, deliver, makeNudges };
}

describe("AttentionNudges", () => {
  // A question that sat through hours of the user's online time is nudged to its leader once a day,
  // and a restart does not repeat the nudge.
  it("nudges a stalled question once a day, across restarts", async () => {
    const { clock, deliver, makeNudges } = await setup([entry()], { onlineMs: 3 * HOUR });
    const nudges = makeNudges();

    expect(await nudges.check()).toBe(1);
    await nudges.flush();
    expect(await makeNudges().check()).toBe(0);
    clock.now += 25 * HOUR;
    expect(await makeNudges().check()).toBe(1);

    const [sessionId, items] = deliver.mock.calls[0]!;
    expect(sessionId).toBe("leader-1");
    expect(items).toEqual([
      expect.objectContaining({
        thread: "q-12",
        title: "S1: two decisions left",
        kind: "question",
        onlineWaited: "3h",
        step: "read the notes, then pick",
      }),
    ]);
  });

  // Nudges count per thread: a leader replacing the question does not start over, and a thread stops
  // being nudged after two while nothing changes for the user.
  it("stops after two nudges per thread, even when the question is replaced", async () => {
    const entries = [entry()];
    const { clock, deliver, makeNudges } = await setup(entries, { onlineMs: 3 * HOUR });
    const nudges = makeNudges();
    expect(await nudges.check()).toBe(1);
    entries[0] = entry({ ref: "n-9", title: "S1: shorter" });
    clock.now += 25 * HOUR;
    expect(await nudges.check()).toBe(1);
    clock.now += 25 * HOUR;
    expect(await nudges.check()).toBe(0);
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  // Agent work in the thread (it leaves Your turn while working) never resets the count; the user acting
  // there does.
  it("resets a thread's count only when the user acts there", async () => {
    const entries = [entry()];
    let acted = false;
    const { clock, makeNudges } = await setup(entries, { onlineMs: 3 * HOUR, acted: () => acted });
    const nudges = makeNudges();
    expect(await nudges.check()).toBe(1);
    entries[0] = entry({ working: true });
    clock.now += 30 * 60_000;
    expect(await nudges.check()).toBe(0);
    entries[0] = entry();
    clock.now += 30 * 60_000;
    expect(await nudges.check()).toBe(0);
    acted = true;
    expect(await nudges.check()).toBe(1);
  });

  // Items the user put in Later, or held with Wait for me, are left alone.
  it("skips Later items and held questions", async () => {
    const later = entry({ lane: "later", notNowCount: 2 });
    const held = entry({ ref: "n-5", thread: "q-13" });
    const { makeNudges } = await setup([later, held], { onlineMs: 5 * HOUR, held: (e) => e.ref === "n-5" });
    expect(makeNudges().stalledEntries()).toEqual([]);
  });

  // Little online time means unseen, not stuck; putting it off twice counts as stuck.
  it("counts online time or two put-offs, not clock time", async () => {
    const { makeNudges } = await setup([entry(), entry({ ref: "n-4", notNowCount: 2 })], { onlineMs: HOUR });
    const stalled = makeNudges().stalledEntries();
    expect(stalled.map(({ entry }) => entry.ref)).toEqual(["n-4"]);
  });

  // Results for information, items waiting on agents, and unread results are not the user's stuck step.
  it("skips items that are not the user's turn", async () => {
    const entries = [
      entry({ lane: "fyi" }),
      entry({ lane: "waiting", ref: "n-5" }),
      entry({ kind: "unread", ref: "q-13" }),
      entry({ ref: "n-6", label: { effort: "think", waits: "not-yet", step: "", at: T0 } }),
      entry({ lane: "read", kind: "your-turn", ref: "q-14" }),
      entry({ ref: "n-7", working: true }),
      entry({ ref: "n-8", laterUntil: T0 + 30 * 24 * HOUR }),
    ];
    const { makeNudges } = await setup(entries, { onlineMs: 5 * HOUR });
    expect(makeNudges().stalledEntries()).toEqual([]);
  });

  // A question that pauses a quest stalls that work whatever else runs in its thread (a 5-day-old
  // card that paused its quest was never nudged because the thread was also working), while Later and
  // Wait for me still leave it alone.
  it("nudges a question that pauses work even while its thread is working", async () => {
    const pausing = entry({ lane: "blocked", paused: true, working: true });
    const later = entry({ ref: "n-4", thread: "q-13", paused: true, working: true, laterUntil: T0 + 30 * 24 * HOUR });
    const held = entry({ ref: "n-5", thread: "q-14", lane: "blocked", paused: true, working: true });
    const { makeNudges } = await setup([pausing, later, held], { onlineMs: 5 * HOUR, held: (e) => e.ref === "n-5" });
    expect(
      makeNudges()
        .stalledEntries()
        .map(({ entry }) => entry.ref),
    ).toEqual(["n-3"]);
  });

  // While the user is active, nudges wait for a quiet moment.
  it("waits while the user is active", async () => {
    const { deliver, makeNudges } = await setup([entry()], { onlineMs: 3 * HOUR, active: true });
    expect(await makeNudges().check()).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
  });
});

// Against the real Needs attention list (q-3700's sections): an ordinary question is in Your turn and
// stalls; once the user (or a leader for them) puts it in Later, it is left alone.
describe("AttentionNudges with the real attention list", () => {
  it("nudges a Your turn question and leaves it alone once put in Later", async () => {
    const { buildAttentionList } = await import("./attention-list.js");
    const { putOffForUser } = await import("./attention-later.js");
    const session = {
      id: "leader-1",
      state: { isOrchestrator: true } as Record<string, any>,
      board: new Map(),
      completedBoard: new Map(),
      messageHistory: [],
      notifications: [
        {
          id: "n-3",
          category: "needs-input",
          summary: "Layout A or B?",
          timestamp: T0,
          threadKey: "q-12",
          questId: "q-12",
          messageId: null,
          done: false,
        },
      ] as any[],
    };
    const sources = [
      {
        sessionId: "leader-1",
        sessionNum: 7,
        name: "Leader",
        isLeader: true,
        herded: false,
        session,
        titleOf: () => "",
      },
    ];
    dir ??= await mkdtemp(join(tmpdir(), "attention-nudges-"));
    const now = T0 + 6 * HOUR;
    const nudges = new AttentionNudges({
      listEntries: () => buildAttentionList(sources, now),
      presence: {
        onlineMsBetween: () => 3 * HOUR,
        status: () => ({ active: false, lastActiveAt: null, lastDevice: null, away: null, usualAway: null }),
      },
      deliver: () => {},
      filePath: join(dir, "real.json"),
      now: () => now,
    });

    expect(nudges.stalledEntries(now).map(({ entry }) => entry.lane)).toEqual(["step"]);
    putOffForUser(
      session,
      "q-12",
      { by: { sessionId: "leader-1", why: "tomorrow" } },
      { persistSession: () => {} },
      now,
    );
    expect(nudges.stalledEntries(now)).toEqual([]);
  });
});
