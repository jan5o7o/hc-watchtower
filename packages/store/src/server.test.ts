import { describe, expect, it } from "bun:test";
import { CONTRACT_VERSION } from "../contract";
import { Registry } from "./registry";
import { createApi } from "./server";

// Every test drives createApi() directly. Nothing here opens a port: the split
// between createApi and startServer exists so the whole surface is testable as
// a function (docs/http-api.md).

function fresh(): Registry {
  return new Registry({ path: ":memory:" });
}

function call(api: (req: Request) => Promise<Response>, path: string, method = "GET") {
  return api(new Request(`http://watchtower.test${path}`, { method }));
}

/** A registry whose reads throw, standing in for a corrupt or locked file. */
function broken(message = "database is gone"): Registry {
  const boom = () => {
    throw new Error(message);
  };
  return {
    listProjects: boom,
    listRuns: boom,
    projectFleetViews: boom,
    runViews: boom,
  } as unknown as Registry;
}

function seedFleet(): Registry {
  const registry = fresh();
  registry.upsertMachine({
    id: "vps",
    label: "vps",
    target: "host.example",
    tags: ["linux"],
    supervisor: "tmux",
  });
  registry.upsertMachine({
    id: "mini",
    label: "mini",
    target: "machine-c",
    tags: ["apple", "xcode"],
    supervisor: "herdr-core",
  });
  registry.createProject({
    name: "notes-ios",
    repo: "jan5o7o/notes",
    policy: { prefer: ["mini"], require: ["xcode"], forbid: [] },
  });
  return registry;
}

describe("the token gate", () => {
  const authed = (api: (req: Request) => Promise<Response>, token?: string) =>
    api(new Request("http://store.test/health", { headers: token ? { authorization: `Bearer ${token}` } : {} }));

  it("asks for nothing when no token is configured — the loopback model", async () => {
    const api = createApi(fresh());
    expect((await authed(api)).status).toBe(200);
  });

  it("refuses a request with no credential once a token is configured", async () => {
    const api = createApi(fresh(), { token: "s3cret" });
    const response = await authed(api);
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: string }).error).toBe("unauthorized");
  });

  it("refuses the wrong token, and a bare secret with no Bearer prefix", async () => {
    const api = createApi(fresh(), { token: "s3cret" });
    expect((await authed(api, "wrong")).status).toBe(401);
    const bare = await api(new Request("http://store.test/health", { headers: { authorization: "s3cret" } }));
    expect(bare.status).toBe(401);
  });

  it("gates /health too: an unauthenticated probe still learns the service", async () => {
    const api = createApi(fresh(), { token: "s3cret" });
    expect((await authed(api)).status).toBe(401);
    expect((await authed(api, "s3cret")).status).toBe(200);
  });

  it("gates a write the same way — nothing is read from the body first", async () => {
    const api = createApi(fresh(), { token: "s3cret" });
    const response = await api(
      new Request("http://store.test/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "should-not-exist" }),
      }),
    );
    expect(response.status).toBe(401);
  });

  it("answers with JSON, because every answer on this port is JSON", async () => {
    const api = createApi(fresh(), { token: "s3cret" });
    const response = await authed(api);
    expect(response.headers.get("content-type")).toContain("application/json");
  });
});

describe("GET /health", () => {
  it("reports service, contract version, counts and uptime", async () => {
    const registry = fresh();
    registry.createProject({ name: "etch", repo: "jan5o7o/etch" });
    let clock = 1_000;
    const api = createApi(registry, { now: () => clock });

    clock = 1_042;
    const response = await call(api, "/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      service: "@watchtower/store",
      contract: CONTRACT_VERSION,
      projects: 1,
      runs: 0,
      uptimeMs: 42,
    });
    registry.close();
  });

  it("degrades to ok:false when the database does not answer", async () => {
    const response = await call(createApi(broken()), "/health");
    // A listener that answers is still answering: the gateway reads `ok`, so a
    // dead database is a health fact, not a transport error.
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; detail: string };
    expect(body.ok).toBe(false);
    expect(body.detail).toBe("database is gone");
  });
});

describe("GET /projects", () => {
  it("returns an empty array before anything is registered", async () => {
    const registry = fresh();
    const response = await call(createApi(registry), "/projects");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
    registry.close();
  });

  it("returns each project with its placement after a machine and project are seeded", async () => {
    const registry = seedFleet();
    const response = await call(createApi(registry), "/projects");
    expect(response.status).toBe(200);

    const body = (await response.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(1);
    const project = body[0]!;
    // Assigned, not derived from "notes-ios".
    expect(project.id).toBe("1");
    expect(project.legacyId ?? null).toBeNull();
    expect(project.repo).toBe("jan5o7o/notes");
    // A project with no workspaces is normal: the registry exists first.
    expect(project.workspaces).toEqual([]);
    expect(project.placement).toEqual({
      ranked: ["mini"],
      rejected: [{ machineId: "vps", reason: 'machine does not declare "xcode"' }],
    });
    registry.close();
  });

  it("treats a trailing slash as the same route", async () => {
    const registry = fresh();
    const response = await call(createApi(registry), "/projects/");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
    registry.close();
  });
});

describe("POST /tasks — a card, and who proposed it", () => {
  function seeded() {
    const registry = fresh();
    const project = registry.createProject({ name: "brut", repo: "jan5o7o/brut" });
    return { registry, api: createApi(registry), projectId: project.id };
  }

  it("creates a backlog card and keeps the proposing session apart from the run", async () => {
    const { registry, api, projectId } = seeded();
    const response = await post(
      api,
      {
        projectId,
        title: "the redirect bounces twice",
        brief: "seen in the login flow",
        acceptance: "bun test login",
        proposedBy: "5c1e7a90-6b2d-4f31-8a7c-2d9e4b6f1a03",
      },
      "/tasks",
    );
    expect(response.status).toBe(201);
    const card = (await response.json()) as Record<string, unknown>;
    expect(card.state).toBe("backlog");
    expect(card.proposedBy).toBe("5c1e7a90-6b2d-4f31-8a7c-2d9e4b6f1a03");
    // The run's id is untouched: a proposal has never been started, and
    // `deriveRun` reads `sessionId` as "the session working this card".
    expect(card.sessionId).toBeNull();
    // And it survives the read the board makes.
    const listed = (await (await call(api, `/tasks?project=${projectId}`)).json()) as Array<Record<string, unknown>>;
    expect(listed[0]?.proposedBy).toBe("5c1e7a90-6b2d-4f31-8a7c-2d9e4b6f1a03");
    registry.close();
  });

  it("a card a person made has no proposer", async () => {
    const { registry, api, projectId } = seeded();
    const response = await post(api, { projectId, title: "typed by hand" }, "/tasks");
    expect(response.status).toBe(201);
    expect(((await response.json()) as Record<string, unknown>).proposedBy ?? null).toBeNull();
    registry.close();
  });

  it("refuses a proposer that is not a session id", async () => {
    const { registry, api, projectId } = seeded();
    for (const proposedBy of ["", "has spaces", 42, "x".repeat(65)]) {
      const response = await post(api, { projectId, title: "nope", proposedBy }, "/tasks");
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe("invalid_proposed_by");
    }
    registry.close();
  });
});

describe("GET /runs", () => {
  it("returns flat run views without backend coordinates", async () => {
    const registry = fresh();
    registry.upsertMachine({
      id: "vps",
      label: "vps",
      target: "host.example",
      tags: ["linux"],
      supervisor: "tmux",
    });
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
    registry.setRunState(run.id, "running");

    const response = await call(createApi(registry), "/runs");
    expect(response.status).toBe(200);

    const body = (await response.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(1);
    expect(body[0]!.id).toBe("r1");
    expect(body[0]!.state).toBe("running");
    expect(body[0]!.argv).toEqual(["bun", "run", "dev"]);
    // D3: the run's own id is its identity; a coordinate is an opaque hint.
    expect(Object.keys(body[0]!)).not.toContain("coordinate");
    expect(Object.keys(body[0]!)).not.toContain("cwd");
    registry.close();
  });
});

describe("errors", () => {
  it("answers 404 with the path that was asked for", async () => {
    const response = await call(createApi(fresh()), "/nope");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found", path: "/nope" });
  });

  it("answers 405 for a known path with the wrong verb", async () => {
    const registry = fresh();
    // `/runs` is read-only; POST is only legal on `/projects`.
    const response = await call(createApi(registry), "/runs", "POST");
    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({
      error: "method_not_allowed",
      method: "POST",
      path: "/runs",
    });
    expect(response.headers.get("allow")).toBe("GET, HEAD");
    registry.close();
  });

  it("answers 500 with a one-line detail when the registry throws", async () => {
    const response = await call(createApi(broken()), "/projects");
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error: string; detail: string };
    expect(body.error).toBe("internal");
    expect(body.detail).toBe("database is gone");
    // Never a stack trace: the gateway renders `detail` verbatim.
    expect(body.detail).not.toContain("\n");
    expect(body.detail).not.toContain(" at ");
  });

  it("keeps serving after a throw, so one bad request is not fatal", async () => {
    const registry = fresh();
    const api = createApi(registry);
    expect((await call(createApi(broken()), "/runs")).status).toBe(500);
    const response = await call(api, "/health");
    expect(response.status).toBe(200);
    expect(((await response.json()) as { ok: boolean }).ok).toBe(true);
    registry.close();
  });

  it("sets no-store and JSON on every response, including errors", async () => {
    const registry = fresh();
    const api = createApi(registry);
    const responses = [
      await call(api, "/health"),
      await call(api, "/projects"),
      await call(api, "/runs"),
      await call(api, "/nope"),
      await call(api, "/projects", "DELETE"),
      await call(createApi(broken()), "/projects"),
    ];
    for (const response of responses) {
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    }
    registry.close();
  });
});

describe("verbs the doc does not name", () => {
  it("serves HEAD like GET without a body", async () => {
    const registry = fresh();
    const response = await call(createApi(registry), "/health", "HEAD");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
    registry.close();
  });

  it("does not crash on OPTIONS: 405 on a known path, 404 on an unknown one", async () => {
    const registry = fresh();
    const api = createApi(registry);
    expect((await call(api, "/runs", "OPTIONS")).status).toBe(405);
    expect((await call(api, "/nope", "OPTIONS")).status).toBe(404);
    registry.close();
  });

  it("keeps HEAD bodiless on an error too", async () => {
    const response = await call(createApi(fresh()), "/nope", "HEAD");
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

// ── POST /projects (the only write on this port) ──────────────────────

function post(api: (req: Request) => Promise<Response>, body: unknown, path = '/projects') {
  return api(
    new Request(`http://watchtower.test${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
}

describe('POST /projects', () => {
  it('creates a project and returns it with the derived id', async () => {
    const registry = fresh();
    registry.upsertMachine({ id: 'vps', label: 'vps', target: 'host.example', tags: ['linux'], supervisor: 'tmux' });
    const api = createApi(registry);

    const res = await post(api, {
      name: 'etch',
      repo: 'jan5o7o/etch',
      policy: { prefer: ['vps'], require: [], forbid: [] },
      notes: 'the one with the plan',
    });

    expect(res.status).toBe(201);
    const project = (await res.json()) as { id: string; name: string; repo: string; defaultBranch: string };
    // The id is assigned (auto-increment), not derived from the name — that is
    // what makes a rename a one-column write instead of a new project.
    expect(project).toMatchObject({ id: '1', name: 'etch', repo: 'jan5o7o/etch', defaultBranch: 'main' });

    // And it is in the read view the gateway already uses.
    const list = (await (await call(api, '/projects')).json()) as Array<{ name: string }>;
    expect(list.map((p) => p.name)).toEqual(['etch']);
  });

  it('refuses a duplicate name with 409 rather than overwriting truth', async () => {
    const registry = fresh();
    registry.createProject({ name: 'etch', repo: 'jan5o7o/etch' });
    const res = await post(createApi(registry), { name: 'etch', repo: 'other/thing' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('name_taken');
    expect(registry.listProjects()[0]!.repo).toBe('jan5o7o/etch');
  });

  it.each([
    [{ name: '', repo: 'a/b' }, 'invalid_name'],
    [{ name: '   ', repo: 'a/b' }, 'invalid_name'],
    [{ name: 'line\nbreak', repo: 'a/b' }, 'invalid_name'],
    [{ name: 'x'.repeat(65), repo: 'a/b' }, 'invalid_name'],
    [{ name: 'etch', repo: 'no-slash' }, 'invalid_repo'],
    [{ name: 'etch', repo: 'a/b', defaultBranch: 'bad branch' }, 'invalid_branch'],
    [{ name: 'etch', repo: 'a/b', policy: { prefer: ['nope'], require: [], forbid: [] } }, 'unknown_machine'],
    [{ name: 'etch', repo: 'a/b', notes: 42 }, 'invalid_body'],
  ])('answers 400 for %j', async (body, error) => {
    const res = await post(createApi(fresh()), body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(error);
  });

  it('rejects a body that is not JSON', async () => {
    const res = await post(createApi(fresh()), 'not json');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_body');
  });

  it('lets two names that slugify the same live side by side, on different ids', async () => {
    // The old derived id would have made `a.b` and `a-b` collide on `p_a_b`;
    // an assigned id makes the name the only thing that has to be unique.
    const registry = fresh();
    const first = registry.createProject({ name: 'a.b', repo: 'x/y' });
    const res = await post(createApi(registry), { name: 'a-b', repo: 'x/z' });
    expect(res.status).toBe(201);
    const second = (await res.json()) as { id: string; name: string };
    expect(second.name).toBe('a-b');
    expect(second.id).not.toBe(first.id);
  });

  it('still answers 405 for a write on a read-only path', async () => {
    const res = await post(createApi(fresh()), { name: 'x' }, '/runs');
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
  });

  it('advertises POST in the allow header for /projects', async () => {
    const res = await post(createApi(fresh()), {}, '/projects');
    // A malformed body is a 400, not a 405: POST is allowed here.
    expect(res.status).toBe(400);
    const put = await createApi(fresh())(
      new Request('http://watchtower.test/projects', { method: 'PUT' }),
    );
    expect(put.status).toBe(405);
    expect(put.headers.get('allow')).toBe('GET, HEAD, POST, PATCH');
  });
});

// ── Unanchored (repo-less) projects ────────────────────────────────────

describe('POST /projects (workspace-anchored)', () => {
  it('creates without repo when omitted, sets anchor=workspace, creates workspace row, forbids other machines', async () => {
    const registry = fresh();
    registry.upsertMachine({
      id: 'vps', label: 'vps', target: 'host.example', tags: ['linux'], supervisor: 'tmux', hcMachine: null,
    });
    registry.upsertMachine({
      id: 'mini', label: 'mini', target: 'machine-c', tags: ['apple'], supervisor: 'herdr-core', hcMachine: 'mini',
    });
    // Set HOME so ~ expansion produces a known value for validation
    const prevHome = process.env.HOME;
    process.env.HOME = '/home/test';
    try {
      const res = await post(createApi(registry), {
        name: 'new-project',
        // no repo, no machineId, no path — all defaults
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.anchor).toBe('workspace');
      expect(body.repo).toBeNull();
      expect(body.name).toBe('new-project');
      // A workspace row was created
      expect(body.workspace).not.toBeNull();
      const workspace = body.workspace as Record<string, unknown>;
      expect(workspace.machineId).toBe('vps');   // core's own machine
      expect(workspace.path).toBe('~/projects/new-project');
      expect(workspace.state).toBe('ready');
      // Policy forbids other machines
      const policy = body.policy as Record<string, unknown>;
      expect(policy.forbid).toContain('mini');
      expect(policy.forbid).not.toContain('vps');
      expect(policy.prefer).toContain('vps');
    } finally {
      process.env.HOME = prevHome;
    }
  });

  it('refuses a path under /tmp with a specific error', async () => {
    const registry = fresh();
    registry.upsertMachine({
      id: 'vps', label: 'vps', target: 'host.example', tags: ['linux'], supervisor: 'tmux', hcMachine: null,
    });
    const res = await post(createApi(registry), {
      name: 'bad-path',
      path: '/tmp/my-project',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.error).toBe('invalid_path');
    expect(body.detail).toContain('/tmp');
  });

  it('refuses a path containing /node_modules/', async () => {
    const registry = fresh();
    registry.upsertMachine({
      id: 'vps', label: 'vps', target: 'host.example', tags: ['linux'], supervisor: 'tmux', hcMachine: null,
    });
    const res = await post(createApi(registry), {
      name: 'bad-path-2',
      path: '/home/projects/node_modules/x',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.error).toBe('invalid_path');
  });

  it('refuses a path that is not absolute and does not start with ~/', async () => {
    const registry = fresh();
    registry.upsertMachine({
      id: 'vps', label: 'vps', target: 'host.example', tags: ['linux'], supervisor: 'tmux', hcMachine: null,
    });
    const res = await post(createApi(registry), {
      name: 'relative',
      path: 'relative/path',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.error).toBe('invalid_path');
  });
});

describe('PATCH /projects/<id>', () => {
  function patch(
    api: (req: Request) => Promise<Response>,
    projectId: string,
    body: unknown,
  ) {
    return api(
      new Request(`http://watchtower.test/projects/${encodeURIComponent(projectId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  }

  it('promotes a workspace-anchored project to repo', async () => {
    const registry = fresh();
    registry.upsertMachine({
      id: 'vps', label: 'vps', target: 'host.example', tags: ['linux'], supervisor: 'tmux', hcMachine: null,
    });
    const api = createApi(registry);
    const res = await post(api, { name: 'to-promote' });
    expect(res.status).toBe(201);
    const project = (await res.json()) as { id: string; anchor: string };
    expect(project.anchor).toBe('workspace');

    // Promote
    const patchRes = await patch(api, project.id, { repo: 'owner/name' });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { anchor: string; repo: string | null; promoted: boolean };
    expect(patched.anchor).toBe('repo');
    expect(patched.repo).toBe('owner/name');
    expect(patched.promoted).toBe(true);
  });

  it('refuses promotion without a workspace (409)', async () => {
    const registry = fresh();
    registry.upsertMachine({
      id: 'vps', label: 'vps', target: 'host.example', tags: ['linux'], supervisor: 'tmux', hcMachine: null,
    });
    const api = createApi(registry);

    // Create a workspace-anchored project directly in the registry (no workspace).
    // The only way to get one without a workspace is to bypass the API — the API
    // always creates one. So we manipulate the registry directly.
    const project = registry.createProject({
      name: 'no-workspace', anchor: 'workspace', repo: null,
      policy: { prefer: ['vps'], require: [], forbid: [] },
    });

    const patchRes = await patch(api, project.id, { repo: 'owner/repo' });
    expect(patchRes.status).toBe(409);
    const body = (await patchRes.json()) as { error: string };
    expect(body.error).toBe('invalid_body');
  });

  it('returns 404 for a project that does not exist', async () => {
    const api = createApi(fresh());
    const res = await patch(api, '9999', { repo: 'owner/repo' });
    expect(res.status).toBe(404);
  });

  it('corrects the repo of an already repo-anchored project', async () => {
    const registry = fresh();
    const project = registry.createProject({ name: 'etch', repo: 'jan5o7o/etch' });
    const api = createApi(registry);
    const res = await patch(api, project.id, { repo: 'other/repo' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { repo: string; anchor: string; promoted: boolean };
    expect(body.repo).toBe('other/repo');
    expect(body.anchor).toBe('repo');
    expect(body.promoted).toBe(false);
  });

  // Archiving is the one write that keeps a settled project out of the way, so
  // the three things worth pinning are: it lands, it is reversible, and it is a
  // flag on the record rather than a teardown — every project is still reported.
  it('archives and restores a project without touching its workspaces', async () => {
    const registry = fresh();
    registry.upsertMachine({
      id: 'vps', label: 'vps', target: 'host.example', tags: ['linux'], supervisor: 'tmux', hcMachine: null,
    });
    const api = createApi(registry);
    // A repo-anchored project created through the API, so it has a workspace.
    const created = (await (await post(api, { name: 'settled', repo: 'owner/settled' })).json()) as {
      id: string; state: string;
    };
    expect(created.state).toBe('active');
    // A repo project is placed when work starts, so the workspace that must
    // survive the archive is made here.
    registry.createWorkspace({
      id: 'w_one', projectId: created.id, machineId: 'vps', path: '/srv/settled', branch: 'main',
    });

    const archived = await patch(api, created.id, { state: 'archived' });
    expect(archived.status).toBe(200);
    expect(((await archived.json()) as { state: string }).state).toBe('archived');

    const read = (await (await call(api, '/projects')).json()) as Array<{
      id: string; state: string; workspaces: unknown[];
    }>;
    const row = read.find((project) => project.id === created.id)!;
    // Still reported — with its workspace. An archive is a label, not a delete.
    expect(row.state).toBe('archived');
    expect(row.workspaces.length).toBe(1);

    const restored = await patch(api, created.id, { state: 'active' });
    expect(restored.status).toBe(200);
    expect(((await restored.json()) as { state: string }).state).toBe('active');
  });

  it('refuses a state it does not have, rather than guessing at it', async () => {
    const registry = fresh();
    const project = registry.createProject({ name: 'etch', repo: 'jan5o7o/etch' });
    const api = createApi(registry);
    for (const state of ['archive', 'deleted', true, null, '']) {
      const res = await patch(api, project.id, { state });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; detail: string };
      expect(body.error).toBe('invalid_body');
      expect(body.detail).toContain('state');
    }
    // …and the refusal wrote nothing.
    expect(registry.getProject(project.id)!.state).toBe('active');
  });

  // A rename is the write the id exists for: it changes one column, and every
  // card, checkout and URL that points at the project keeps pointing at it.
  it('renames a project without changing its id', async () => {
    const registry = fresh();
    const project = registry.createProject({ name: 'old name', repo: 'o/one' });
    const task = registry.createTask({ projectId: project.id, title: 'a card' });
    const api = createApi(registry);

    const res = await patch(api, project.id, { name: 'New Name' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; name: string };
    expect(body.id).toBe(project.id);
    expect(body.name).toBe('New Name');
    // Spaces are allowed — a name is a label, not a slug.
    expect(registry.getProject(project.id)!.name).toBe('New Name');
    // Nothing that pointed at the project moved.
    expect(registry.listTasks(project.id).map((row) => row.id)).toEqual([task.id]);
  });

  it('refuses a rename onto another project\'s name (409)', async () => {
    const registry = fresh();
    const one = registry.createProject({ name: 'one', repo: 'o/one' });
    registry.createProject({ name: 'two', repo: 'o/two' });
    const api = createApi(registry);

    const res = await patch(api, one.id, { name: 'two' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('name_taken');
    expect(registry.getProject(one.id)!.name).toBe('one');
  });

  it('answers 400 for a name that is not a name', async () => {
    const registry = fresh();
    const project = registry.createProject({ name: 'etch', repo: 'o/etch' });
    const api = createApi(registry);
    for (const name of ['', '   ', 42, null, 'x'.repeat(65), 'two\nlines']) {
      const res = await patch(api, project.id, { name });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_name');
    }
    expect(registry.getProject(project.id)!.name).toBe('etch');
  });

  it('answers 404 for a rename of a project that does not exist', async () => {
    const res = await patch(createApi(fresh()), '9999', { name: 'nope' });
    expect(res.status).toBe(404);
  });
});

// ── DELETE /tasks/<id> ──────────────────────────────────────────────────────
// The board has no undo, so the two things worth pinning are the refusals: an
// unknown card and a card a run is holding. Everything else is one DELETE.
describe('DELETE /tasks/<id>', () => {
  function withCard(state = 'ready') {
    const registry = fresh();
    const project = registry.createProject({ name: 'one', repo: 'o/one' });
    const task = registry.createTask({ projectId: project.id, title: 'a card', acceptance: 'bun test', state: state as never });
    // An event row that a naive delete would leave pointing at nothing.
    registry.db.run(
      'INSERT INTO task_event (task_id, kind, phase, outcome, at) VALUES (?, ?, ?, ?, ?)',
      [task.id, 'move', 'start', 'ok', Date.now()],
    );
    return { registry, task, api: createApi(registry) };
  }

  it('removes the card and its event rows', async () => {
    const { registry, task, api } = withCard();
    const res = await call(api, `/tasks/${task.id}`, 'DELETE');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { deleted: string }).deleted).toBe(task.id);
    expect(registry.getTask(task.id)).toBeNull();
    const events = registry.db
      .query<{ c: number }, [string]>('SELECT COUNT(*) c FROM task_event WHERE task_id = ?')
      .get(task.id);
    expect(events?.c).toBe(0);
    // The project survives its card: this is not a cascade.
    expect(registry.listProjects()).toHaveLength(1);
  });

  it('answers 404 for a card that is not there, and 404 again on a second delete', async () => {
    const { task, api } = withCard();
    expect((await call(api, `/tasks/${task.id}`, 'DELETE')).status).toBe(200);
    const again = await call(api, `/tasks/${task.id}`, 'DELETE');
    expect(again.status).toBe(404);
    expect(((await again.json()) as { error: string }).error).toBe('not_found');
  });

  it('refuses a card in `doing`, because a run is working it', async () => {
    const { registry, task, api } = withCard('doing');
    const res = await call(api, `/tasks/${task.id}`, 'DELETE');
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.error).toBe('task_active');
    expect(body.detail).toContain('doing');
    // Refused, not half-deleted: the card and its events are still there.
    expect(registry.getTask(task.id)).not.toBeNull();
    const events = registry.db
      .query<{ c: number }, [string]>('SELECT COUNT(*) c FROM task_event WHERE task_id = ?')
      .get(task.id);
    expect(events?.c).toBe(1);
  });

  it('allows the card again once it leaves `doing`', async () => {
    const { registry, task, api } = withCard('doing');
    registry.updateTask(task.id, { state: 'review' });
    expect((await call(api, `/tasks/${task.id}`, 'DELETE')).status).toBe(200);
    expect(registry.getTask(task.id)).toBeNull();
  });

  it('answers 404 for a verb the route table does not name', async () => {
    // `/tasks/<id>` is not in the GET table, so an unknown verb on it is an
    // unknown path — 404, not a 405 with a half-true allow list.
    const { task, api } = withCard();
    const res = await call(api, `/tasks/${task.id}`, 'PUT');
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('not_found');
  });
});

// The gateway states the fact only it can know: the run behind a `doing` card has
// stopped. Without it the lane is a refusal, because a wrong claim costs a card.
describe('DELETE /tasks/<id>?runs=settled', () => {
  it('allows a doing card whose run the gateway says settled', async () => {
    const registry = fresh();
    const project = registry.createProject({ name: 'one', repo: 'o/one' });
    const task = registry.createTask({ projectId: project.id, title: 'stale doing', state: 'doing' });
    const api = createApi(registry);
    expect((await call(api, `/tasks/${task.id}`, 'DELETE')).status).toBe(409);
    const res = await call(api, `/tasks/${task.id}?runs=settled`, 'DELETE');
    expect(res.status).toBe(200);
    expect(registry.getTask(task.id)).toBeNull();
  });

  it('does not let the parameter reach a card that is not doing', async () => {
    const registry = fresh();
    const project = registry.createProject({ name: 'one', repo: 'o/one' });
    const task = registry.createTask({ projectId: project.id, title: 'ready card', state: 'ready' });
    const api = createApi(registry);
    expect((await call(api, `/tasks/${task.id}?runs=settled`, 'DELETE')).status).toBe(200);
  });
});

// ── the project page: notes, links and images ──────────────────────────
//
// One table, one row shape: a `type` on the row says which of the three it is,
// and there are several of each. They are not fields of the record's PATCH:
// adding a note does not rewrite what the project *is*, and a removal targets
// the row the reader pointed at.

describe('a project\'s meta', () => {
  async function seedProject(name: string) {
    const registry = fresh();
    const res = await post(createApi(registry), { name, repo: `owner/${name}` });
    const project = (await res.json()) as { id: string };
    return { registry, projectId: project.id, api: createApi(registry) };
  }

  function add(
    api: (req: Request) => Promise<Response>,
    projectId: string,
    body: unknown,
    query = '',
  ) {
    return api(
      new Request(`http://watchtower.test/projects/${projectId}/meta${query}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  }

  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  it('keeps several notes, and the read reports the newest as `notes`', async () => {
    const { projectId, api } = await seedProject('notey');

    const first = await add(api, projectId, { type: 'note', body: 'what this is for' });
    expect(first.status).toBe(201);
    const second = await add(api, projectId, { type: 'note', label: 'gotcha', body: 'the tests need a db' });
    expect(second.status).toBe(201);

    // Both rows are on the project read, in the order they were added, and the
    // one-field shape a peer from before the table reads is the newest of them.
    const project = ((await (await call(api, '/projects')).json()) as Array<{
      meta?: Array<{ type: string; body: string; label: string | null; position: number }>;
      notes?: string | null;
    }>)[0]!;
    const notes = (project.meta ?? []).filter((row) => row.type === 'note');
    expect(notes.map((row) => row.body)).toEqual(['what this is for', 'the tests need a db']);
    expect(notes[1]?.label).toBe('gotcha');
    expect(project.notes).toBe('the tests need a db');

    // One note is editable without touching the other.
    const noteId = ((await second.json()) as { id: string }).id;
    const patched = await api(
      new Request(`http://watchtower.test/projects/${projectId}/meta/${noteId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: 'the tests need a scratch db' }),
      }),
    );
    expect(patched.status).toBe(200);
    const listed = (await (await call(api, `/projects/${projectId}/meta?type=note`)).json()) as Array<{ body: string }>;
    expect(listed.map((row) => row.body)).toEqual(['what this is for', 'the tests need a scratch db']);

    // …and removable on its own.
    expect(
      (
        await api(
          new Request(`http://watchtower.test/projects/${projectId}/meta/${noteId}`, { method: 'DELETE' }),
        )
      ).status,
    ).toBe(200);
    expect(
      ((await (await call(api, `/projects/${projectId}/meta?type=note`)).json()) as unknown[]).length,
    ).toBe(1);
  });

  it('refuses an empty note, and a note over the cap', async () => {
    const { projectId, api } = await seedProject('emptynote');
    const empty = await add(api, projectId, { type: 'note', body: '   ' });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toBe('empty_note');

    const long = await add(api, projectId, { type: 'note', body: 'x'.repeat(20_001) });
    expect(long.status).toBe(413);
  });

  it('adds a link, normalises a bare host, and refuses a scheme a browser would run', async () => {
    const { projectId, api } = await seedProject('linky');

    const created = await add(api, projectId, { type: 'link', label: 'design doc', body: 'https://example.dev/design' });
    expect(created.status).toBe(201);
    const link = (await created.json()) as { id: string; label: string; body: string; position: number };
    expect(link.label).toBe('design doc');
    expect(link.body).toBe('https://example.dev/design');
    expect(link.position).toBe(0);

    const bare = await add(api, projectId, { type: 'link', body: 'github.com/owner/repo' });
    expect(bare.status).toBe(201);
    const bareRow = (await bare.json()) as { body: string; label: string };
    expect(bareRow.body).toBe('https://github.com/owner/repo');
    // A label is optional: the URL is one.
    expect(bareRow.label).toBe('https://github.com/owner/repo');

    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'not a url at all']) {
      const refused = await add(api, projectId, { type: 'link', body: url });
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { error: string }).error).toBe('invalid_url');
    }

    // The two old shapes are derived from the same rows, not stored twice.
    const projects = (await (await call(api, '/projects')).json()) as Array<{
      links?: Array<{ label: string; url: string }>;
      meta?: Array<{ type: string }>;
    }>;
    expect(projects[0]?.links).toHaveLength(2);
    expect(projects[0]?.links?.[0]?.url).toBe('https://example.dev/design');
    expect(projects[0]?.meta?.filter((row) => row.type === 'link')).toHaveLength(2);
  });

  it('edits a link in place: the address is normalised again, and no label falls back to it', async () => {
    const { projectId, api } = await seedProject('editlink');
    const created = await add(api, projectId, { type: 'link', label: 'dashboard', body: 'https://old.dev' });
    const link = (await created.json()) as { id: string };

    const patch = (body: unknown) =>
      api(
        new Request(`http://watchtower.test/projects/${projectId}/meta/${link.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );

    // The row keeps its id and its type: an edit is not a removal and an add.
    const renamed = await patch({ label: 'grafana', body: 'grafana.dev/d/abc' });
    expect(renamed.status).toBe(200);
    const row = (await renamed.json()) as { id: string; type: string; label: string; body: string };
    expect(row.id).toBe(link.id);
    expect(row.type).toBe('link');
    expect(row.label).toBe('grafana');
    // Normalised on the edit too, so the bare-host rule is not a create-only one.
    expect(row.body).toBe('https://grafana.dev/d/abc');

    // A link may not lose its name: the address is what the row shows instead.
    const unlabelled = await patch({ label: null });
    expect(unlabelled.status).toBe(200);
    expect(((await unlabelled.json()) as { label: string }).label).toBe('https://grafana.dev/d/abc');

    // An edited address is checked by the same rule a created one is.
    const refused = await patch({ body: 'javascript:alert(1)' });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe('invalid_url');

    // And a refused edit changes nothing.
    const listed = (await (await call(api, `/projects/${projectId}/meta?type=link`)).json()) as Array<{
      id: string;
      label: string;
      body: string;
    }>;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: link.id, label: 'https://grafana.dev/d/abc', body: 'https://grafana.dev/d/abc' });
  });

  it('keeps image bytes, serves them with their type, and never in the list', async () => {
    const { projectId, api } = await seedProject('pixely');

    const created = await api(
      new Request(`http://watchtower.test/projects/${projectId}/meta?name=shot.png`, {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: PNG,
      }),
    );
    expect(created.status).toBe(201);
    const image = (await created.json()) as { id: string; label: string; mime: string; bytes: number };
    expect(image.label).toBe('shot.png');
    expect(image.mime).toBe('image/png');
    expect(image.bytes).toBe(PNG.byteLength);

    // The list is metadata: a page of thumbnails must not read their bytes.
    const list = (await (await call(api, `/projects/${projectId}/meta?type=image`)).json()) as Array<
      Record<string, unknown>
    >;
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('data');
    // An image's `body` is null: the picture is the bytes, not a text column.
    expect(list[0]?.body).toBeNull();

    const fetched = await call(api, `/projects/${projectId}/meta/${image.id}/data`);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get('content-type')).toBe('image/png');
    expect(fetched.headers.get('cache-control')).toContain('immutable');
    expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(PNG);

    // An image is replaced, never edited: its bytes are what the cached URL is.
    const edit = await api(
      new Request(`http://watchtower.test/projects/${projectId}/meta/${image.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'renamed' }),
      }),
    );
    expect(edit.status).toBe(400);
    expect(((await edit.json()) as { error: string }).error).toBe('image_not_editable');
  });

  it('refuses an image type a browser would run, and an empty body', async () => {
    const { projectId, api } = await seedProject('svgy');
    const upload = (body: Uint8Array, type: string) =>
      api(
        new Request(`http://watchtower.test/projects/${projectId}/meta?name=x`, {
          method: 'POST',
          headers: { 'content-type': type },
          body,
        }),
      );

    const svg = await upload(new Uint8Array([1, 2, 3]), 'image/svg+xml');
    // An SVG is not in the closed set, so it is not an image body at all: the
    // route reads it as a JSON attempt and one of the two refusals is honest.
    expect([400, 415]).toContain(svg.status);

    const empty = await upload(new Uint8Array(), 'image/png');
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toBe('empty_image');
  });

  it('deletes one row, answers 404 afterwards, and 404s an unknown project', async () => {
    const { projectId, api } = await seedProject('delly');
    const link = (await (await add(api, projectId, { type: 'link', body: 'https://example.dev' })).json()) as {
      id: string;
    };

    expect(
      (
        await api(
          new Request(`http://watchtower.test/projects/${projectId}/meta/${link.id}`, { method: 'DELETE' }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await api(
          new Request(`http://watchtower.test/projects/${projectId}/meta/${link.id}`, { method: 'DELETE' }),
        )
      ).status,
    ).toBe(404);

    expect((await call(api, '/projects/999/meta')).status).toBe(404);
    expect((await add(api, '999', { type: 'note', body: 'x' })).status).toBe(404);
  });

  it('files pictures under one entry, whose note is the thing a person edits', async () => {
    const { projectId, api } = await seedProject('entry');

    // An entry: the description first, then the pictures that name it.
    const created = await add(api, projectId, {
      type: 'group',
      label: 'login at 420',
      body: 'the redirect loses the query string on a cold load',
    });
    expect(created.status).toBe(201);
    const group = (await created.json()) as { id: string; type: string; label: string; body: string };
    expect(group.type).toBe('group');

    const upload = (name: string, query = '') =>
      api(
        new Request(`http://watchtower.test/projects/${projectId}/meta?name=${name}${query}`, {
          method: 'POST',
          headers: { 'content-type': 'image/png' },
          body: PNG,
        }),
      );
    const first = (await (await upload('before.png', `&group=${group.id}`)).json()) as {
      id: string;
      groupId: string | null;
    };
    const second = (await (await upload('after.png', `&group=${group.id}`)).json()) as {
      id: string;
      groupId: string | null;
    };
    expect(first.groupId).toBe(group.id);
    expect(second.groupId).toBe(group.id);

    // A picture with no entry is the lone screenshot it always was, and an
    // image's own `body` stays null: the description is the entry's.
    const lone = (await (await upload('lone.png')).json()) as { id: string; groupId: string | null };
    expect(lone.groupId).toBeNull();

    const entries = (await (await call(api, `/projects/${projectId}/meta?type=group`)).json()) as Array<{
      id: string;
      body: string;
      label: string;
    }>;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: group.id, label: 'login at 420' });
    expect(entries[0]?.body).toBe('the redirect loses the query string on a cold load');

    const pictures = (await (await call(api, `/projects/${projectId}/meta?type=image`)).json()) as Array<{
      groupId: string | null;
      body: string | null;
    }>;
    expect(pictures).toHaveLength(3);
    expect(pictures.filter((row) => row.groupId === group.id)).toHaveLength(2);
    expect(pictures.every((row) => row.body === null)).toBe(true);

    // The project read carries all four rows in `meta`, and the shapes a peer
    // from before the table reads are still derived from the pictures only.
    const project = ((await (await call(api, '/projects')).json()) as Array<{
      meta?: Array<{ type: string }>;
      images?: Array<{ name: string }>;
      notes?: string | null;
    }>)[0]!;
    expect((project.meta ?? []).filter((row) => row.type === 'group')).toHaveLength(1);
    expect(project.images?.map((row) => row.name)).toEqual(['before.png', 'after.png', 'lone.png']);
    expect(project.notes).toBeNull();

    // The description is edited where it sits: same row, same type, and the
    // pictures are untouched by it.
    const patched = await api(
      new Request(`http://watchtower.test/projects/${projectId}/meta/${group.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'login, cold load', body: 'the redirect drops ?next=' }),
      }),
    );
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      id: group.id,
      type: 'group',
      label: 'login, cold load',
      body: 'the redirect drops ?next=',
    });
    // A description may be cleared: the pictures remain, which is an entry with
    // no note.
    const cleared = await api(
      new Request(`http://watchtower.test/projects/${projectId}/meta/${group.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: '' }),
      }),
    );
    expect(((await cleared.json()) as { body: string | null }).body).toBeNull();
    expect(((await (await call(api, `/projects/${projectId}/meta?type=image`)).json()) as unknown[]).length).toBe(3);

    // Removing the entry removes its pictures, and nobody else's: a picture with
    // no entry is a row that belongs to nothing to cascade with.
    expect(
      (
        await api(
          new Request(`http://watchtower.test/projects/${projectId}/meta/${group.id}`, { method: 'DELETE' }),
        )
      ).status,
    ).toBe(200);
    const left = (await (await call(api, `/projects/${projectId}/meta?type=image`)).json()) as Array<{
      id: string;
    }>;
    expect(left.map((row) => row.id)).toEqual([lone.id]);
    // The bytes went with the rows: there is nothing left to serve.
    expect((await call(api, `/projects/${projectId}/meta/${first.id}/data`)).status).toBe(404);
    expect(await (await call(api, `/projects/${projectId}/meta?type=group`)).json()).toEqual([]);
  });

  it('refuses an entry from another project, an unknown one, and a note over the cap', async () => {
    const { projectId, api } = await seedProject('entryscope');
    const other = await seedProject('entryother');

    const foreign = (await (
      await add(other.api, other.projectId, { type: 'group', body: 'their note' })
    ).json()) as { id: string };

    const upload = (query: string) =>
      api(
        new Request(`http://watchtower.test/projects/${projectId}/meta?name=x.png${query}`, {
          method: 'POST',
          headers: { 'content-type': 'image/png' },
          body: PNG,
        }),
      );

    for (const query of [`&group=${foreign.id}`, '&group=group_nothing']) {
      const refused = await upload(query);
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { error: string }).error).toBe('group_not_found');
    }
    // Nothing was written by the refusals.
    expect(((await (await call(api, `/projects/${projectId}/meta?type=image`)).json()) as unknown[]).length).toBe(0);

    const long = await add(api, projectId, { type: 'group', body: 'x'.repeat(2_001) });
    expect(long.status).toBe(413);
    expect(((await long.json()) as { error: string }).error).toBe('group_note_too_long');

    // An entry needs no note: a picture alone is still worth adding.
    const bare = await add(api, projectId, { type: 'group' });
    expect(bare.status).toBe(201);
    expect(((await bare.json()) as { body: string | null }).body).toBeNull();
  });

  it('writes a pre-v8 patch of `notes` to the newest note row, without touching updatedAt', async () => {
    const { projectId, api } = await seedProject('patchnote');
    await add(api, projectId, { type: 'note', body: 'first' });
    await add(api, projectId, { type: 'note', body: 'second' });

    const before = ((await (await call(api, '/projects')).json()) as Array<{ updatedAt: number }>)[0]!.updatedAt;
    const saved = await api(
      new Request(`http://watchtower.test/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ notes: 'second, edited' }),
      }),
    );
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { notes: string }).notes).toBe('second, edited');

    const project = ((await (await call(api, '/projects')).json()) as Array<{
      updatedAt: number;
      notes: string;
      meta: Array<{ type: string; body: string }>;
    }>)[0]!;
    // The first note is untouched: a one-field editor edits one note.
    expect(project.meta.filter((row) => row.type === 'note').map((row) => row.body)).toEqual([
      'first',
      'second, edited',
    ]);
    // A note is not the project being edited, so the rail's liveness does not move.
    expect(project.updatedAt).toBe(before);
  });
});

// ── a project's spaces ─────────────────────────────────────────────────
//
// A space is a machine and the folder the project lives in on it. One of them is
// the default — where a session starts — and the rest are related, each with an
// optional note. The single-default rule is the store's, not the page's: two
// readers (the compose form and a card's start) ask the same question.

describe('a project\'s spaces', () => {
  async function seedSpaceProject(anchor: 'repo' | 'workspace' = 'repo') {
    const registry = fresh();
    registry.upsertMachine({ id: 'local', label: 'local', target: 'host.example', tags: [], supervisor: 'herdr-core' });
    registry.upsertMachine({ id: 'machine-b', label: 'machine-b', target: 'machine-b', tags: [], supervisor: 'herdr-core' });
    const res = await post(createApi(registry), {
      name: anchor === 'repo' ? 'spacy' : 'anchory',
      ...(anchor === 'repo'
        ? { repo: 'owner/spacy' }
        : { machineId: 'local', path: '~/projects/anchory' }),
    });
    const project = (await res.json()) as { id: string };
    return { registry, projectId: project.id, api: createApi(registry) };
  }

  function addSpace(api: (req: Request) => Promise<Response>, projectId: string, body: unknown) {
    return api(
      new Request(`http://watchtower.test/projects/${projectId}/workspaces`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  }

  function patchSpace(
    api: (req: Request) => Promise<Response>,
    projectId: string,
    spaceId: string,
    body: unknown,
  ) {
    return api(
      new Request(`http://watchtower.test/projects/${projectId}/workspaces/${spaceId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  }

  function removeSpace(api: (req: Request) => Promise<Response>, projectId: string, spaceId: string) {
    return api(
      new Request(`http://watchtower.test/projects/${projectId}/workspaces/${spaceId}`, { method: 'DELETE' }),
    );
  }

  type Space = { id: string; machineId: string; path: string; note: string | null; isDefault: boolean };

  it('makes the first space the default and a second one related, with an optional note', async () => {
    const { projectId, api } = await seedSpaceProject();

    const first = await addSpace(api, projectId, { machineId: 'local', path: '~/projects/spacy' });
    expect(first.status).toBe(201);
    const home = (await first.json()) as Space;
    // No note, no question asked: a space without one is still a space.
    expect(home.note).toBeNull();
    // The first folder *is* where a session starts — a project with one space
    // and no default would have to be told twice.
    expect(home.isDefault).toBe(true);

    const second = await addSpace(api, projectId, {
      machineId: 'machine-b',
      path: '~/work/spacy',
      note: '  the iOS tree  ',
    });
    expect(second.status).toBe(201);
    const away = (await second.json()) as Space;
    expect(away.isDefault).toBe(false);
    expect(away.note).toBe('the iOS tree');

    const listed = (await (await call(api, `/projects/${projectId}/workspaces`)).json()) as Space[];
    expect(listed.map((space) => [space.machineId, space.isDefault])).toEqual([
      ['local', true],
      ['machine-b', false],
    ]);
    // The project read carries the same rows, so the page is one request.
    const projects = (await (await call(api, '/projects')).json()) as Array<{ workspaces: Space[] }>;
    expect(projects[0]?.workspaces).toHaveLength(2);
  });

  it('moves the default to exactly one space, and refuses a second answer', async () => {
    const { projectId, api } = await seedSpaceProject();
    const first = (await (await addSpace(api, projectId, { machineId: 'local', path: '~/projects/spacy' })).json()) as Space;
    const second = (await (await addSpace(api, projectId, { machineId: 'machine-b', path: '~/work/spacy' })).json()) as Space;

    const moved = await patchSpace(api, projectId, second.id, { isDefault: true });
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as Space).isDefault).toBe(true);

    const listed = (await (await call(api, `/projects/${projectId}/workspaces`)).json()) as Space[];
    expect(listed.filter((space) => space.isDefault).map((space) => space.id)).toEqual([second.id]);
    // The old default is still a space, just not the one a session starts in.
    expect(listed.find((space) => space.id === first.id)?.isDefault).toBe(false);
  });

  it('edits a note, and clears it with an empty string', async () => {
    const { projectId, api } = await seedSpaceProject();
    const space = (await (await addSpace(api, projectId, { machineId: 'local', path: '~/projects/spacy' })).json()) as Space;

    const noted = await patchSpace(api, projectId, space.id, { note: 'older clone, read only' });
    expect(((await noted.json()) as Space).note).toBe('older clone, read only');
    const cleared = await patchSpace(api, projectId, space.id, { note: '' });
    expect(((await cleared.json()) as Space).note).toBeNull();

    // `isDefault: false` is not "unset the default" — the answer cannot be nothing.
    const quiet = await patchSpace(api, projectId, space.id, { isDefault: false });
    expect(quiet.status).toBe(400);
  });

  it('removing the default promotes the oldest remaining space', async () => {
    const { projectId, api } = await seedSpaceProject();
    const first = (await (await addSpace(api, projectId, { machineId: 'local', path: '~/projects/spacy' })).json()) as Space;
    const second = (await (await addSpace(api, projectId, { machineId: 'machine-b', path: '~/work/spacy' })).json()) as Space;

    expect((await removeSpace(api, projectId, first.id)).status).toBe(200);
    const listed = (await (await call(api, `/projects/${projectId}/workspaces`)).json()) as Space[];
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(second.id);
    expect(listed[0]?.isDefault).toBe(true);

    // Removing it twice is a 404: a row that vanished between the tap and the
    // request is worth saying out loud.
    expect((await removeSpace(api, projectId, first.id)).status).toBe(404);
  });

  it('refuses a path that is scratch, a build output, or the same folder twice', async () => {
    const { projectId, api } = await seedSpaceProject();
    expect((await addSpace(api, projectId, { machineId: 'local', path: '/tmp/spacy' })).status).toBe(400);
    expect((await addSpace(api, projectId, { machineId: 'local', path: '~/app/dist/spacy' })).status).toBe(400);
    expect((await addSpace(api, projectId, { machineId: 'local', path: 'relative/folder' })).status).toBe(400);

    (await addSpace(api, projectId, { machineId: 'local', path: '~/projects/spacy' })).json();
    const inside = await addSpace(api, projectId, { machineId: 'machine-b', path: '~/projects/spacy/sub' });
    expect(inside.status).toBe(400);
    expect(((await inside.json()) as { error: string }).error).toBe('invalid_path');

    // A machine the store does not know is not a space.
    const nowhere = await addSpace(api, projectId, { machineId: 'ghost', path: '~/projects/spacy' });
    expect(nowhere.status).toBe(400);
    expect(((await nowhere.json()) as { error: string }).error).toBe('unknown_machine');
  });

  it('keeps a workspace-anchored project in exactly one place', async () => {
    const { projectId, api } = await seedSpaceProject('workspace');

    const listed = (await (await call(api, `/projects/${projectId}/workspaces`)).json()) as Space[];
    expect(listed).toHaveLength(1);
    // The anchor is the default, and it is the only copy of the work.
    expect(listed[0]?.isDefault).toBe(true);

    const second = await addSpace(api, projectId, { machineId: 'machine-b', path: '~/work/anchory' });
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: string }).error).toBe('anchor_project');

    const removed = await removeSpace(api, projectId, listed[0]!.id);
    expect(removed.status).toBe(409);
    expect(((await removed.json()) as { error: string }).error).toBe('anchor_workspace');
  });

  it('answers 404 for a project that is not there', async () => {
    const registry = fresh();
    const api = createApi(registry);
    expect((await call(api, '/projects/999/workspaces')).status).toBe(404);
    expect((await addSpace(api, '999', { machineId: 'local', path: '~/projects/x' })).status).toBe(404);
  });
});

describe("machines — GET /machines and POST /machines", () => {
  /** POST JSON to the api under test. */
  const post = (api: (req: Request) => Promise<Response>, path: string, body: unknown) =>
    api(
      new Request(`http://watchtower.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  const m4 = {
    id: "machine-b",
    label: "machine-b (m4 air)",
    target: "deploy@machine-b",
    hcMachine: "machine-b",
  };

  it("adds a machine the gateway discovered, and reads it back", async () => {
    const registry = fresh();
    const api = createApi(registry);

    const created = await post(api, "/machines", m4);
    expect(created.status).toBe(201);
    const body = (await created.json()) as { created: boolean; machine: Record<string, unknown> };
    expect(body.created).toBe(true);
    // Defaults the caller did not send: nothing requires a tag, and the core is
    // the supervisor every machine in this fleet actually runs.
    expect(body.machine).toEqual({
      id: "machine-b",
      label: "machine-b (m4 air)",
      target: "deploy@machine-b",
      tags: [],
      supervisor: "herdr-core",
      hcMachine: "machine-b",
    });

    const listed = (await (await call(api, "/machines")).json()) as Array<{ id: string }>;
    expect(listed.map((machine) => machine.id)).toEqual(["machine-b"]);
    registry.close();
  });

  it("is idempotent for the same row, so a retried form is not an error", async () => {
    const registry = fresh();
    const api = createApi(registry);
    await post(api, "/machines", m4);

    const again = await post(api, "/machines", m4);
    expect(again.status).toBe(200);
    expect(((await again.json()) as { created: boolean }).created).toBe(false);
    expect(registry.listMachines()).toHaveLength(1);
    registry.close();
  });

  it("refuses to re-point an id, because work is placed by it", async () => {
    const registry = fresh();
    const api = createApi(registry);
    await post(api, "/machines", m4);

    const takeover = await post(api, "/machines", { ...m4, label: "mini", target: "machine-c", hcMachine: "mini" });
    expect(takeover.status).toBe(409);
    const body = (await takeover.json()) as { error: string; detail: string; machine: { hcMachine: string } };
    expect(body.error).toBe("machine_exists");
    expect(body.detail).toContain("not re-pointed");
    expect(body.machine.hcMachine).toBe("machine-b");
    // The row is untouched.
    expect(registry.listMachines()[0]!.hcMachine).toBe("machine-b");
    registry.close();
  });

  it("keeps the row that is already there when the host agrees", async () => {
    const registry = fresh();
    const api = createApi(registry);
    await post(api, "/machines", { ...m4, label: "machine-b", tags: ["apple", "arm64"], supervisor: "tmux" });

    // Same core name and same ssh target, different label/tags: the board's own
    // seeder set those, and they are not a reason to refuse the same host.
    const again = await post(api, "/machines", m4);
    expect(again.status).toBe(200);
    const body = (await again.json()) as { created: boolean; machine: { label: string; tags: string[] } };
    expect(body.created).toBe(false);
    expect(body.machine.label).toBe("machine-b");
    expect(body.machine.tags).toEqual(["apple", "arm64"]);
    registry.close();
  });

  it("refuses an id, a target, tags or a supervisor it cannot store", async () => {
    const registry = fresh();
    const api = createApi(registry);
    const code = async (body: unknown) => {
      const response = await post(api, "/machines", body);
      return { status: response.status, error: ((await response.json()) as { error: string }).error };
    };

    expect(await code({ ...m4, id: "has space" })).toEqual({ status: 400, error: "invalid_id" });
    expect(await code({ ...m4, id: "-leading" })).toEqual({ status: 400, error: "invalid_id" });
    expect(await code({ ...m4, label: "" })).toEqual({ status: 400, error: "invalid_label" });
    expect(await code({ ...m4, target: "" })).toEqual({ status: 400, error: "invalid_target" });
    expect(await code({ ...m4, tags: ["ok", 7] })).toEqual({ status: 400, error: "invalid_tags" });
    expect(await code({ ...m4, supervisor: "herdr" })).toEqual({ status: 400, error: "invalid_supervisor" });
    expect(await code({ ...m4, hcMachine: 42 })).toEqual({ status: 400, error: "invalid_hc_machine" });
    // Nothing was written by any refusal.
    expect(registry.listMachines()).toHaveLength(0);
    registry.close();
  });

  it("answers 405 with the verbs it does serve", async () => {
    const registry = fresh();
    const api = createApi(registry);
    const response = await call(api, "/machines", "PATCH");
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD, POST");
    registry.close();
  });
});
