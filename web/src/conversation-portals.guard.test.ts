/**
 * Guard: app code portals through `components/conversation-portal.tsx`, never React's own
 * `createPortal`.
 *
 * Recently viewed conversations stay mounted in a hidden Activity, which hides their own DOM but
 * not what they portal elsewhere and turns off their effects. A hover card, menu or viewer portaled
 * with React's `createPortal` and open when the user went to another conversation stayed on top of
 * it with nothing able to close it. The wrapper renders nothing while its conversation is hidden.
 *
 * This scans app source (not tests or test harnesses) for `createPortal` imported from react-dom.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC_DIR = __dirname;
/** The one place allowed to use React's createPortal: the wrapper itself. */
const WRAPPER_FILE = join("components", "conversation-portal.tsx");
const REACT_PORTAL_IMPORT = /import\s*\{[^}]*\bcreatePortal\b[^}]*\}\s*from\s*["']react-dom["']/;

/** Tests and their helpers, fixtures and harnesses (`x.test.ts`, `x.test-helpers.ts`, `test-fixtures/`). */
function isTestCode(name: string): boolean {
  return name === "__tests__" || /\.test[.-]|^test-|-test-/.test(name);
}

function collectAppSources(dir: string, result: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!isTestCode(entry.name)) collectAppSources(full, result);
    } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts") && !isTestCode(entry.name)) {
      result.push(full);
    }
  }
  return result;
}

describe("portals", () => {
  it("go through the conversation-aware wrapper, never react-dom's createPortal directly", () => {
    const violations: string[] = [];
    for (const file of collectAppSources(SRC_DIR)) {
      const path = relative(SRC_DIR, file);
      if (path === WRAPPER_FILE) continue;
      if (REACT_PORTAL_IMPORT.test(readFileSync(file, "utf8"))) violations.push(path);
    }
    expect(
      violations,
      "Import createPortal from components/conversation-portal.tsx so a hidden conversation's portals leave with it",
    ).toEqual([]);
  });

  it("detects the import forms it guards against", () => {
    // Keeps the scan honest: a pattern that silently stopped matching would pass the test above.
    for (const source of [
      'import { createPortal } from "react-dom";',
      "import { flushSync, createPortal } from 'react-dom';",
      'import {\n  createPortal,\n  flushSync,\n} from "react-dom";',
    ]) {
      expect(REACT_PORTAL_IMPORT.test(source), source).toBe(true);
    }
    expect(REACT_PORTAL_IMPORT.test('import { createPortal } from "./conversation-portal.js";')).toBe(false);
    expect(REACT_PORTAL_IMPORT.test('import { flushSync } from "react-dom";')).toBe(false);
  });
});
