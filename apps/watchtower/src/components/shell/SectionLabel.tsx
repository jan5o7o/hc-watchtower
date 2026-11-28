import type { ReactNode } from 'react';

/** Mono caps group label, 28 px tall — the sidebar's only typographic separator.
 *
 *  `trailing` is a control at the row's right end: the rail puts the hide-the-rail
 *  button on the `workspace` row, because that row is the top of the column it
 *  collapses and the button is about the column, not about any section in it.
 */
export function SectionLabel({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
  return (
    <div className="flex h-7 items-center gap-1 px-2">
      <span className="font-mono text-[0.6875rem] uppercase leading-none tracking-wide text-muted-foreground">
        {children}
      </span>
      {trailing ? <span className="ml-auto flex shrink-0 items-center">{trailing}</span> : null}
    </div>
  );
}
