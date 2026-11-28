// The slash-command palette.
//
// Rendered above the composer rather than inside it: the composer is a vendored
// smoothui component, and the palette only needs to sit next to it.
//
// Keyboard handling is split, because the composer owns Enter — it submits on
// Enter internally, and a wrapper cannot preempt a child's handler. So Enter is
// resolved in the submit handler, and only the keys the composer ignores (arrows,
// Escape, Tab) are handled here.
import { useEffect, useRef } from 'react';
import { ChevronRight, Terminal } from 'lucide-react';
import type { SlashCommand } from '../lib/commands';
import { cn } from '../lib/utils';

export interface CommandPaletteProps {
  commands: SlashCommand[];
  index: number;
  onIndexChange: (index: number) => void;
  onPick: (command: SlashCommand) => void;
}

export default function CommandPalette({ commands, index, onIndexChange, onPick }: CommandPaletteProps) {
  const listRef = useRef<HTMLUListElement | null>(null);

  // Keep the highlighted row in view when arrowing past the visible window.
  useEffect(() => {
    const row = listRef.current?.children[index] as HTMLElement | undefined;
    row?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  if (commands.length === 0) return null;

  return (
    <div className="absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-lg border border-border bg-popover shadow-lg">
      <div className="flex items-center gap-1.5 border-b border-border px-2.5 py-1.5 text-[0.625rem] text-muted-foreground">
        <Terminal className="h-3 w-3" />
        <span>commands</span>
        <span className="ml-auto normal-case tracking-normal">↑↓ choose · enter run · esc dismiss</span>
      </div>

      <ul ref={listRef} className="max-h-56 overflow-y-auto py-1">
        {commands.map((command, position) => (
          // The row is inert and only the command name is tappable, so a touch
          // that starts elsewhere scrolls the palette instead of picking whatever
          // it landed on.
          <li
            key={`${command.layer}:${command.name}:${command.args ?? ''}`}
            className={cn('flex min-h-10 items-center gap-2 px-1', position === index ? 'bg-accent text-accent-foreground' : '')}
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(command)}
              className="shrink-0 rounded px-1.5 py-1 font-mono text-xs"
            >
              /{command.name}
            </button>
            {command.args ? (
              <span className="pointer-events-none shrink-0 font-mono text-[0.625rem] text-muted-foreground">{command.args}</span>
            ) : null}
            <span className="pointer-events-none min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {command.summary}
            </span>
            <span
              className={cn(
                'pointer-events-none shrink-0 rounded border px-1 py-px text-[0.625rem]',
                command.layer === 'app' ? 'border-success/40 text-success' : 'border-border text-muted-foreground',
              )}
            >
              {command.layer}
            </span>
            {position === index ? <ChevronRight className="pointer-events-none h-3 w-3 shrink-0 opacity-60" /> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
