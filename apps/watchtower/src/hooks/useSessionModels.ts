// The provider/model of several sessions at once, for a list.
//
// One request for the whole visible list, not a `/status` read per row: the
// gateway owns the caching and the remote-read cap (a footer read is an hc
// command on that session's machine). The answer is a map keyed by session id,
// so a row that was just created is simply absent until the next poll.
import { useQuery } from '@tanstack/react-query';
import type { SessionModel } from '../lib/sessionModel';

export function useSessionModels(
  ids: string[],
  enabled = true,
  // A closed session's model comes from a transcript that is finished, so the
  // row that reads it on open asks once instead of polling a remote machine.
  refetchInterval: number | false = 30_000,
) {
  // The key is the sorted ids: a session appearing or leaving must be a new
  // question, but the list re-rendering with the same rows must not be.
  const key = [...ids].sort().join(',');
  return useQuery({
    queryKey: ['session-models', key] as const,
    enabled: enabled && ids.length > 0,
    // A live model changes only on `/model`; the chat already reads that at its
    // own pace. This keeps a project list from spending a remote read per poll.
    staleTime: 20_000,
    refetchInterval,
    retry: false,
    queryFn: async ({ signal }): Promise<Record<string, SessionModel>> => {
      const res = await fetch(`/api/sessions/models?ids=${encodeURIComponent(key)}`, {
        headers: { accept: 'application/json' },
        signal,
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim());
      return (await res.json()) as Record<string, SessionModel>;
    },
  });
}
