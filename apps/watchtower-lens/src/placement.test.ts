import { describe, expect, it } from "bun:test";
import type { Machine } from "../contract";
import { rankPlacement } from "./placement";

const machine = (id: string, tags: string[], supervisor: Machine["supervisor"] = "tmux"): Machine => ({
  id,
  label: id,
  target: id,
  tags,
  supervisor,
});

const fleet: Machine[] = [
  machine("vps", ["linux", "always-on", "bun"]),
  machine("mini", ["apple", "arm64", "xcode", "always-on"]),
  machine("air", ["apple", "arm64", "xcode"]),
  machine("machine-b", ["linux", "bun"]),
];

describe("rankPlacement", () => {
  it("ranks every eligible machine when the policy is empty", () => {
    const { ranked, rejected } = rankPlacement({ prefer: [], require: [], forbid: [] }, fleet);
    expect(ranked.map((m) => m.id)).toEqual(["vps", "mini", "air", "machine-b"]);
    expect(rejected).toEqual([]);
  });

  it("honours prefer order before fleet order", () => {
    const { ranked } = rankPlacement({ prefer: ["mini", "vps"], require: [], forbid: [] }, fleet);
    expect(ranked.map((m) => m.id)).toEqual(["mini", "vps", "air", "machine-b"]);
  });

  it("requires every tag, and says which one is missing", () => {
    const { ranked, rejected } = rankPlacement(
      { prefer: [], require: ["xcode"], forbid: [] },
      fleet,
    );
    expect(ranked.map((m) => m.id)).toEqual(["mini", "air"]);
    expect(rejected).toEqual([
      { machineId: "vps", reason: { kind: "missing-tag", tag: "xcode" } },
      { machineId: "machine-b", reason: { kind: "missing-tag", tag: "xcode" } },
    ]);
  });

  it("lets forbid win over prefer and tags", () => {
    const { ranked, rejected } = rankPlacement(
      { prefer: ["mini"], require: ["apple"], forbid: ["mini"] },
      fleet,
    );
    expect(ranked.map((m) => m.id)).toEqual(["air"]);
    expect(rejected).toContainEqual({ machineId: "mini", reason: { kind: "forbidden" } });
  });

  it("can match nothing, which is a valid answer", () => {
    const { ranked, rejected } = rankPlacement(
      { prefer: [], require: ["windows"], forbid: [] },
      fleet,
    );
    expect(ranked).toEqual([]);
    expect(rejected).toHaveLength(fleet.length);
  });
});
