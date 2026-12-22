/**
 * The scenic background setting: Off, or one of the painted scenes shown behind the conversation.
 * Saved in the server's settings like other appearance preferences.
 */
export type ScenicBackground = "off" | "ink" | "rain" | "pond" | "starfall";

export const SCENIC_BACKGROUNDS: readonly ScenicBackground[] = ["off", "ink", "rain", "pond", "starfall"];

/** Retired choices and the scene that took their place, so a saved one keeps a background. */
const RETIRED: Record<string, ScenicBackground> = {
  // Ink & Colour was merged into Ink & Paper, which is now the colour version.
  inkColor: "ink",
  // Summer Meadow's valley became Starfall's mountains, and Seaside Town's water Jade Pond's.
  meadow: "starfall",
  seaside: "pond",
};

export function isScenicBackground(value: unknown): value is ScenicBackground {
  return SCENIC_BACKGROUNDS.includes(value as ScenicBackground);
}

/** A saved value as the app uses it: a retired one as its replacement, anything else unknown as Off. */
export function normalizeScenicBackground(value: unknown): ScenicBackground {
  if (isScenicBackground(value)) return value;
  return (typeof value === "string" && Object.hasOwn(RETIRED, value) && RETIRED[value]) || "off";
}
