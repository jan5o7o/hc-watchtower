// Is this machine answering? — one dot, after the name it is about.
//
// The colour dot *in front* of the name (`MachineDot`) is identity (which
// machine); this one is state (is it there). A badge a person reads to find out
// where a project lives should not leave them guessing whether that machine will
// take a session, and the two facts are answers to two different questions, so
// they are two marks. Both surfaces that name a project's machines — the projects
// index and the project page's header — draw this same component, so they cannot
// say different things about one machine.
//
// Green while it answers, red while it does not, grey until the fleet read lands:
// a read that has not arrived is neither, and accusing a machine of being down
// before the answer is in is the one claim this must never make (`machineOptionLabel`
// holds the same rule for the pickers). A machine the fleet read never mentions —
// after it has landed — is red rather than absent, because silence from a read
// that arrived is an answer: nothing answered.
//
// Colour alone is not the answer, so the dot carries `role`/`aria-label` (the
// shape the rail's running-session dot uses) and reads as words to a screen
// reader and to an eye that cannot tell red from green.
import { MACHINE_STATUS_DOT, machineStatus, type Reachability } from '../lib/machineStatus';
import { cn } from '../lib/utils';

export default function MachineStatusDot({
  machineId,
  liveness,
  label,
}: {
  /** The id the badge is labelled with — either vocabulary; the map answers both. */
  machineId: string | null;
  /** The landed fleet read, `null` until it arrives; see `livenessByKey`. */
  liveness: Reachability | null;
  label: string;
}) {
  // One rule, three answers, and `null` for a badge with no machine key at all —
  // see `lib/machineStatus.ts`.
  const state = machineStatus(machineId, liveness);
  if (!state) return null;
  return (
    <span
      role="img"
      aria-label={`machine ${state}`}
      title={`${label} · ${state}`}
      data-machine-status={state}
      className={cn('dot', MACHINE_STATUS_DOT[state])}
    />
  );
}
