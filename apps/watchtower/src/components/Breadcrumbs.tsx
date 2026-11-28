// A drill-back trail: Projects / Neo-dev / Sessions / ui-flow-check-13c8
//
// Every crumb but the last is a link, because the point of the trail is going
// back up it — that is also what makes the flat URL scheme legible ("where am
// I, and what is one level up").
//
// When `to` is provided the crumb renders as a TanStack Router Link (real <a>,
// keyboard- and middle-click-openable). When `onClick` is provided instead it
// falls back to a <button> for imperative navigation.
import { Link } from '@tanstack/react-router';
import { cn } from '../lib/utils';

export interface Crumb {
  label: string;
  /** Route path for a real <a> element (preferred). */
  to?: string;
  /** Path params when `to` is a parameterized route. */
  params?: Record<string, string>;
  /** Search params. */
  search?: Record<string, string>;
  /** Absent on the current page: the last crumb is a label, not a control. */
  onClick?: () => void;
}

export default function Breadcrumbs({ items, className }: { items: Crumb[]; className?: string }) {
  return (
    <nav
      aria-label="breadcrumb"
      className={cn('flex min-w-0 items-center gap-1 overflow-hidden px-3 py-1.5', className)}
    >
      {items.map((item, index) => {
        const last = index === items.length - 1;
        return (
          <span key={`${item.label}-${index}`} className="flex min-w-0 items-center gap-1">
            {index > 0 ? (
              <span aria-hidden="true" className="shrink-0 text-[0.625rem] text-muted-foreground/60">
                /
              </span>
            ) : null}
            {!last && item.to ? (
              <Link
                to={item.to as any}
                params={item.params as any}
                search={item.search as any}
                className="min-w-0 truncate rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {item.label}
              </Link>
            ) : !last && item.onClick ? (
              <button
                type="button"
                onClick={item.onClick}
                className="min-w-0 truncate rounded px-1 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {item.label}
              </button>
            ) : (
              <span
                aria-current={last ? 'page' : undefined}
                className={
                  last
                    ? 'min-w-0 truncate px-1 text-xs font-medium text-foreground'
                    : 'min-w-0 truncate px-1 text-xs text-muted-foreground'
                }
              >
                {item.label}
              </span>
            )}
          </span>
        );
      })}
    </nav>
  );
}
