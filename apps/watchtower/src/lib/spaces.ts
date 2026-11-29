// A project's spaces: where its folders are, and which one a session starts in.
//
// A space is a machine and the folder the project lives in on it. The store marks
// exactly one of them the default; the rest are related — the iOS tree, an older
// clone, the folder on the laptop — and each may carry a note saying what it is
// for. The marker lives in the store because two readers ask the same question
// (the compose form and a card's start), and two copies of the rule would be two
// answers to where work begins.

/** The columns this decision needs, from a workspace row or one added locally. */
export interface SpaceLike {
  id: string;
  machineId: string;
  path: string | null;
  /** Epoch ms; the fallback that predates the marker is "the newest one". */
  createdAt?: number | null;
  note?: string | null;
  /** Absent on an older store's read, which must mean "not marked", not "error". */
  isDefault?: boolean | null;
}

/**
 * The space a session starts in.
 *
 * The store's marker wins. A project whose spaces predate it — or a read from a
 * store that does not carry the field — falls back to the newest space, which is
 * exactly what "the default" meant before anybody could choose one. No spaces
 * means `null`, and the caller says so; that is not an error either.
 */
export function defaultSpace<T extends SpaceLike>(spaces: readonly T[]): T | null {
  if (spaces.length === 0) return null;
  const marked = spaces.find((space) => space.isDefault === true);
  if (marked) return marked;
  // The store lists spaces in creation order, so the last one is the newest.
  // Sorted by `createdAt` where it is known, because a caller may have built the
  // list itself (a space added a moment ago is not in the read yet).
  return spaces.reduce((newest, space) =>
    (space.createdAt ?? 0) >= (newest.createdAt ?? 0) ? space : newest,
  );
}

/**
 * A path as it is submitted: trimmed, with no trailing slash (but `/` stays `/`).
 *
 * The add form lets a folder be *browsed into* (`~/projects/x/` lists what is
 * under it), so the field may carry a slash the store would then store verbatim —
 * one folder with two spellings is exactly what its overlap check exists to
 * prevent.
 */
export function cleanSpacePath(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === '/') return trimmed;
  return trimmed.replace(/\/+$/, '');
}

/** Why a path cannot be added: the store refuses all three. */
export type PathClash = 'same' | 'inside' | 'contains' | null;

/**
 * Prefixes and segments that are not a place for a checkout, mirrored from the
 * store's `FORBIDDEN_PATH_PREFIXES` / `FORBIDDEN_PATH_SEGMENTS` so the picker does
 * not offer a folder the form would then refuse.
 *
 * `node_modules` and `dist` are the ones a listing actually meets — they are real
 * directories under every checkout, so `~/projects` is full of them. The store
 * matches those segments with both slashes (`/node_modules/`), which lets a path
 * that *ends* in one through; here the segment itself is compared, because build
 * output is not a checkout however it is spelled.
 */
const FORBIDDEN_SPACE_PREFIXES = ['/tmp', '/var/tmp', '/run'];
const FORBIDDEN_SPACE_SEGMENTS = ['node_modules', 'dist'];

/**
 * Why a path is not a place for a checkout, in the store's own terms, or null.
 *
 * The words differ from the store's on purpose: this one is not an error message,
 * it is the reason a row is missing from a list.
 */
export function spacePathForbidden(path: string): string | null {
  const clean = cleanSpacePath(path);
  if (!clean) return null;
  if (!clean.startsWith('/') && !clean.startsWith('~/')) return 'not an absolute path';
  // `~/x` is inspected as `/x` — the leading `~` is a home, not a segment.
  const effective = clean.startsWith('~/') ? `/${clean.slice(2)}` : clean;
  for (const prefix of FORBIDDEN_SPACE_PREFIXES) {
    if (clean === prefix || clean.startsWith(`${prefix}/`)) return `${prefix} is not a place for a checkout`;
    if (effective === prefix || effective.startsWith(`${prefix}/`)) return `${prefix} is not a place for a checkout`;
  }
  const segments = effective.split('/').filter(Boolean);
  for (const segment of FORBIDDEN_SPACE_SEGMENTS) {
    if (segments.includes(segment)) return `inside a ${segment} folder`;
  }
  return null;
}

/**
 * Whether a path would collide with a space the project already has.
 *
 * The store is the authority (`validateSpacePath` in `registry.ts`) and it expands
 * `~` against its own HOME, so a `~/x` and a `/home/someone/x` that name one
 * folder are its call to make — here the two are simply not compared, which can
 * under-report and never invents a conflict. What it is for is the suggestion
 * list: a folder that is already a space is not a suggestion, it is a refusal,
 * and offering it would be offering a form that cannot be submitted.
 */
export function spacePathClash(path: string, spaces: readonly SpaceLike[]): PathClash {
  const candidate = cleanSpacePath(path);
  if (!candidate) return null;
  const candidateIsHome = candidate.startsWith('~/');
  for (const space of spaces) {
    if (!space.path) continue;
    const other = cleanSpacePath(space.path);
    if (!other || other.startsWith('~/') !== candidateIsHome) continue;
    if (candidate === other) return 'same';
    if (candidate.startsWith(`${other}/`)) return 'inside';
    if (other.startsWith(`${candidate}/`)) return 'contains';
  }
  return null;
}

/** A folder worth offering, and the reason it is on the list. */
export interface PathSeed {
  path: string;
  reason: string;
}

/**
 * The same folder, spelled so it travels to another machine.
 *
 * The store holds the address, not the machine: `validateSpacePath` refuses a path
 * that equals (or nests inside, or contains) *any* space it already has, on any
 * machine. So the copy that can be offered is the one spelled *differently* —
 * which is exactly what porting an absolute path to `~/projects/<tail>` does for
 * a machine whose home is somewhere else. A path already written as `~/…` is
 * that address already, so it is not offered again.
 *
 * Nothing here guesses a home directory: an absolute path only becomes portable
 * when it has a `/projects/`-style segment whose tail is readable, because that
 * tail under `~/` is the one thing every machine in a fleet is likely to share.
 * Anything else returns null and is left out rather than invented.
 */
function portablePath(path: string, root: string): string | null {
  const clean = cleanSpacePath(path);
  if (!clean) return null;
  if (clean.startsWith('~/')) return null;
  const marker = `/${cleanSpacePath(root).replace(/^~\/+/, '').replace(/^\/+/, '')}/`;
  const at = clean.lastIndexOf(marker);
  if (at < 0) return null;
  return `${cleanSpacePath(root)}/${clean.slice(at + marker.length)}`;
}

/**
 * Folders to offer before anybody types: the project's own default place, and
 * the same checkout as it is spelled on the other machines it lives on.
 *
 * A project's spaces are the evidence of where it has been checked out, so a new
 * space usually repeats one of them — on a machine that does not have it yet.
 * Paths that would be refused are left out (`spacePathClash`), and so is every
 * space on the machine being added to: that machine already has the project, and
 * offering its folder again would be offering to record one folder twice.
 */
export function spacePathSeeds(input: {
  /** The project's slug — what a checkout of it is called on disk. */
  slug: string;
  spaces: readonly SpaceLike[];
  /** The store id of the machine being added to. */
  machineId: string;
  /** A machine id as a person reads it, for the reason line. */
  labelFor?: (machineId: string) => string;
  /** Where checkouts live, for porting an absolute path. `~/projects` by default. */
  root?: string;
}): PathSeed[] {
  const root = input.root ?? '~/projects';
  const out: PathSeed[] = [];
  const seen = new Set<string>();

  const push = (path: string, reason: string) => {
    const clean = cleanSpacePath(path);
    if (!clean || seen.has(clean)) return;
    if (spacePathClash(clean, input.spaces)) return;
    seen.add(clean);
    out.push({ path: clean, reason });
  };

  push(`${cleanSpacePath(root)}/${input.slug}`, 'the default path for a new checkout');

  for (const space of input.spaces) {
    if (!space.path || space.machineId === input.machineId) continue;
    const portable = portablePath(space.path, root);
    if (!portable) continue;
    const on = input.labelFor?.(space.machineId) ?? space.machineId;
    push(portable, `the same folder as on ${on}`);
  }

  return out;
}

/**
 * Everything that is not the default, in the order the store lists them.
 *
 * A related space is still a real checkout — it can be opened, and it can be
 * *made* the default — so this is a grouping, never a filter on what counts.
 */
export function relatedSpaces<T extends SpaceLike>(spaces: readonly T[]): T[] {
  const primary = defaultSpace(spaces);
  if (!primary) return [...spaces];
  return spaces.filter((space) => space.id !== primary.id);
}
