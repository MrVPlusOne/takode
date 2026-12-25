// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dropLiveRequests, liveRequest } from "./live-request.js";

// A read sent over a phone's dead connection neither answers nor fails: the list's poll waited on it
// and stopped polling, and a leader's unread results were never asked for again.

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const hung = () => {
  let signal: AbortSignal | undefined;
  const result = liveRequest((given) => {
    signal = given;
    return new Promise<string>(() => {});
  });
  const failure = result.catch((error: Error) => error.message);
  return { failure, aborted: () => signal!.aborted };
};

it("passes the answer on", async () => {
  await expect(liveRequest(async () => "list")).resolves.toBe("list");
});

it("fails a read that never answers", async () => {
  const { failure, aborted } = hung();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(aborted()).toBe(true);
  expect(await failure).toContain("in time");
});

it("fails what still waits when the page comes back or its connection is found dead", async () => {
  const away = hung();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(await away.failure).toContain("gone");
  const lost = hung();
  dropLiveRequests();
  expect(await lost.failure).toContain("gone");
});
