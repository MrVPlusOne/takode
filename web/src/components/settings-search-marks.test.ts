// @vitest-environment jsdom
import { findSettingsMatches } from "./settings-search-marks.js";

/** A Settings page as search leaves it: groups with a header and a body whose non-matching rows are hidden. */
function page(html: string): HTMLElement {
  document.body.innerHTML = `<div id="page">${html}</div>`;
  return document.getElementById("page")!;
}

const group = (id: string, rows: string) =>
  `<section id="${id}" data-settings-section-id="${id}"><div><h2>${id}</h2></div><div>${rows}</div></section>`;

const found = (root: HTMLElement, query: string) =>
  findSettingsMatches(root, query).map(({ element, rank }) => [element.id, rank]);

// Heights are 0 in jsdom, so a match inside a row always outlines the whole row.
describe("findSettingsMatches", () => {
  it("ranks a setting's name above text that only mentions it, in page order", () => {
    const root = page(
      group("a", `<div id="mention"><label>Zoom</label><p>Not the AI council.</p></div>`) +
        group("b", `<div id="named"><h3>AI council</h3></div>`),
    );
    expect(found(root, "council")).toEqual([
      ["mention", 2],
      ["named", 0],
    ]);
  });

  it("takes a row search kept for a word it doesn't show, but not the group's description", () => {
    // "wallpaper" is an alias of the scenic background: no visible text says it.
    const root = page(
      group("a", `<p>What the page looks like.</p><div hidden>Theme</div><div id="scenic"><h3>Scenic</h3></div>`),
    );
    expect(found(root, "wallpaper")).toEqual([["scenic", 4]]);
  });

  it("takes the whole group when the search names it, over text in it", () => {
    const root = page(group("council", `<p id="text">Who answers in an AI council.</p>`));
    expect(found(root, "council")).toEqual([
      ["council", 0],
      ["text", 2],
    ]);
  });

  it("falls back to the group when only the group itself was found", () => {
    const root = page(group("a", `<div>Theme</div>`) + `<section data-settings-section-id="b" hidden></section>`);
    expect(found(root, "display")).toEqual([["a", 5]]);
  });

  it("does not count hidden text or the choices of a closed dropdown", () => {
    const root = page(
      group(
        "a",
        `<div hidden>Fable</div><div id="editor"><label>Editor</label><select><option>Fable</option></select></div>`,
      ),
    );
    // The row is still the match, since search kept it; its dropdown can't show a mark.
    expect(found(root, "fable")).toEqual([["editor", 4]]);
  });

  it("needs every word in one place", () => {
    const root = page(group("a", `<div id="both"><label>Leader model</label></div><div><label>Model</label></div>`));
    expect(found(root, "model leader")).toEqual([["both", 1]]);
  });
});
