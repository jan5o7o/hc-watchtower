// A content page's main header: its own name, one line of facts, its actions.
//
// The site-wide header above it already says *where* you are (the breadcrumb
// trail), so this one no longer carries a trail or the navigation trigger — it
// is the page speaking about itself: the title, the counts under it, and the
// buttons that act on it. That is also why it keeps existing at all: those
// differ per page, and they scroll with the page they belong to.
//
// Phones: the header stacks — the title block gets its own full-width row and
// the actions wrap onto the line below, so a long title is never squished
// against the right-hand buttons. From `sm` up the two share a row.
//
// `sameRow` is the exception, and it exists for one shape of actions: a page
// whose phone-width actions are a single 36 px ⋯ (below `lg` the project and
// sessions indexes collapse their labelled pair into one menu). A line given to
// that ⋯ is a line taken from the list, and the project page's own heading is
// already one row at every width — so those pages ask for the same thing here
// rather than growing a second header.
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';

export function PageHeader({
  title,
  subtitle,
  children,
  rightClassName,
  className,
  sameRow,
}: {
  /** The page's own name, capitalized ('Projects'). */
  title: string;
  /** One line under the title — the page's own facts, never the machine scope. */
  subtitle?: ReactNode;
  /** The page's own actions, on the right, level with the title. */
  children?: ReactNode;
  rightClassName?: string;
  className?: string;
  /** Keep the actions on the title's row at every width. Only for pages whose
   *  phone-width actions are one ⋯ (see the note above). */
  sameRow?: boolean;
}) {
  return (
    <header
      className={cn(
        'mb-3 flex min-w-0 items-start gap-3',
        sameRow ? 'flex-row justify-between' : 'flex-col sm:flex-row sm:justify-between',
        className,
      )}
    >
      <div className={cn('min-w-0', sameRow ? 'flex-1' : 'w-full sm:w-auto sm:flex-1')}>
        <h1 className="truncate text-lg font-medium leading-tight">{title}</h1>
        {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p> : null}
      </div>
      {children ? (
        <div className={cn('ml-auto shrink-0', !sameRow && 'sm:ml-0', rightClassName)}>{children}</div>
      ) : null}
    </header>
  );
}
