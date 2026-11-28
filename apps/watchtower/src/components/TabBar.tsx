// One tab row for the whole app.
//
// A tab bar is a view of *one page*, not a place: the same control, the same
// 36 px row and the same 2 px underline wherever a page offers a choice of
// views. This was four copies of the same class string — the projects index
// (`StatusTabs`), the sessions index and the project page — plus a vendored
// `AnimatedTabs` in the chat, whose segment group sat 4 px taller inside an 8 px
// padded wrapper. Measured on prod before this file existed:
//
//   projects / project / sessions   bar 36 px, tabs 36 px
//   session chat (4 views)          bar 40 px, inside `px-3 py-1` → 48 px
//
// The buttons were all 36 px; the *rows* were not, and the chat is the one panel
// where 12 px of chrome is 12 px of transcript. Geometry therefore lives here
// and nowhere else.
//
// A caller may render its own element because the project page's tabs are router
// links and the indexes' are buttons — `render` hands back the attributes the
// element must carry, so both get the same box and neither can forget
// `role="tab"`.
//
// The one tab bar that is not this: the **model picker's** provider selector
// inside its sheet (`SessionChat`, vendored `AnimatedTabs`, `pill` variant). It
// is a filter over a list inside a dialog rather than a view of the page, it is
// vendored and not restyled, and its buttons are already 36 px tall.
import type { LucideIcon } from 'lucide-react';
import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { cn } from '../lib/utils';

/**
 * The row: equal gaps, one hairline under it, sideways scroll instead of wrap.
 * `overflow-y-hidden` is load-bearing — with `overflow-x: auto` and no value it
 * computes to `auto` too, and the `-mb-px` underline gives the bar a vertical
 * scrollbar (measured on the project page's bar).
 */
export const TAB_BAR = 'flex items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-border';

/** One tab: 36 px, a 12 px icon, a mono count, one underline when selected. */
export function tabClass(selected: boolean): string {
  return cn(
    'relative -mb-px inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-t-md px-2.5 text-xs transition-colors',
    selected
      ? 'border-b-2 border-foreground font-medium text-foreground'
      : 'text-muted-foreground hover:text-foreground',
  );
}

/** The icon size every tab uses, so a bar cannot be 12 px in one place and 14 in another. */
export const TAB_ICON_SIZE = 12;

export interface TabItem {
  id: string;
  label: ReactNode;
  icon?: LucideIcon;
  /**
   * How many rows the tab holds. `null`/absent while the read is in flight or
   * when the answer is zero: a `0` is a claim about the world, and this is the
   * wrong screen to make it on.
   */
  count?: number | null;
  /** The hover sentence — what this tab holds, in the words of the thing it holds. */
  title?: string;
}

export interface TabRender<T> {
  /** Everything the element must carry. Spread it and the box is this file's. */
  attrs: {
    role: 'tab';
    'aria-selected': boolean;
    title?: string;
    className: string;
  };
  item: T;
  selected: boolean;
  /** Icon, label and count, already ordered and styled. */
  children: ReactNode;
}

export interface TabBarProps<T extends TabItem> {
  /** What the row names, e.g. "which projects" — the tablist's own label. */
  label: string;
  items: readonly T[];
  value: string;
  onChange?: (id: string) => void;
  /** Spacing for this placement (`mt-3` above a page body, `mb-3` below a header). */
  className?: string;
  /** Render the tab itself, e.g. a router `<Link>` that keeps the query string. */
  render?: (tab: TabRender<T>) => ReactNode;
}

export default function TabBar<T extends TabItem>({
  label,
  items,
  value,
  onChange,
  className,
  render,
}: TabBarProps<T>) {
  const row = useRef<HTMLDivElement | null>(null);

  // The row scrolls sideways, so a tab at its end can open off-screen — the
  // project page's `Workspaces` is the fifth of five, and on a phone the page
  // arrived with its own selected tab cut off. Bring the selected tab into view
  // when the row cannot show it, and only then: a bar that fits must not move.
  // `scrollLeft` rather than `scrollIntoView`, because that can scroll the page
  // under the reader as well as the row.
  useEffect(() => {
    const element = row.current;
    if (!element || element.scrollWidth <= element.clientWidth) return;
    const selected = element.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!selected) return;
    const rowRect = element.getBoundingClientRect();
    const tabRect = selected.getBoundingClientRect();
    if (tabRect.left >= rowRect.left && tabRect.right <= rowRect.right) return;
    element.scrollLeft += tabRect.left - rowRect.left - 8;
  }, [value, items.length]);

  return (
    <div role="tablist" aria-label={label} className={cn(TAB_BAR, className)} ref={row}>
      {items.map((item) => {
        const selected = item.id === value;
        const Icon = item.icon;
        const children = (
          <>
            {Icon ? <Icon aria-hidden="true" size={TAB_ICON_SIZE} className="shrink-0" /> : null}
            {item.label}
            {typeof item.count === 'number' ? (
              <span className="font-mono text-[0.625rem] font-normal text-muted-foreground">{item.count}</span>
            ) : null}
          </>
        );
        const attrs = {
          role: 'tab' as const,
          'aria-selected': selected,
          ...(item.title ? { title: item.title } : {}),
          className: tabClass(selected),
        };
        if (render) {
          return <Fragment key={item.id}>{render({ attrs, item, selected, children })}</Fragment>;
        }
        return (
          <button key={item.id} type="button" {...attrs} onClick={() => onChange?.(item.id)}>
            {children}
          </button>
        );
      })}
    </div>
  );
}
