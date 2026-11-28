// The prompts this gateway sends to pi, and the two writes the settings page makes.
//
// One key (`['prompts']`) because there is one list: the custodian's questions and
// a card's brief are edited on the same page and read by the same call. A save
// answers the whole prompt back, so the cache is patched from the gateway's
// answer rather than re-read — the field is showing that text, and a refetch could
// only agree with it or race it.
//
// The server owns every rule (empty, too long, an unknown placeholder, a missing
// required one); this module forwards its words. The body is read as text and
// parsed in a guard, because a proxy answers an `/api/` request whose origin is
// down with its own HTML page, and `res.json()` on that throws
// `Unexpected token '<'` — which is not a sentence a person can act on.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

export type PromptGroup = 'custodian' | 'run';

export interface PromptEntry {
  id: string;
  group: PromptGroup;
  title: string;
  description: string;
  /** The text in use — the edit if there is one, else the build's default. */
  body: string;
  /** What a reset goes back to. */
  defaultBody: string;
  /** True when this instance's database holds an edit. */
  overridden: boolean;
  updatedAt: number | null;
  /** `{{…}}` tokens the body may interpolate. Empty for a plain prompt. */
  placeholders: string[];
  /** Tokens an edit must keep. */
  required: string[];
  maxChars: number;
}

export const promptsKey = ['prompts'] as const;

/** The gateway's own words for a refusal, whichever shape the answer took. */
function failureOf(status: number, text: string): Error {
  try {
    const body = JSON.parse(text) as { error?: unknown; detail?: unknown };
    const detail = typeof body.detail === 'string' ? body.detail : null;
    const error = typeof body.error === 'string' ? body.error : null;
    if (detail || error) return new Error(detail ?? error!);
  } catch {
    // Not JSON: say what arrived instead of pretending it was an answer.
    const html = text.trimStart().startsWith('<');
    return new Error(
      `the gateway answered ${status} with ${html ? 'an HTML page' : 'something that is not JSON'}` +
        (html ? ' — is the gateway up?' : ''),
    );
  }
  return new Error(`the gateway answered ${status}`);
}

async function send(method: 'PUT' | 'DELETE', id: string, body?: string): Promise<PromptEntry> {
  const res = await fetch(`/api/prompts/${encodeURIComponent(id)}`, {
    method,
    headers: body === undefined ? { accept: 'application/json' } : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify({ body }),
  });
  const text = await res.text();
  if (!res.ok) throw failureOf(res.status, text);
  let parsed: { prompt?: PromptEntry } | null = null;
  try {
    parsed = text ? (JSON.parse(text) as { prompt?: PromptEntry }) : null;
  } catch {
    throw failureOf(res.status, text);
  }
  if (!parsed?.prompt?.id) throw new Error('the gateway accepted the write but did not answer with the prompt');
  return parsed.prompt;
}

/**
 * Every prompt, defaulted and edited alike.
 *
 * Not polled: nothing else in the app edits these, and a page that re-read itself
 * while a person was typing would be a second answer to the same question.
 */
export function usePrompts() {
  return useQuery({
    queryKey: promptsKey,
    queryFn: async ({ signal }) => {
      const res = await fetch('/api/prompts', { headers: { accept: 'application/json' }, signal });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const body = (await res.json()) as { prompts?: unknown } | null;
      const rows = Array.isArray(body?.prompts) ? body.prompts : [];
      // Tolerant: a page can outlive a deploy, and an older gateway may not have
      // this route at all. Rows without an id or a body are dropped rather than
      // rendered half-empty.
      return rows
        .filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object')
        .map((row): PromptEntry => ({
          id: String(row.id ?? ''),
          group: row.group === 'run' ? 'run' : 'custodian',
          title: typeof row.title === 'string' ? row.title : String(row.id ?? ''),
          description: typeof row.description === 'string' ? row.description : '',
          body: typeof row.body === 'string' ? row.body : '',
          defaultBody: typeof row.defaultBody === 'string' ? row.defaultBody : '',
          overridden: row.overridden === true,
          updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : null,
          placeholders: Array.isArray(row.placeholders)
            ? row.placeholders.filter((name): name is string => typeof name === 'string')
            : [],
          required: Array.isArray(row.required)
            ? row.required.filter((name): name is string => typeof name === 'string')
            : [],
          maxChars: typeof row.maxChars === 'number' ? row.maxChars : 6_000,
        }))
        .filter((entry) => entry.id.length > 0);
    },
    retry: false,
    // The answer is a handful of rows from the gateway's own table; a person
    // coming back to the page is the one moment it can have changed.
    staleTime: 30_000,
  });
}

/** Saves one prompt's text. A refusal is thrown, so the row shows the gateway's words. */
export function useSavePrompt() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; body: string }) => send('PUT', input.id, input.body),
    onSuccess: (prompt) => {
      client.setQueryData<PromptEntry[]>(promptsKey, (current) =>
        current ? current.map((entry) => (entry.id === prompt.id ? prompt : entry)) : [prompt],
      );
    },
  });
}

/** Drops one edit, so this build's text is used again. */
export function useResetPrompt() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => send('DELETE', id),
    onSuccess: (prompt) => {
      client.setQueryData<PromptEntry[]>(promptsKey, (current) =>
        current ? current.map((entry) => (entry.id === prompt.id ? prompt : entry)) : [prompt],
      );
    },
  });
}
