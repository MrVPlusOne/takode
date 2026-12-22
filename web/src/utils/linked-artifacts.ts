import { useEffect, useSyncExternalStore } from "react";
import { RECORDS_OPENING, type ArtifactDetail } from "../../shared/artifact-library.js";
import { artifactApi } from "../api/artifacts.js";

/** Artifacts that links on this page point at, by the ID in the link, as last loaded; null when not found. */
const known = new Map<string, ArtifactDetail | null>();
const loadedAt = new Map<string, number>();
const listeners = new Set<() => void>();

/** A link shown again this soon after loading its artifact doesn't ask for it again. */
const FRESH_MS = 60_000;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function remember(id: string, detail: ArtifactDetail | null): void {
  known.set(id, detail);
  for (const listener of listeners) listener();
}

function load(id: string): void {
  loadedAt.set(id, Date.now());
  artifactApi.get(id).then(
    (detail) => remember(id, detail),
    (error: Error) => {
      console.warn(`[library] Artifact link preview failed for ${id}:`, error.message);
      loadedAt.delete(id);
      if (!known.has(id)) remember(id, null);
    },
  );
}

/** The linked artifact, by the ID in the link; undefined until it loads, null when not found. */
export function useLinkedArtifact(id: string): ArtifactDetail | null | undefined {
  useEffect(() => {
    if (Date.now() - (loadedAt.get(id) ?? 0) >= FRESH_MS) load(id);
  }, [id]);
  return useSyncExternalStore(subscribe, () => known.get(id));
}

/** Gives links their artifacts without asking the server, for the Playground. */
export function presetLinkedArtifacts(details: ArtifactDetail[]): void {
  for (const detail of details) {
    known.set(detail.id, detail);
    loadedAt.set(detail.id, Number.POSITIVE_INFINITY);
  }
}

/** The server says an artifact changed (a new version, copied, opened on another device). */
export function refreshLinkedArtifact(id: string): void {
  for (const linked of known.keys()) if (id.startsWith(linked)) load(linked);
}

/** Records that the user copied parts of a draft, so links to it show it at once. */
export async function markArtifactCopied(id: string, version: number, parts: number[]): Promise<ArtifactDetail> {
  const detail = await artifactApi.markCopied(id, version, parts);
  for (const linked of known.keys()) if (id.startsWith(linked)) remember(linked, detail);
  return detail;
}

/** Versions this page already reported as opened, so reading on doesn't report them again. */
const reported = new Set<string>();

/**
 * Records that the user opened a report or deck version in full, so links to it say Read on every
 * device. Call it only for what the user did (opening it, or scrolling or pressing in it), never
 * because it happens to be on screen.
 */
export function noteReportOpened(id: string, version: number): void {
  const key = `${id}:${version}`;
  if (reported.has(key)) return;
  reported.add(key);
  artifactApi.markOpened(id, version).catch((error: Error) => {
    reported.delete(key);
    console.warn(`[library] Could not record that ${id} v${version} was opened:`, error.message);
  });
}

/** Whether every part of the draft's newest version was copied: the user has taken it to where it goes. */
export function isDraftCopied(artifact: ArtifactDetail | null | undefined): boolean {
  if (artifact?.kind !== "post") return false;
  const { copied, parts = 1 } = artifact.latest;
  return new Set(copied).size >= parts;
}
