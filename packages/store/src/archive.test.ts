// A done card leaves the board by itself after a day, and the archive is a
// place it can be read and restored from.
//
// The clock is the whole feature, so these tests move it explicitly: a card is
// backdated in the one column the sweep reads (`updated_at`), and the sweep is
// given the same `now` the assertion uses. Nothing sleeps.
import { describe, expect, it } from 'bun:test';
import { Registry, TASK_ARCHIVE_AFTER_MS } from './registry';
import { createApi } from './server';

const DAY = TASK_ARCHIVE_AFTER_MS;

function fresh(): Registry {
  return new Registry({ path: ':memory:' });
}

function board() {
  const registry = fresh();
  const project = registry.createProject({ name: 'etch', repo: 'jan5o7o/etch' });
  return { registry, project };
}

function call(api: (req: Request) => Promise<Response>, path: string, init?: RequestInit) {
  return api(new Request(`http://watchtower.test${path}`, init));
}

function patch(api: (req: Request) => Promise<Response>, id: string, body: unknown) {
  return call(api, `/tasks/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Backdate a card's edit time — the only clock the sweep reads. */
function age(registry: Registry, id: string, at: number) {
  registry.db.run('UPDATE task SET updated_at = ? WHERE id = ?', [at, id]);
}

describe('the automatic archive', () => {
  it('archives a card that has been done for more than a day, and nothing else', () => {
    const { registry, project } = board();
    const now = Date.now();
    const old = registry.createTask({ projectId: project.id, title: 'merged yesterday', state: 'done' });
    const fresh = registry.createTask({ projectId: project.id, title: 'merged just now', state: 'done' });
    const working = registry.createTask({ projectId: project.id, title: 'still a backlog card' });
    age(registry, old.id, now - DAY - 1_000);
    age(registry, fresh.id, now - DAY + 60_000);

    expect(registry.archiveStaleTasks(now)).toBe(1);

    // It is off the board…
    expect(registry.listTasks(project.id).map((row) => row.id)).toEqual([working.id, fresh.id]);
    // …and still a card, with the stamp that says when it left.
    const archived = registry.listTasks(project.id, { archived: 'only' });
    expect(archived.map((row) => row.id)).toEqual([old.id]);
    expect(archived[0]!.archivedAt).toBe(now);
    expect(archived[0]!.title).toBe('merged yesterday');
    // The sweep is idempotent: a second tick in the same minute writes nothing.
    expect(registry.archiveStaleTasks(now)).toBe(0);
  });

  it("measures from the card's last touch, so editing it buys another day", () => {
    const { registry, project } = board();
    const now = Date.now();
    const card = registry.createTask({ projectId: project.id, title: 'a card', state: 'done' });
    age(registry, card.id, now - DAY - 1_000);

    // A touch is a write — restoring, or a person saving the card.
    registry.updateTask(card.id, { title: 'a card, clarified' });
    expect(registry.archiveStaleTasks(now)).toBe(0);
    expect(registry.listTasks(project.id)).toHaveLength(1);
  });

  it('does not archive a card in any other lane, however old', () => {
    const { registry, project } = board();
    const now = Date.now();
    const card = registry.createTask({ projectId: project.id, title: 'review me', state: 'review' });
    age(registry, card.id, now - 30 * DAY);
    expect(registry.archiveStaleTasks(now)).toBe(0);
  });
});

describe('GET /tasks and the archive line', () => {
  it('answers the board by default, the archive with ?archived=1, and both with all', async () => {
    const { registry, project } = board();
    const now = Date.now();
    const live = registry.createTask({ projectId: project.id, title: 'on the board', state: 'done' });
    const gone = registry.createTask({ projectId: project.id, title: 'archived', state: 'done' });
    age(registry, gone.id, now - DAY - 1_000);
    registry.archiveStaleTasks(now);
    const api = createApi(registry);

    const ids = async (path: string) =>
      ((await (await call(api, path)).json()) as Array<{ id: string }>).map((row) => row.id);

    expect(await ids('/tasks')).toEqual([live.id]);
    expect(await ids('/tasks?archived=1')).toEqual([gone.id]);
    expect(await ids('/tasks?archived=all')).toEqual([live.id, gone.id]);
    // An unknown value is the default, never a 400: a reader that asks a
    // question this build does not know still gets a board.
    expect(await ids('/tasks?archived=maybe')).toEqual([live.id]);
  });
});

describe('PATCH /tasks/<id> {archived}', () => {
  it('restores a card and gives it a fresh day in done', async () => {
    const { registry, project } = board();
    const now = Date.now();
    const card = registry.createTask({ projectId: project.id, title: 'a card', state: 'done' });
    age(registry, card.id, now - DAY - 1_000);
    registry.archiveStaleTasks(now);
    const api = createApi(registry);

    const res = await patch(api, card.id, { archived: false });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { archivedAt: number | null }).archivedAt).toBeNull();
    expect(registry.listTasks(project.id).map((row) => row.id)).toEqual([card.id]);
    // The restore is a touch, so the next sweep does not immediately undo it.
    expect(registry.archiveStaleTasks()).toBe(0);
  });

  it('archives one card on request, without waiting for the clock', async () => {
    const { registry, project } = board();
    const card = registry.createTask({ projectId: project.id, title: 'a card', state: 'done' });
    const api = createApi(registry);
    const res = await patch(api, card.id, { archived: true });
    expect(res.status).toBe(200);
    expect(typeof ((await res.json()) as { archivedAt: number | null }).archivedAt).toBe('number');
    expect(registry.listTasks(project.id)).toHaveLength(0);
  });

  it('refuses a value that is not a boolean instead of coercing it', async () => {
    const { registry, project } = board();
    const card = registry.createTask({ projectId: project.id, title: 'a card', state: 'done' });
    const api = createApi(registry);
    for (const archived of ['false', 0, null]) {
      const res = await patch(api, card.id, { archived });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_body');
    }
    expect(registry.listTasks(project.id)).toHaveLength(1);
  });

  it('clears the archive flag when a card leaves done', async () => {
    const { registry, project } = board();
    const card = registry.createTask({ projectId: project.id, title: 'a card', state: 'done' });
    const api = createApi(registry);
    await patch(api, card.id, { archived: true });
    const moved = await patch(api, card.id, { state: 'review' });
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as { archivedAt: number | null }).archivedAt).toBeNull();
    expect(registry.listTasks(project.id).map((row) => row.id)).toEqual([card.id]);
  });
});

/**
 * The cost of the run that finished the card.
 *
 * It is written by the gateway (only that process can read a transcript), so the
 * two facts these tests hold down are: it round-trips through the archive read,
 * and writing it is *not* an edit — the archive clock must not move because a
 * number arrived.
 */
describe('PATCH /tasks/<id> {usage}', () => {
  const usage = {
    model: 'commandcode/deepseek/deepseek-v4.1-flash',
    models: ['commandcode/deepseek/deepseek-v4.1-flash'],
    inputTokens: 6572,
    outputTokens: 769,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 730,
    totalTokens: 7341,
    costUsd: 0.0014472,
    estimated: true,
    messages: 2,
    readAt: 1_700_000_000_000,
  };

  it('records it on the card and serves it on both reads', async () => {
    const { registry, project } = board();
    const card = registry.createTask({ projectId: project.id, title: 'a card', state: 'done' });
    const api = createApi(registry);
    const res = await patch(api, card.id, { usage });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { usage: { totalTokens: number } }).usage.totalTokens).toBe(7341);

    // The archive read is the one that has to carry it: a finished card's cost is
    // read after it has left the board.
    await patch(api, card.id, { archived: true });
    const archived = (await (await call(api, '/tasks?archived=1')).json()) as Array<{
      usage: { costUsd: number };
    }>;
    expect(archived[0]!.usage.costUsd).toBeCloseTo(0.0014472, 7);
  });

  it('does not count as a touch, so it cannot postpone the sweep', async () => {
    const { registry, project } = board();
    const now = Date.now();
    const card = registry.createTask({ projectId: project.id, title: 'a card', state: 'done' });
    age(registry, card.id, now - DAY - 1_000);
    const before = registry.getTask(card.id)!.updatedAt;
    const api = createApi(registry);
    await patch(api, card.id, { usage });
    // The clock the sweep reads is untouched…
    expect(registry.getTask(card.id)!.updatedAt).toBe(before);
    // …so the very next sweep takes the card off the board.
    expect(registry.archiveStaleTasks(now)).toBe(1);
  });

  it('still counts as an edit when it arrives with one', async () => {
    const { registry, project } = board();
    const card = registry.createTask({ projectId: project.id, title: 'a card', state: 'done' });
    const before = registry.getTask(card.id)!.updatedAt;
    const api = createApi(registry);
    const res = await patch(api, card.id, { title: 'renamed', usage });
    expect(res.status).toBe(200);
    expect(registry.getTask(card.id)!.title).toBe('renamed');
    expect(registry.getTask(card.id)!.updatedAt).toBeGreaterThanOrEqual(before);
    expect(registry.getTask(card.id)!.usage?.messages).toBe(2);
  });

  it('refuses a record that cannot be drawn as a cost', async () => {
    const { registry, project } = board();
    const card = registry.createTask({ projectId: project.id, title: 'a card', state: 'done' });
    const api = createApi(registry);
    for (const bad of ['usage', 7, [], { totalTokens: 10 }, { costUsd: 0.1 }]) {
      const res = await patch(api, card.id, { usage: bad });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_body');
    }
    expect(registry.getTask(card.id)!.usage ?? null).toBeNull();
  });

  it('clears the record with null', async () => {
    const { registry, project } = board();
    const card = registry.createTask({ projectId: project.id, title: 'a card', state: 'done' });
    const api = createApi(registry);
    await patch(api, card.id, { usage });
    const cleared = await patch(api, card.id, { usage: null });
    expect(cleared.status).toBe(200);
    expect(registry.getTask(card.id)!.usage).toBeNull();
  });
});
