import { describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Registry } from "./registry";

function fresh(): Registry {
  return new Registry({ path: ":memory:" });
}

describe("Registry", () => {
  it("applies the schema and accepts a project with no machines", () => {
    const registry = fresh();
    const project = registry.createProject({ name: "etch", repo: "jan5o7o/etch" });
    // The id is the registry's: assigned, stable, and unrelated to the name.
    expect(project.id).toBe("1");
    expect(project.legacyId ?? null).toBeNull();
    expect(project.repo).toBe("jan5o7o/etch");
    expect(project.policy).toEqual({ prefer: [], require: [], forbid: [] });
    expect(registry.listProjects()).toHaveLength(1);
    registry.close();
  });

  it("places a project by its policy, with reasons for the rest", () => {
    const registry = fresh();
    registry.upsertMachine({ id: "vps", label: "vps", target: "host.example", tags: ["linux"], supervisor: "tmux" });
    registry.upsertMachine({ id: "mini", label: "mini", target: "mini", tags: ["apple", "xcode"], supervisor: "herdr-core" });

    const project = registry.createProject({
      name: "notes-ios",
      repo: "jan5o7o/notes",
      policy: { prefer: ["mini"], require: ["xcode"], forbid: [] },
    });

    const placement = registry.place(project);
    expect(placement.ranked.map((m) => m.id)).toEqual(["mini"]);
    expect(placement.rejected).toEqual([
      { machineId: "vps", reason: { kind: "missing-tag", tag: "xcode" } },
    ]);
    registry.close();
  });

  it("builds the read view the watchtower consumes: project -> workspaces -> run", () => {
    const registry = fresh();
    registry.upsertMachine({ id: "vps", label: "vps", target: "host.example", tags: ["linux"], supervisor: "tmux" });
    const project = registry.createProject({ name: "etch", repo: "jan5o7o/etch" });

    const workspace = registry.createWorkspace({
      id: "w1",
      projectId: project.id,
      machineId: "vps",
      path: "/srv/etch",
      branch: "main",
    });
    const run = registry.createRun({
      id: "r1",
      workspaceId: workspace.id,
      machineId: "vps",
      coordinate: { supervisor: "tmux", name: "pw-r1", session: "pw-r1" },
      argv: ["bun", "run", "dev"],
      cwd: workspace.path,
    });
    registry.setWorkspaceState(workspace.id, "live", { runId: run.id });
    registry.setRunState(run.id, "running");

    const views = registry.projectViews();
    const view = views[0];
    expect(view).toBeDefined();
    const workspaceView = view!.workspaces[0];
    expect(workspaceView).toBeDefined();
    expect(workspaceView!.state).toBe("live");
    expect(workspaceView!.run?.state).toBe("running");
    // The run's backend coordinate must not leak to the gateway.
    expect(Object.keys(workspaceView!.run!)).not.toContain("coordinate");
    registry.close();
  });

  it("allows one project on two machines at once", () => {
    const registry = fresh();
    const project = registry.createProject({ name: "etch", repo: "jan5o7o/etch" });
    registry.createWorkspace({ id: "w1", projectId: project.id, machineId: "vps", path: "/srv/a", branch: "main" });
    registry.createWorkspace({ id: "w2", projectId: project.id, machineId: "mini", path: "/Users/j/a", branch: "ios" });
    expect(registry.listWorkspaces(project.id)).toHaveLength(2);
    registry.close();
  });

  it("serves placement as ranked ids plus a sentence per rejection", () => {
    const registry = fresh();
    registry.upsertMachine({ id: "vps", label: "vps", target: "host.example", tags: ["linux"], supervisor: "tmux" });
    registry.upsertMachine({ id: "mini", label: "mini", target: "machine-c", tags: ["apple", "xcode"], supervisor: "herdr-core" });
    registry.createProject({
      name: "notes-ios",
      repo: "jan5o7o/notes",
      policy: { prefer: ["mini"], require: ["xcode"], forbid: [] },
    });

    const [view] = registry.projectFleetViews();
    expect(view!.placement.ranked).toEqual(["mini"]);
    expect(view!.placement.rejected).toEqual([
      { machineId: "vps", reason: 'machine does not declare "xcode"' },
    ]);
    // Machine ids, not machine objects: the payload stays a wire shape.
    expect(typeof view!.placement.ranked[0]).toBe("string");
    registry.close();
  });

  it("persists the hc machine name, which is neither our id nor the SSH host", () => {
    const registry = fresh();
    registry.upsertMachine({
      id: "vps",
      label: "vps",
      target: "host.example",
      tags: ["linux"],
      supervisor: "herdr-core",
      hcMachine: "host",
    });
    const [machine] = registry.listMachines();
    expect(machine).toMatchObject({ id: "vps", target: "host.example", hcMachine: "host" });
    // Re-upserting without a name clears it rather than keeping a stale label.
    registry.upsertMachine({ id: "vps", label: "vps", target: "host.example", tags: ["linux"], supervisor: "herdr-core" });
    expect(registry.listMachines()[0]!.hcMachine).toBeNull();
    registry.close();
  });

  it("migrates a database written before herdr-core, without losing the machine", () => {
    // The old file is truth (D1), so the rename happens in place: a row still
    // saying `herdr` would select an adapter that no longer exists. The old
    // herdr profile label is not carried over — an hc name is chosen afresh,
    // and `createDevice` falls back to `label` until the seeder writes one.
    const dir = mkdtempSync(join(tmpdir(), "pw-migrate-"));
    const path = join(dir, "old.sqlite");
    const old = new Database(path, { create: true });
    old.run(`CREATE TABLE machine (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, target TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]', supervisor TEXT NOT NULL DEFAULT 'herdr',
      herdr_profile TEXT, enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    old.run(`INSERT INTO machine (id, label, target, tags, supervisor, herdr_profile, enabled, created_at, updated_at)
             VALUES ('vps', 'vps', 'host.example', '["linux"]', 'herdr', 'host', 1, 1, 1)`);
    old.close();

    const registry = new Registry({ path });
    expect(registry.listMachines()[0]).toMatchObject({
      id: "vps",
      target: "host.example",
      supervisor: "herdr-core",
      hcMachine: null,
    });
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists runs newest first", () => {
    const registry = fresh();
    const project = registry.createProject({ name: "etch", repo: "jan5o7o/etch" });
    registry.createWorkspace({ id: "w1", projectId: project.id, machineId: "vps", path: "/srv/a", branch: "main" });
    for (const [id, at] of [["r-old", 1000], ["r-new", 2000]] as const) {
      registry.createRun({
        id,
        workspaceId: "w1",
        machineId: "vps",
        coordinate: { supervisor: "tmux", name: id },
        argv: ["true"],
        cwd: "/srv/a",
      });
      registry.db.run("UPDATE run SET started_at = ? WHERE id = ?", [at, id]);
    }
    expect(registry.runViews().map((run) => run.id)).toEqual(["r-new", "r-old"]);
    registry.close();
  });

  // ── Unanchored projects ─────────────────────────────────────────────

  it("creates a workspace-anchored project without a repo", () => {
    const registry = fresh();
    const project = registry.createProject({
      name: "no-workspace-yet",
      anchor: "workspace",
      repo: null,
    });
    expect(project.anchor).toBe("workspace");
    expect(project.repo).toBeNull();
    expect(project.defaultBranch).toBe("");
    registry.close();
  });

  it("refuses a repo anchor with a null repo", () => {
    const registry = fresh();
    try {
      registry.createProject({ name: "bad", anchor: "repo", repo: null });
      expect(true).toBe(false); // should not reach
    } catch {
      // expected
    }
    registry.close();
  });

  it("creates a placement workspace and returns it", () => {
    const registry = fresh();
    const project = registry.createProject({
      name: "with-ws",
      anchor: "workspace",
      repo: null,
      policy: { prefer: ["vps"], require: [], forbid: [] },
    });
    const ws = registry.createPlacementWorkspace({
      id: "w_abc",
      projectId: project.id,
      machineId: "vps",
      path: "/home/test/projects/with-ws",
      branch: "",
      state: "ready",
    });
    expect(ws.state).toBe("ready");
    expect(ws.machineId).toBe("vps");
    expect(ws.projectId).toBe(project.id);
    expect(registry.listWorkspaces(project.id)).toHaveLength(1);
    registry.close();
  });

  it("promotes a workspace-anchored project to repo", () => {
    const registry = fresh();
    const project = registry.createProject({
      name: "to-promote",
      anchor: "workspace",
      repo: null,
    });
    registry.createPlacementWorkspace({
      id: "w_prom",
      projectId: project.id,
      machineId: "vps",
      path: "/tmp/x",
      branch: "",
    });

    const result = registry.updateProject(project.id, { repo: "owner/repo" });
    expect(result).not.toBeNull();
    expect(result!.promoted).toBe(true);
    expect(result!.project.anchor).toBe("repo");
    expect(result!.project.repo).toBe("owner/repo");
    registry.close();
  });

  it("refuses promotion without a workspace", () => {
    const registry = fresh();
    const project = registry.createProject({
      name: "no-workspace",
      anchor: "workspace",
      repo: null,
    });
    try {
      registry.updateProject(project.id, { repo: "owner/repo" });
      expect(true).toBe(false); // should not reach
    } catch (err) {
      expect(String(err)).toContain("cannot promote without a workspace");
    }
    registry.close();
  });

  it("corrects the repo of an already repo-anchored project", () => {
    // The first repo may have been a guess; refusing the edit left no way to fix
    // it short of deleting the project (measured: a project recorded as
    // `jan5o7o/neo-dev` for a repo that never existed).
    const registry = fresh();
    const project = registry.createProject({ name: "etch", repo: "jan5o7o/etch" });
    const result = registry.updateProject(project.id, { repo: "other/repo" });
    expect(result?.project.repo).toBe("other/repo");
    expect(result?.promoted).toBe(false);
    expect(result?.project.anchor).toBe("repo");
    registry.close();
  });

  it("still refuses a malformed repo on a repo-anchored project", () => {
    const registry = fresh();
    const project = registry.createProject({ name: "etch", repo: "jan5o7o/etch" });
    expect(() => registry.updateProject(project.id, { repo: "not-a-repo" })).toThrow(/owner\/name/);
    registry.close();
  });

  it("migrates a v3 database (NOT NULL repo) to v4 with anchor and nullable repo", () => {
    // Build a v3 database with the old schema
    const dir = mkdtempSync(join(tmpdir(), "pw-migrate-v4-"));
    const path = join(dir, "v3.sqlite");
    const old = new Database(path, { create: true });
    old.run(`CREATE TABLE project (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      repo TEXT NOT NULL,
      default_branch TEXT NOT NULL DEFAULT 'main',
      policy TEXT NOT NULL DEFAULT '{}',
      needs TEXT NOT NULL DEFAULT '[]',
      state TEXT NOT NULL DEFAULT 'active',
      notes TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
    old.run(`INSERT INTO project (id, name, repo, default_branch, created_at, updated_at)
             VALUES ('p1', 'etch', 'jan5o7o/etch', 'main', 1, 1)`);
    old.run(`INSERT INTO project (id, name, repo, default_branch, created_at, updated_at)
             VALUES ('p2', 'notes', 'jan5o7o/notes', 'main', 2, 2)`);
    old.close();

    const registry = new Registry({ path });
    // Existing rows kept as anchor='repo'
    const projects = registry.listProjects();
    expect(projects).toHaveLength(2);
    for (const p of projects) {
      expect(p.anchor).toBe("repo");
      expect(p.repo).not.toBeNull();
    }
    // New projects can be workspace-anchored
    const ws = registry.createProject({
      name: "new-style", anchor: "workspace", repo: null,
    });
    expect(ws.anchor).toBe("workspace");
    expect(ws.repo).toBeNull();
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
