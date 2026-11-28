#!/usr/bin/env node
/**
 * check-hc-only.mjs — scan for references to the unsupported herdr multiplexer.
 *
 * The old herdr multiplexer (`~/.config/herdr/herdr.sock`, herdr 0.9.x,
 * `herdr-profile`, etc.) is NOT supported on the `hc-only` branch. This script
 * scans source files and fails when it finds a forbidden pattern.
 *
 * Legitimate names that MUST NOT be flagged:
 *   herdr-core, herdr-spy, herdr-spy-dev, pi-herdr-watchtower
 *
 * Usage:  node scripts/check-hc-only.mjs
 *         bun run check:hc
 *
 * Exit code 0 = no matches found.
 * Exit code 1 = matches found (printed to stdout).
 */

import { existsSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

// This file lives at apps/watchtower/scripts/ inside the monorepo, but the check
// is repo-shaped: it also scans `deploy/`, which stays at the root. So `ROOT` is
// found by walking up to the directory that holds both `apps/watchtower` and
// `deploy`, and never by counting `..`s.
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

function findRoot(start) {
  for (let dir = start; ;) {
    if (existsSync(join(dir, "deploy")) && existsSync(join(dir, "apps", "watchtower"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return start; // filesystem root: give up, stay local
    dir = parent;
  }
}

const ROOT = findRoot(SCRIPT_DIR);

// Directories to scan, relative to ROOT. The app moved into apps/watchtower;
// `deploy/` did not.
const DIRS = ["apps/watchtower/server", "apps/watchtower/src", "apps/watchtower/scripts", "deploy"];

// Forbidden patterns. Each entry is a triple:
//   [description, search-pattern, reason]
// Patterns are matched case-sensitively unless noted.
const FORBIDDEN = [
  ["/.config/herdr/ path",          "/.config/herdr/",     "legacy herdr multiplexer socket path (hc-only uses hc)"],
  ["herdr.sock",                    "herdr.sock",          "legacy herdr socket file reference"],
  ["herdr 0.9 version string",      "herdr 0.9",           "old herdr version assumption (hc-only uses hc)"],
  ["host_kind 'herdr'",             "host_kind: 'herdr'",  "obsolete host kind (hc-only uses 'hc')"],
  ["herdr-profile cli flag",        "herdr-profile",       "legacy herdr profile flag"],
  ["DEFAULT_REMOTE_SOCKET_PATH",    "DEFAULT_REMOTE_SOCKET_PATH",  "removed forward-direction constant"],
];

// Allowlisted strings that, if present on the same line as a match, suppress it.
// These are checked as substring matches of the line.
const ALLOW_WITH = [
  "herdr-core",
  "herdr-spy",
  "herdr-spy-dev",
  "herdr-spy.env",
  "pi-herdr-watchtower",
  "herdr-core ",
  // Context markers that indicate the match is about removal/unsupported status,
  // not actual usage of the old multiplexer.
  "not supported",
  "old herdr",
  "legacy herdr",
  "is not supported",
  "migration",
  "migrate",
  "NULL herdr",
  // Migration code detects and cleans old socket paths; the path string in
  // SQL LIKE / JS .includes() is intentional.
  "socket_path LIKE",
  "socket_path.includes",
  "remote_socket_path.includes",
];

// File extensions to scan.
const SCAN_EXTS = [".ts", ".tsx", ".js", ".mjs", ".json", ".md", ".yml", ".yaml", ".toml", ".sh"];

// Skip entire directories.
const SKIP_DIRS = new Set(["node_modules", ".git", "dist"]);

// The path of this script itself (will be skipped).
const SELF_PATH = fileURLToPath(import.meta.url);

async function* walk(root) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      yield* walk(full);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      yield full;
    }
  }
}

const ext = (p) => p.slice(p.lastIndexOf(".")).toLowerCase();

async function main() {
  const results = [];

  for (const dir of DIRS) {
    const absDir = join(ROOT, dir);
    try {
      await stat(absDir);
    } catch {
      continue; // directory does not exist
    }

    for await (const file of walk(absDir)) {
      // Skip the script itself.
      if (file === SELF_PATH) continue;
      const relPath = relative(ROOT, file);
      const fileExt = ext(file);
      if (!SCAN_EXTS.includes(fileExt)) continue;

      const lines = [];
      const handle = await open(file, "r");
      try {
        const buffer = Buffer.alloc(128 * 1024);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const text = buffer.subarray(0, bytesRead).toString("utf8");
        lines.push(...text.split("\n"));
      } finally {
        await handle.close();
      }

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        for (const [desc, pattern, reason] of FORBIDDEN) {
          if (!line.includes(pattern)) continue;

          // Check allowlist: if an allowed name is on the same line, skip.
          const hasAllow = ALLOW_WITH.some((allow) => line.includes(allow));
          if (hasAllow) continue;

          results.push({
            path: relPath,
            line: i + 1,
            pattern: desc,
            match: line.trim(),
            reason,
          });
        }
      }
    }
  }

  if (results.length === 0) {
    console.log("check-hc-only: no forbidden patterns found — hc-only is clean.");
    process.exit(0);
  }

  console.log(`check-hc-only: ${results.length} forbidden pattern(s) found:\n`);
  for (const r of results) {
    console.log(`  ${r.path}:${r.line}  ${r.pattern}`);
    console.log(`    match: ${r.match}`);
    console.log(`    ${r.reason}`);
    console.log();
  }

  process.exit(1);
}

main().catch((err) => {
  console.error(`check-hc-only error: ${err.message}`);
  process.exit(1);
});