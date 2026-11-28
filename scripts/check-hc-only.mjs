#!/usr/bin/env node
/**
 * check-hc-only.mjs — the root entry point for the hc-only lint.
 *
 * The check itself lives beside the app it mostly scans
 * (`apps/watchtower/scripts/check-hc-only.mjs`), but it is a repo-wide gate: it
 * also scans `deploy/`, which stays at the monorepo root. This file exists so
 * `node scripts/check-hc-only.mjs` and `bun run check:hc` work from the root,
 * exactly as documented, without a second copy of the rules.
 *
 * Usage:  node scripts/check-hc-only.mjs
 *         bun run check:hc
 */
import '../apps/watchtower/scripts/check-hc-only.mjs';
