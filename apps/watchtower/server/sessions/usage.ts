// What a run cost: the model, the tokens and the money pi estimated.
//
// The source is pi's own session JSONL — the same file `transcript.ts` reads for
// messages — because it is the only place these numbers exist. Every completed
// assistant message carries a `usage` object:
//
//   "usage":{"input":6572,"output":769,"cacheRead":0,"cacheWrite":0,
//            "reasoning":730,"totalTokens":7341,
//            "cost":{"input":0.0009858,"output":0.0004614,"cacheRead":0,
//                    "cacheWrite":0,"total":0.0014472,"totalFromProvider":false}}
//
// so a run's cost is the sum over its turns, and `model_change` entries say which
// model(s) it used. Nothing here is invented: a transcript with no usage (an old
// pi, a run with no completed message, a terminal session) answers null, and the
// UI shows nothing rather than zero — "no record" and "it was free" are different
// facts.
//
// Why it is *recorded* rather than read on demand: the file lives on the machine
// that ran the agent, so a deleted checkout, a rotated log, a retired host or a
// gateway cache reset takes the numbers with it. `sessionUsage` in `lifecycle.ts`
// is what persists them, and the store keeps the card's copy.
import { isLocalMachine, type MachineRow } from '../db';

/** Shape of the contract's `RunUsage`; kept here so the gateway ships flat. */
export interface RunUsage {
  model: string | null;
  models: string[];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  costUsd: number;
  estimated: boolean;
  messages: number;
  readAt: number;
}

/**
 * How much of a transcript will be read for its totals.
 *
 * The usage of a run is spread over the whole file, so there is no "read the end
 * and be right" shortcut: a head or a tail would be a *wrong* number presented
 * as a fact. 32 MB is far beyond any real session (a long day of tool-heavy work
 * is a few MB) and past it the answer is null — an honest "not recorded" instead
 * of a partial sum.
 */
const USAGE_CAP_BYTES = 32 * 1024 * 1024;

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Sums a transcript's usage entries.
 *
 * Tolerant on purpose, for the same reason the transcript parser is: a
 * half-written last line is normal while pi is appending, and one malformed
 * message must not throw away the rest of a run's totals.
 *
 * `totalTokens` is taken from pi when it reports it (it is input + output) and
 * computed when it does not, so an older pi still adds up.
 */
export function usageFromTranscript(jsonl: string): RunUsage | null {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let reasoningTokens = 0;
  let totalTokens = 0;
  let costUsd = 0;
  let messages = 0;
  /** Messages whose cost the provider itself reported — see `estimated` below. */
  let providerCosts = 0;
  const models: string[] = [];

  for (const rawLine of jsonl.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // a half-written line while pi appends
    }

    if (entry.type === 'model_change') {
      const provider = typeof entry.provider === 'string' ? entry.provider : null;
      const modelId = typeof entry.modelId === 'string' ? entry.modelId : null;
      const id = [provider, modelId].filter(Boolean).join('/');
      if (id && !models.includes(id)) models.push(id);
      continue;
    }
    if (entry.type !== 'message') continue;

    const message = entry.message as Record<string, unknown> | undefined;
    if (!message || message.role !== 'assistant') continue;
    const usage = message.usage as Record<string, unknown> | undefined;
    if (!usage || typeof usage !== 'object') continue;

    const input = num(usage.input);
    const output = num(usage.output);
    inputTokens += input;
    outputTokens += output;
    cacheReadTokens += num(usage.cacheRead);
    cacheWriteTokens += num(usage.cacheWrite);
    reasoningTokens += num(usage.reasoning);
    totalTokens += typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens)
      ? num(usage.totalTokens)
      : input + output;

    const cost = usage.cost as Record<string, unknown> | undefined;
    if (cost && typeof cost === 'object') {
      costUsd += num(cost.total);
      if (cost.totalFromProvider === true) providerCosts += 1;
    }
    messages += 1;
  }

  if (messages === 0) return null;
  return {
    model: models.length > 0 ? models[models.length - 1]! : null,
    models,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    totalTokens,
    costUsd,
    // Exact only when every message's cost came from the provider. One computed
    // from a price list makes the *sum* an estimate, which is what the UI says.
    estimated: providerCosts < messages,
    messages,
    readAt: Date.now(),
  };
}

/** A stored `usage_json` column, read back defensively. */
export function parseStoredUsage(value: unknown): RunUsage | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  try {
    return normaliseUsage(JSON.parse(value) as unknown);
  } catch {
    return null;
  }
}

/**
 * Narrows anything claiming to be usage to the fields the UI draws.
 *
 * A row written by another build (or a hand edit) is not allowed to crash a
 * render: numbers that are not numbers become 0, and a value without the two
 * facts a cost line needs (`totalTokens`, `costUsd`) is not usage at all.
 */
export function normaliseUsage(value: unknown): RunUsage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.totalTokens !== 'number' || typeof row.costUsd !== 'number') return null;
  const models = Array.isArray(row.models)
    ? row.models.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const model = typeof row.model === 'string' && row.model ? row.model : (models[models.length - 1] ?? null);
  return {
    model,
    models,
    inputTokens: num(row.inputTokens),
    outputTokens: num(row.outputTokens),
    cacheReadTokens: num(row.cacheReadTokens),
    cacheWriteTokens: num(row.cacheWriteTokens),
    reasoningTokens: num(row.reasoningTokens),
    totalTokens: num(row.totalTokens),
    costUsd: num(row.costUsd),
    estimated: row.estimated !== false,
    messages: num(row.messages),
    readAt: num(row.readAt) || Date.now(),
  };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Reads a session's transcript and sums its usage.
 *
 * Local machines read the file; remote ones use the same ssh an agent launch
 * already relies on, so nothing has to be installed there. `head -c` bounds the
 * transfer at the cap (and the size check below refuses to answer from a
 * partial read).
 */
export async function readUsage(machine: MachineRow, sessionPath: string): Promise<RunUsage | null> {
  if (!sessionPath) return null;
  let raw = '';
  try {
    if (isLocalMachine(machine)) {
      const file = Bun.file(sessionPath);
      if (!(await file.exists())) return null;
      if (file.size > USAGE_CAP_BYTES) return null;
      raw = await file.text();
    } else {
      if (!machine.target) return null;
      const proc = Bun.spawn(
        [
          'ssh',
          '-o', 'BatchMode=yes',
          '-o', 'ConnectTimeout=10',
          machine.target,
          `wc -c < ${shellQuote(sessionPath)} && head -c ${USAGE_CAP_BYTES} ${shellQuote(sessionPath)}`,
        ],
        { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' },
      );
      const text = await new Response(proc.stdout).text();
      if ((await proc.exited) !== 0) return null;
      const newline = text.indexOf('\n');
      if (newline === -1) return null;
      const size = Number(text.slice(0, newline).trim());
      if (!Number.isFinite(size) || size > USAGE_CAP_BYTES) return null;
      raw = text.slice(newline + 1);
    }
  } catch {
    return null;
  }
  return usageFromTranscript(raw);
}
