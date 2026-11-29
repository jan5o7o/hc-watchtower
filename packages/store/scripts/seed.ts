#!/usr/bin/env bun
// Seed: the fleet and the projects, declared in code and replayable.
//
// Why a seeder and not a migration or an admin endpoint: truth is written by
// exactly one process (the registry service), and the first rows have to come
// from somewhere that is reviewable in a diff. This file is that diff.
//
// Replay is a first-class requirement (DESIGN.md D6): running it twice must
// leave the database identical and the output readable. Machines are upserted
// by id; projects are skipped when the name already exists, because a project
// row is *truth* — a later run of the seeder must never overwrite an edit an
// operator (or a move task) made by hand.
//
//   bun run scripts/seed.ts                      # ./data/watchtower.sqlite
//   WATCHTOWER_STORE_DB=/x/y.sqlite bun run scripts/seed.ts
//   bun run scripts/seed.ts --db /tmp/t.sqlite
//
// Nothing here connects to a machine. Seeding is a database write, not a probe.

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Machine, Project } from "../contract";
import { Registry } from "../src/registry";

// ---------------------------------------------------------------------------
// The declaration
// ---------------------------------------------------------------------------

/** A machine we may place work on. `id` is ours; `target` is how SSH reaches it. */
type SeedMachine = Machine & { enabled?: boolean };

const MACHINES: SeedMachine[] = [
  {
    // The host this service runs on, and therefore the machine with the hc core:
    // one core owns every terminal and dials the others with `--on`. `local` is
    // true for this machine, so its terminals carry no `--on` and no prefix.
    id: "local",
    label: "local",
    // `target` is required by the contract and is where ssh reaches this machine;
    // for the core's own host that is this box. `hcMachine: null` is what makes it
    // the core's own machine (`--on` takes nothing).
    target: "localhost",
    tags: ["linux", "always-on", "bun"],
    supervisor: "herdr-core",
    hcMachine: null,
    enabled: true,
  },
  {
    // A remote machine, added to the core with
    // `hc machine add machine-a --name machine-a --install`. Its `hcMachine` is
    // the name the core knows it by, which is what `--on` takes.
    id: "machine-a",
    label: "machine-a",
    target: "machine-a",
    tags: ["linux", "bun"],
    supervisor: "herdr-core",
    hcMachine: "machine-a",
    enabled: true,
  },
  {
    // Another, with a tag that makes it the only machine some work can go to.
    // `tmux` is the fallback supervisor for a machine whose core link is not up.
    id: "machine-b",
    label: "machine-b",
    target: "machine-b",
    tags: ["apple", "arm64", "xcode"],
    supervisor: "herdr-core",
    hcMachine: "machine-b",
    enabled: true,
  },
];

/** A project is truth: `name` is the idempotency key, `repo` is mandatory (D6). */
interface SeedProject {
  name: string;
  repo: string;
  defaultBranch: string;
  policy: Project["policy"];
  needs: string[];
  notes: string | null;
}

const PROJECTS: SeedProject[] = [
  {
    name: "etch",
    repo: "jan5o7o/etch",
    defaultBranch: "main",
    // No `require`: the policy names a home, it does not narrow the fleet to a
    // single machine. `prefer` only orders; the UI still shows the rest.
    policy: { prefer: ["vps"], require: [], forbid: [] },
    needs: [],
    notes: null,
  },
  {
    // The demo row for this pair of apps. Its repo is the monorepo's own, under
    // the name it takes when the GitHub side is renamed (redirects keep old
    // clones working); a board seeded before that rename simply gains a row.
    name: "watchtower",
    repo: "jan5o7o/watchtower",
    defaultBranch: "main",
    policy: { prefer: ["vps"], require: [], forbid: [] },
    needs: [],
    notes: "gateway + fleet UI; reads the store over WatchtowerReadApi",
  },
  {
    name: "tanstack-openrouter-chat",
    repo: "jan5o7o/tanstack-openrouter-chat",
    defaultBranch: "main",
    policy: { prefer: ["vps"], require: [], forbid: [] },
    needs: [],
    notes: null,
  },
];

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

interface Args {
  db: string;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  let db = process.env.WATCHTOWER_STORE_DB ?? "./data/watchtower.sqlite";
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) break;
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--db") {
      const next = argv[++i];
      if (next === undefined) fail("--db needs a path");
      db = next;
    } else if (arg.startsWith("--db=")) {
      db = arg.slice("--db=".length);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }

  return { db, help };
}

function fail(message: string): never {
  console.error(`seed: ${message}`);
  console.error("usage: bun run scripts/seed.ts [--db <path>]   (or WATCHTOWER_STORE_DB)");
  process.exit(2);
}

const USAGE = `@watchtower/store seed — idempotent fleet + project rows

usage: bun run scripts/seed.ts [--db <path>]

  --db <path>        SQLite file to seed (default: $WATCHTOWER_STORE_DB, else
                     ./data/watchtower.sqlite)
  -h, --help         this text

Machines are upserted by id. Projects are created when the name is absent and
skipped when it exists: a project is truth, so the seeder never overwrites one.
Nothing is executed on a machine.`;

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }

  // The registry opens the file with `create: true` but does not create the
  // directory: a missing data/ is a confusing "unable to open database file".
  const path = resolve(args.db);
  mkdirSync(dirname(path), { recursive: true });

  console.log(`@watchtower/store seed — ${path}`);
  const registry = new Registry({ path });

  try {
    const machineReport = seedMachines(registry);
    const projectReport = seedProjects(registry);
    report(registry, machineReport, projectReport);
  } finally {
    registry.close();
  }
}

interface MachineReport {
  created: string[];
  updated: string[];
  unchanged: string[];
}

/** Upsert every machine, but count what actually changed so a replay is readable. */
function seedMachines(registry: Registry): MachineReport {
  const existing = new Map(registry.listMachines().map((machine) => [machine.id, machine]));
  const report: MachineReport = { created: [], updated: [], unchanged: [] };

  console.log("\nmachines");
  for (const machine of MACHINES) {
    const before = existing.get(machine.id);
    registry.upsertMachine(machine);

    const detail =[
      `target=${machine.target}`.padEnd(24),
      `supervisor=${machine.supervisor}`.padEnd(24),
      `tags=${machine.tags.join(",")}`.padEnd(30),
      `hc=${machine.hcMachine ?? "-"}`.padEnd(18),
    ].join("");
    if (before === undefined) {
      report.created.push(machine.id);
      row("+", machine.id, "created", detail);
    } else if (
      before.label === machine.label &&
      before.target === machine.target &&
      before.supervisor === machine.supervisor &&
      (before.hcMachine ?? null) === (machine.hcMachine ?? null) &&
      sameList(before.tags, machine.tags)
    ) {
      report.unchanged.push(machine.id);
      row("=", machine.id, "unchanged", detail);
    } else {
      report.updated.push(machine.id);
      row("~", machine.id, "updated", detail);
    }
  }
  return report;
}

interface ProjectReport {
  created: string[];
  skipped: string[];
  mismatched: string[];
}

/** Create only projects whose name is absent. Existence is the idempotency key. */
function seedProjects(registry: Registry): ProjectReport {
  const existing = new Map(registry.listProjects().map((project) => [project.name, project]));
  const report: ProjectReport = { created: [], skipped: [], mismatched: [] };

  console.log("\nprojects");
  for (const project of PROJECTS) {
    const before = existing.get(project.name);
    const detail = [
      `repo=${project.repo}`.padEnd(44),
      `prefer=${project.policy.prefer.join(",") || "-"}`,
    ].join("");

    if (before !== undefined) {
      report.skipped.push(project.name);
      row("=", project.name, "skipped", detail);
      if (before.repo !== project.repo) {
        // Truth wins over the seeder: say so instead of silently "fixing" it.
        report.mismatched.push(project.name);
        row("!", project.name, "differs", `db has repo=${before.repo}; left untouched`);
      }
      continue;
    }

    // No id: the registry assigns one (auto-increment), because the name is a
    // label an operator edits and the id must not move when they do.
    registry.createProject({
      name: project.name,
      repo: project.repo,
      defaultBranch: project.defaultBranch,
      policy: project.policy,
      needs: project.needs,
      notes: project.notes,
    });
    report.created.push(project.name);
    row("+", project.name, "created", detail);
  }
  return report;
}

function report(registry: Registry, machines: MachineReport, projects: ProjectReport): void {
  const totalMachines = registry.listMachines().length;
  const totalProjects = registry.listProjects().length;

  console.log("\nsummary");
  console.log(
    `  machines  ${machines.created.length} created, ${machines.updated.length} updated, ` +
      `${machines.unchanged.length} unchanged  → ${totalMachines} enabled`,
  );
  console.log(
    `  projects  ${projects.created.length} created, ${projects.skipped.length} skipped ` +
      `→ ${totalProjects} total`,
  );

  if (projects.mismatched.length > 0) {
    console.log(`\n  ! ${projects.mismatched.join(", ")}: the database disagrees with this seed.`);
    console.log("    Project rows are truth; edit the row (or the seed) deliberately, not by rerunning.");
  }

  // Placement is what the fleet UI shows as the interesting half; printing it
  // here is the cheapest proof the policies and the machine tags agree.
  const placeable = registry.listProjects().filter((project) => project.state === "active");
  if (placeable.length > 0) {
    console.log("\nplacement");
    for (const project of placeable) {
      const placement = registry.place(project);
      const ranked = placement.ranked.map((machine) => machine.id).join(" > ") || "(nothing eligible)";
      const rejected = placement.rejected.map(({ machineId, reason }) => `${machineId}: ${reason.kind}`).join(", ");
      console.log(`  ${project.name.padEnd(24)} ${ranked}${rejected ? `   rejected ${rejected}` : ""}`);
    }
  }

  // `hcMachine` is the name in the core's machine list; it is persisted, and
  // this line stays because a name that does not match is the failure an
  // operator hits first (DESIGN.md, recon finding 8).
  console.log(
    "\nnote  hc= is the machine's name in the hc core (`hc machine ls`), not the SSH target; " +
      "a herdr-core machine must be added there (`hc machine add <target>`) before a run on it.",
  );
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function row(marker: string, id: string, status: string, detail: string): void {
  console.log(`  ${marker} ${id.padEnd(ID_WIDTH)} ${status.padEnd(10)} ${detail}`);
}

/** Wide enough for the longest machine id and project name in the seed. */
const ID_WIDTH = 26;

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

await main();
