import type { LandingMachineChoice } from "../shared/landing-queue.js";

/** A checkout a landing run can start from: a machine (absent host: the coordinator's) and its base checkout. */
export interface LandingPlace {
  hostId?: string;
  baseCheckout: string;
}

/** Why a host cannot start a run now, worded to follow its name ("is offline"), and since when, if known. */
export interface HostUnavailable {
  why: string;
  since: number | null;
}

/**
 * A chosen machine that just went away (a node update, a network blip) or has
 * not reconnected yet after a server restart gets this long to come back
 * before its landings go to another machine.
 */
export const LANDING_MACHINE_RETURN_MS = 2 * 60_000;

export type LandingPlaceDecision =
  | { place: LandingPlace; insteadReason?: string; chosenFailed?: boolean }
  | { waitingFor: string; since: number };

/**
 * Where the next landing run starts. With a machine chosen for the branch it
 * is that one; when it is offline or failed, a `fallback` choice moves on to
 * the other machines and a `wait` choice stays with it. Without a choice it is
 * the machine of the oldest waiting change, and after failures in a row the
 * next machine with one, so a broken machine does not hold up the queue.
 * Null when no place is known.
 */
export function decideLandingPlace(input: {
  choice?: LandingMachineChoice;
  /** Checkouts of the waiting changes, oldest first. */
  waiting: LandingPlace[];
  /** Other checkouts that ran this branch's landings before, for falling back. */
  known: LandingPlace[];
  /** Failures in a row, and what the last one said. */
  failures: number;
  lastProblem?: string;
  machineName: (hostId: string | undefined) => string;
  unavailable: (hostId: string) => HostUnavailable | null;
  /** When this server started: before then it cannot know a host was away. */
  startedAt: number;
  now: number;
}): LandingPlaceDecision | null {
  const { choice, failures, unavailable } = input;
  if (!choice) {
    const places = distinct(input.waiting);
    return places.length > 0 ? { place: places[failures % places.length]! } : null;
  }
  const chosen: LandingPlace = {
    ...(choice.hostId ? { hostId: choice.hostId } : {}),
    baseCheckout: choice.baseCheckout,
  };
  const name = input.machineName(choice.hostId);
  const others =
    choice.otherwise === "wait"
      ? []
      : distinct([...input.waiting, ...input.known]).filter(
          (place) => !samePlace(place, chosen) && !(place.hostId && unavailable(place.hostId)),
        );
  const away = choice.hostId ? unavailable(choice.hostId) : null;
  if (away) {
    const since = Math.max(away.since ?? 0, input.startedAt);
    if (others.length === 0 || input.now - since < LANDING_MACHINE_RETURN_MS)
      return { waitingFor: `${name}, which ${away.why}`, since };
    return { place: others[failures % others.length]!, insteadReason: `${name} ${away.why.replace(/^is /, "was ")}.` };
  }
  const places = [chosen, ...others];
  const index = failures % places.length;
  if (index === 0) return { place: chosen };
  // The attempt right before the first other machine was the chosen one's.
  const insteadReason = (index === 1 && input.lastProblem) || `The last attempt on ${name} failed.`;
  return { place: places[index]!, insteadReason, chosenFailed: true };
}

function distinct(places: LandingPlace[]): LandingPlace[] {
  return places.filter((place, index) => places.findIndex((other) => samePlace(other, place)) === index);
}

function samePlace(a: LandingPlace, b: LandingPlace): boolean {
  return a.hostId === b.hostId && a.baseCheckout === b.baseCheckout;
}
