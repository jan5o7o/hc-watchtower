// Placement: deterministic, explainable, no model in the loop.
//
// A policy constrains where a workspace may be created. It does not pick a
// single home for a project: a project may run on several machines at once.
// The model may only be asked to break ties among equally-ranked candidates,
// and it must be told which candidates those are — never "where should this go".

import type { Machine, PlacementPolicy } from "../contract";

export type RejectionReason =
  | { kind: "forbidden" }
  | { kind: "missing-tag"; tag: string };

export interface Candidate {
  machine: Machine;
  reason: RejectionReason | null;
}

export interface Placement {
  /** Eligible machines, best first. Empty when the policy matches nothing. */
  ranked: Machine[];
  /** Every rejected machine with why — what the UI shows instead of silence. */
  rejected: Array<{ machineId: string; reason: RejectionReason }>;
}

export function rankPlacement(policy: PlacementPolicy, machines: Machine[]): Placement {
  const ranked: Machine[] = [];
  const rejected: Placement["rejected"] = [];
  const preferIndex = new Map(policy.prefer.map((id, i) => [id, i]));

  for (const machine of machines) {
    const reason = reject(policy, machine);
    if (reason) rejected.push({ machineId: machine.id, reason });
    else ranked.push(machine);
  }

  // Preferred machines first, in the operator's stated order. Everything else
  // keeps the order the fleet reported, which is stable for a given fleet.
  ranked.sort((a, b) => {
    const ai = preferIndex.get(a.id) ?? Number.POSITIVE_INFINITY;
    const bi = preferIndex.get(b.id) ?? Number.POSITIVE_INFINITY;
    return ai - bi;
  });

  return { ranked, rejected };
}

function reject(policy: PlacementPolicy, machine: Machine): RejectionReason | null {
  if (policy.forbid.includes(machine.id)) return { kind: "forbidden" };
  for (const tag of policy.require) {
    if (!machine.tags.includes(tag)) return { kind: "missing-tag", tag };
  }
  return null;
}

/** Human sentence for a rejection, for UI and for a task's diagnostic. */
export function describeRejection(reason: RejectionReason): string {
  switch (reason.kind) {
    case "forbidden":
      return "forbidden by this project's placement policy";
    case "missing-tag":
      return `machine does not declare "${reason.tag}"`;
  }
}
