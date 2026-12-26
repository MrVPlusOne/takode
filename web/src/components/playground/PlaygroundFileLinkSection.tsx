import { buildFileLinkBrowserUrl } from "../../api/file-link-actions.js";
import { useStore } from "../../store.js";
import { openInAppPage } from "../InAppPageViewer.js";
import { MarkdownContent } from "../MarkdownContent.js";
import { Card, Section } from "./shared.js";

const DEMO_HTML_PATH = "web/src/components/playground/html-file-link-demo/index.html";

export function PlaygroundFileLinkSection() {
  const sessionId = useStore((s) => s.currentSessionId) ?? undefined;
  return (
    <Section
      title="File Link Context Menu"
      description="File links open in Takode's file viewer, read on the machine that holds the file: folders as a list, Markdown rendered, code and text with line numbers, images in the image preview, videos and audio playing at once as they stream, from where they were last left (a file the browser can't play says why, with Try again), and in a window of their own with Open in new window or Cmd/Ctrl-click on the link (a phone floats the video over Takode instead), and a notice for files it can't show. On phones the viewer's Save goes through the share sheet (Save to Photos for a video) instead of a download, and shows how much has arrived; so does downloading another machine's file on a desktop. In the iPhone Home Screen app a file over 50 MB has Save in Safari instead, a link to a page that downloads it. HTML pages and PDFs open in a browser tab (an in-app sheet in the iPhone Home Screen app). The viewer's Open in VS Code button and a link's right-click or long-press menu use the editor, as set up per machine under Settings > Hosts."
    >
      <div className="space-y-4 max-w-3xl">
        <Card label="Chat markdown with folder, code, Markdown, HTML, image and video file links">
          <div className="space-y-2">
            <p className="text-xs text-cc-muted">
              Live fixture links resolve through the currently selected session. Select a session rooted in this Takode
              checkout before opening the demo.
            </p>
            <MarkdownContent
              text={
                "Open the [interactive HTML demo](file:web/src/components/playground/html-file-link-demo/index.html), browse [its folder](file:web/src/components/playground/html-file-link-demo), read [FileViewer.tsx:44-50](file:web/src/components/FileViewer.tsx:44-50) or [markdown-reports.md](file:docs/markdown-reports.md) in Takode, preview [badge.svg](file:web/src/components/playground/html-file-link-demo/badge.svg), play [demo.webm](file:web/src/components/playground/html-file-link-demo/demo.webm), or try a [missing file](file:web/does-not-exist.txt)."
              }
            />
          </div>
        </Card>
        <Card label="In-app page viewer (iPhone Home Screen app)">
          <div className="space-y-2">
            <p className="text-xs text-cc-muted">
              The Home Screen app has no tabs, so there the HTML link above, and any link opening a Takode-origin page
              in a new tab, shows the page in this sheet instead of replacing the app.
            </p>
            <button
              type="button"
              className="rounded-md border border-cc-border px-3 py-1.5 text-xs text-cc-fg hover:bg-cc-hover"
              onClick={() =>
                openInAppPage(
                  buildFileLinkBrowserUrl({ path: DEMO_HTML_PATH, isRelative: true, sessionId }),
                  DEMO_HTML_PATH,
                )
              }
            >
              Open the HTML demo in the viewer
            </button>
          </div>
        </Card>
        <Card label="Paths with spaces, tildes and parentheses (iCloud Drive)">
          <MarkdownContent
            text={[
              "Agents write iCloud Drive links by their real path: [Trip_Plan_2026-10.md](file:/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Travel/Trip_Plan_2026-10.md)。",
              "The bracketed form also works: [Budget (1).pdf](<file:/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Travel/Budget (1).pdf:2>).",
              "Single tildes stay literal (~/a and ~/b in ~5 min) while ~~double tildes~~ strike through; code stays as written: `[a](file:/tmp/My Docs/a.md)`.",
            ].join("\n\n")}
          />
        </Card>
      </div>
    </Section>
  );
}
