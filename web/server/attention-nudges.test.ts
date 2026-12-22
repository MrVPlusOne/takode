import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttentionListEntry } from "../shared/attention-order.js";
import { STALLED_ATTENTION_TAG } from "../shared/working-ahead.js";
import { AttentionNudges } from "./attention-nudges.js";

const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;
let dir: string | null = null;

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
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
  options: { onlineMs: number; active?: boolean; held?: (entry: AttentionListEntry) => boolean },
) {
  dir ??= await mkdtemp(join(tmpdir(), "attention-nudges-"));
  const clock = { now: T0 + 4 * 24 * HOUR };
  const deliver = vi.fn();
  const makeNudges = () =>
    new AttentionNudges({
      listEntries: () => entries,
      ...(options.held ? { isHeld: options.held } : {}),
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
      userStatusLine: () => "The user has been inactive for 25m (last on phone).",
      deliver,
      filePath: join(dir!, "nudges.json"),
      now: () => clock.now,
    });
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

    const [sessionId, text] = deliver.mock.calls[0]!;
    expect(sessionId).toBe("leader-1");
    expect(text).toContain(STALLED_ATTENTION_TAG);
    expect(text).toContain('q-12 "S1: two decisions left" (question)');
    expect(text).toContain("3h of it while the user was online");
    expect(text).toContain("Next step: read the notes, then pick.");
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

  // Results for information, items waiting on agents, and unread results are not the user's stuck move.
  it("skips items that are not the user's move", async () => {
    const entries = [
      entry({ lane: "fyi" }),
      entry({ lane: "waiting", ref: "n-5" }),
      entry({ kind: "unread", ref: "q-13" }),
      entry({ ref: "n-6", label: { effort: "think", waits: "not-yet", step: "", at: T0 } }),
    ];
    const { makeNudges } = await setup(entries, { onlineMs: 5 * HOUR });
    expect(makeNudges().stalledEntries()).toEqual([]);
  });

  // While the user is active, nudges wait for a quiet moment.
  it("waits while the user is active", async () => {
    const { deliver, makeNudges } = await setup([entry()], { onlineMs: 3 * HOUR, active: true });
    expect(await makeNudges().check()).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
  });
});
