import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execFileAsync = promisify(execFile);

describe("memory routes", () => {
  let home: string;

  beforeEach(() => {
    vi.resetModules();
  });

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "memory-routes-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("COMPANION_SERVER_ID", "server-test");
    vi.stubEnv("COMPANION_SERVER_SLUG", "prod");
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  async function makeApp() {
    const { createMemoryRoutes } = await import("./memory.js");
    const app = new Hono();
    app.route(
      "/",
      createMemoryRoutes({
        launcher: { getMemorySessionSpaceSlug: () => "Takode" },
      } as never),
    );
    return app;
  }

  async function writeMemoryFile(
    slug: string,
    path: string,
    frontmatter: string,
    body = "Body text.",
  ): Promise<string> {
    const root =
      slug === "prod" ? join(home, ".companion", "memory", slug, "Takode") : join(home, ".companion", "memory", slug);
    return writeMemoryFileAtRoot(root, path, frontmatter, body);
  }

  async function writeMemoryFileAtRoot(
    root: string,
    path: string,
    frontmatter: string,
    body = "Body text.",
  ): Promise<string> {
    const absolutePath = join(root, path);
    await mkdir(join(absolutePath, ".."), { recursive: true });
    await writeFile(absolutePath, `---\n${frontmatter.trim()}\n---\n\n${body}\n`, "utf-8");
    return absolutePath;
  }

  it("lists the current server/session-space first and discovers sibling memory repos", async () => {
    // Verifies the browser can offer memory-space selection without depending on the memory CLI.
    await writeMemoryFile(
      "dev",
      "current/dev-state.md",
      `
description: Dev server memory.
source:
  - q-1220
`,
    );

    const app = await makeApp();
    const res = await app.request("/memory/spaces");

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.currentServerSlug).toBe("prod");
    expect(json.spaces[0]).toMatchObject({
      slug: "prod",
      current: true,
      initialized: true,
      root: join(home, ".companion", "memory", "prod", "Takode"),
      sessionSpaceSlug: "Takode",
    });
    expect(json.spaces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          slug: "dev",
          current: false,
          hasAuthoredData: true,
        }),
      ]),
    );
  });

  it("lists tree-group session spaces before their memory repo exists", async () => {
    // Verifies Memory UI discovery includes current-server tree groups such as Acme,
    // then initializes that repo only when the user explicitly opens the space.
    const treeGroupsPath = join(home, "tree-groups.json");
    const treeGroupStore = await import("../tree-group-store.js");
    treeGroupStore._resetForTest(treeGroupsPath);
    await treeGroupStore.setState({
      groups: [
        { id: "default", name: "Default" },
        { id: "acme", name: "Acme" },
      ],
      assignments: { "session-1": "acme" },
      nodeOrder: {},
    });
    await treeGroupStore._flushForTest();

    const app = await makeApp();
    const msiRoot = join(home, ".companion", "memory", "prod", "Acme");
    const spacesRes = await app.request("/memory/spaces");

    expect(spacesRes.status).toBe(200);
    const spaces = await spacesRes.json();
    expect(spaces.spaces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          slug: "prod",
          root: msiRoot,
          current: false,
          initialized: false,
          hasAuthoredData: false,
          sessionSpaceSlug: "Acme",
          serverId: "server-test",
        }),
      ]),
    );

    const catalogRes = await app.request(`/memory/catalog?root=${encodeURIComponent(msiRoot)}`);
    expect(catalogRes.status).toBe(200);
    const catalog = await catalogRes.json();
    expect(catalog.repo).toMatchObject({
      root: msiRoot,
      serverSlug: "prod",
      sessionSpaceSlug: "Acme",
      initialized: true,
    });
    expect(catalog.entries).toEqual([]);
  });

  it("returns catalog health, lock, dirty status, provenance, and recent commits", async () => {
    // Verifies the Memory view can show catalog-first orientation plus freshness/health signals.
    await writeMemoryFile(
      "prod",
      "knowledge/service-x.md",
      `
description: Explains Service X config and failure modes.
machines: [laptop]
source:
  - q-1220
facets:
  project: takode
`,
      "Service X is started through a local dev command.",
    );
    const { ensureMemoryRepo } = await import("../workstream-memory-store.js");
    const repo = await ensureMemoryRepo();
    await execFileAsync("git", ["--no-optional-locks", "-C", repo.root, "add", "--", "knowledge"]);
    await execFileAsync("git", [
      "--no-optional-locks",
      "-C",
      repo.root,
      "-c",
      "user.name=Takode Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "Seed memory",
      "-m",
      "Quest: q-1220\nSession: session:1576\nSource: session:1576:99",
    ]);
    await writeMemoryFile(
      "prod",
      "current/live.md",
      `
description: Captures dirty working state.
source:
  - session:1576
`,
    );

    const app = await makeApp();
    const res = await app.request("/memory/catalog?serverSlug=prod");

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.repo.serverSlug).toBe("prod");
    expect(json.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "knowledge/service-x.md",
          type: "knowledge",
          source: ["q-1220"],
          machines: ["laptop"],
          facets: { project: ["takode"] },
        }),
        expect.objectContaining({ path: "current/live.md" }),
      ]),
    );
    expect(json.issueCounts).toEqual({ errors: 0, warnings: 0 });
    expect(json.lock).toMatchObject({ locked: false });
    expect(json.git.dirty).toBe(true);
    expect(json.git.statusEntries).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "current/live.md" })]),
    );
    expect(json.git.recentCommits[0]).toMatchObject({
      message: "Seed memory",
      authorName: "Takode Test",
      authorEmail: "test@example.invalid",
      actor: "session:1576",
      quest: "q-1220",
      session: "session:1576",
      sources: ["session:1576:99"],
      changedFiles: [expect.objectContaining({ status: "A", path: "knowledge/service-x.md" })],
    });
  });

  it("honors the recent memory edits limit for timeline loading", async () => {
    // Verifies the browser can request more read-only timeline entries without changing memory repo semantics.
    await writeMemoryFile(
      "prod",
      "knowledge/first.md",
      `
description: First record.
source:
  - q-1220
`,
    );
    const { ensureMemoryRepo } = await import("../workstream-memory-store.js");
    const repo = await ensureMemoryRepo();
    await execFileAsync("git", ["--no-optional-locks", "-C", repo.root, "add", "--", "knowledge"]);
    await execFileAsync("git", [
      "--no-optional-locks",
      "-C",
      repo.root,
      "-c",
      "user.name=Takode Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "First memory",
    ]);
    await writeMemoryFile(
      "prod",
      "knowledge/second.md",
      `
description: Second record.
source:
  - q-1220
`,
    );
    await execFileAsync("git", ["--no-optional-locks", "-C", repo.root, "add", "--", "knowledge"]);
    await execFileAsync("git", [
      "--no-optional-locks",
      "-C",
      repo.root,
      "-c",
      "user.name=Takode Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "Second memory",
    ]);

    const app = await makeApp();
    const oneRes = await app.request("/memory/catalog?serverSlug=prod&recentLimit=1");
    const twoRes = await app.request("/memory/catalog?serverSlug=prod&recentLimit=2");

    expect(oneRes.status).toBe(200);
    expect(twoRes.status).toBe(200);
    expect((await oneRes.json()).git.recentCommits).toHaveLength(1);
    expect((await twoRes.json()).git.recentCommits).toHaveLength(2);
  });

  it("returns committed memory update metadata and unified diff content", async () => {
    // Verifies Recent updates can drill into committed memory changes without exposing arbitrary git refs.
    await writeMemoryFile(
      "prod",
      "knowledge/service-x.md",
      `
description: Explains Service X config and failure modes.
source:
  - q-1220
`,
      "Service X starts with the old command.",
    );
    const { ensureMemoryRepo } = await import("../workstream-memory-store.js");
    const repo = await ensureMemoryRepo();
    await execFileAsync("git", ["--no-optional-locks", "-C", repo.root, "add", "--", "knowledge"]);
    await execFileAsync("git", [
      "--no-optional-locks",
      "-C",
      repo.root,
      "-c",
      "user.name=Takode Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "Seed memory",
    ]);
    await writeMemoryFile(
      "prod",
      "knowledge/service-x.md",
      `
description: Explains Service X config and failure modes.
source:
  - q-1220
`,
      "Service X starts with the new command.",
    );
    await execFileAsync("git", ["--no-optional-locks", "-C", repo.root, "add", "--", "knowledge"]);
    await execFileAsync("git", [
      "--no-optional-locks",
      "-C",
      repo.root,
      "-c",
      "user.name=Takode Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "Update memory detail",
      "-m",
      "Quest: q-1334\nSession: session:1745\nSource: q-1334",
    ]);
    const sha = (
      await execFileAsync("git", ["--no-optional-locks", "-C", repo.root, "rev-parse", "HEAD"])
    ).stdout.trim();

    const app = await makeApp();
    const res = await app.request(`/memory/updates/${sha}?serverSlug=prod`);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.commit).toMatchObject({
      sha,
      message: "Update memory detail",
      quest: "q-1334",
      session: "session:1745",
      sources: ["q-1334"],
      changedFiles: [expect.objectContaining({ status: "M", path: "knowledge/service-x.md" })],
    });
    expect(json.diff).toContain("diff --git a/knowledge/service-x.md b/knowledge/service-x.md");
    expect(json.diff).toContain("-Service X starts with the old command.");
    expect(json.diff).toContain("+Service X starts with the new command.");
    expect(json.sourceFiles).toEqual([
      expect.objectContaining({
        status: "M",
        path: "knowledge/service-x.md",
        oldText: expect.stringContaining("Service X starts with the old command."),
        newText: expect.stringContaining("Service X starts with the new command."),
      }),
    ]);

    const invalid = await app.request("/memory/updates/not-a-sha?serverSlug=prod");
    expect(invalid.status).toBe(400);
  });

  it("loads catalog and records for discovered sibling memory spaces without migration conflicts", async () => {
    // Verifies selecting a sibling repo uses its discovered root instead of treating its slug as a server rename.
    await writeMemoryFile(
      "prod",
      "current/prod-state.md",
      `
description: Current server memory.
source:
  - q-1227
`,
    );
    const { ensureMemoryRepo } = await import("../workstream-memory-store.js");
    await ensureMemoryRepo();
    await writeMemoryFile(
      "lab-clean-space",
      "knowledge/sibling-state.md",
      `
description: Sibling memory space.
source:
  - q-1227
`,
      "Sibling catalog detail should load read-only.",
    );
    await expect(access(join(home, ".companion", "memory", "lab-clean-space", ".git"))).rejects.toThrow();

    const app = await makeApp();
    const catalogRes = await app.request("/memory/catalog?serverSlug=lab-clean-space");

    expect(catalogRes.status).toBe(200);
    const catalog = await catalogRes.json();
    expect(catalog.repo).toMatchObject({
      root: join(home, ".companion", "memory", "lab-clean-space"),
      serverSlug: "lab-clean-space",
    });
    expect(catalog.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "knowledge/sibling-state.md",
          description: "Sibling memory space.",
        }),
      ]),
    );
    await expect(access(join(home, ".companion", "memory", "lab-clean-space", ".git"))).rejects.toThrow();

    const recordRes = await app.request(
      `/memory/records?serverSlug=lab-clean-space&path=${encodeURIComponent("knowledge/sibling-state.md")}`,
    );

    expect(recordRes.status).toBe(200);
    const record = await recordRes.json();
    expect(record.file).toMatchObject({
      path: "knowledge/sibling-state.md",
      body: "Sibling catalog detail should load read-only.",
    });
    await expect(access(join(home, ".companion", "memory", "lab-clean-space", ".git"))).rejects.toThrow();
  });

  it("selects nested session spaces by root when one server slug has multiple spaces", async () => {
    // Verifies the Memory API can address sibling session spaces that share a server slug.
    const takodeRoot = join(home, ".companion", "memory", "prod", "Takode");
    const otherRoot = join(home, ".companion", "memory", "prod", "Other");
    await writeMemoryFileAtRoot(
      takodeRoot,
      "current/takode-state.md",
      `
description: Takode session-space memory.
source:
  - q-1237
`,
      "Takode detail.",
    );
    await writeMemoryFileAtRoot(
      otherRoot,
      "current/other-state.md",
      `
description: Other session-space memory.
source:
  - q-1237
`,
      "Other detail.",
    );

    const app = await makeApp();
    const spacesRes = await app.request("/memory/spaces");

    expect(spacesRes.status).toBe(200);
    const spaces = await spacesRes.json();
    expect(spaces.spaces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slug: "prod", sessionSpaceSlug: "Takode", root: takodeRoot }),
        expect.objectContaining({ slug: "prod", sessionSpaceSlug: "Other", root: otherRoot }),
      ]),
    );

    const otherCatalogRes = await app.request(`/memory/catalog?root=${encodeURIComponent(otherRoot)}`);

    expect(otherCatalogRes.status).toBe(200);
    const otherCatalog = await otherCatalogRes.json();
    expect(otherCatalog.repo).toMatchObject({
      root: otherRoot,
      serverSlug: "prod",
      sessionSpaceSlug: "Other",
    });
    expect(otherCatalog.entries).toEqual([
      expect.objectContaining({
        path: "current/other-state.md",
        description: "Other session-space memory.",
      }),
    ]);

    const takodeCatalogRes = await app.request(`/memory/catalog?root=${encodeURIComponent(takodeRoot)}`);

    expect(takodeCatalogRes.status).toBe(200);
    const takodeCatalog = await takodeCatalogRes.json();
    expect(takodeCatalog.repo).toMatchObject({
      root: takodeRoot,
      serverSlug: "prod",
      sessionSpaceSlug: "Takode",
    });
    expect(takodeCatalog.entries).toEqual([
      expect.objectContaining({
        path: "current/takode-state.md",
        description: "Takode session-space memory.",
      }),
    ]);

    const recordRes = await app.request(
      `/memory/records?root=${encodeURIComponent(otherRoot)}&path=${encodeURIComponent("current/other-state.md")}`,
    );

    expect(recordRes.status).toBe(200);
    const record = await recordRes.json();
    expect(record.file).toMatchObject({
      path: "current/other-state.md",
      body: "Other detail.",
    });
  });

  it("preserves active server slug migration-conflict protection", async () => {
    // Verifies a real current-server slug conflict still fails instead of being downgraded to sibling read-only mode.
    await writeMemoryFile(
      "prod",
      "current/prod-state.md",
      `
description: Current server memory.
source:
  - q-1227
`,
    );
    const { ensureMemoryRepo } = await import("../workstream-memory-store.js");
    await ensureMemoryRepo();
    await writeMemoryFile(
      "lab-clean-space",
      "knowledge/sibling-state.md",
      `
description: Sibling memory space.
source:
  - q-1227
`,
    );
    vi.stubEnv("COMPANION_SERVER_SLUG", "lab-clean-space");

    await expect(ensureMemoryRepo()).rejects.toThrow(
      /Memory repo space "lab-clean-space\/Takode" already exists .* Existing memory for this server id is still at/,
    );
  });

  it("returns read-only record details and per-record lint issues", async () => {
    // Verifies detail drill-in returns parsed Markdown metadata and body content.
    await writeMemoryFile(
      "prod",
      "procedures/run-service.md",
      `
description: Starts the local service.
source: q-1220
`,
      "Run `bun run dev` from the web directory.",
    );

    const app = await makeApp();
    const res = await app.request(
      `/memory/records?serverSlug=prod&path=${encodeURIComponent("procedures/run-service.md")}`,
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.file).toMatchObject({
      path: "procedures/run-service.md",
      type: "procedure",
      description: "Starts the local service.",
      source: ["q-1220"],
      body: "Run `bun run dev` from the web directory.",
    });
    expect(json.issues).toEqual([
      expect.objectContaining({
        severity: "error",
        path: "procedures/run-service.md",
        message: "Memory source must be a YAML list of contributing quest or session refs",
      }),
    ]);
  });

  it("rejects record reads outside authored memory paths", async () => {
    // Verifies the route does not become a generic filesystem read endpoint.
    const app = await makeApp();

    const traversal = await app.request(`/memory/records?path=${encodeURIComponent("../prod/.git/config")}`);
    expect(traversal.status).toBe(400);

    const nonMarkdown = await app.request(`/memory/records?path=${encodeURIComponent("current/not-memory.txt")}`);
    expect(nonMarkdown.status).toBe(400);
  });

  it("rejects symlinked Markdown files that resolve outside the memory repo", async () => {
    // Verifies safe record reads canonicalize the final target before reading.
    const outsideDir = join(home, "outside");
    await mkdir(outsideDir, { recursive: true });
    const outsideFile = join(outsideDir, "secret.md");
    await writeFile(outsideFile, "outside content must not leak", "utf-8");
    const linkPath = join(home, ".companion", "memory", "prod", "Takode", "current", "leak.md");
    await mkdir(join(linkPath, ".."), { recursive: true });
    await symlink(outsideFile, linkPath);

    const app = await makeApp();
    const res = await app.request(`/memory/records?serverSlug=prod&path=${encodeURIComponent("current/leak.md")}`);
    const body = await res.text();

    expect(res.status).toBe(400);
    expect(body).toContain("must stay inside the memory repo");
    expect(body).not.toContain("outside content must not leak");
  });

  it("rejects symlinked directory escapes before reading nested Markdown records", async () => {
    // Verifies directory symlinks cannot bypass authored-directory confinement.
    const outsideDir = join(home, "outside-dir");
    await mkdir(outsideDir, { recursive: true });
    await writeFile(join(outsideDir, "nested.md"), "nested outside content must not leak", "utf-8");
    const linkPath = join(home, ".companion", "memory", "prod", "Takode", "current", "escape");
    await mkdir(join(linkPath, ".."), { recursive: true });
    await symlink(outsideDir, linkPath);

    const app = await makeApp();
    const res = await app.request(
      `/memory/records?serverSlug=prod&path=${encodeURIComponent("current/escape/nested.md")}`,
    );
    const body = await res.text();

    expect(res.status).toBe(400);
    expect(body).toContain("must stay inside the memory repo");
    expect(body).not.toContain("nested outside content must not leak");
  });

  // The command route judges a lock holder gone from the server's own session records: a holder
  // whose process exited, or a session the server does not know, no longer blocks other writers.
  it("lets memory commands take over locks of exited or unknown sessions only", async () => {
    const states: Record<string, string> = { live: "connected", dead: "exited" };
    const { createMemoryRoutes } = await import("./memory.js");
    const app = new Hono();
    app.route(
      "/",
      createMemoryRoutes({
        launcher: {
          getMemorySessionSpaceSlug: () => "Takode",
          getSession: (id: string) => (states[id] ? { sessionId: id, state: states[id] } : undefined),
        },
        resolveId: (raw: string) => raw,
        authenticateCompanionCallerOptional: () => null,
      } as never),
    );
    const run = async (session: string, args: string[]) => {
      const res = await app.request("/memory/command", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ args, context: { session } }),
      });
      return (await res.json()) as { exitCode: number; stderr: string };
    };

    expect((await run("live", ["lock", "acquire"])).exitCode).toBe(0);
    expect((await run("other", ["lock", "acquire"])).stderr).toContain("already locked");
    await run("live", ["lock", "release"]);

    for (const holder of ["dead", "unknown"]) {
      expect((await run(holder, ["lock", "acquire"])).exitCode).toBe(0);
      expect((await run("other", ["lock", "acquire"])).exitCode).toBe(0);
      await run("other", ["lock", "release"]);
    }
  });
});
