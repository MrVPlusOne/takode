/**
 * A Vitest reporter the landing gate adds to its test steps. It appends one JSON line per test
 * file as the file starts and ends to the file named by TAKODE_GATE_PROGRESS, so a run that dies
 * before Vitest writes its report (killed, out of memory, a crashed worker) still shows which
 * tests failed and which files were running. Plain JavaScript and defensive: it must load in any
 * checkout's Vitest and never fail the run itself.
 */
import { appendFileSync } from "node:fs";

const path = process.env.TAKODE_GATE_PROGRESS;

function write(record) {
  if (!path) return;
  try {
    appendFileSync(path, `${JSON.stringify(record)}\n`); // sync-ok: a reporter line must reach disk before a crash
  } catch {}
}

function firstLine(text) {
  return String(text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean)
    ?.slice(0, 300);
}

export default class LandingProgressReporter {
  onTestModuleStart(testModule) {
    try {
      write({ event: "start", file: testModule.moduleId });
    } catch {}
  }

  onTestModuleEnd(testModule) {
    try {
      const failed = [];
      for (const test of testModule.children.allTests()) {
        const result = test.result();
        if (result?.state === "failed")
          failed.push({ name: test.fullName, error: firstLine(result.errors?.[0]?.message) });
      }
      const moduleError = firstLine(testModule.errors?.()[0]?.message);
      write({
        event: "end",
        file: testModule.moduleId,
        state: testModule.state(),
        failed,
        ...(moduleError ? { error: moduleError } : {}),
      });
    } catch {}
  }
}
