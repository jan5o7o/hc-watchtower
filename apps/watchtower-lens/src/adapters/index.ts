// Adapter selection. The only place that knows both supervisors exist.

import type { Machine, SupervisorKind } from "../../contract";
import { LocalTransport, SshDevice, type Device, type ExecTransport } from "../device";
import { HerdrCoreSupervisor } from "./herdr-core";
import { TmuxSupervisor } from "./tmux";

export interface CreateDeviceOptions {
  /**
   * This is the machine the orchestrator itself runs on. Two consequences:
   * `exec` runs locally instead of an SSH hop to itself, and the hc supervisor
   * starts terminals on its own core (no `--on`), because a name it would pass
   * to `--on` for itself may not even be in that core's machine list.
   *
   * The caller knows which machine that is; the database does not store it.
   */
  local?: boolean;
}

/**
 * Build a Device whose supervisor is the one the machine declares.
 *
 * `exec` goes to *the machine*: SSH, except on the orchestrator's own machine.
 * The herdr-core supervisor instead talks to *the core*, which is local by
 * definition — herdr-core dials the other machines itself, so a remote
 * terminal is `--on <name>` on the same CLI, not an SSH hop. That is why the
 * two halves can use different transports without lying about either.
 */
export function createDevice(machine: Machine, options: CreateDeviceOptions = {}): Device {
  const local = options.local === true;
  const exec: ExecTransport = local ? new LocalTransport(machine) : new SshDevice(machine);
  const supervisor = build(machine, exec, local);

  return {
    machine,
    exec: exec.exec.bind(exec),
    supervisor,
  };
}

function build(machine: Machine, exec: ExecTransport, local: boolean): Device["supervisor"] {
  switch (machine.supervisor) {
    case "herdr-core":
      return new HerdrCoreSupervisor(new LocalTransport(machine), {
        on: local ? null : (machine.hcMachine ?? machine.label),
      });
    case "tmux":
      return new TmuxSupervisor(exec);
  }
}
