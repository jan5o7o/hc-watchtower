// Reading a pi session's transcript.
//
// The pi integration reports the session's JSONL path, and that file — not the
// terminal, and not a pane read — is the honest source: one entry per completed
// message, no paint artefacts, no TUI chrome.
//
// Two access paths, because the file is on the machine that runs the agent:
//   * local machine  -> read the file directly
//   * remote machine -> `ssh <target> tail -n <limit> <path>`, the same ssh the
//     socket forwards already use. Nothing needs installing on the remote.
//
// `tail -n` (not `tail -c`) keeps every line intact, so parsing cannot be
// corrupted by a truncated JSON object.
import { listMachines, type MachineRow, isLocalMachine } from '../db';

export interface ToolUse {
  id: string;
  name: string;
  /** Arguments as pi recorded them, stringified for display. */
  input: string;
  result: string | null;
  resultTruncated: boolean;
  isError: boolean;
  durationMs: number | null;
}

export type TranscriptItem =
  | { kind: 'user'; id: string; text: string; at: number | null }
  | {
      kind: 'assistant';
      id: string;
      text: string;
      reasoning: string | null;
      reasoningTruncated: boolean;
      tools: ToolUse[];
      at: number | null;
    }
  | { kind: 'other'; id: string; label: string; text: string; at: number | null };

export interface TranscriptMeta {
  /** From the last `model_change` entry. A later `/model` switch is not recorded
   *  here — read the pane footer for the live value. */
  model: { provider: string | null; modelId: string | null } | null;
  thinkingLevel: string | null;
  cwd: string | null;
}

export interface TranscriptOk {
  ok: true;
  items: TranscriptItem[];
  meta: TranscriptMeta;
  source: 'jsonl';
  bytes: number;
}
export interface TranscriptErr {
  ok: false;
  error: string;
  /**
   * True when the session is known but its file does not exist yet.
   *
   * pi reports a session path at startup but only writes the JSONL on the first
   * message, so "declared but not yet written" is the normal state of a fresh
   * session — not a failure, and the UI must not present it as one.
   */
  missing?: boolean;
  fallbackText?: string;
}
export type TranscriptResult = TranscriptOk | TranscriptErr;

/** Tool results can be enormous (a whole file, a test log). Cap and flag them. */
const RESULT_CAP = 4_000;
const REASONING_CAP = 8_000;

/**
 * hc can wrap a message it delivers on behalf of another process:
 *
 *   <hc from="server/ppid:1645299">hello from the chat ui</hc>
 *
 * That is provenance for an agent, not something a person typed, and rendering
 * it verbatim both looks broken and breaks the UI's own echo matching (the
 * optimistic bubble never clears, because its text is no longer a prefix).
 * The wrapper is stripped here, once, so every client reads the same message.
 */
const HC_NOTE = /^<hc\b[^>]*>([\s\S]*)<\/hc>$/;

export function stripHcNote(text: string): string {
  const match = HC_NOTE.exec(text.trim());
  return match?.[1]?.trim() || text;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    })
    .join('\n')
    .trim();
}

function cap(value: string, limit: number): { text: string; truncated: boolean } {
  if (value.length <= limit) return { text: value, truncated: false };
  return { text: `${value.slice(0, limit)}\n…`, truncated: true };
}

/**
 * Turns pi's entry stream into renderable turns.
 *
 * pi writes one entry per content part, so a single reply becomes several
 * consecutive `assistant` entries (text, thinking, tool calls) followed by
 * `toolResult` entries that reference the call by id. Rendering that verbatim
 * would produce dozens of fragments per turn, so consecutive assistant entries
 * are merged and their results folded in by id.
 */
export function parseTranscript(jsonl: string): { items: TranscriptItem[]; meta: TranscriptMeta } {
  const items: TranscriptItem[] = [];
  const meta: TranscriptMeta = { model: null, thinkingLevel: null, cwd: null };
  const toolIndex = new Map<string, ToolUse>();
  let open: Extract<TranscriptItem, { kind: 'assistant' }> | null = null;
  let counter = 0;

  const flush = () => {
    if (!open) return;
    if (open.text || open.reasoning || open.tools.length > 0) items.push(open);
    open = null;
  };

  for (const rawLine of jsonl.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // a half-written last line is expected while pi is appending
    }

    const type = entry.type;
    const at = typeof entry.timestamp === 'number' ? entry.timestamp : null;

    if (type === 'session') {
      meta.cwd = typeof entry.cwd === 'string' ? entry.cwd : null;
      continue;
    }
    if (type === 'model_change') {
      meta.model = {
        provider: typeof entry.provider === 'string' ? entry.provider : null,
        modelId: typeof entry.modelId === 'string' ? entry.modelId : null,
      };
      continue;
    }
    if (type === 'thinking_level_change') {
      meta.thinkingLevel = typeof entry.thinkingLevel === 'string' ? entry.thinkingLevel : null;
      continue;
    }
    if (type === 'custom_message') {
      flush();
      const text = typeof entry.content === 'string' ? entry.content : '';
      if (text.trim()) {
        items.push({
          kind: 'other',
          // A `~` id says "the parser made this up": `proposalSourceOf` in
          // `server/board.ts` refuses one as an identity, because the counter can
          // name a different message two reads later.
          id: `~custom-${counter++}`,
          label: typeof entry.customType === 'string' ? entry.customType : 'custom',
          text: cap(text, RESULT_CAP).text,
          at,
        });
      }
      continue;
    }
    if (type !== 'message') continue;

    const message = entry.message as Record<string, unknown> | undefined;
    if (!message) continue;
    const role = message.role;
    const id = typeof entry.id === 'string' ? entry.id : `~e${counter++}`;

    if (role === 'user') {
      flush();
      const text = stripHcNote(textOf(message.content));
      if (text) items.push({ kind: 'user', id, text, at });
      continue;
    }

    if (role === 'assistant') {
      if (!open) {
        open = { kind: 'assistant', id, text: '', reasoning: null, reasoningTruncated: false, tools: [], at };
      }
      const parts = Array.isArray(message.content) ? message.content : [message.content];
      for (const part of parts) {
        if (part === null || typeof part !== 'object') {
          if (typeof part === 'string' && part.trim()) open.text += (open.text ? '\n' : '') + part;
          continue;
        }
        const p = part as Record<string, unknown>;
        if (p.type === 'text' && typeof p.text === 'string') {
          open.text += (open.text ? '\n' : '') + p.text;
        } else if (p.type === 'thinking' && typeof p.thinking === 'string') {
          const capped = cap(p.thinking, REASONING_CAP);
          open.reasoning = (open.reasoning ? `${open.reasoning}\n\n` : '') + capped.text;
          open.reasoningTruncated = open.reasoningTruncated || capped.truncated;
        } else if (p.type === 'toolCall' && typeof p.name === 'string') {
          const callId = typeof p.id === 'string' ? p.id : `tool-${counter++}`;
          const tool: ToolUse = {
            id: callId,
            name: p.name,
            input: p.arguments === undefined ? '' : JSON.stringify(p.arguments, null, 1),
            result: null,
            resultTruncated: false,
            isError: false,
            durationMs: null,
          };
          open.tools.push(tool);
          toolIndex.set(callId, tool);
        }
      }
      continue;
    }

    if (role === 'toolResult') {
      const callId = typeof message.toolCallId === 'string' ? message.toolCallId : '';
      const tool = toolIndex.get(callId);
      if (tool) {
        const capped = cap(textOf(message.content), RESULT_CAP);
        tool.result = capped.text;
        tool.resultTruncated = capped.truncated;
        tool.isError = message.isError === true;
        tool.durationMs = typeof message.durationMs === 'number' ? message.durationMs : null;
      }
      continue;
    }

    // system and anything unrecognised: keep the text, but do not open a turn
    flush();
    const text = textOf(message.content);
    if (text && role !== 'system') {
      items.push({ kind: 'other', id, label: String(role ?? 'other'), text: cap(text, RESULT_CAP).text, at });
    }
  }

  flush();
  return { items, meta };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

async function capture(command: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const proc = Bun.spawn(command, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { ok: code === 0, out, err: err.trim() };
}

/**
 * Reads the last `limit` transcript entries for a session.
 *
 * Deliberately tolerant: a missing file, a machine without ssh, or a path that
 * moved all produce an error the caller can show, and the caller can fall back
 * to a terminal read rather than pretending the transcript is empty.
 */
export async function readTranscript(
  machine: MachineRow,
  sessionPath: string,
  limit = 200,
): Promise<TranscriptResult> {
  if (!sessionPath) return { ok: false, error: 'session has no transcript path yet' };

  let raw = '';
  let bytes = 0;
  try {
    if (isLocalMachine(machine)) {
      const file = Bun.file(sessionPath);
      if (!(await file.exists())) {
        return { ok: false, missing: true, error: `no transcript at ${sessionPath} yet` };
      }
      const whole = await file.text();
      const lines = whole.split('\n');
      raw = lines.slice(Math.max(0, lines.length - limit - 1)).join('\n');
      bytes = whole.length;
    } else {
      if (!machine.target) return { ok: false, error: 'machine has no ssh target' };
      const result = await capture([
        'ssh',
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=10',
        machine.target,
        `tail -n ${limit} ${shellQuote(sessionPath)}`,
      ]);
      if (!result.ok) {
        const missing = /No such file|not found|cannot open/i.test(result.err);
        return {
          ok: false,
          missing,
          error: missing
            ? `pi has not written a transcript at ${sessionPath} yet`
            : result.err || `ssh failed reading ${sessionPath}`,
        };
      }
      raw = result.out;
      bytes = raw.length;
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const parsed = parseTranscript(raw);
  if (parsed.items.length === 0) {
    return { ok: false, error: 'transcript had no readable messages', fallbackText: raw.slice(-2000) };
  }
  return { ok: true, items: parsed.items, meta: parsed.meta, source: 'jsonl', bytes };
}

/**
 * The model a transcript started on, read from its head instead of its tail.
 *
 * `readTranscript` tails the file, which is right for messages and wrong for the
 * model: pi writes `model_change` as the second line, so a long session's last
 * 200 entries never contain it. This reads the first few lines only (a session
 * JSONL can be megabytes), and returns the same shape the transcript's `meta`
 * carries. A later `/model` switch is still only visible in the pane footer.
 */
export async function readTranscriptModel(
  machine: MachineRow,
  sessionPath: string,
): Promise<TranscriptMeta['model']> {
  if (!sessionPath) return null;
  try {
    let raw = '';
    if (isLocalMachine(machine)) {
      const file = Bun.file(sessionPath);
      if (!(await file.exists())) return null;
      // Enough for the session header and the model_change line, which sit at
      // the top — never the whole file.
      raw = await file.slice(0, 16_384).text();
    } else {
      if (!machine.target) return null;
      const result = await capture([
        'ssh',
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=10',
        machine.target,
        `head -n 8 ${shellQuote(sessionPath)}`,
      ]);
      if (!result.ok) return null;
      raw = result.out;
    }
    return parseTranscript(raw).meta.model;
  } catch {
    return null;
  }
}

/** Terminal fallback, for when the JSONL cannot be read. */
export function machineById(id: string): MachineRow | undefined {
  return listMachines().find((m) => m.id === id);
}
