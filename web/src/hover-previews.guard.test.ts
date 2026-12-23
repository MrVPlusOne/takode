/**
 * Guard: a tooltip never lands on a hover preview (Jiayi, Dec 22: fixed for some links, back on others).
 *
 * `AppTooltips` keeps tooltips off whatever opened a preview, and off controls inside one until the
 * mouse moves onto them, but it only knows of previews drawn in a `HoverPreview`
 * (`components/HoverPreview.tsx`, mostly through `createHoverPreviewPortal`). So this scans app
 * components for hover layers without it:
 *
 * - a plain `createPortal` in a file that reacts to the mouse entering something;
 * - a `role="tooltip"` element outside a `HoverPreview`;
 * - an element that reacts to the mouse entering it and has a `title` but no `data-tooltip`: if it
 *   opens a preview, its tooltip could come first while the preview loads (`off`); if not, say so (`on`).
 */
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "typescript";
import { collectComponentSources } from "./test-support/component-sources.js";

const HOVER_HANDLER = /^on(Mouse|Pointer)(Enter|Over)$/;

/** Files whose plain portals or titles are not about a hover preview, with the reason. */
const NOT_PREVIEWS: Record<string, string> = {
  "components/AppTooltips.tsx": "draws the tooltips themselves",
  "components/ContextMenu.tsx": "menus; hovering an item opens its submenu",
};

function findings(source: string, file = "x.tsx"): string[] {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Array<{ node: ts.Node; what: string }> = [];
  const portals: ts.Node[] = [];
  let hovers = false;
  const visit = (node: ts.Node, inPreview: boolean) => {
    let inside = inPreview;
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText();
      if (name === "createPortal") portals.push(node);
      if (name === "createHoverPreviewPortal") inside = true;
    }
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === "HoverPreview") inside = true;
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const names = new Map(
        node.attributes.properties.flatMap((attribute) =>
          ts.isJsxAttribute(attribute)
            ? [[attribute.name.getText(), attribute.initializer?.getText() ?? ""] as const]
            : [],
        ),
      );
      const hoverable = [...names.keys()].some((name) => HOVER_HANDLER.test(name));
      hovers ||= hoverable;
      if (hoverable && names.has("title") && !names.has("data-tooltip"))
        found.push({ node, what: "a title on an element with a hover handler" });
      if (/"tooltip"/.test(names.get("role") ?? "") && !inside)
        found.push({ node, what: 'role="tooltip" outside a HoverPreview' });
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(sourceFile, false);
  if (hovers) for (const node of portals) found.push({ node, what: "createPortal beside a hover handler" });
  return found.map(
    ({ node, what }) => `${file}:${sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${what}`,
  );
}

describe("hover previews", () => {
  it("are all drawn in a HoverPreview, so no tooltip lands on them", () => {
    const missed = collectComponentSources(__dirname)
      .map((file) => ({ file, name: relative(__dirname, file) }))
      .filter(({ name }) => !(name in NOT_PREVIEWS))
      .flatMap(({ file, name }) => findings(readFileSync(file, "utf8"), name));
    expect(
      missed,
      "Draw what opens on hover with createHoverPreviewPortal (or inside <HoverPreview>), and give its trigger " +
        'data-tooltip="off" if it has a title. If this is no preview, list the file in NOT_PREVIEWS with the reason.',
    ).toEqual([]);
  });

  it("are recognized by the scan", () => {
    const hover = "<a onMouseEnter={open} />";
    expect(findings(`const x = <>${hover}{createPortal(<div />, body)}</>;`)).toHaveLength(1);
    expect(findings(`const x = <>${hover}{createHoverPreviewPortal(<div role="tooltip" />, body)}</>;`)).toEqual([]);
    expect(findings('const x = <div role="tooltip" />;')).toHaveLength(1);
    expect(findings('const x = <HoverPreview><div role="tooltip" /></HoverPreview>;')).toEqual([]);
    expect(findings('const x = <a title="Open" onPointerEnter={open} />;')).toHaveLength(1);
    expect(findings('const x = <a title="Open" data-tooltip="off" onPointerEnter={open} />;')).toEqual([]);
    // A dialog's portal in a file without hover handlers is none of this.
    expect(findings("const x = createPortal(<div />, body);")).toEqual([]);
  });
});
