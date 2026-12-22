import type { QuietModeView } from "../../shared/quiet-mode.js";

export async function fetchQuietMode(): Promise<QuietModeView> {
  return read(await fetch("/api/quiet"));
}

export async function saveQuietMode(change: { on: boolean; until?: number }): Promise<QuietModeView> {
  return read(
    await fetch("/api/quiet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    }),
  );
}

async function read(response: Response): Promise<QuietModeView> {
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || `Quiet mode failed (${response.status})`);
  }
  return (await response.json()) as QuietModeView;
}
