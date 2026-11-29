// The v3 → v4 rebuild is the one migration that can destroy data: `task` and
// `workspace` reference `project` with ON DELETE CASCADE, so dropping the old
// table with foreign keys enforced deletes every card and workspace. This test
// exists because the first version did exactly that (6 cards, measured).
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Registry } from "./registry";

let dir = "";
let dbPath = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "wt-migrate-"));
  dbPath = join(dir, "v3.sqlite");
  const db = new Database(dbPath, { create: true });
  db.run("PRAGMA foreign_keys = ON");
  // A v3 registry: no `anchor`, `repo` NOT NULL, children with CASCADE.
  db.run(`CREATE TABLE project (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, repo TEXT NOT NULL,
    default_branch TEXT NOT NULL DEFAULT 'main',
    policy TEXT NOT NULL DEFAULT '{"prefer":[],"require":[],"forbid":[]}',
    needs TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'active',
    notes TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  db.run(`CREATE TABLE workspace (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    machine_id TEXT NOT NULL, path TEXT NOT NULL, branch TEXT NOT NULL,
    revision TEXT, state TEXT NOT NULL DEFAULT 'provisioning', run_id TEXT,
    created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL)`);
  db.run(`CREATE TABLE task (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    title TEXT NOT NULL, brief TEXT NOT NULL DEFAULT '', acceptance TEXT, branch TEXT,
    state TEXT NOT NULL DEFAULT 'backlog', blocked_reason TEXT, machine_id TEXT, cwd TEXT,
    session_id TEXT, pr_url TEXT, position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  const now = Date.now();
  db.run("INSERT INTO project (id,name,repo,created_at,updated_at) VALUES ('p1','one','o/one',?,?)", [now, now]);
  db.run("INSERT INTO workspace (id,project_id,machine_id,path,branch,created_at,last_seen_at) VALUES ('w1','p1','vps','/x','main',?,?)", [now, now]);
  db.run("INSERT INTO task (id,project_id,title,created_at,updated_at) VALUES ('t1','p1','card',?,?)", [now, now]);
  db.close();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("v3 → v4 → v5 migration", () => {
  test("keeps cards and workspaces while relaxing repo and assigning ids", () => {
    const registry = new Registry({ path: dbPath });
    const projects = registry.listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0]!.repo).toBe("o/one");
    expect(projects[0]!.anchor).toBe("repo");
    // v3's derived id `p1` is replaced by an assigned one, and remembered in
    // `legacyId` so a consumer that wrote `p1` down can still find the project.
    expect(projects[0]!.id).toBe("1");
    expect(projects[0]!.legacyId).toBe("p1");
    // The children that CASCADE would have eaten, repointed at the new id.
    expect(registry.listTasks(projects[0]!.id)).toHaveLength(1);
    expect(registry.listWorkspaces(projects[0]!.id)).toHaveLength(1);
    expect(registry.listTasks(projects[0]!.id)[0]!.projectId).toBe("1");
    registry.close();

    const check = new Database(dbPath, { readonly: true });
    const notNull = (check.query("PRAGMA table_info(project)").all() as Array<{ name: string; notnull: number }>)
      .find((column) => column.name === "repo")?.notnull;
    check.close();
    expect(notNull).toBe(0);
  });
});

describe("v4 → v5 migration (ids are assigned, not derived)", () => {
  let dir5 = "";
  let path5 = "";

  beforeAll(() => {
    dir5 = mkdtempSync(join(tmpdir(), "wt-migrate-v5-"));
    path5 = join(dir5, "v4.sqlite");
    const db = new Database(path5, { create: true });
    db.run("PRAGMA foreign_keys = ON");
    // The v4 shape: `id TEXT PRIMARY KEY`, slug ids, repo nullable, no legacy_id.
    db.run(`CREATE TABLE project (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
      anchor TEXT NOT NULL DEFAULT 'repo', repo TEXT,
      default_branch TEXT NOT NULL DEFAULT 'main',
      policy TEXT NOT NULL DEFAULT '{"prefer":[],"require":[],"forbid":[]}',
      needs TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'active',
      notes TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    db.run(`CREATE TABLE workspace (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      machine_id TEXT NOT NULL, path TEXT NOT NULL, branch TEXT NOT NULL,
      revision TEXT, state TEXT NOT NULL DEFAULT 'provisioning', run_id TEXT,
      created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL)`);
    db.run(`CREATE TABLE task (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      title TEXT NOT NULL, brief TEXT NOT NULL DEFAULT '', acceptance TEXT, branch TEXT,
      state TEXT NOT NULL DEFAULT 'backlog', blocked_reason TEXT, machine_id TEXT, cwd TEXT,
      session_id TEXT, pr_url TEXT, position INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    // Two projects, created out of alphabetical order on purpose: the numbering
    // follows creation, so `neo` keeps id 1 even though `etch` sorts first.
    db.run("INSERT INTO project (id,name,repo,created_at,updated_at) VALUES ('p_neo_dev','Neo-dev','o/neo',10,10)");
    db.run("INSERT INTO project (id,name,anchor,repo,created_at,updated_at) VALUES ('p_etch','etch','workspace',NULL,20,20)");
    db.run("INSERT INTO workspace (id,project_id,machine_id,path,branch,created_at,last_seen_at) VALUES ('w1','p_etch','vps','/x','',5,5)");
    db.run("INSERT INTO task (id,project_id,title,created_at,updated_at) VALUES ('t1','p_etch','a card',5,5)");
    db.run("INSERT INTO task (id,project_id,title,created_at,updated_at) VALUES ('t2','p_neo_dev','another',6,6)");
    db.close();
  });

  afterAll(() => rmSync(dir5, { recursive: true, force: true }));

  test("renumbers projects, repoints their children, and keeps the old id as legacyId", () => {
    const registry = new Registry({ path: path5 });
    const byName = new Map(registry.listProjects().map((project) => [project.name, project]));

    expect(byName.get("Neo-dev")!.id).toBe("1");
    expect(byName.get("Neo-dev")!.legacyId).toBe("p_neo_dev");
    expect(byName.get("etch")!.id).toBe("2");
    expect(byName.get("etch")!.anchor).toBe("workspace");

    // The cards and the checkout followed their project, and nothing was lost.
    expect(registry.listTasks(byName.get("etch")!.id).map((task) => task.title)).toEqual(["a card"]);
    expect(registry.listTasks(byName.get("Neo-dev")!.id).map((task) => task.title)).toEqual(["another"]);
    expect(registry.listWorkspaces(byName.get("etch")!.id)).toHaveLength(1);

    // A project created now takes the next number, not the lowest free one: an
    // id that is reused is an id that can address a project that no longer was.
    const created = registry.createProject({ name: "after", repo: "o/after" });
    expect(created.id).toBe("3");
    expect(created.legacyId ?? null).toBeNull();
    registry.close();
  });

  test("renaming moves nothing: the id, the cards and the checkout stay put", () => {
    const registry = new Registry({ path: path5 });
    const before = registry.listProjects().find((project) => project.name === "after")!;
    const result = registry.updateProject(before.id, { name: "renamed after" })!;

    expect(result.project.id).toBe(before.id);
    expect(result.project.name).toBe("renamed after");
    expect(registry.getProject(before.id)!.name).toBe("renamed after");
    // And the id is still the one the old name never had anything to do with.
    expect(registry.listProjects().some((project) => project.name === "after")).toBe(false);

    // A second project cannot take the name: two rows called the same thing is
    // two rows a person cannot tell apart in a list.
    expect(() => registry.updateProject("1", { name: "renamed after" })).toThrow(/name_taken/);
    registry.close();
  });
});

describe("v6 → v7 migration (a project's spaces)", () => {
  let dir7 = "";
  let path7 = "";

  beforeAll(() => {
    dir7 = mkdtempSync(join(tmpdir(), "wt-migrate-v7-"));
    path7 = join(dir7, "v6.sqlite");
    const db = new Database(path7, { create: true });
    db.run("PRAGMA foreign_keys = ON");
    // The v6 shape: ids are assigned, links and images exist, and `workspace`
    // has neither `note` nor `is_default`.
    db.run(`CREATE TABLE project (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
      anchor TEXT NOT NULL DEFAULT 'repo', repo TEXT,
      default_branch TEXT NOT NULL DEFAULT 'main',
      policy TEXT NOT NULL DEFAULT '{"prefer":[],"require":[],"forbid":[]}',
      needs TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'active',
      notes TEXT, legacy_id TEXT UNIQUE,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    db.run(`CREATE TABLE workspace (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      machine_id TEXT NOT NULL, path TEXT NOT NULL, branch TEXT NOT NULL,
      revision TEXT, state TEXT NOT NULL DEFAULT 'provisioning', run_id TEXT,
      created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL)`);
    db.run("INSERT INTO project (id,name,repo,created_at,updated_at) VALUES (1,'spacy','o/spacy',10,10)");
    // Two checkouts, the older one first: before this version the *newest* was
    // the implicit default, and the migration must name that one rather than
    // pick by row order.
    db.run("INSERT INTO workspace (id,project_id,machine_id,path,branch,created_at,last_seen_at) VALUES ('w1','1','vps','/x','main',5,5)");
    db.run("INSERT INTO workspace (id,project_id,machine_id,path,branch,created_at,last_seen_at) VALUES ('w2','1','mini','/y','main',7,7)");
    db.close();
  });

  afterAll(() => rmSync(dir7, { recursive: true, force: true }));

  test("adds note and is_default, and names the space that was already the default", () => {
    const registry = new Registry({ path: path7 });
    const spaces = registry.listWorkspaces("1");

    expect(spaces.map((space) => [space.id, space.isDefault, space.note])).toEqual([
      ["w1", false, null],
      ["w2", true, null],
    ]);

    // The single-default rule is enforced by the file, not by remembering to.
    expect(() => {
      registry.db.run("UPDATE workspace SET is_default = 1 WHERE id = 'w1'");
    }).toThrow();
    registry.close();
  });

  test("a space added after the migration is related, and can be made the default", () => {
    const registry = new Registry({ path: path7 });
    registry.upsertMachine({ id: "vps", label: "vps", target: "host.example", tags: [], supervisor: "herdr-core" });
    const added = registry.addSpace({ projectId: "1", machineId: "vps", path: "/z", note: "old tree" });
    expect(added.ok).toBe(true);
    if (!added.ok) throw new Error("unreachable");
    expect(added.space.isDefault).toBe(false);
    expect(added.space.note).toBe("old tree");

    registry.updateSpace("1", added.space.id, { isDefault: true });
    expect(registry.listWorkspaces("1").filter((space) => space.isDefault).map((space) => space.id)).toEqual([
      added.space.id,
    ]);
    registry.close();
  });
});

describe("v7 → v8 migration (one table for notes, links and images)", () => {
  let dir8 = "";
  let path8 = "";

  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  beforeAll(() => {
    dir8 = mkdtempSync(join(tmpdir(), "wt-migrate-v8-"));
    path8 = join(dir8, "v7.sqlite");
    const db = new Database(path8, { create: true });
    db.run("PRAGMA foreign_keys = ON");
    // The v7 shape: notes are a column, and links and images are their own two
    // tables — the three shapes this version folds into `project_meta`.
    db.run(`CREATE TABLE project (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
      anchor TEXT NOT NULL DEFAULT 'repo', repo TEXT,
      default_branch TEXT NOT NULL DEFAULT 'main',
      policy TEXT NOT NULL DEFAULT '{"prefer":[],"require":[],"forbid":[]}',
      needs TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'active',
      notes TEXT, legacy_id TEXT UNIQUE,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    db.run(`CREATE TABLE workspace (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      machine_id TEXT NOT NULL, path TEXT NOT NULL, branch TEXT NOT NULL,
      revision TEXT, state TEXT NOT NULL DEFAULT 'provisioning', run_id TEXT,
      note TEXT, is_default INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL)`);
    db.run(`CREATE TABLE project_link (
      id TEXT PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      label TEXT NOT NULL, url TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL)`);
    db.run(`CREATE TABLE project_image (
      id TEXT PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      name TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, data BLOB NOT NULL,
      created_at INTEGER NOT NULL)`);

    db.run("INSERT INTO project (id,name,repo,notes,created_at,updated_at) VALUES (1,'spacy','o/spacy','what it is for',10,10)");
    db.run("INSERT INTO project (id,name,repo,notes,created_at,updated_at) VALUES (2,'bare','o/bare',NULL,11,11)");
    db.run("INSERT INTO project_link (id,project_id,label,url,position,created_at) VALUES ('link_a',1,'docs','https://example.dev/docs',0,12)");
    db.run("INSERT INTO project_link (id,project_id,label,url,position,created_at) VALUES ('link_b',1,'pr','https://example.dev/pr',1,13)");
    db.run(
      "INSERT INTO project_image (id,project_id,name,mime,bytes,data,created_at) VALUES ('img_a',1,'shot.png','image/png',4,?,14)",
      [PNG],
    );
  });

  afterAll(() => rmSync(dir8, { recursive: true, force: true }));

  test("copies the note column and both tables into project_meta", () => {
    const registry = new Registry({ path: path8 });

    const spacy = registry.listMeta("1");
    expect(spacy.filter((row) => row.type === "note").map((row) => row.body)).toEqual(["what it is for"]);
    expect(spacy.filter((row) => row.type === "link").map((row) => [row.label, row.body])).toEqual([
      ["docs", "https://example.dev/docs"],
      ["pr", "https://example.dev/pr"],
    ]);
    expect(spacy.filter((row) => row.type === "image").map((row) => [row.label, row.mime, row.bytes])).toEqual([
      ["shot.png", "image/png", 4],
    ]);

    // The picture is the same picture: the bytes moved, they were not re-encoded.
    const image = spacy.find((row) => row.type === "image")!;
    expect(registry.getMetaData("1", image.id)?.data).toEqual(PNG);

    // A project with no note gets no note row, and reads as it did.
    expect(registry.listMeta("2")).toEqual([]);
    expect(registry.getProject("2")?.notes).toBeNull();

    // The old tables are gone, and the column is empty: one place to find these.
    const tables = registry.db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'project_%'")
      .all()
      .map((row) => row.name);
    expect(tables).not.toContain("project_link");
    expect(tables).not.toContain("project_image");
    expect(registry.db.query("SELECT notes FROM project WHERE id = 1").get()).toEqual({ notes: null });

    registry.close();
  });

  test("the read still carries the old shapes, derived from the one table", () => {
    const registry = new Registry({ path: path8 });
    const view = registry.projectViews().find((project) => project.id === "1")!;
    expect(view.meta?.filter((row) => row.type === "link")).toHaveLength(2);
    expect(view.links?.map((link) => link.url)).toEqual(["https://example.dev/docs", "https://example.dev/pr"]);
    expect(view.images?.map((image) => image.name)).toEqual(["shot.png"]);
    // The one-field shape a peer that predates the table reads is the newest note.
    expect(view.notes).toBe("what it is for");
    registry.close();
  });

  test("a migrated note is one row among many, and can be edited on its own", () => {
    const registry = new Registry({ path: path8 });
    const note = registry.listMeta("1", "note")[0]!;
    registry.patchMeta("1", note.id, { body: "still what it is for" });
    registry.createMeta({ projectId: "1", type: "note", body: "and the tests need a db" });
    expect(registry.listMeta("1", "note").map((row) => row.body)).toEqual([
      "still what it is for",
      "and the tests need a db",
    ]);
    registry.close();
  });
});

/**
 * `task.usage_json` — the cost of the run that finished a card.
 *
 * The column is additive on contract 4, so the migration is one nullable ALTER:
 * a card written before it keeps reading as "not recorded" rather than as a free
 * run, and an old file does not have to be rebuilt to gain it.
 */
describe("v9 → v10 migration (a card's recorded cost)", () => {
  let dir10 = "";
  let path10 = "";

  beforeAll(() => {
    dir10 = mkdtempSync(join(tmpdir(), "wt-migrate-v10-"));
    path10 = join(dir10, "v9.sqlite");
    const db = new Database(path10, { create: true });
    db.run("PRAGMA foreign_keys = ON");
    db.run(`CREATE TABLE project (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
      anchor TEXT NOT NULL DEFAULT 'repo', repo TEXT,
      default_branch TEXT NOT NULL DEFAULT 'main',
      policy TEXT NOT NULL DEFAULT '{"prefer":[],"require":[],"forbid":[]}',
      needs TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'active',
      notes TEXT, legacy_id TEXT UNIQUE,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    db.run(`CREATE TABLE task (
      id TEXT PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      title TEXT NOT NULL, brief TEXT NOT NULL DEFAULT '', acceptance TEXT, branch TEXT,
      state TEXT NOT NULL DEFAULT 'backlog', blocked_reason TEXT, machine_id TEXT, cwd TEXT,
      session_id TEXT, pr_url TEXT, position INTEGER NOT NULL DEFAULT 0,
      archived_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    db.run("INSERT INTO project (id,name,repo,created_at,updated_at) VALUES (1,'costing','o/costing',10,10)");
    db.run("INSERT INTO task (id,project_id,title,created_at,updated_at) VALUES ('t1',1,'a card',10,10)");
    db.close();
  });

  afterAll(() => rmSync(dir10, { recursive: true, force: true }));

  test("adds the column and leaves the existing card reading as not recorded", () => {
    const registry = new Registry({ path: path10 });
    const card = registry.getTask("t1");
    expect(card).not.toBeNull();
    expect(card!.usage).toBeNull();

    const columns = registry.db.query("PRAGMA table_info(task)").all() as Array<{ name: string }>;
    expect(columns.some((column) => column.name === "usage_json")).toBe(true);

    const recorded = registry.updateTask("t1", {
      usage: {
        model: "commandcode/deepseek/v4",
        models: ["commandcode/deepseek/v4"],
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 15,
        costUsd: 0.0001,
        estimated: true,
        messages: 1,
        readAt: 20,
      },
    });
    expect(recorded!.usage?.totalTokens).toBe(15);
    registry.close();
  });
});

/**
 * `project_meta.group_id` — the entry a picture is filed under.
 *
 * Additive on contract 4, so the migration is one nullable ALTER on a file that
 * already has `project_meta`: every picture written before it is a lone image,
 * which is a fact about the row rather than an error, and nothing has to be
 * backfilled to make the images card draw.
 */
describe("v11 → v12 migration (an entry of images)", () => {
  let dir12 = "";
  let path12 = "";
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  beforeAll(() => {
    dir12 = mkdtempSync(join(tmpdir(), "wt-migrate-v12-"));
    path12 = join(dir12, "v8.sqlite");
    const db = new Database(path12, { create: true });
    db.run("PRAGMA foreign_keys = ON");
    db.run(`CREATE TABLE project (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
      anchor TEXT NOT NULL DEFAULT 'repo', repo TEXT,
      default_branch TEXT NOT NULL DEFAULT 'main',
      policy TEXT NOT NULL DEFAULT '{"prefer":[],"require":[],"forbid":[]}',
      needs TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'active',
      notes TEXT, legacy_id TEXT UNIQUE,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    // The v8 shape: one table for the project page, before entries existed.
    db.run(`CREATE TABLE project_meta (
      id TEXT PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      type TEXT NOT NULL, label TEXT, body TEXT, mime TEXT, bytes INTEGER, data BLOB,
      position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    db.run("INSERT INTO project (id,name,repo,created_at,updated_at) VALUES (1,'shot','o/shot',10,10)");
    db.run(
      "INSERT INTO project_meta (id,project_id,type,label,mime,bytes,data,created_at,updated_at) VALUES ('img_old',1,'image','old.png','image/png',4,?,10,10)",
      [PNG],
    );
    db.close();
  });

  afterAll(() => rmSync(dir12, { recursive: true, force: true }));

  test("adds the column, and an existing picture reads as a lone image", () => {
    const registry = new Registry({ path: path12 });
    const columns = registry.db.query("PRAGMA table_info(project_meta)").all() as Array<{ name: string }>;
    expect(columns.some((column) => column.name === "group_id")).toBe(true);

    const [picture] = registry.listMeta("1", "image");
    expect(picture?.groupId).toBeNull();
    // Its bytes are untouched by the migration.
    expect(registry.getMetaData("1", "img_old")?.data).toEqual(PNG);

    // And an entry can be added to the migrated project straight away.
    const group = registry.createMeta({ projectId: "1", type: "group", body: "one screen, three crops" });
    const filed = registry.createMeta({
      projectId: "1",
      type: "image",
      label: "crop.png",
      mime: "image/png",
      data: PNG,
      groupId: group.id,
    });
    expect(filed.groupId).toBe(group.id);
    registry.close();
  });
});
