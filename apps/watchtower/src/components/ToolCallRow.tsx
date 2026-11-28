// One tool call inside an assistant turn: a compact line that expands into the
// arguments and the result.
//
// The gateway folds a call and its result together by id, so a row is
// self-contained. `result === null` is the one signal that the call is still
// running — pi has not written the matching `toolResult` entry yet.
import {
  AlertTriangle,
  Bot,
  FilePen,
  FileText,
  FolderSearch,
  Globe,
  Loader2,
  Search,
  Terminal,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import Collapsible, { ClampedText } from './Collapsible';
import type { ToolUse } from '../hooks/useTranscript';
import { cn } from '../lib/utils';

/**
 * pi tool names are not a fixed enum, so this is a best-effort pictogram and
 * everything unknown gets a generic wrench rather than no icon.
 */
const TOOL_ICONS: Record<string, LucideIcon> = {
  bash: Terminal,
  exec: Terminal,
  shell: Terminal,
  terminal: Terminal,
  read: FileText,
  cat: FileText,
  view: FileText,
  write: FilePen,
  create: FilePen,
  edit: FilePen,
  patch: FilePen,
  multiedit: FilePen,
  grep: Search,
  rg: Search,
  search: Search,
  glob: FolderSearch,
  find: FolderSearch,
  ls: FolderSearch,
  list: FolderSearch,
  fetch: Globe,
  webfetch: Globe,
  web_fetch: Globe,
  websearch: Globe,
  web_search: Globe,
  task: Bot,
  agent: Bot,
  subagent: Bot,
};

/** Fields worth one line, in the order that reads best for a coding agent. */
const SUMMARY_KEYS = [
  'command',
  'file_path',
  'path',
  'pattern',
  'url',
  'query',
  'prompt',
  'description',
  'notebook_path',
  'content',
  'old_str',
];

function firstLine(value: string): string {
  return (value.split('\n').find((line) => line.trim().length > 0) ?? '').trim();
}

/**
 * Picks the most telling field out of the recorded arguments so the collapsed
 * row says what the call actually does, not just its name.
 */
export function summarizeInput(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return firstLine(input);
  }

  if (typeof parsed === 'string') return firstLine(parsed);
  if (Array.isArray(parsed)) return firstLine(parsed.map(String).join(' '));
  if (!parsed || typeof parsed !== 'object') return firstLine(String(parsed));

  const record = parsed as Record<string, unknown>;
  for (const key of SUMMARY_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return firstLine(value);
    if (Array.isArray(value) && value.length > 0) return firstLine(value.map(String).join(' '));
  }
  // Nothing recognisable: show the first scalar key so the row is never blank.
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string' && value.trim()) return `${key}: ${firstLine(value)}`;
    if (typeof value === 'number' || typeof value === 'boolean') return `${key}: ${String(value)}`;
  }
  return Object.keys(record).join(', ');
}

/** Re-indent the recorded arguments for the expanded view. */
function prettyArgs(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return input;
  }
}

function formatDuration(ms: number | null): string | null {
  if (ms === null) return null;
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  return `${(ms / 1_000).toFixed(1)}s`;
}

export default function ToolCallRow({ tool, defaultOpen = false }: { tool: ToolUse; defaultOpen?: boolean }) {
  const Icon = TOOL_ICONS[tool.name.toLowerCase()] ?? Wrench;
  const summary = summarizeInput(tool.input);
  const duration = formatDuration(tool.durationMs);
  const running = tool.result === null;

  return (
    <Collapsible
      defaultOpen={defaultOpen}
      className={cn(
        'rounded-lg border',
        tool.isError
          ? 'border-destructive/50 bg-destructive/5'
          : 'border-border bg-background/40',
      )}
      label={
        <span className="flex min-w-0 items-center gap-2">
          <Icon
            className={cn(
              'size-3.5 shrink-0',
              tool.isError ? 'text-destructive' : 'text-muted-foreground',
            )}
          />
          <span className={cn('shrink-0 font-mono text-xs', tool.isError && 'text-destructive')}>
            {tool.name}
          </span>
          {summary ? (
            <span className="truncate font-mono text-xs text-muted-foreground">{summary}</span>
          ) : null}
        </span>
      }
      trailing={
        <span className="flex shrink-0 items-center gap-1.5 text-[0.625rem] text-muted-foreground">
          {tool.isError ? <AlertTriangle className="size-3 text-destructive" /> : null}
          {running ? <Loader2 className="size-3 animate-spin" /> : null}
          {tool.isError ? <span className="text-destructive">error</span> : null}
          {duration ? <span className="tabular-nums">{duration}</span> : null}
        </span>
      }
    >
      <div className="space-y-2 border-t border-border px-2.5 py-2">
        {tool.input.trim() ? (
          <section>
            <p className="mb-1 text-[0.625rem] text-muted-foreground">
              Arguments
            </p>
            <ClampedText text={tool.input}>
              <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-foreground">
                {prettyArgs(tool.input)}
              </pre>
            </ClampedText>
          </section>
        ) : null}

        <section>
          <p className="mb-1 text-[0.625rem] text-muted-foreground">
            Result{tool.resultTruncated ? ' · truncated' : ''}
          </p>
          {running ? (
            <p className="font-mono text-xs text-muted-foreground">running…</p>
          ) : (
            <>
              <ClampedText text={tool.result ?? ''}>
                <pre
                  className={cn(
                    'overflow-x-auto font-mono text-xs leading-relaxed',
                    tool.isError ? 'text-destructive' : 'text-foreground',
                  )}
                >
                  {tool.result}
                </pre>
              </ClampedText>
              {tool.resultTruncated ? (
                <p className="mt-1 text-[0.625rem] text-muted-foreground">
                  output was truncated by the gateway
                </p>
              ) : null}
            </>
          )}
        </section>
      </div>
    </Collapsible>
  );
}
