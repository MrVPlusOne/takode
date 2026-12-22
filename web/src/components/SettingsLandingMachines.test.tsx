// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LandingBranchView } from "../../shared/landing-queue.js";
import { SettingsLandingMachines } from "./SettingsLandingMachines.js";

vi.mock("../remote-hosts.js", () => ({
  useRemoteHosts: () => ({
    hosts: [
      { id: "h1", name: "build-box", online: true },
      { id: "h2", name: "old-box", online: false },
    ],
    local: { id: "local", name: "home" },
    loaded: true,
    serverBuild: null,
  }),
}));

const TARGET = { repo: "app", branch: "main" };
const BRANCH: LandingBranchView = {
  key: "app:main",
  target: TARGET,
  machine: null,
  lastRun: { state: "finished", startedAt: 0, finishedAt: 12 * 60_000, machineName: "home" },
};

/** The server's landing routes: the branches it has, and an answer to each change. */
function serve(branches: LandingBranchView[], answer: (body: Record<string, unknown>) => Response) {
  const changes: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PATCH") return new Response(JSON.stringify({ branches }));
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      changes.push(body);
      return answer(body);
    }),
  );
  return changes;
}

const withMachine = (otherwise: "fallback" | "wait"): LandingBranchView => ({
  ...BRANCH,
  machine: { hostId: "h1", name: "build-box", baseCheckout: "/src/app", otherwise },
});

describe("SettingsLandingMachines", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("shows nothing when no branch lands through the queue", async () => {
    serve([], () => new Response("{}"));
    const { container } = render(<SettingsLandingMachines />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("chooses a machine, then what happens while it is away", async () => {
    const changes = serve(
      [BRANCH],
      (body) => new Response(JSON.stringify({ branch: withMachine(body.otherwise === "wait" ? "wait" : "fallback") })),
    );
    render(<SettingsLandingMachines />);
    const select = await screen.findByLabelText("app:main");
    expect(screen.getByText(/Last run: home, 12 min/)).toBeInTheDocument();
    // A machine that is away cannot be checked, so it cannot be chosen now.
    expect(screen.getByRole("option", { name: "old-box (offline)" })).toBeDisabled();
    fireEvent.change(select, { target: { value: "h1" } });
    expect(screen.getByRole("status")).toHaveTextContent("Checking that build-box can land app:main...");
    fireEvent.click(await screen.findByRole("radio", { name: "Wait for it" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "Wait for it" })).toBeChecked());
    expect(changes).toEqual([
      { target: TARGET, machine: "h1" },
      { target: TARGET, otherwise: "wait" },
    ]);
  });

  it("keeps the earlier choice and says what is missing when the machine fails its check", async () => {
    serve(
      [BRANCH],
      () =>
        new Response(JSON.stringify({ error: "build-box cannot run these landings yet: push access" }), {
          status: 422,
        }),
    );
    render(<SettingsLandingMachines />);
    const select = await screen.findByLabelText("app:main");
    fireEvent.change(select, { target: { value: "h1" } });
    expect(await screen.findByText(/cannot run these landings yet: push access/)).toBeInTheDocument();
    expect(select).toHaveValue("");
  });

  it("says why the last run was not on the chosen machine", async () => {
    const branch = withMachine("fallback");
    serve(
      [{ ...branch, lastRun: { ...branch.lastRun!, insteadReason: "build-box was offline." } }],
      () => new Response(),
    );
    render(<SettingsLandingMachines />);
    expect(await screen.findByText(/Not on the chosen machine: build-box was offline\./)).toBeInTheDocument();
  });
});
