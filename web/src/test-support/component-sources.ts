import { readdirSync } from "node:fs";
import { join } from "node:path";

/** Tests and their helpers, fixtures and harnesses, and the Playground's mocks. */
export function isTestCode(name: string): boolean {
  return name === "__tests__" || /\.test[.-]|^test-|-test-|^playground$|^Playground/i.test(name);
}

/** The app's component files (`.tsx`) under `dir`, without tests, fixtures or Playground mocks; for source guard tests. */
export function collectComponentSources(dir: string, result: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!isTestCode(entry.name)) collectComponentSources(full, result);
    } else if (entry.name.endsWith(".tsx") && !isTestCode(entry.name)) {
      result.push(full);
    }
  }
  return result;
}
