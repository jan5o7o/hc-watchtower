// A machine's colour dot — the same mark on the machines page and on a project,
// so one colour means one machine everywhere it is drawn.
//
// The dot is decoration with a name, not a control: `aria-hidden`, because every
// place it appears either has the machine's name beside it (the machine card) or
// says the machine in words elsewhere on the row (a project's chips). The
// `title` is for a pointer, which is the one reader that has nowhere else to
// look.
//
// `color` is nullable on purpose: a project whose default space names a machine
// this gateway cannot see draws nothing, because a colour invented for it would
// claim the machine exists. Nothing here picks a fallback tint.
import { cn } from '../lib/utils';

export default function MachineDot({
  color,
  label,
  className,
}: {
  /** An `oklch(…)` string from `lib/machineColor.ts`, or null for "not this fleet". */
  color: string | null;
  /** The machine's own name, for the hover line. */
  label: string;
  className?: string;
}) {
  if (!color) return null;
  return (
    <span
      aria-hidden="true"
      className={cn('dot', className)}
      data-machine-dot={label}
      style={{ backgroundColor: color }}
      title={`machine · ${label}`}
    />
  );
}
