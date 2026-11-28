// Two small disclosure primitives shared by the transcript.
//
// `Collapsible` is a labelled row that animates open — reasoning traces, tool
// calls and subagent results all need the same one-line-until-asked shape.
//
// `ClampedText` is the long-content guard: it keeps the first ~12 lines visible
// and offers a `show more` toggle. The clamp is a max-height on the wrapper
// rather than a slice of the string, because slicing markdown splits code
// fences and tables into invalid fragments.
import { ChevronRight } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { type ReactNode, useState } from 'react';
import { cn } from '../lib/utils';

const SPRING_DEFAULT = { bounce: 0.1, duration: 0.25, type: 'spring' as const };
const EASE_OUT = [0.23, 1, 0.32, 1] as const;

/** ~12 lines at a 1.5rem line box — the "keep the first 12 lines" rule. */
const CLAMP_CLASS = 'max-h-72';
/** An item past either bound collapses behind `show more`. */
const LONG_CHARS = 1_400;
const LONG_LINES = 24;

export function isLongText(text: string): boolean {
  return text.length > LONG_CHARS || text.split('\n').length > LONG_LINES;
}

export interface CollapsibleProps {
  children: ReactNode;
  className?: string;
  defaultOpen?: boolean;
  /** Row content, to the right of the chevron. */
  label: ReactNode;
  /**
   * Controlled open state. Omit for the ordinary, self-managed disclosure.
   *
   * A caller that reads something *because* the row was opened (a closed
   * session's model, for one) has to own this: mounting the body is not enough,
   * because the row's own meta is drawn outside it.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * Classes for the row itself, not the wrapper.
   *
   * Transcript traces are dense on purpose; a list of them is held to the house
   * row height (`min-h-9`), and that is a property of the button.
   */
  rowClassName?: string;
  /** Right-aligned metadata: duration, error marker, spinner. */
  trailing?: ReactNode;
}

/**
 * A labelled disclosure, closed unless asked.
 *
 * The chevron and the body are the only moving parts; the row itself is a plain
 * button so keyboard and touch behave the way they look.
 */
export default function Collapsible({
  children,
  className,
  defaultOpen = false,
  label,
  onOpenChange,
  open: controlledOpen,
  rowClassName,
  trailing,
}: CollapsibleProps) {
  const reduce = useReducedMotion();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  return (
    <div className={cn('w-full overflow-hidden', className)}>
      <button
        aria-expanded={open}
        className={cn(
          'flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-accent/60',
          rowClassName,
        )}
        onClick={() => setOpen(!open)}
        type="button"
      >
        <motion.span
          animate={{ rotate: open ? 90 : 0 }}
          className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
          transition={reduce ? { duration: 0 } : SPRING_DEFAULT}
        >
          <ChevronRight aria-hidden="true" size={13} />
        </motion.span>

        <span className="min-w-0 flex-1">{label}</span>

        {trailing}
      </button>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            animate={{ height: 'auto', opacity: 1 }}
            className="overflow-hidden"
            exit={
              reduce
                ? { opacity: 0, transition: { duration: 0 } }
                : { height: 0, opacity: 0 }
            }
            initial={
              reduce
                ? { height: 'auto', opacity: 1 }
                : { height: 0, opacity: 0 }
            }
            transition={
              reduce
                ? { duration: 0 }
                : {
                    height: SPRING_DEFAULT,
                    opacity: { duration: 0.18, ease: EASE_OUT },
                  }
            }
          >
            {children}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export interface ClampedTextProps {
  children: ReactNode;
  className?: string;
  /** The raw text, measured to decide whether a clamp is needed. */
  text: string;
}

/** Clamp a long block to ~12 lines, with a `show more` / `show less` toggle. */
export function ClampedText({ children, className, text }: ClampedTextProps) {
  const [open, setOpen] = useState(false);

  if (!isLongText(text)) {
    return <div className={className}>{children}</div>;
  }

  return (
    <div className={className}>
      <div className={cn(!open && `${CLAMP_CLASS} overflow-hidden`)}>{children}</div>
      <button
        className="mt-1 cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        {open ? 'show less' : 'show more'}
      </button>
    </div>
  );
}
