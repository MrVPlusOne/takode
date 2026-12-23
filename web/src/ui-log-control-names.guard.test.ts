/**
 * Guard: every control a person presses has a `data-testid` of its own.
 *
 * The UI log (`utils/ui-log-recorder.ts`) names what the user pressed by its test id, never by its
 * text. A button, link or field without one can only be logged as `<named element around it>>button`,
 * so presses on different controls in one toolbar (Send, the mic) can't be told apart. This scans app
 * components for pressable elements (the tags and roles of `PRESSABLE_SELECTOR`) without a
 * `data-testid`. Elements taking spread props (the caller passes the id), hidden from assistive
 * technology, or hidden inputs are skipped.
 *
 * Controls that had no id when the guard was added are counted per file in
 * `ui-log-unnamed-controls.json`. A file may not go over its count: a new control needs an id. Going
 * under passes (so removing a control elsewhere never fails this test) and only prints a hint to
 * lower the count; lower it when you name controls in that file, so the ceiling keeps shrinking.
 */

import { readFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "typescript";
import baseline from "./ui-log-unnamed-controls.json";
import { collectComponentSources } from "./test-support/component-sources.js";
import { PRESSABLE_ROLES } from "./utils/ui-log-describe.js";

const SRC_DIR = __dirname;
// Text boxes render a contentEditable `role="textbox"` with the caller's props, so their uses are checked.
const PRESSABLE_TAGS = new Set(["button", "a", "input", "textarea", "select", "summary", "ChatTextBox", "RichTextBox"]);
const ROLES = new Set<string>(PRESSABLE_ROLES);

/** `line` of each pressable element in `source` without a test id. */
function unnamedControls(source: string, file = "x.tsx"): number[] {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines: number[] = [];
  const visit = (node: ts.Node) => {
    const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (opening && isUnnamedPressable(opening)) {
      lines.push(sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return lines;
}

function isUnnamedPressable(element: ts.JsxOpeningLikeElement): boolean {
  const attributes = element.attributes.properties;
  const value = (name: string) => {
    const attribute = attributes.find((entry) => ts.isJsxAttribute(entry) && entry.name.getText() === name);
    if (!attribute || !ts.isJsxAttribute(attribute)) return undefined;
    const initializer = attribute.initializer;
    return initializer && ts.isStringLiteral(initializer) ? initializer.text : (initializer?.getText() ?? "true");
  };
  const role = value("role");
  if (!PRESSABLE_TAGS.has(element.tagName.getText()) && !(role && ROLES.has(role))) return false;
  if (attributes.some((entry) => ts.isJsxSpreadAttribute(entry))) return false;
  if (value("aria-hidden") !== undefined || value("type") === "hidden" || value("type") === "file") return false;
  return value("data-testid") === undefined;
}

describe("UI log control names", () => {
  it("every new pressable control has a data-testid: no file goes over its count of unnamed ones", () => {
    const allowed = baseline as Record<string, number>;
    const counts = new Map<string, number[]>();
    for (const file of collectComponentSources(SRC_DIR)) {
      const lines = unnamedControls(readFileSync(file, "utf8"), file);
      if (lines.length) counts.set(relative(SRC_DIR, file), lines);
    }
    const problems: string[] = [];
    for (const [file, lines] of counts) {
      const limit = allowed[file] ?? 0;
      if (lines.length > limit) {
        problems.push(
          `${file}: ${lines.length} controls without a data-testid (lines ${lines.join(", ")}), at most ${limit} allowed. Give the new ones a data-testid.`,
        );
      }
    }
    // A file under its count passes: an unrelated change that removes an unnamed control must not
    // fail here. The count is only a ceiling; lower it when you name controls in that file.
    const slack = Object.entries(allowed).filter(([file, limit]) => (counts.get(file)?.length ?? 0) < limit);
    if (slack.length) {
      console.info(
        `ui-log-unnamed-controls.json could be lowered for: ${slack.map(([file, limit]) => `${file} (${limit} -> ${counts.get(file)?.length ?? 0})`).join(", ")}`,
      );
    }
    expect(problems, "The UI log names controls by data-testid (see this test's comment)").toEqual([]);
  });

  it("finds pressable elements without a test id, and only those", () => {
    // Keeps the scan honest: a check that silently stopped matching would pass the test above.
    const lines = unnamedControls(`
      const a = <button onClick={send}>Send</button>;
      const b = <div role="menuitem" onClick={open}>Open</div>;
      const c = <a href={url}>link</a>;
      const d = <textarea value={draft} />;
      const e = <button data-testid="send">Send</button>;
      const f = <button {...props}>Send</button>;
      const g = <input type="file" />;
      const h = <div role="presentation" />;
      const i = <span>text</span>;
    `);
    expect(lines).toEqual([2, 3, 4, 5]);
  });
});
