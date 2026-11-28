#!/usr/bin/env bun
/**
 * Unit test for src/lib/place.ts — post machines-view refactor.
 *
 * The workspace/tab hierarchy was removed; placeLabel now falls back to the raw
 * workspace_id (or terminal address) since `workspaces` is always empty on
 * FleetMachine. These tests verify the fallback behaviour is correct.
 *
 *   ~/.bun/bin/bun run src/lib/place.test.ts
 */

import assert from "node:assert/strict";

import type { FleetMachine } from "../types";
import { placeLabel, workspaceIdFromPane } from "./place";

const machine = (agents: FleetMachine["agents"] = []): FleetMachine => ({
	id: "local",
	label: "ZF4 (this phone)",
	host_kind: "local",
	target: null,
	notes: null,
	reachable: true,
	error: null,
	server_version: "0.1.17",
	last_seen: Date.now(),
	tab_count: 0,
	agents,
});

const now = Date.now();
const HOST = machine([
	{ name: "watchtower", pane_id: "w8:p1", tab_id: "w8:t1", workspace_id: "w8", status: "idle", session_path: "/s/1.jsonl", cwd: "/x", title: null },
	{ name: "watchtower", pane_id: "w8:p2", tab_id: "w8:t2", workspace_id: "w8", status: "working", session_path: "/s/2.jsonl", cwd: "/x", title: null },
]);

let failures = 0;
function check(name: string, got: unknown, want: unknown): void {
	const ok = got === want;
	if (!ok) failures += 1;
	console.log(`${ok ? "ok  " : "FAIL"}  ${name}\n        got ${JSON.stringify(got)}${ok ? "" : `, want ${JSON.stringify(want)}`}`);
}

const session = (workspace_id: string | null, tab_id: string | null, pane_id: string | null) => ({
	id: "s",
	machine_id: "local",
	workspace_id,
	tab_id,
	pane_id,
	agent_name: null,
	session_path: null,
	state: "running" as const,
	state_seq: null,
	title: null,
	error: null,
	created_at: now,
	last_seen: now,
});

console.log("\n── workspace_id is returned directly (hierarchy removed)");
check("known workspace id", placeLabel(HOST, session("w8", "w8:t1", "w8:p1")), "w8");
check("different workspace id", placeLabel(HOST, session("w8b", "w8b:t1", "w8b:p1")), "w8b");

console.log("\n── fallbacks, which must not invent an id");
check("unknown workspace -> raw id", placeLabel(HOST, session("wZ", null, null)), "wZ");
check("no fleet row at all -> raw id", placeLabel(undefined, session("w8", "w8:t1", null)), "w8");
check("nothing to go on -> null", placeLabel(undefined, session(null, null, null)), null);
check("workspace without a label -> its id", placeLabel(HOST, session("wN", "wN:t2", null)), "wN");

// Pane-derived workspace id still works: no workspace_id but a known pane_id
check("pane_id resolves workspace_id", placeLabel(HOST, session(null, null, "w8:p1")), "w8");

console.log("\n── pane id -> workspace id");
check("w8:p1", workspaceIdFromPane("w8:p1"), "w8");
check("nothing", workspaceIdFromPane(null), null);

console.log(failures === 0 ? "\nall checks passed\n" : `\n${failures} check(s) failed\n`);
process.exit(failures === 0 ? 0 : 1);