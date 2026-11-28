// A two-pane split with a draggable divider.
//
// Used where a list sits beside the content the reader came for: the fleet tree
// beside the detail panel, the file tree beside the file preview. How much room
// each side gets is the reader's preference — a workspace with long names wants a
// wide tree, a transcript wants a wide panel — so the seam is draggable, and the
// choice is remembered per split.
//
// Four decisions worth knowing:
//
//   1. **Percentages, not pixels.** The split survives a rotation, a window
//      resize and a move between phone / tablet / desktop without a second set of
//      numbers per device class.
//   2. **The size rides in a CSS custom property** (`--split`) and the *class*
//      carries the breakpoint (`sm:basis-[var(--split)]`). An inline width could not be
//      media-queried, and in a stacked column `flex-basis` means height — so the
//      percentage must apply only where the panes are actually side by side.
//   3. **The divider is a real separator**: `role="separator"`, focusable, arrow
//      keys to nudge, Home/End for the extremes, double-click to reset. A drag-only
//      control is unreachable by keyboard.
//   4. **`touch-none` on the handle**, or dragging on a phone scrolls the page
//      instead of moving the seam.
import { useCallback, useEffect, useRef, useState, Children, type ReactNode } from 'react';
import { cn } from '../lib/utils';

const STORAGE_PREFIX = 'watchtower:split:';

function readStored(id: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${id}`);
    const value = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(id: string, value: number): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${id}`, String(Math.round(value * 10) / 10));
  } catch {
    /* private mode, or storage off: the split still works for this session */
  }
}

export interface SplitPaneProps {
  /** Names this split's remembered width. Keep it stable; it is a storage key. */
  id: string;
  children: [ReactNode, ReactNode];
  /** First pane's share, as a percentage. */
  defaultSize?: number;
  min?: number;
  max?: number;
  /** Breakpoint below which the panes stack and the divider disappears. Omit for a row at every width. */
  stackBelow?: 'sm' | 'md' | 'lg' | null;
  label?: string;
  className?: string;
}

export default function SplitPane({
  id,
  children,
  defaultSize = 40,
  min = 20,
  max = 75,
  stackBelow = 'sm',
  label = 'resize panel',
  className,
}: SplitPaneProps) {
  // `toArray` drops null/undefined, so a pane that renders nothing simply leaves
  // one child — indexing rather than destructuring keeps that harmless.
  const panes = Children.toArray(children);
  const container = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState(() => readStored(id, defaultSize));
  const [dragging, setDragging] = useState(false);

  const clamp = useCallback((value: number) => Math.min(max, Math.max(min, value)), [min, max]);

  // The stored value is clamped on read as well as on write: the bounds may have
  // changed since it was saved (a narrower phone, a smaller drawer).
  useEffect(() => {
    setSize((current) => clamp(current));
  }, [clamp]);

  useEffect(() => {
    if (!dragging) return;
    const previousCursor = document.body.style.cursor;
    const previousSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelect;
    };
  }, [dragging]);

  const commit = useCallback(
    (next: number) => {
      const value = clamp(next);
      setSize(value);
      writeStored(id, value);
    },
    [clamp, id],
  );

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // Capture, so a fast drag that leaves the 12px handle keeps moving the seam.
    // Never fatal if it fails (a released pointer, a synthetic event): the drag
    // still works, it just stops following without capture.
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* no capture available; the drag continues without it */
    }
    setDragging(true);
    event.preventDefault();
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const rect = container.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    // `event.clientX` is in layout pixels already, so no scale correction is needed.
    setSize(clamp(((event.clientX - rect.left) / rect.width) * 100));
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* nothing captured */
    }
    const rect = container.current?.getBoundingClientRect();
    if (rect && rect.width > 0) {
      commit(((event.clientX - rect.left) / rect.width) * 100);
    } else {
      writeStored(id, size);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 10 : 2;
    if (event.key === 'ArrowLeft') commit(size - step);
    else if (event.key === 'ArrowRight') commit(size + step);
    else if (event.key === 'Home') commit(min);
    else if (event.key === 'End') commit(max);
    else return;
    event.preventDefault();
  };

  // Class names must appear as *literals* in this file: Tailwind scans source text,
  // and a name assembled by interpolation (`${bp}:basis-[var(--split)]`) is never seen,
  // so it is never generated. These maps exist for that reason, not for tidiness.
  const STACK = {
    sm: 'sm:flex-row sm:items-stretch sm:gap-0',
    md: 'md:flex-row md:items-stretch md:gap-0',
    lg: 'lg:flex-row lg:items-stretch lg:gap-0',
  } as const;
  const WIDE = { sm: 'sm:block', md: 'md:block', lg: 'lg:block' } as const;
  const FIRST_WIDTH = {
    sm: 'sm:basis-[var(--split)] sm:shrink-0',
    md: 'md:basis-[var(--split)] md:shrink-0',
    lg: 'lg:basis-[var(--split)] lg:shrink-0',
  } as const;

  const stack = stackBelow ? STACK[stackBelow] : '';
  // With no stacking breakpoint the row is the *base* state, not a breakpoint
  // override: a `flex-col` base would leave the percentage applying to height,
  // which is how the drawer's tree and preview ended up stacked on top of each
  // other while the seam still looked draggable.
  // `items-stretch`, not `items-start`: the separator is an empty `py-1` box, so
  // under `items-start` the box shrank to its own content — measured 12 wide by
  // EIGHT tall, with the 1px seam spanning those 8px. The classes were right and
  // the drag target was 8px, which is the same failure the file drawer once had:
  // a correct child inside a collapsed box.
  //
  // Order matters, and it is why `className` sits *between* the two: `cn` is
  // clsx + tailwind-merge, which resolves a conflict last-wins, so whatever comes
  // after `className` cannot be overridden by a caller. The alignment is what the
  // seam's height depends on, so it goes last; spacing stays overridable (the
  // file drawer asks for `gap-2` on purpose). The bug this prevents: FleetView
  // passed `sm:items-start`, which silently beat the component's own default and
  // put the handle back to 8px with every class in the component still correct.
  const containerClass = stackBelow
    ? cn('flex min-w-0 flex-col gap-3', className, stack)
    : cn('flex min-w-0 flex-row gap-3', className, 'items-stretch');
  const firstClass = stackBelow
    ? cn('min-w-0', FIRST_WIDTH[stackBelow])
    : 'min-w-0 basis-[var(--split)] shrink-0';
  const seamVisibility = stackBelow ? cn('hidden', WIDE[stackBelow]) : 'block';

  return (
    <div
      ref={container}
      className={containerClass}
      style={{ '--split': `${size}%` } as React.CSSProperties}
    >
      <div className={firstClass}>{panes[0]}</div>

      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={label}
        aria-valuenow={Math.round(size)}
        aria-valuemin={min}
        aria-valuemax={max}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => commit(defaultSize)}
        onKeyDown={onKeyDown}
        className={cn(
          // 12px hit area with a 1px seam, because a 1px drag target is unusable
          // with a finger; the seam colours in on hover, focus and drag.
          'group relative w-3 shrink-0 cursor-col-resize touch-none select-none py-1',
          seamVisibility,
          dragging && 'cursor-col-resize',
        )}
      >
        <span
          className={cn(
            'absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors',
            'group-hover:bg-ring group-focus-visible:bg-ring',
            dragging && 'bg-ring',
          )}
        />
      </div>

      <div className="min-w-0 flex-1">{panes[1]}</div>
    </div>
  );
}
