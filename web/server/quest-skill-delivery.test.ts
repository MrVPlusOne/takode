import { beforeEach, describe, expect, it, vi } from "vitest";

const onMachine = vi.hoisted(() => vi.fn(async (_hostId: string | null, ..._args: unknown[]) => undefined));
const settings = vi.hoisted(() => ({ questQuizzesEnabled: false }));
vi.mock("./remote-host/host-operations.js", () => ({ onMachine }));
vi.mock("./settings-manager.js", () => ({ getSettings: () => settings }));

import { deliverQuestSkill, startQuestSkillDelivery } from "./quest-skill-delivery.js";

type Status = { hostId: string; online: boolean };

function fakeHosts(onlineIds: string[]) {
  let listener: ((status: Status) => void) | null = null;
  return {
    emit: (status: Status) => listener?.(status),
    access: {
      links: {
        onStatusChange: (fn: (status: Status) => void) => {
          listener = fn;
          return () => {};
        },
        status: (hostId: string) => ({ online: onlineIds.includes(hostId) }) as never,
      },
      listHostIds: async () => ["local", "gpu", "laptop"],
    },
  };
}

describe("quest skill delivery", () => {
  beforeEach(() => {
    onMachine.mockClear();
    settings.questQuizzesEnabled = false;
  });

  it("installs the current variant on a host each time it connects", async () => {
    // A node installs the default variant before connecting, so the coordinator's setting
    // must follow every (re)connection, and only the connection, not each status update.
    const hosts = fakeHosts([]);
    startQuestSkillDelivery(hosts.access as never);
    settings.questQuizzesEnabled = true;
    hosts.emit({ hostId: "gpu", online: true });
    hosts.emit({ hostId: "gpu", online: true });
    hosts.emit({ hostId: "local", online: true }); // this machine's node shares the coordinator's files
    expect(onMachine).toHaveBeenCalledTimes(1);
    expect(onMachine).toHaveBeenCalledWith("gpu", "installQuestSkill", { questQuizzes: true });

    hosts.emit({ hostId: "gpu", online: false });
    hosts.emit({ hostId: "gpu", online: true });
    expect(onMachine).toHaveBeenCalledTimes(2);
  });

  it("rewrites this machine and every connected host when the setting changes, despite a failing host", async () => {
    const hosts = fakeHosts(["gpu"]);
    startQuestSkillDelivery(hosts.access as never);
    onMachine.mockImplementation(async (hostId: string | null) => {
      if (hostId === "gpu") throw new Error("link closed");
      return undefined;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await deliverQuestSkill("setting changed");

    expect(onMachine.mock.calls).toEqual([
      [null, "installQuestSkill", { questQuizzes: false }],
      ["gpu", "installQuestSkill", { questQuizzes: false }],
    ]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    onMachine.mockImplementation(async () => undefined);
  });
});
