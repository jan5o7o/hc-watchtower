// Transcript, live model and prompt access for one session.
//
// Reading is polled rather than pushed: the transcript lives in a file on the
// agent's machine, and the gateway has no way to be told a file changed. The
// poll is short while a panel is open and stops when it is closed, and a herdr
// event for that machine shortens the wait by invalidating this query.
//
// The live model is a *separate* read for a reason: switching model does not
// append a `model_change` entry to the transcript, so the JSONL meta goes stale
// the moment someone runs `/model`. The pane footer is the truth, and it is
// polled on a slower beat because every read is a remote command.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RunUsage } from '../lib/usage';

/** A tool call and, once it has landed, its result. */
export interface ToolUse {
  id: string;
  name: string;
  /** Arguments as pi recorded them — already stringified JSON. */
  input: string;
  /** null while the call is still running. */
  result: string | null;
  resultTruncated: boolean;
  isError: boolean;
  durationMs: number | null;
}

/**
 * One renderable turn. pi writes one entry per content part, so the gateway
 * merges consecutive assistant entries into a single item and folds tool
 * results in by id.
 */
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
  /** From the last `model_change` entry; a later `/model` switch is not here. */
  model: { provider: string | null; modelId: string | null } | null;
  thinkingLevel: string | null;
  cwd: string | null;
}

export type TranscriptResult =
  | {
      ok: true;
      items: TranscriptItem[];
      meta: TranscriptMeta;
      source: 'jsonl' | 'terminal';
      bytes?: number;
      /**
       * What the run cost, when the gateway has a record of it. A closed
       * session's file is final, so the gateway reads it once on the first open
       * and keeps the numbers — which is how an old record answers this at all.
       * Null is "not recorded", never "free".
       */
      usage?: RunUsage | null;
    }
  | {
      ok: false;
      error: string;
      /** The session is known but pi has not written its JSONL yet. */
      missing?: boolean;
      fallbackText?: string;
    };

/** Live model as read from the pi pane footer. Fields are null when unparsed. */
export interface LiveModel {
  provider: string | null;
  model: string | null;
  thinkingLevel: string | null;
  /** e.g. "1.6%/1.0M" */
  context: string | null;
  /** e.g. "$0.003" */
  cost: string | null;
  raw: string | null;
  /** Set instead of the fields when the footer read failed; the UI falls back. */
  error?: string;
}

export interface ModelOption {
  /** In pi's own `enabledModels` — what pi's picker calls "scoped". */
  scoped?: boolean;
  provider: string;
  id: string;
  name: string;
}

export interface PromptResult {
  ok: boolean;
  error?: string;
  agentStatus?: string;
}

export interface SwitchResult {
  ok: boolean;
  /** The model the pane reported *after* the switch — never assumed. */
  model?: LiveModel;
  error?: string;
}

const EMPTY_LIVE: LiveModel = {
  provider: null,
  model: null,
  thinkingLevel: null,
  context: null,
  cost: null,
  raw: null,
};

function fetchJson<T>(url: string, init: RequestInit & { headers?: Record<string, string> }): Promise<T> {
  return fetch(url, { ...init, headers: { accept: 'application/json', ...init.headers } }).then(
    async (res) => (await res.json()) as T,
  );
}

export function useTranscript(
  sessionId: string | null,
  enabled = true,
  // A closed session's file cannot change, so its reader passes `false` instead
  // of polling a machine every three seconds for an answer that is final.
  refetchInterval: number | false = 3_000,
) {
  return useQuery({
    queryKey: ['transcript', sessionId],
    enabled: sessionId !== null && enabled,
    queryFn: ({ signal }): Promise<TranscriptResult> =>
      fetchJson<TranscriptResult>(
        `/api/sessions/${encodeURIComponent(sessionId!)}/transcript?limit=200`,
        { signal },
      ),
    refetchInterval,
  });
}

/**
 * The live model, context and cost from the pane footer.
 *
 * A failed footer read is returned as data with `error` set rather than thrown,
 * because it is not an error state the UI should shout about — an unreachable
 * pane just means the transcript's own `meta` is the best guess available.
 */
export function useSessionStatus(sessionId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['session-status', sessionId],
    enabled: sessionId !== null && enabled,
    queryFn: async ({ signal }): Promise<LiveModel> => {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId!)}/status`, {
        headers: { accept: 'application/json' },
        signal,
      });
      const body = (await res.json()) as LiveModel & { error?: string };
      if (!res.ok) {
        return { ...EMPTY_LIVE, error: body.error ?? `${res.status} ${res.statusText}` };
      }
      return body;
    },
    refetchInterval: 10_000,
    retry: 0,
  });
}

/** The machine's full model catalogue — 500+ entries for openrouter. */
export interface ModelCatalogue {
  models: ModelOption[];
  /** When the gateway last read the list from that machine. */
  fetchedAt: number;
  /** True when the gateway served this from its cache. */
  cached: boolean;
}

/**
 * `refreshNonce` is bumped by the caller to force a read from the machine; the
 * nonce is part of the query key, so a bump is one request rather than a
 * fetch-then-invalidate pair.
 */
export function useModels(machineId: string | null, refreshNonce = 0, enabled = true) {
  return useQuery({
    queryKey: ['models', machineId, refreshNonce] as const,
    enabled: machineId !== null && enabled,
    // The gateway caches for 10 minutes; this matches it so a reopened picker
    // does not even ask.
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }): Promise<ModelCatalogue> => {
      const refresh = refreshNonce > 0;
      const res = await fetch(`/api/models?machine=${encodeURIComponent(machineId!)}${refresh ? '&refresh=1' : ''}`, {
        headers: { accept: 'application/json' },
        signal,
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return {
        models: (await res.json()) as ModelOption[],
        fetchedAt: Number(res.headers.get('x-models-fetched-at') ?? Date.now()),
        cached: res.headers.get('x-models-cached') === '1',
      };
    },
  });
}

/**
 * Switches the running agent's model.
 *
 * The server verifies by re-reading the pane, so a zero exit is not trusted;
 * `ok: false` here is a real failure with a specific reason. It can take ~10s.
 */
export function useSwitchModel(sessionId: string | null) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (model: string): Promise<SwitchResult> =>
      fetchJson<SwitchResult>(`/api/sessions/${encodeURIComponent(sessionId!)}/model`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model }),
      }),
    onSettled: () => {
      // Worth a re-read whether it worked or not: the server's footer read is
      // fresher than ours either way.
      void client.invalidateQueries({ queryKey: ['session-status', sessionId] });
      void client.invalidateQueries({ queryKey: ['transcript', sessionId] });
    },
  });
}

export function usePrompt(sessionId: string | null) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (text: string): Promise<PromptResult> =>
      fetchJson<PromptResult>(`/api/sessions/${encodeURIComponent(sessionId!)}/prompt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      }),
    onSettled: () => {
      // The reply lands a few seconds later; keep the panel honest meanwhile.
      window.setTimeout(() => {
        void client.invalidateQueries({ queryKey: ['transcript', sessionId] });
      }, 1_500);
      void client.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
}
