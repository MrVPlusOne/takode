import { afterEach, describe, expect, it, vi } from "vitest";
import { parseUntil } from "./takode-user-command.js";

afterEach(() => {
  vi.useRealTimers();
});

// `takode user away --until` takes a time of day (the next such time) or a duration from now.
describe("parseUntil", () => {
  it("reads a duration from now and a time of day", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 21, 23, 30));

    expect(parseUntil("8h")).toBe(new Date(2026, 11, 22, 7, 30).getTime());
    expect(parseUntil("1h30m")).toBe(new Date(2026, 11, 22, 1, 0).getTime());
    expect(parseUntil("10am")).toBe(new Date(2026, 11, 22, 10, 0).getTime());
    expect(parseUntil("23:45")).toBe(new Date(2026, 11, 21, 23, 45).getTime());
  });
});
