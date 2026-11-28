// Client-side cache for directory listings.
//
// The subtlety is what gets cached. Fetching "~/pro" caches nothing reusable, so
// every keystroke costs a round trip — and on a remote machine that is an ssh
// trip. Instead the *directory* is fetched once ("~/"), and prefixes are then
// answered from memory. Typing, deleting and retyping a path becomes free, and a
// machine is asked about a folder once per TTL rather than once per keystroke.
//
// The second half of this file caches the read-only file browser's tree listings
// and previews. Same shape (TTL + in-flight dedupe), separate maps: a tree is
// keyed by session as well as path, because two sessions can sit in the same
// folder on different machines and their file lists are not interchangeable.
import type { MachineRecord } from '../types';

export interface DirEntry {
  path: string;
  name: string;
}

const TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; entries: DirEntry[] }>();
const inflight = new Map<string, Promise<DirEntry[]>>();

const key = (machineId: string, dir: string) => `${machineId}:${dir}`;

/** Splits `~/pro` into the directory to list and the prefix to filter by. */
export function splitDirPath(input: string): { dir: string; prefix: string } {
  const value = input.trim() === '' ? '~' : input.trim();
  if (value === '~') return { dir: '~', prefix: '' };
  if (value.endsWith('/')) return { dir: value.replace(/\/+$/, '') || '/', prefix: '' };
  const cut = value.lastIndexOf('/');
  if (cut < 0) return { dir: '~', prefix: value };
  const dir = value.slice(0, cut) === '' ? '/' : value.slice(0, cut);
  return { dir, prefix: value.slice(cut + 1) };
}

export interface DirLookup {
  entries: DirEntry[];
  /** True when the answer came from memory. */
  cached: boolean;
}

/**
 * Directories under `dir`, from cache when possible. `refresh` bypasses the TTL.
 * A failed lookup is not cached, so a machine that was briefly unreachable is
 * retried rather than remembered as empty.
 */
export async function lookupDirs(machineId: string, dir: string, refresh = false): Promise<DirLookup> {
  const id = key(machineId, dir);
  const hit = cache.get(id);
  if (!refresh && hit && Date.now() - hit.at < TTL_MS) return { entries: hit.entries, cached: true };

  const running = inflight.get(id);
  if (running) return { entries: await running, cached: true };

  const task = (async () => {
    const res = await fetch(`/api/dirs?machine=${encodeURIComponent(machineId)}&path=${encodeURIComponent(`${dir}/`)}`);
    if (!res.ok) throw new Error(`${res.status}`);
    return (await res.json()) as DirEntry[];
  })();

  inflight.set(id, task);
  try {
    const entries = await task;
    cache.set(id, { at: Date.now(), entries });
    return { entries, cached: false };
  } finally {
    inflight.delete(id);
  }
}

/** Drops a machine's cached listings, e.g. after a refresh request. */
export function clearDirCache(machineId?: string): void {
  if (!machineId) {
    cache.clear();
    return;
  }
  for (const id of [...cache.keys()]) {
    if (id.startsWith(`${machineId}:`)) cache.delete(id);
  }
}

export function dirCacheStats(): { entries: number; machines: number } {
  return {
    entries: cache.size,
    machines: new Set([...cache.keys()].map((id) => id.split(':')[0])).size,
  };
}

export type { MachineRecord };

// ── file browser ──────────────────────────────────────────────────────

/** Mirrors the gateway's extension-derived class; it only picks an icon. */
export type FileKind =
  | 'dir'
  | 'markdown'
  | 'image'
  | 'code'
  | 'json'
  | 'text'
  | 'binary-candidate'
  | 'other';

export interface FileEntry {
  name: string;
  /** Absolute path on the machine that runs the session. */
  path: string;
  isDir: boolean;
  size: number;
  /** epoch ms */
  mtime: number;
  kind: FileKind;
}

export interface FileTreeResult {
  root: string;
  path: string;
  entries: FileEntry[];
}

/**
 * A read result that the drawer can render directly. The wire shape also carries
 * `error`; `lookupFilePreview` turns that into a rejected promise so a component
 * has one failure path, not two.
 */
export type FilePreview =
  | { kind: 'text' | 'markdown'; text: string; language?: string; bytes: number }
  | { kind: 'image'; dataUrl: string; bytes: number }
  | { kind: 'binary' | 'too-large'; bytes: number };

/**
 * File trees change while an agent works, so the TTL is much shorter than the
 * 5-minute one for the new-session form: a folder the reader opened a minute ago
 * may have gained files since, and 30 s keeps the tree honest without a fetch per
 * expand.
 */
const FILE_TTL_MS = 30 * 1000;
const treeCache = new Map<string, { at: number; value: FileTreeResult }>();
const treeInflight = new Map<string, Promise<FileTreeResult>>();
const previewCache = new Map<string, { at: number; value: FilePreview }>();
const previewInflight = new Map<string, Promise<FilePreview>>();

const fileKey = (sessionId: string, path: string) => `${sessionId}:${path}`;

/**
 * One directory of a session's workspace tree. `refresh` bypasses the TTL. A
 * failed listing is not cached, so a machine that was briefly unreachable is
 * retried rather than remembered as empty.
 */
export async function lookupFileTree(
  sessionId: string,
  path: string,
  hidden = false,
  refresh = false,
): Promise<{ tree: FileTreeResult; cached: boolean }> {
  const id = fileKey(sessionId, `${path}${hidden ? '|h' : ''}`);
  const hit = treeCache.get(id);
  if (!refresh && hit && Date.now() - hit.at < FILE_TTL_MS) return { tree: hit.value, cached: true };

  const running = treeInflight.get(id);
  if (running) return { tree: await running, cached: true };

  const task = (async () => {
    const params = new URLSearchParams({ sessionId, path });
    if (hidden) params.set('hidden', '1');
    const res = await fetch(`/api/files/tree?${params.toString()}`);
    const body = (await res.json()) as FileTreeResult & { error?: string };
    if (!res.ok || body.error) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
    return { root: body.root, path: body.path, entries: body.entries ?? [] };
  })();

  treeInflight.set(id, task);
  try {
    const tree = await task;
    treeCache.set(id, { at: Date.now(), value: tree });
    return { tree, cached: false };
  } finally {
    treeInflight.delete(id);
  }
}

/** The preview for one file. Rejects with a readable message on refusal. */
export async function lookupFilePreview(
  sessionId: string,
  path: string,
  refresh = false,
): Promise<FilePreview> {
  const id = fileKey(sessionId, path);
  const hit = previewCache.get(id);
  if (!refresh && hit && Date.now() - hit.at < FILE_TTL_MS) return hit.value;

  const running = previewInflight.get(id);
  if (running) return running;

  const task = (async () => {
    const params = new URLSearchParams({ sessionId, path });
    const res = await fetch(`/api/files/read?${params.toString()}`);
    const body = (await res.json()) as FilePreview & { error?: string };
    if (!res.ok || body.error) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
    return body;
  })();

  previewInflight.set(id, task);
  try {
    const preview = await task;
    previewCache.set(id, { at: Date.now(), value: preview });
    return preview;
  } finally {
    previewInflight.delete(id);
  }
}

/** Drops one session's cached listings and previews, e.g. before a forced reload. */
export function clearFileCache(sessionId: string): void {
  for (const id of [...treeCache.keys()]) if (id.startsWith(`${sessionId}:`)) treeCache.delete(id);
  for (const id of [...previewCache.keys()]) if (id.startsWith(`${sessionId}:`)) previewCache.delete(id);
}
