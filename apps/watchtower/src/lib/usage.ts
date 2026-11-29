// What a run cost, as the lists and the chat read it.
//
// The gateway records the numbers (`server/sessions/usage.ts` parses pi's
// transcript) and the store keeps a card's copy; this module is only how they are
// said. Two sentences, because they answer two questions:
//
//   * `usageSummary` — the line a person scans: `12.3k tok · $0.0024`, for a row
//     or a facts block.
//   * `usageBreakdown` — the split under it: `in 6.6k · out 0.8k · reasoning 0.7k`,
//     because "12.3k tokens" alone cannot be checked against a bill.
//
// Everything is tolerant: a row written by an older build may have no usage at
// all, and "no record" is drawn as nothing rather than as `0` or `$0.00` — an
// unpriced run and a free one are different facts.

/** Mirrors `RunUsage` in the contract; the SPA reads JSON, not types. */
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

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Narrows a JSON field claiming to be usage.
 *
 * A value without both a token total and a cost is not usage: those are the two
 * facts every surface draws, and a half-record that renders a blank is worse
 * than the honest absence.
 */
export function usageOf(value: unknown): RunUsage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.totalTokens !== 'number' || typeof row.costUsd !== 'number') return null;
  const models = Array.isArray(row.models)
    ? row.models.filter((entry): entry is string => typeof entry === 'string')
    : [];
  return {
    model: typeof row.model === 'string' && row.model ? row.model : (models[models.length - 1] ?? null),
    models,
    inputTokens: num(row.inputTokens),
    outputTokens: num(row.outputTokens),
    cacheReadTokens: num(row.cacheReadTokens),
    cacheWriteTokens: num(row.cacheWriteTokens),
    reasoningTokens: num(row.reasoningTokens),
    totalTokens: num(row.totalTokens),
    costUsd: num(row.costUsd),
    // Absent means "we cannot claim it came from the provider", which is the
    // same answer as estimated: the number is a price-list estimate.
    estimated: row.estimated !== false,
    messages: num(row.messages),
    readAt: num(row.readAt),
  };
}

/**
 * A token count a row can hold: `950`, `12.3k`, `1.2M`.
 *
 * One decimal below a hundred thousand, none above it — `12.3k` is a number a
 * person can compare at a glance and `12,345` is not, and the exact figure is in
 * the hover wherever this is a line.
 */
export function tokenCount(tokens: number): string {
  const value = Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : 0;
  if (value < 1_000) return String(value);
  if (value < 100_000) {
    // One decimal: `7.3k` and `12.3k` are comparable at a glance, and the exact
    // figure is in the hover wherever this is a line.
    return `${Math.round((value / 1_000) * 10) / 10}k`;
  }
  if (value < 1_000_000) return `${Math.round(value / 1_000)}k`;
  return `${Math.round((value / 1_000_000) * 10) / 10}M`;
}

/**
 * A price a row can hold, with the one rule that matters for tiny numbers.
 *
 * A single cheap turn really is $0.0004, and rounding it to `$0.00` would say it
 * was free — so anything under half a cent keeps four decimals, and anything
 * under a tenth of that says `<$0.0001` instead of `$0.0000`.
 */
export function costLabel(costUsd: number): string {
  const value = Number.isFinite(costUsd) ? Math.max(0, costUsd) : 0;
  if (value === 0) return '$0';
  if (value < 0.00005) return '<$0.0001';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 1) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(2)}`;
}

/**
 * The price with its provenance: `~$0.0024` when pi estimated it from a price
 * list, plain when the provider reported it.
 *
 * The `~` is dropped on the `<$0.0001` answer, which is already an
 * approximation — a marker on a bound says nothing.
 */
export function usageCostLabel(usage: RunUsage | null | undefined): string | null {
  if (!usage) return null;
  const label = costLabel(usage.costUsd);
  return usage.estimated && !label.startsWith('<') ? `~${label}` : label;
}

/**
 * The one-line answer: `12.3k tok · $0.0024`.
 *
 * Null when there is no record, so a caller can draw nothing instead of a zero.
 */
export function usageSummary(usage: RunUsage | null | undefined): string | null {
  if (!usage) return null;
  return `${tokenCount(usage.totalTokens)} tok · ${usageCostLabel(usage)}`;
}

/**
 * The split under the line: what the tokens were.
 *
 * Only the parts that are non-zero, because a `cache read 0` is noise on most
 * runs — and the total first, since that is the number a bill is compared to.
 */
export function usageBreakdown(usage: RunUsage | null | undefined): string | null {
  if (!usage) return null;
  const parts = [
    `in ${tokenCount(usage.inputTokens)}`,
    `out ${tokenCount(usage.outputTokens)}`,
    usage.reasoningTokens > 0 ? `reasoning ${tokenCount(usage.reasoningTokens)}` : null,
    usage.cacheReadTokens > 0 ? `cache read ${tokenCount(usage.cacheReadTokens)}` : null,
    usage.cacheWriteTokens > 0 ? `cache write ${tokenCount(usage.cacheWriteTokens)}` : null,
  ].filter((part): part is string => Boolean(part));
  return parts.join(' · ');
}

/**
 * The model a run finished on, shortened for a line.
 *
 * The full `provider/model` stays in the `title`: a provider-qualified id can be
 * longer than the row, and the provider is in the hover where a row cannot put it.
 */
export function usageModelLabel(usage: RunUsage | null | undefined): string | null {
  if (!usage) return null;
  if (usage.models.length > 1) return `${usage.models.length} models`;
  const id = usage.model ?? usage.models[0] ?? null;
  if (!id) return null;
  return id.split('/').filter(Boolean).pop() ?? id;
}

/**
 * The whole record as one sentence, for a tooltip: model, split, cost, and when
 * it was measured.
 */
export function usageDetail(usage: RunUsage | null | undefined): string | null {
  if (!usage) return null;
  const parts = [
    usage.models.length > 1 ? usage.models.join(' → ') : (usage.model ?? null),
    `${usage.totalTokens} tokens (${usageBreakdown(usage)})`,
    `${usageCostLabel(usage)}${usage.estimated ? ' estimated from the price list' : ' as the provider reported it'}`,
    usage.messages > 0 ? `${usage.messages} message${usage.messages === 1 ? '' : 's'}` : null,
    usage.readAt > 0 ? `measured ${new Date(usage.readAt).toLocaleString()}` : null,
    usage.models.length === 0 ? 'no model was recorded' : null,
  ].filter((part): part is string => Boolean(part));
  return parts.join(' · ');
}
