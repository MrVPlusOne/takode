import { apiPost } from "./takode-core.js";
import { readMarkdownReportFile } from "./markdown-report-file.js";
import { formatArtifactLink } from "../shared/artifact-library.js";
import { reportSectionLinksNotice, reportSections } from "../shared/report-sections.js";
import { isSlideDeck } from "../shared/slides.js";

export const REPORT_HELP = `Usage: takode report <markdown-file> --thread <q-N|t-N|main> [--worker <session>] [--json]

Read an exact local Markdown file under your existing permissions and publish a frozen,
annotatable copy into your own session. The original file and its links are not rewritten.
Leaders publish into the thread the report is about (q-N or t-N); Main, a leader's
log, is refused. Workers publish into their own session with --thread main.
Files above 2 MiB, invalid UTF-8, and empty files are rejected, never truncated.
--worker names the worker whose checkout resolves the report's Takode file: links.
Comments on the report come to your session, like any other comment.
Beside the report, write a short version the reader can act on without opening it (the
explain-clearly skill), linking the report's sections it rests on.
The receipt gives the report's Library link and links to its sections to paste; use takode
read for saved content.
A file that opens with \`slides: true\` front matter is a slide deck: Takode shows it one slide
at a time (slides separated by --- lines), with a full-screen view. In each slide, a line
\`Notes:\` starts its speaker notes, which show under the slide and are read aloud on Play.
Write the script first, as notes, and keep the slides to a few words and visuals. The
visual-blocks skill explains how to write a deck.
`;

export async function handleReport(base: string, args: string[]): Promise<void> {
  let path: string | undefined;
  let threadKey: string | undefined;
  let responsibleWorkerId: string | undefined;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--thread" || arg === "--worker") {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`${arg} requires a value.`);
      if (arg === "--thread") threadKey = value;
      else responsibleWorkerId = value;
    } else if (!arg.startsWith("--") && !path) path = arg;
    else throw new Error(REPORT_HELP);
  }
  if (!path || !threadKey) throw new Error(REPORT_HELP);
  const source = await readMarkdownReportFile(path);
  const receipt = (await apiPost(base, "/takode/reports", {
    ...source,
    threadKey,
    ...(responsibleWorkerId ? { responsibleWorkerId } : {}),
  })) as {
    reportId: string;
    sessionId: string;
    threadKey: string;
    bytes: number;
    sha256: string;
    artifact?: { id: string; title: string; version: number };
    answers?: string[];
  };
  console.log(
    json
      ? JSON.stringify(receipt)
      : `Published report ${receipt.reportId} to ${receipt.threadKey} (${receipt.bytes} bytes). SHA-256 ${receipt.sha256}`,
  );
  if (!json && receipt.artifact) {
    const { id, title } = receipt.artifact;
    console.log(`Library link: ${formatArtifactLink(title, id)}`);
    if (!isSlideDeck(source.content)) console.log(reportSectionLinksNotice(id, reportSections(source.content)));
  }
  if (!json && receipt.answers?.length) {
    const ids = receipt.answers.join(", ");
    console.log(`It counts as your answer to ${ids}. If it leaves one of them open, answer that one with its ID.`);
  }
  // Takode publishes a side quest's report in the thread where the user asked (see sideQuestOf).
  if (!json && receipt.threadKey !== threadKey.trim().toLowerCase()) {
    console.log(`${threadKey} is a side quest of ${receipt.threadKey}, so its report went there.`);
  }
}
