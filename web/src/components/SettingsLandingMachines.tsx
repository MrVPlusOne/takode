import { useEffect, useState } from "react";
import type { LandingBranchView, LandingMachineChoice } from "../../shared/landing-queue.js";
import { useRemoteHosts } from "../remote-hosts.js";
import { SegmentedControl, SettingsRow, SettingsSubsection } from "./settings-controls.js";

type LandingMachinePatch = { machine?: string | null; otherwise?: LandingMachineChoice["otherwise"] };

/**
 * Which machine runs each branch's landing tests, for branches that land
 * through the landing queue. Shows nothing without one, as in most setups.
 */
export function SettingsLandingMachines({ hidden = false }: { hidden?: boolean }) {
  const [branches, setBranches] = useState<LandingBranchView[]>([]);

  useEffect(() => {
    let current = true;
    void fetch("/api/landing/branches")
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = (await response.json()) as { branches: LandingBranchView[] };
        if (current) setBranches(body.branches);
      })
      .catch((error: unknown) => console.warn("[settings] Landing branches could not be loaded:", error));
    return () => {
      current = false;
    };
  }, []);

  if (branches.length === 0) return null;
  return (
    <SettingsSubsection
      title="Landing Tests"
      description="Which machine tests waiting changes together and lands them, and runs the checks workers make first, apart from where your agents work. Pick a faster machine, or the one with the hardware the tests need. Takode checks that it can before saving."
      hidden={hidden}
    >
      {branches.map((branch) => (
        <LandingBranchRow
          key={branch.key}
          branch={branch}
          onSaved={(saved) => setBranches((all) => all.map((item) => (item.key === saved.key ? saved : item)))}
        />
      ))}
    </SettingsSubsection>
  );
}

function LandingBranchRow({
  branch,
  onSaved,
}: {
  branch: LandingBranchView;
  onSaved: (branch: LandingBranchView) => void;
}) {
  const { hosts, local } = useRemoteHosts();
  /** The machine being checked and saved, or null. */
  const [checking, setChecking] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { machine } = branch;
  const chosen = machine ? (machine.hostId ?? local?.id ?? "local") : "";
  const machines = [...(local ? [{ id: local.id, name: local.name, online: true }] : []), ...hosts];
  const selectId = `landing-machine-${branch.key}`;

  async function save(patch: LandingMachinePatch) {
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/landing/machine", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: branch.target, ...patch }),
      });
      const body = (await response.json().catch(() => ({}))) as { branch?: LandingBranchView; error?: string };
      if (!response.ok || !body.branch) throw new Error(body.error || `HTTP ${response.status}`);
      onSaved(body.branch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
      setChecking(null);
    }
  }

  function choose(id: string) {
    setChecking(id || null);
    void save({ machine: id || null });
  }

  const checkingName = machines.find((candidate) => candidate.id === checking)?.name;
  return (
    <div className="space-y-2">
      <SettingsRow label={branch.key} htmlFor={selectId} description={describeLastRun(branch)}>
        <select
          id={selectId}
          data-testid="landing-machine-select"
          value={checking ?? chosen}
          disabled={saving}
          onChange={(event) => choose(event.target.value)}
          className="max-w-full px-2 py-1.5 text-xs bg-cc-input-bg border border-cc-border rounded-md text-cc-fg disabled:opacity-60"
        >
          <option value="">Where the change was made</option>
          {machine && !machines.some((candidate) => candidate.id === chosen) && (
            <option value={chosen}>{machine.name}</option>
          )}
          {machines.map((candidate) => (
            <option key={candidate.id} value={candidate.id} disabled={!candidate.online && candidate.id !== chosen}>
              {candidate.name}
              {candidate.online ? "" : " (offline)"}
            </option>
          ))}
        </select>
      </SettingsRow>
      {machine && !checking && (
        <SettingsRow label={`When ${machine.name} is offline or fails`}>
          <SegmentedControl
            label={`When ${machine.name} is offline or fails`}
            options={[
              { value: "fallback", label: "Use another machine" },
              { value: "wait", label: "Wait for it" },
            ]}
            value={machine.otherwise}
            onChange={(otherwise) => {
              if (otherwise !== machine.otherwise && !saving) void save({ otherwise });
            }}
          />
        </SettingsRow>
      )}
      {checkingName && (
        <p className="px-3 text-xs text-cc-muted" role="status">
          Checking that {checkingName} can land {branch.key}...
        </p>
      )}
      {error && <p className="px-3 text-xs text-cc-error whitespace-pre-wrap break-words">{error}</p>}
    </div>
  );
}

/** Where the branch's last landing ran, how long it took, and why it was not on the chosen machine. */
function describeLastRun({ lastRun }: LandingBranchView): string {
  if (!lastRun) return "Nothing has landed yet.";
  const { machineName, startedAt, finishedAt, state, insteadReason } = lastRun;
  const reason = insteadReason ? ` Not on the chosen machine: ${insteadReason}` : "";
  if (state === "running" || !finishedAt) return `Testing on ${machineName} now.${reason}`;
  const minutes = Math.max(1, Math.round((finishedAt - startedAt) / 60_000));
  const when = new Date(startedAt).toLocaleString(undefined, {
    ...{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  });
  return `Last run: ${machineName}, ${minutes} min, ${when}.${reason}`;
}
