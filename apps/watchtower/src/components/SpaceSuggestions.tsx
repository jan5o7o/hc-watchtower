// The folders to pick from when adding a space.
//
// A space is a pair (machine, folder), and the folder is the one thing nobody can
// look up in their head: it is a directory on some *other* machine. So the add
// form does not ask for a path and hope — it lists what it can offer, in two
// kinds that answer two different questions:
//
//   - **seeds** (`spacePathSeeds` in `lib/spaces.ts`), which are known without
//     asking anyone: the project's default checkout path, and the same checkout
//     as it is spelled on the machines it already lives on. This is the useful
//     answer when the folder does not exist yet — a fresh clone on a new machine.
//   - **directories that are actually there**, read from the machine that was
//     chosen (`/api/dirs` → `listDirectories`). This is the useful answer when
//     the folder *does* exist — an older clone, the iOS tree, the checkout on the
//     laptop — and typing its whole path from memory was the way to get it wrong.
//
// Three decisions, all of them about not lying on a form:
//
//   1. **The list sits below the form row, never over it.** The add button is in
//      that row, so a list that opened under the *input* and closed on blur would
//      move the button while a finger was on it — the failure the sessions index
//      paid for once already (a click aimed at create landed on a suggestion row).
//      Nothing here appears or disappears on focus, so no control travels.
//   2. **A folder that is already a space is not offered.** The store refuses it
//      (`validateSpacePath`), so listing it would be listing a form that cannot be
//      submitted. `spacePathClash` is the same comparison, as far as a `~/` path
//      and an absolute one can be compared without knowing the machine's home.
//   3. **An empty list renders nothing**, not "no folders" — the machine may be
//      unreachable, and a claim about its filesystem is not one this can make.
import { useEffect, useState } from 'react';
import { lookupDirs, splitDirPath } from '../lib/dirCache';
import { cleanSpacePath, spacePathClash, spacePathForbidden, type PathSeed, type SpaceLike } from '../lib/spaces';

/** The most rows the list draws: it is a picker, not a file manager. */
const MAX_ROWS = 8;

interface Suggestion {
  path: string;
  /** What a person picks: the folder's own name. */
  name: string;
  /** Why it is here. Only a seed needs one — the heading names the directory. */
  reason: string | null;
}

/** The last segment of a path, which is what a folder is called. */
function folderName(path: string): string {
  const clean = cleanSpacePath(path);
  const cut = clean.lastIndexOf('/');
  return cut < 0 ? clean : clean.slice(cut + 1) || clean;
}

export default function SpaceSuggestions({
  machineId,
  machineLabel,
  value,
  browsing,
  seeds,
  spaces,
  disabled,
  onPick,
}: {
  /** The gateway's id for the chosen machine; `/api/dirs` asks by this. */
  machineId: string | null;
  machineLabel?: string;
  /** What is in the folder field, which decides which directory is listed. */
  value: string;
  /**
   * The field is untouched — still the suggestion it was prefilled with — so the
   * whole directory is worth showing. The point there is "which of these exist",
   * not "finish what I am typing".
   */
  browsing: boolean;
  seeds: readonly PathSeed[];
  /** Everything the project already has, so a taken folder is not offered. */
  spaces: readonly SpaceLike[];
  disabled: boolean;
  onPick: (path: string) => void;
}) {
  const [dirs, setDirs] = useState<{ path: string; name: string }[]>([]);
  const { dir } = splitDirPath(value);

  useEffect(() => {
    if (!machineId) {
      setDirs([]);
      return;
    }
    const parts = splitDirPath(value);
    let cancelled = false;
    // Debounced because a miss is an ssh round trip to a remote machine, and the
    // directory itself is the only thing fetched — prefixes are answered from
    // memory by `dirCache.ts`, so typing back over a path costs nothing.
    const handle = window.setTimeout(() => {
      void lookupDirs(machineId, parts.dir)
        .then(({ entries }) => {
          if (cancelled) return;
          setDirs(browsing ? entries : entries.filter((entry) => entry.name.startsWith(parts.prefix)));
        })
        .catch(() => {
          // A machine that did not answer is not a machine with no folders.
          if (!cancelled) setDirs([]);
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [machineId, value, browsing]);

  const seen = new Set<string>();
  const seedRows: Suggestion[] = [];
  const dirRows: Suggestion[] = [];

  const offer = (into: Suggestion[], suggestion: Suggestion) => {
    const clean = cleanSpacePath(suggestion.path);
    if (!clean || seen.has(clean)) return;
    // Taken folders are the store's refusal, not a suggestion — and so is a
    // `node_modules`, which is a real directory under every checkout here.
    if (spacePathClash(clean, spaces) || spacePathForbidden(clean)) return;
    seen.add(clean);
    into.push({ ...suggestion, path: clean });
  };

  for (const seed of seeds) offer(seedRows, { path: seed.path, name: folderName(seed.path), reason: seed.reason });
  for (const entry of dirs) offer(dirRows, { path: entry.path, name: entry.name, reason: null });

  const rows = [...seedRows, ...dirRows].slice(0, MAX_ROWS);
  if (rows.length === 0) return null;
  const where = machineLabel ? ` on ${machineLabel}` : '';

  return (
    <div className="border-t border-border/60">
      <p className="px-3 pb-1 pt-2 text-[0.625rem] text-muted-foreground">
        {/* The heading names the directory only when the list *is* that directory:
            with seeds mixed in, "folders in ~/projects/x" would label rows that
            are not in it. */}
        {seedRows.length === 0 && dirRows.length > 0
          ? `folders in ${dir}${where}`
          : dirRows.length > 0
            ? `folders to pick from${where}`
            : `suggested folders${where}`}
      </p>
      <ul aria-label="suggested folders">
        {rows.map((row) => (
          <li className="border-t border-border/60 first:border-t-0" key={row.path}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPick(row.path)}
              title={row.path}
              // Read by `tools/audit-ui.js`: a list row that is a button is its
              // own kind, so its height is measured against the other rows.
              data-row="suggestion"
              className="flex min-h-9 w-full min-w-0 items-center gap-2 px-3 text-left hover:bg-accent disabled:opacity-50"
            >
              <span className="min-w-0 truncate font-mono text-xs">{row.name}</span>
              {row.reason ? (
                <span className="ml-auto min-w-0 truncate pl-2 text-[0.625rem] text-muted-foreground">{row.reason}</span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
