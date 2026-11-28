// The pi install audit, for anywhere that has to say "this machine cannot spawn
// sub-agents".
//
// The extension that provides `agent_spawn` is `pi-agents`, and pi loads it per
// machine from that machine's own settings file — so it is a fact about a host
// that no `hc` call reports (hc reports running programs, not installs). Without
// this read, the only symptom is an agent that never spawns a child, which is
// indistinguishable from a model that chose not to.
//
// The read is on a five-minute clock, matching the gateway's own cache for the
// probe, so a person refreshing the panel never queues up `hc exec` calls. The
// write is one explicit press, against one allowlisted source.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

/** Both mirrors of `server/piAudit.ts`: the browser bundle must not pull server
 *  code in, and the gateway may add fields without breaking the UI. */
export type PiAuditStatus = 'present' | 'absent' | 'missing' | 'unreachable';

export interface PiAudit {
  machineId: string;
  label: string;
  hcName: string | null;
  status: PiAuditStatus;
  piPath: string | null;
  version: string | null;
  extension: { source: string; version: string | null } | null;
  settingsPath: string | null;
  checkedAt: number;
  error: string | null;
}

export interface InstallPiAgentsResult {
  /** The command's own outcome. A `false` here still carries the output. */
  ok: boolean;
  exitCode: number | null;
  /** stdout and stderr exactly as the machine wrote them. */
  output: string;
  /** The machine's state after the install ran. */
  audit: PiAudit | null;
}

export function usePiAudit() {
  return useQuery({
    queryKey: ['pi-audit'],
    queryFn: async ({ signal }): Promise<PiAudit[]> => {
      const res = await fetch('/api/pi/audit', { headers: { accept: 'application/json' }, signal });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const body = (await res.json()) as { machines?: PiAudit[] };
      return body.machines ?? [];
    },
    // A failed read is a fact about the gateway, not about a machine's
    // extensions, and the panel must not turn one into the other — so no retry
    // loop and no interval that spins on an outage.
    retry: false,
    refetchInterval: 5 * 60_000,
  });
}

/**
 * Installs `pi-agents` on one machine.
 *
 * The one request in this app that puts software on somebody else's host, so it
 * is a mutation rather than something a page does on load: it runs when a person
 * presses the second button, and its output is shown verbatim rather than
 * summarised — an npm failure says the useful thing on the stream a summary
 * would throw away.
 */
export function useInstallPiAgents() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { machineId: string; source?: string }): Promise<InstallPiAgentsResult> => {
      const res = await fetch(`/api/machines/${encodeURIComponent(input.machineId)}/pi/install`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: input.source ?? 'npm:pi-agents' }),
      });
      // Never `res.json()` blind. A proxy answers an `/api/` request whose origin
      // is down with its own **HTML** page, and `res.json()` on that throws
      // `Unexpected token '<', "<!DOCTYPE "…`, which tells nobody anything. Read
      // the body once as text, name the status, and only then parse.
      const text = await res.text();
      if (!res.ok) {
        let detail = '';
        try {
          const parsed = JSON.parse(text) as { detail?: string; error?: string };
          detail = parsed.detail ?? parsed.error ?? '';
        } catch {
          detail = text.trimStart().startsWith('<')
            ? 'the gateway answered with an HTML page — is the gateway up?'
            : text.trim().slice(0, 200);
        }
        throw new Error(
          `the gateway answered ${res.status} ${res.statusText}${detail ? ` — ${detail}` : ''}`,
        );
      }
      try {
        return JSON.parse(text) as InstallPiAgentsResult;
      } catch {
        throw new Error(`the gateway answered ${res.status} with something that is not JSON`);
      }
    },
    onSettled: () => {
      // Whether it worked or not: on success the row has to flip, and on failure
      // the machine's state is still what the next read should show.
      void client.invalidateQueries({ queryKey: ['pi-audit'] });
    },
  });
}
