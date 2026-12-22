import type {
  ArtifactDetail,
  ArtifactListResponse,
  ArtifactSummary,
  ArtifactVersionContent,
} from "../shared/artifact-library.js";
import { reportSectionLinksNotice } from "../shared/report-sections.js";
import { ARTIFACT_KIND_LABELS, ARTIFACT_KINDS, formatArtifactLink } from "../shared/artifact-library.js";
import { parseActivityTime } from "./takode-activity.js";
import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import {
  apiGet,
  apiPatch,
  apiPost,
  assertKnownFlags,
  err,
  formatRelativeTime,
  parseFlags,
  takodeAuthHeaders,
} from "./takode-core.js";

export const ARTIFACT_HELP = `Usage: takode artifact <list|show|publish|share|rename|merge> ...

The artifact library: drafts and posts, reports, presentations (slide decks), figures, visuals,
tables and guided reviews saved from conversations, with revisions grouped as versions. Takode saves them by itself; name a draft
with a "title: <name>" line and a "---" line at its start so its revisions group under that name.
Each artifact is printed as a ready-to-paste link, [title](artifact:<id>); add :v<n> after the ID
to link one version, or link one section of a report as [label](<artifact:<id>#Section heading>).

  takode artifact list [--kind <kind>] [--space <name>|all] [--since <time>] [--query <text>] [--starred] [--limit N] [--json]
      Newest first. Default space: your session's. Kinds: ${ARTIFACT_KINDS.join(", ")}.
  takode artifact show <id> [--version N] [--json]
      An artifact's versions and the content of the newest (or the given) version.
  takode artifact publish <file.pptx> [--title <name>] [--previews <dir>] [--thread <q-N|t-N|main>] [--json]
      Save a PowerPoint deck in the Library under Slides, from any machine, so the user can find,
      page through and download it; paste the printed link into your answer. Publishing again with
      the same title (default: the file's name) adds a version. --previews names a folder of slide
      pictures (PNG, JPEG or WebP, one per shown slide, numbered like slide1.png, slide2.png), such
      as LibreOffice renders; without them the deck shows its slides' text. Leaders name the
      thread the deck belongs to.
  takode artifact share <id> --thread <q-N|t-N> [--json]
  takode artifact share --from <session> [--title <title> | --message <index>] --thread <q-N|t-N> [--json]
      Post a draft or a report (or slide deck) into one of your threads as its normal card, without
      copying or republishing it: the newest version of artifact <id>, or of the draft or report
      titled <title> in <session>; the drafts or report in message <index> of <session> (from takode
      read or scan); or those in its newest message with any. Only from your own session or one you
      herd. The card is the same Library artifact, so Copy for Slack, attachments and the to: link
      work as usual, and a report's links and pictures open from the session that wrote it. When it
      is revised later, the card shows the newest version by itself; share again only to bring the
      revision to the user's attention. Like a report, it makes the thread unread.
  takode artifact rename <id> <title>
  takode artifact merge <id> --into <id>
      Make one artifact's versions versions of another, for revisions saved separately.

<id> is the short ID in the link (or any unique prefix).`;

const LIST_FLAGS = new Set(["kind", "space", "since", "query", "starred", "limit", "json"]);

/** `takode artifact ...` */
export async function handleArtifact(base: string, args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  switch (subcommand) {
    case "list":
      return listArtifacts(base, rest);
    case "show":
      return showArtifact(base, rest);
    case "publish":
      return publishDeck(base, rest);
    case "share":
      return shareArtifact(base, rest);
    case "rename": {
      const [id, ...titleWords] = rest.filter((arg) => !arg.startsWith("--"));
      const title = titleWords.join(" ").trim();
      if (!id || !title) err("Usage: takode artifact rename <id> <title>");
      const detail = (await apiPatch(base, `/artifacts/${encodeURIComponent(id)}`, { title })) as ArtifactDetail;
      console.log(`Renamed ${shortId(detail.id)} to "${detail.title}".`);
      return;
    }
    case "merge": {
      const flags = parseFlags(rest);
      const id = rest[0];
      if (!id || id.startsWith("--") || typeof flags.into !== "string")
        err("Usage: takode artifact merge <id> --into <id>");
      const detail = (await apiPost(base, `/artifacts/${encodeURIComponent(id)}/merge`, {
        into: flags.into,
      })) as ArtifactDetail;
      console.log(`Merged into ${shortId(detail.id)} "${detail.title}": ${detail.versionCount} versions.`);
      return;
    }
    default:
      console.log(ARTIFACT_HELP);
      if (subcommand) process.exit(1);
  }
}

const PUBLISH_FLAGS = new Set(["title", "previews", "thread", "json"]);
const PUBLISH_USAGE =
  "Usage: takode artifact publish <file.pptx> [--title <name>] [--previews <dir>] [--thread <q-N|t-N|main>]";
const PICTURE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

/** `takode artifact publish`: uploads a PowerPoint deck, and its slide pictures, to the Library. */
async function publishDeck(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  assertKnownFlags(flags, PUBLISH_FLAGS, PUBLISH_USAGE);
  const path = args[0] && !args[0].startsWith("--") ? resolve(args[0]) : undefined;
  if (!path || extname(path).toLowerCase() !== ".pptx") err(PUBLISH_USAGE);
  const form = new FormData();
  const data = await readFile(path).catch(() => err(`Cannot read ${path}`));
  form.set("file", new File([data], basename(path)));
  if (typeof flags.title === "string") form.set("title", flags.title);
  if (typeof flags.thread === "string") form.set("threadKey", flags.thread);
  const pictures = typeof flags.previews === "string" ? await slidePictures(resolve(flags.previews)) : [];
  for (const picture of pictures) form.append("pictures", new File([await readFile(picture)], basename(picture)));
  const response = await fetch(`${base}/artifacts/publish`, {
    method: "POST",
    headers: takodeAuthHeaders(),
    body: form,
  });
  const body = (await response.json().catch(() => ({ error: response.statusText }))) as ArtifactDetail & {
    error?: string;
    version: number;
    added: boolean;
  };
  if (!response.ok) err(body.error || `HTTP ${response.status}`);
  if (flags.json === true) {
    console.log(JSON.stringify(body));
    return;
  }
  const link = formatArtifactLink(body.title, body.id);
  const pictured = pictures.length > 0 ? `${pictures.length} slide pictures` : "no slide pictures";
  console.log(
    body.added
      ? `Published ${link} as version ${body.version} (${pictured}). Paste the link into your answer.`
      : `Unchanged: ${link} version ${body.version} already has this file and these pictures.`,
  );
}

/** The slide pictures in a folder, in slide order: by the last number in each name, else by name. */
export async function slidePictures(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => err(`Cannot read the folder ${dir}`));
  const pictures = names.filter((name) => PICTURE_EXTENSIONS.has(extname(name).toLowerCase()));
  if (pictures.length === 0) err(`No PNG, JPEG or WebP slide pictures in ${dir}`);
  const numberOf = (name: string) => Number(/(\d+)\D*$/.exec(name)?.[1] ?? Number.NaN);
  return pictures
    .sort((a, b) => numberOf(a) - numberOf(b) || a.localeCompare(b, undefined, { numeric: true }))
    .map((name) => join(dir, name));
}

const SHARE_FLAGS = new Set(["thread", "from", "title", "message", "json"]);
const SHARE_USAGE =
  "Usage: takode artifact share <id> --thread <q-N|t-N>\n" +
  "       takode artifact share --from <session> [--title <title> | --message <index>] --thread <q-N|t-N>";

async function shareArtifact(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  assertKnownFlags(flags, SHARE_FLAGS, SHARE_USAGE);
  // Takes the ID or the link's target (artifact:<id>, a version suffix ignored).
  const id = args[0] && !args[0].startsWith("--") ? args[0].replace(/^artifact:/, "").replace(/:v\d+$/, "") : undefined;
  const from = typeof flags.from === "string" ? flags.from.replace(/^#/, "") : undefined;
  const title = typeof flags.title === "string" ? flags.title : undefined;
  const message = typeof flags.message === "string" ? Number(flags.message) : undefined;
  if (typeof flags.thread !== "string" || !id === !from || (id && (title || message !== undefined))) err(SHARE_USAGE);
  if (title && message !== undefined) err("Choose --title or --message, not both.");
  if (message !== undefined && !Number.isInteger(message)) err("--message takes a message index.");
  const receipt = (await apiPost(base, "/takode/drafts/share", {
    threadKey: flags.thread,
    ...(id ? { artifact: id } : { from }),
    ...(title ? { title } : {}),
    ...(message !== undefined ? { message } : {}),
  })) as {
    threadKey: string;
    artifacts: Array<{ artifactId: string; title: string; version: number; parts?: number; sections?: string[] }>;
  };
  if (flags.json === true) {
    console.log(JSON.stringify(receipt));
    return;
  }
  for (const shared of receipt.artifacts) {
    // A draft has parts (the message and its replies); a report is one card.
    const parts = shared.parts === undefined ? "" : shared.parts === 1 ? ", 1 part" : `, ${shared.parts} parts`;
    console.log(
      `Shared ${formatArtifactLink(shared.title, shared.artifactId, shared.version)} (version ${shared.version}${parts}) to ${receipt.threadKey}.`,
    );
    if (shared.sections) console.log(reportSectionLinksNotice(shared.artifactId, shared.sections));
  }
}

async function listArtifacts(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  assertKnownFlags(flags, LIST_FLAGS, ARTIFACT_HELP);
  const params = new URLSearchParams();
  if (typeof flags.kind === "string") params.set("kind", flags.kind);
  if (typeof flags.space === "string") params.set("space", flags.space);
  if (typeof flags.since === "string") params.set("since", String(parseActivityTime(flags.since, Date.now())));
  if (typeof flags.query === "string") params.set("q", flags.query);
  if (flags.starred === true) params.set("starred", "1");
  params.set("limit", typeof flags.limit === "string" ? flags.limit : "30");
  const response = (await apiGet(base, `/artifacts?${params}`, {
    auth: "optional",
  })) as ArtifactListResponse & {
    space?: string | null;
  };
  if (flags.json === true) {
    console.log(JSON.stringify(response, null, 2));
    return;
  }
  console.log(formatArtifactList(response));
}

export function formatArtifactList(response: ArtifactListResponse & { space?: string | null }): string {
  const scope = response.space ? `space ${response.space}` : "all spaces";
  if (response.artifacts.length === 0) return `No artifacts (${scope}).`;
  const lines = [`${response.total} artifact${response.total === 1 ? "" : "s"} (${scope}), newest first:`];
  for (const artifact of response.artifacts) lines.push(formatArtifactRow(artifact));
  if (response.total > response.artifacts.length)
    lines.push(`… ${response.total - response.artifacts.length} more (--limit)`);
  return lines.join("\n");
}

function formatArtifactRow(artifact: ArtifactSummary): string {
  const version = artifact.versionCount > 1 ? ` v${artifact.versionCount}` : "";
  const star = artifact.starred ? " ★" : "";
  return `  ${ARTIFACT_KIND_LABELS[artifact.kind]}${version}  ${formatArtifactLink(artifact.title, artifact.id)}${star}  · ${artifact.threadKey} · ${formatRelativeTime(artifact.updatedAt)}`;
}

async function showArtifact(base: string, args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const id = args[0];
  if (!id || id.startsWith("--")) err("Usage: takode artifact show <id> [--version N] [--json]");
  const detail = (await apiGet(base, `/artifacts/${encodeURIComponent(id)}`, {
    auth: "optional",
  })) as ArtifactDetail;
  const n = typeof flags.version === "string" ? Number(flags.version) : detail.latest.n;
  const version = detail.versions.find((candidate) => candidate.n === n);
  if (!version) err(`No version ${flags.version} (this artifact has ${detail.versionCount}).`);
  const content = version.kept
    ? ((await apiGet(base, `/artifacts/${encodeURIComponent(detail.id)}/versions/${n}`, {
        auth: "optional",
      })) as ArtifactVersionContent)
    : null;
  if (flags.json === true) {
    console.log(JSON.stringify({ ...detail, shown: n, content }, null, 2));
    return;
  }
  const lines = [
    `${ARTIFACT_KIND_LABELS[detail.kind]}  ${formatArtifactLink(detail.title, detail.id)}  · space ${detail.space} · ${detail.threadKey}`,
    `Versions: ${detail.versions
      .map((candidate) => `v${candidate.n} ${formatRelativeTime(candidate.at)}${candidate.kept ? "" : " (not kept)"}`)
      .join(", ")}`,
    `Showing v${n} (thread ${version.source.threadKey}; this version: ${formatArtifactLink(detail.title, detail.id, n)}):`,
    "",
    formatContent(content, version.kept),
  ];
  console.log(lines.join("\n"));
}

function formatContent(content: ArtifactVersionContent | null, kept: boolean): string {
  if (!content) return kept ? "(no content)" : "(only the newest version of a figure is kept)";
  switch (content.kind) {
    case "post":
      return content.parts
        .map((part, index) =>
          content.parts.length > 1 ? `--- part ${index + 1} of ${content.parts.length} ---\n${part}` : part,
        )
        .join("\n\n");
    case "report":
    case "review":
    case "table":
      return content.markdown;
    case "visual":
      return content.source;
    case "figure":
      return `Figure file: ${content.path}`;
    case "pptx":
      return [
        `PowerPoint file: ${content.name}`,
        ...content.slides.map((slide, index) =>
          [
            `--- slide ${index + 1}${slide.title ? `: ${slide.title}` : ""} ---`,
            slide.text,
            slide.notes && `Notes: ${slide.notes}`,
          ]
            .filter(Boolean)
            .join("\n"),
        ),
      ].join("\n\n");
  }
}

function shortId(id: string): string {
  return id.slice(0, 8);
}
